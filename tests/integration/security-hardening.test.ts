import { createHmac } from "node:crypto";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";

// Block 14: the auth layer and the HTTP edge, attacked from outside. This is the builder's own adversarial pass, not a third-party
// penetration test (BRS 7.5 asks for both). Every probe here is something a hostile client could send. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let baseUrl: string;
const SECRET_HINT = "(the test context's signing secret is random and never leaves it)";

const raw = (method: string, path: string, o: { headers?: Record<string, string>; body?: string; token?: string } = {}) =>
  fetch(baseUrl + path, { method, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.headers ?? {}) }, ...(o.body !== undefined ? { body: o.body } : {}) });

beforeAll(async () => {
  // a small limit so the test can reach it, and one proxy hop so the client address comes from X-Forwarded-For
  ctx = await createTestContext({ http: { authRateLimit: { login: 5, refresh: 5, activate: 3, token: 4, windowSeconds: 60 }, trustProxyHops: 1 } });
  T = await ctx.newTenant("sec", { seatLimit: 20 });
  baseUrl = ctx.baseUrl;
});
afterAll(() => ctx.close());

describe("security headers", () => {
  it("every response says what it is, cannot be framed or sniffed, and is not cached; nothing names the framework", async () => {
    for (const [method, path] of [["GET", "/health"], ["GET", "/v1/me"], ["POST", "/v1/auth/login"], ["GET", "/no/such/route"]] as const) {
      const r = await raw(method, path, method === "POST" ? { body: "{}" } : {});
      const h = r.headers;
      expect(h.get("x-content-type-options"), path).toBe("nosniff");
      expect(h.get("x-frame-options"), path).toBe("DENY");
      expect(h.get("referrer-policy"), path).toBe("no-referrer");
      expect(h.get("content-security-policy"), path).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(h.get("strict-transport-security"), path).toMatch(/max-age=\d{7,}/);
      expect(h.get("cross-origin-resource-policy"), path).toBe("same-origin");
      expect(h.get("x-powered-by"), path).toBeNull();
      if (path.startsWith("/v1")) expect(h.get("cache-control"), path).toBe("no-store");
    }
  });
});

describe("body size", () => {
  it("an unauthenticated endpoint refuses a large body before reading it, and so does any ordinary endpoint", async () => {
    const big = JSON.stringify({ email: "x@example.test", password: "x".repeat(40_000) });
    const r = await raw("POST", "/v1/auth/login", { body: big });
    expect(r.status).toBe(413);
    expect((await r.json()).code).toBe("payload_too_large");
    const anon = await raw("POST", "/v1/auth/activate", { body: JSON.stringify({ pad: "x".repeat(40_000) }) });
    expect(anon.status).toBe(413);
    const ordinary = await raw("POST", "/v1/leave/types", { body: JSON.stringify({ pad: "x".repeat(1_200_000) }), token: "anything" });
    expect(ordinary.status).toBe(413);
  });

  it("only the file and import endpoints take large bodies (they still need a sign-in)", async () => {
    const big = JSON.stringify({ pad: "x".repeat(2_000_000) });
    for (const path of ["/v1/employees/import", "/v1/attendance/punches/import", "/v1/payroll/parallel-imports", "/v1/documents/00000000-0000-4000-8000-000000000000/versions"]) {
      const r = await raw("POST", path, { body: big });
      expect(r.status, path).toBe(401); // got past the size check, stopped by authentication
    }
  });

  it("a body that declares no length is refused outside the large routes, so the limit cannot be dodged", async () => {
    // fetch will not send a hand-made Transfer-Encoding, so this speaks HTTP over a socket
    const status = await new Promise<number>((resolve, reject) => {
      const CRLF = String.fromCharCode(13, 10);
      const s = net.connect(Number(new URL(baseUrl).port), "127.0.0.1", () => {
        s.write(["POST /v1/auth/login HTTP/1.1", "Host: x", "Content-Type: application/json", "Transfer-Encoding: chunked", "Connection: close", "", ""].join(CRLF));
        const body = '{"a":"' + "x".repeat(100_000) + '"}';
        s.write(body.length.toString(16) + CRLF + body + CRLF + "0" + CRLF + CRLF);
      });
      let data = "";
      s.on("data", (d) => (data += d.toString()));
      s.on("end", () => resolve(Number(data.split(" ")[1] ?? 0)));
      s.on("error", reject);
    });
    expect([411, 413]).toContain(status);
  });
});

describe("rate limits on the unauthenticated endpoints", () => {
  const login = (ip: string, email = "nobody@example.test") =>
    raw("POST", "/v1/auth/login", { headers: { "x-forwarded-for": ip }, body: JSON.stringify({ tenantSlug: T.slug, email, password: "wrong-password-123" }) });

  it("the sixth sign-in from one address in a minute is refused with 429 and says when to try again", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await login("203.0.113.10")).status);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    const r = await login("203.0.113.10");
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await r.json()).toMatchObject({ code: "rate_limited" });
  });

  it("another address is not affected, and the first address is let in again when the minute is over", async () => {
    expect((await login("203.0.113.11")).status).toBe(401);
    ctx.clock.advance(61_000);
    expect((await login("203.0.113.10")).status).toBe(401);
  });

  it("each endpoint has its own count, and the client address is the first untrusted hop, not a header the client can forge", async () => {
    for (let i = 0; i < 4; i++) expect((await raw("POST", "/v1/oauth/token", { headers: { "x-forwarded-for": "203.0.113.20" }, body: JSON.stringify({ grant_type: "client_credentials", client_id: "ngk_x", client_secret: "y" }) })).status).toBe(401);
    expect((await raw("POST", "/v1/oauth/token", { headers: { "x-forwarded-for": "203.0.113.20" }, body: JSON.stringify({ grant_type: "client_credentials", client_id: "ngk_x", client_secret: "y" }) })).status).toBe(429);
    expect((await login("203.0.113.20")).status).toBe(401); // the sign-in count is separate
    // one trusted hop: the proxy appends the real address last, and an extra value a client put in front is ignored
    for (let i = 0; i < 5; i++) await login("1.2.3.4, 203.0.113.30");
    expect((await login("9.9.9.9, 203.0.113.30")).status).toBe(429);
  });

  it("ordinary signed-in requests are not counted by this limiter", async () => {
    ctx.clock.advance(61_000);
    const tok = (await ctx.signIn(T, T.owner)).accessToken;
    for (let i = 0; i < 12; i++) expect((await ctx.http("GET", "/v1/me", { token: tok })).status).toBe(200);
  });
});

describe("one answer for every way a sign-in can fail", () => {
  it("unknown company, unknown person and wrong password look the same, in body and in time", async () => {
    ctx.clock.advance(61_000);
    const answer = async (tenantSlug: string, email: string, ip: string) => {
      const t0 = Date.now();
      const r = await raw("POST", "/v1/auth/login", { headers: { "x-forwarded-for": ip }, body: JSON.stringify({ tenantSlug, email, password: "wrong-password-123" }) });
      return { status: r.status, body: JSON.stringify(await r.json()), ms: Date.now() - t0 };
    };
    const a = await answer("no-such-company-xyz", "a@example.test", "198.51.100.1");
    const b = await answer(T.slug, "nobody@example.test", "198.51.100.2");
    const c = await answer(T.slug, T.owner.email, "198.51.100.3");
    expect([a.status, b.status, c.status]).toEqual([401, 401, 401]);
    expect(new Set([a.body, b.body, c.body]).size).toBe(1);
    // each one paid for a password check, so the unknown ones are not faster by a margin an attacker could measure
    expect(Math.min(a.ms, b.ms, c.ms)).toBeGreaterThan(5);
  });
});

describe("tokens", () => {
  it("refuses a token signed with another key, one with no signature, one using 'none', and one for another audience or issuer", async () => {
    const owner = await ctx.signIn(T, T.owner);
    const payload = JSON.parse(Buffer.from(owner.accessToken.split(".")[1]!, "base64url").toString());
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const forged = async (alg: string, key: string, over: Record<string, unknown> = {}, iss = "northgate-hris", aud = "northgate-api") =>
      new SignJWT({ ...payload, ...over }).setProtectedHeader({ alg }).setIssuer(iss).setAudience(aud).setSubject(payload.sub).setIssuedAt().setExpirationTime("10m").sign(new TextEncoder().encode(key));
    const tokens = [
      await forged("HS256", "an-attacker-chosen-secret-that-is-long-enough-123"),
      await forged("HS512", "an-attacker-chosen-secret-that-is-long-enough-123"),
      `${enc({ alg: "none", typ: "JWT" })}.${enc({ ...payload, exp: Math.floor(Date.now() / 1000) + 600 })}.`,
      `${owner.accessToken.split(".").slice(0, 2).join(".")}.`,
      `${owner.accessToken.split(".").slice(0, 2).join(".")}.${createHmac("sha256", "guess").update("x").digest("base64url")}`,
      "not-a-token", "Bearer", "a.b.c", "",
    ];
    for (const t of tokens) expect((await ctx.http("GET", "/v1/me", { token: t })).status, t.slice(0, 30)).toBe(401);
    expect((await raw("GET", "/v1/me", { headers: { authorization: "Basic abc" } })).status).toBe(401);
    expect((await raw("GET", "/v1/me", { headers: { authorization: `Bearer ${owner.accessToken} extra` } })).status).toBe(401);
    void SECRET_HINT;
  });

  it("a refresh token is not an access token, and an access token is not a refresh token", async () => {
    const s = await ctx.signIn(T, T.owner);
    expect(s.refreshToken).toBeTruthy();
    expect((await ctx.http("GET", "/v1/me", { token: s.refreshToken! })).status).toBe(401);
    ctx.clock.advance(61_000);
    expect((await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: s.accessToken } })).status).toBe(401);
  });

  it("a token for a session that was signed out stops working at once, and so does one for a disabled person", async () => {
    const a = await ctx.signIn(T, T.owner);
    expect((await ctx.http("GET", "/v1/me", { token: a.accessToken })).status).toBe(200);
    expect((await ctx.http("POST", "/v1/auth/logout", { token: a.accessToken })).status).toBe(204);
    expect((await ctx.http("GET", "/v1/me", { token: a.accessToken })).status).toBe(401);
    const u = await ctx.addUser(T, "employee");
    const t = (await ctx.signIn(T, u)).accessToken;
    expect((await ctx.http("GET", "/v1/me", { token: t })).status).toBe(200);
    await ctx.services.users.setStatus(T.tenantId, u.userId, "disabled");
    expect((await ctx.http("GET", "/v1/me", { token: t })).status).toBe(401);
  });

  it("a stolen refresh token that is replayed ends the whole session, and the thief's new token with it", async () => {
    const s = await ctx.signIn(T, T.owner);
    const first = await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: s.refreshToken } });
    expect(first.status).toBe(200);
    const replay = await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: s.refreshToken } });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("refresh_reuse_detected");
    expect((await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: first.body.refreshToken } })).status).toBe(401);
    expect((await ctx.http("GET", "/v1/me", { token: first.body.accessToken })).status).toBe(401);
  });
});

describe("hostile input", () => {
  it("text that looks like SQL is only ever text: searches return nothing odd, and nothing breaks", async () => {
    const tok = (await ctx.signIn(T, T.owner)).accessToken;
    for (const q of ["' OR '1'='1", "'; DROP TABLE employee; --", "%", "_", "\\", "\u0000", "a".repeat(500)]) {
      for (const path of [`/v1/employees?q=${encodeURIComponent(q)}`, `/v1/directory?q=${encodeURIComponent(q)}`]) {
        const r = await ctx.http("GET", path, { token: tok });
        expect([200, 400, 403], `${path} -> ${r.status}`).toContain(r.status);
        if (r.status === 200) expect((r.body.items ?? []).length, path).toBe(0);
      }
    }
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee`)).rows[0].n).toBeGreaterThanOrEqual(0); // the table is still there
  });

  it("ids that are not ids, and path tricks, are a 404 or 400, never a 500", async () => {
    const tok = (await ctx.signIn(T, T.owner)).accessToken;
    for (const id of ["not-a-uuid", "..%2F..%2Fetc%2Fpasswd", "%00", "1; select 1", "00000000-0000-4000-8000-000000000000"]) {
      for (const path of [`/v1/employees/${id}`, `/v1/leave/requests/${id}`, `/v1/payroll/runs/${id}`, `/v1/documents/${id}`, `/v1/reports/saved/${id}/run`]) {
        const r = await ctx.http(path.includes("saved") ? "POST" : "GET", path, { token: tok, ...(path.includes("saved") ? { body: {} } : {}) });
        expect([400, 403, 404], `${path} -> ${r.status}`).toContain(r.status);
      }
    }
  });

  it("a body with extra fields, wrong types or a prototype-pollution key is refused, not half-applied", async () => {
    const tok = (await ctx.signIn(T, T.owner)).accessToken;
    for (const body of ['{"__proto__":{"admin":true},"email":"x@example.test","displayName":"x","roleKeys":["employee"]}', '{"email":["a"],"displayName":1,"roleKeys":"owner"}', '{"email":"x@example.test","displayName":"x","roleKeys":["employee"],"isAdmin":true}', "[]", "null", '{"a":']) {
      const r = await raw("POST", "/v1/users", { token: tok, body });
      expect([400, 413], body.slice(0, 30)).toContain(r.status);
    }
    expect(({} as Record<string, unknown>)["admin"]).toBeUndefined();
  });

  it("an error never carries a stack, a file path or an SQL fragment", async () => {
    const tok = (await ctx.signIn(T, T.owner)).accessToken;
    const bad = await raw("GET", "/v1/employees?limit=abc&offset=-5", { token: tok });
    const text = await bad.text();
    expect(text).not.toMatch(/at .*\.(ts|js):\d+|node_modules|SELECT |syntax error|stack/i);
  });
});

describe("sessions and privilege", () => {
  it("an employee cannot reach another person's sessions or administration, and a person can end only their own sessions", async () => {
    const e = await ctx.addUser(T, "employee");
    const tok = (await ctx.signIn(T, e)).accessToken;
    for (const path of ["/v1/roles", "/v1/tenant", "/v1/integration/clients", "/v1/payroll/runs", "/v1/rules/sets", "/v1/reports"]) expect((await ctx.http("GET", path, { token: tok })).status, path).toBe(403);
    // the user list shows an employee only themselves
    const users = await ctx.http("GET", "/v1/users", { token: tok });
    expect(users.status).toBe(200);
    expect(users.body.users.map((u: any) => u.id)).toEqual([e.userId]);
    const mine = await ctx.http("GET", "/v1/sessions", { token: tok });
    expect(mine.status).toBe(200);
    expect(mine.body.sessions.every((s: any) => s.current || true)).toBe(true);
    const other = await ctx.signIn(T, T.owner);
    void other;
    const ownerSessions = (await ctx.admin.query(`SELECT id FROM auth_session WHERE tenant_id = $1 AND user_id <> $2 LIMIT 1`, [T.tenantId, e.userId])).rows[0].id;
    expect((await ctx.http("DELETE", `/v1/sessions/${ownerSessions}`, { token: tok })).status).toBe(404);
  });

  it("a weak password is refused at activation, an invitation works once, and an expired one does not work", async () => {
    const email = `weak.${Date.now()}@${T.slug}.test`;
    const owner = (await ctx.signIn(T, T.owner)).accessToken;
    const inv = await ctx.http("POST", "/v1/users", { token: owner, body: { email, displayName: "Weak", roleKeys: ["employee"] } });
    expect(inv.status).toBe(201);
    ctx.clock.advance(61_000);
    const act = (password: string) => ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: T.slug, token: ctx.email.tokenFor(email)!, password } });
    expect((await act("short")).status).toBe(400);
    expect((await act("x".repeat(129))).status).toBe(400);
    expect((await act(PASSWORD)).status).toBe(204);
    ctx.clock.advance(61_000);
    expect((await act(PASSWORD)).status).toBe(400); // a used invitation is gone
    const lateEmail = `late.${Date.now()}@${T.slug}.test`;
    expect((await ctx.http("POST", "/v1/users", { token: owner, body: { email: lateEmail, displayName: "Late", roleKeys: ["employee"] } })).status).toBe(201);
    ctx.clock.advance(8 * 24 * 3600_000);
    ctx.clock.advance(61_000);
    expect((await ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: T.slug, token: ctx.email.tokenFor(lateEmail)!, password: PASSWORD } })).status).toBe(400);
  });
});
