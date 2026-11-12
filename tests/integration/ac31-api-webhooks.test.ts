import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebhookTransport } from "@northgate/platform-integration";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// AC-31: create an employee through the API with a scoped key, and a webhook fires: signed, and retried on a 500. Around it: keys,
// scopes, the OAuth2 client-credentials grant, rate limits, revocation, and what a webhook may point at. All data is synthetic.
interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const calls: Call[] = [];
let answers: number[] = []; // scripted statuses, consumed in order; 200 when empty
const transport: WebhookTransport = {
  async post(url, headers, body) {
    calls.push({ url, headers, body });
    return { status: answers.shift() ?? 200 };
  },
};

let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const I = () => ctx.services.integration;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const api = (method: string, path: string, token: string, body?: unknown) => ctx.http(method, path, { token, ...(body !== undefined ? { body } : {}) });
const verify = (c: Call, secret: string): boolean => {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(c.headers["northgate-signature"] ?? "");
  return m !== null && createHmac("sha256", secret).update(`${m[1]}.${c.body}`).digest("hex") === m[2];
};

beforeAll(async () => {
  ctx = await createTestContext({ webhookTransport: transport });
  T = await ctx.newTenant("ac31", { seatLimit: 100 });
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("API clients and keys", () => {
  let writer: { key: string; secret: string; clientId: string; id: string };
  let reader: { key: string };

  it("only an Owner manages clients; the key is shown once and only its hash is stored", async () => {
    await expect(I().createClient(T.tenantId, S.hr.principal, { name: "x", scopes: ["employees:read"] })).rejects.toMatchObject({ status: 403 });
    await expect(I().createClient(T.tenantId, S.owner.principal, { name: "x", scopes: ["payroll:everything"] })).rejects.toMatchObject({ status: 400, code: "unknown_scope" });
    await expect(I().createClient(T.tenantId, S.owner.principal, { name: "x", scopes: [] })).rejects.toMatchObject({ status: 400 });
    writer = (await I().createClient(T.tenantId, S.owner.principal, { name: "HR sync", scopes: ["employees:write"] })) as typeof writer;
    reader = (await I().createClient(T.tenantId, S.owner.principal, { name: "Reporting", scopes: ["employees:read"] })) as typeof reader;
    expect(writer.key).toMatch(/^ngk_[0-9a-f]{32}_[0-9a-f]{12}_[0-9a-f]{64}$/);
    const stored = JSON.stringify(await q(`SELECT * FROM api_client WHERE tenant_id = $1`, [T.tenantId]));
    expect(stored).not.toContain(writer.secret);
    expect((await I().listClients(T.tenantId, S.owner.principal)).items.map((c) => JSON.stringify(c)).join()).not.toContain(writer.secret);
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'api_client.create'`, [T.tenantId]))[0].n).toBe(2);
  });

  it("a scoped key creates an employee over HTTP (AC-31), and the audit row names the client, not a person", async () => {
    const res = await api("POST", "/v1/employees", writer.key, employeeInput());
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    const [a] = await q(`SELECT actor_user_id, actor_role FROM audit_log WHERE tenant_id = $1 AND action = 'employee.create' ORDER BY created_at DESC LIMIT 1`, [T.tenantId]);
    expect(a.actor_user_id).toBe(writer.id);
    expect(a.actor_role).toBeNull();
    (global as any).__created = res.body.id;
  });

  it("scopes are enforced: a read-only key cannot write, and no key reaches pay, rules, users or the integration settings", async () => {
    expect((await api("POST", "/v1/employees", reader.key, employeeInput())).status).toBe(403);
    expect((await api("GET", "/v1/employees", reader.key)).status).toBe(200);
    for (const path of ["/v1/payroll/runs", "/v1/rules/sets", "/v1/users", "/v1/integration/clients", "/v1/reports", "/v1/directory"]) expect((await api("GET", path, writer.key)).status, path).toBe(403);
    // sensitive fields never reach a client: no salary, bank or government number in a read
    const one = await api("GET", `/v1/employees/${(global as any).__created}`, reader.key);
    expect(one.status).toBe(200);
    expect(JSON.stringify(one.body)).not.toMatch(/33-1234567-8|0123456789012|30000/);
  });

  it("every credential failure is the same 401: wrong secret, unknown key, malformed, revoked, expired", async () => {
    const ok = await api("GET", "/v1/employees", writer.key);
    expect(ok.status).toBe(200);
    const wrongSecret = writer.key.slice(0, -4) + "0000";
    const unknown = writer.key.replace(/_[0-9a-f]{12}_/, "_000000000000_");
    const bodies = [];
    for (const k of [wrongSecret, unknown, "ngk_nonsense", "ngt_" + "0".repeat(32) + "_" + "1".repeat(64)]) {
      const r = await api("GET", "/v1/employees", k);
      expect(r.status).toBe(401);
      bodies.push(JSON.stringify(r.body));
    }
    expect(new Set(bodies).size).toBe(1);
    // revoked
    const c = (await I().createClient(T.tenantId, S.owner.principal, { name: "Temp", scopes: ["employees:read"] })) as any;
    expect((await api("GET", "/v1/employees", c.key)).status).toBe(200);
    await I().revokeClient(T.tenantId, S.owner.principal, c.id);
    expect((await api("GET", "/v1/employees", c.key)).status).toBe(401);
    await expect(I().revokeClient(T.tenantId, S.hr.principal, c.id)).rejects.toMatchObject({ status: 403 });
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'api_client.revoke' AND entity_id = $1`, [c.id]))[0].n).toBe(1);
    // expired
    const e = (await I().createClient(T.tenantId, S.owner.principal, { name: "Short", scopes: ["employees:read"], expiresAt: new Date(ctx.clock.now().getTime() + 60_000).toISOString() })) as any;
    expect((await api("GET", "/v1/employees", e.key)).status).toBe(200);
    ctx.clock.advance(61_000);
    expect((await api("GET", "/v1/employees", e.key)).status).toBe(401);
  });

  it("another tenant's key does nothing here, and this tenant's key sees only its own tenant", async () => {
    const B = await ctx.newTenant("ac31b", { seatLimit: 10 });
    const SB = await staff(ctx, B);
    const bKey = (await I().createClient(B.tenantId, SB.owner.principal, { name: "B", scopes: ["employees:write"] })) as any;
    const created = await api("POST", "/v1/employees", bKey.key, employeeInput());
    expect(created.status).toBe(201);
    const mine = await api("GET", "/v1/employees", reader.key);
    expect(JSON.stringify(mine.body)).not.toContain(created.body.id);
    expect((await api("GET", `/v1/employees/${created.body.id}`, reader.key)).status).toBe(404);
  });
});

describe("OAuth2 client credentials and rate limits", () => {
  let client: any;
  it("gives an hour-long bearer token for the client's own credentials, and refuses everything else", async () => {
    client = await I().createClient(T.tenantId, S.owner.principal, { name: "OAuth app", scopes: ["employees:read"] });
    const body = { grant_type: "client_credentials", client_id: client.clientId, client_secret: client.secret };
    const t = await ctx.http("POST", "/v1/oauth/token", { body });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "employees:read" });
    expect((await api("GET", "/v1/employees", t.body.access_token)).status).toBe(200);
    expect((await api("POST", "/v1/employees", t.body.access_token, employeeInput())).status).toBe(403); // its scopes, not more
    expect((await ctx.http("POST", "/v1/oauth/token", { body: { ...body, client_secret: "0".repeat(64) } })).status).toBe(401);
    expect((await ctx.http("POST", "/v1/oauth/token", { body: { ...body, grant_type: "password" } })).status).toBe(400);
    expect((await ctx.http("POST", "/v1/oauth/token", { body: { grant_type: "client_credentials" } })).status).toBe(400);
    // the token expires, and revoking the client kills tokens already given
    const again = await ctx.http("POST", "/v1/oauth/token", { body });
    ctx.clock.advance(3600 * 1000 + 1000);
    expect((await api("GET", "/v1/employees", t.body.access_token)).status).toBe(401);
    const fresh = await ctx.http("POST", "/v1/oauth/token", { body });
    expect((await api("GET", "/v1/employees", fresh.body.access_token)).status).toBe(200);
    await I().revokeClient(T.tenantId, S.owner.principal, client.id);
    expect((await api("GET", "/v1/employees", fresh.body.access_token)).status).toBe(401);
    expect((await ctx.http("POST", "/v1/oauth/token", { body })).status).toBe(401);
    void again;
  });

  it("a client over its limit gets 429 until the next minute", async () => {
    const c = (await I().createClient(T.tenantId, S.owner.principal, { name: "Limited", scopes: ["employees:read"], rateLimitPerMinute: 3 })) as any;
    // start of a minute, so the test does not straddle two
    ctx.clock.advance(60_000 - (ctx.clock.now().getTime() % 60_000));
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await api("GET", "/v1/employees", c.key)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    ctx.clock.advance(60_000);
    expect((await api("GET", "/v1/employees", c.key)).status).toBe(200);
  });
});

describe("webhooks", () => {
  let hook: { id: string; secret: string };
  let writerKey: string;

  const newEmployeeViaApi = async () => {
    const r = await api("POST", "/v1/employees", writerKey, employeeInput());
    expect(r.status).toBe(201);
    return r.body.id as string;
  };

  beforeAll(async () => {
    writerKey = ((await I().createClient(T.tenantId, S.owner.principal, { name: "Webhook source", scopes: ["employees:write"] })) as any).key;
  });

  it("an endpoint must be https and public (local targets are allowed here only because the test context says so), with real topics", async () => {
    const bad = (url: string, topics = ["employee.*"]) => I().createEndpoint(T.tenantId, S.owner.principal, { name: "x", url, topics });
    await expect(I().createEndpoint(T.tenantId, S.hr.principal, { name: "x", url: "https://example.com/h", topics: ["*"] })).rejects.toMatchObject({ status: 403 });
    await expect(bad("http://example.com/h")).rejects.toMatchObject({ code: "invalid_url" });
    for (const u of ["https://10.0.0.5/h", "https://192.168.1.1/h", "https://172.20.0.1/h", "https://169.254.169.254/latest", "https://intranet/h", "https://db.internal/h", "https://user:pw@example.com/h", "not a url"]) {
      await expect(bad(u), u).rejects.toMatchObject({ status: 400, code: "invalid_url" });
    }
    await expect(bad("https://example.com/h", ["Employee Create"])).rejects.toMatchObject({ code: "invalid_topic" });
    hook = await I().createEndpoint(T.tenantId, S.owner.principal, { name: "Receiver", url: "http://localhost:9999/hook", topics: ["employee.*"] });
    expect(hook.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(JSON.stringify(await q(`SELECT * FROM webhook_endpoint WHERE id = $1`, [hook.id]))).not.toContain(hook.secret.slice(10));
    expect(JSON.stringify((await I().listEndpoints(T.tenantId, S.owner.principal).catch(() => null)) ?? "")).not.toContain(hook.secret);
  });

  it("an employee created through the API fires a signed webhook, and the delivery is logged (AC-31)", async () => {
    calls.length = 0;
    const id = await newEmployeeViaApi();
    const r = await I().sweep(T.tenantId);
    expect(r).toMatchObject({ delivered: 1, failed: 0 });
    expect(r.queued).toBeGreaterThanOrEqual(1);
    const c = calls.find((x) => JSON.parse(x.body).entityId === id)!;
    expect(c).toBeDefined();
    expect(c.url).toBe("http://localhost:9999/hook");
    expect(c.headers["northgate-event"]).toBe("employee.create");
    expect(c.headers["content-type"]).toBe("application/json");
    expect(verify(c, hook.secret)).toBe(true);
    expect(verify({ ...c, body: c.body.replace(id, "tampered") }, hook.secret)).toBe(false);
    expect(verify(c, "whsec_wrong")).toBe(false);
    expect(JSON.parse(c.body)).toMatchObject({ type: "employee.create", entity: "employee", entityId: id, tenantId: T.tenantId });
    // thin events: no personal data in the payload
    expect(c.body).not.toMatch(/firstName|lastName|email|birth/i);
    const d = (await I().listDeliveries(T.tenantId, S.owner.principal, { endpointId: hook.id })).items.find((x: any) => x.eventId === JSON.parse(c.body).id) as any;
    expect(d).toMatchObject({ status: "delivered", attempts: 1, lastStatus: 200 });
    expect(d.log).toEqual([expect.objectContaining({ attempt: 1, httpStatus: 200, error: null })]);
    // sweeping again sends nothing twice
    calls.length = 0;
    expect(await I().sweep(T.tenantId)).toMatchObject({ queued: 0, delivered: 0 });
    expect(calls).toEqual([]);
  });

  it("a 500 is retried with back-off, and the log shows every attempt (AC-31)", async () => {
    calls.length = 0;
    answers = [500, 503, 200];
    const id = await newEmployeeViaApi();
    await I().sweep(T.tenantId);
    const mine = () => calls.filter((x) => JSON.parse(x.body).entityId === id);
    expect(mine()).toHaveLength(1);
    const eventId = JSON.parse(mine()[0]!.body).id as string;
    const find = async () => (await I().listDeliveries(T.tenantId, S.owner.principal, { endpointId: hook.id })).items.find((x: any) => x.eventId === eventId) as any;
    let d = await find();
    expect(d).toMatchObject({ status: "pending", attempts: 1, lastStatus: 500 });
    await I().sweep(T.tenantId); // not due yet
    expect(mine()).toHaveLength(1);
    ctx.clock.advance(61_000); // the first back-off is a minute
    await I().sweep(T.tenantId);
    expect(mine()).toHaveLength(2);
    d = await find();
    expect(d).toMatchObject({ status: "pending", attempts: 2, lastStatus: 503 });
    ctx.clock.advance(120_000); // the second wait is five minutes: two is not enough
    await I().sweep(T.tenantId);
    expect(mine()).toHaveLength(2);
    ctx.clock.advance(181_000);
    await I().sweep(T.tenantId);
    expect(mine()).toHaveLength(3);
    const all = (await I().listDeliveries(T.tenantId, S.owner.principal, { endpointId: hook.id })).items as any[];
    const done = all.find((x) => x.log.map((l: any) => l.httpStatus).join() === "500,503,200")!;
    expect(done).toMatchObject({ status: "delivered", attempts: 3 });
    // every retry is signed too, and carries the same delivery id
    expect(new Set(mine().map((x) => x.headers["northgate-delivery"])).size).toBe(1);
    expect(mine().every((x) => verify(x, hook.secret))).toBe(true);
  });

  it("gives up after six tries, a 4xx is final at once, and a failed delivery can be sent again", async () => {
    calls.length = 0;
    answers = [500, 500, 500, 500, 500, 500];
    const id = await newEmployeeViaApi();
    await I().sweep(T.tenantId);
    for (const wait of [61, 301, 1801, 7201, 21601]) {
      ctx.clock.advance(wait * 1000);
      await I().sweep(T.tenantId);
    }
    const mine = calls.filter((x) => JSON.parse(x.body).entityId === id);
    expect(mine).toHaveLength(6);
    const failed = ((await I().listDeliveries(T.tenantId, S.owner.principal, { status: "failed" })).items as any[]).find((x) => x.eventId === JSON.parse(mine[0]!.body).id)!;
    expect(failed).toMatchObject({ status: "failed", attempts: 6, nextAttemptAt: null });
    ctx.clock.advance(86_400_000);
    await I().sweep(T.tenantId);
    expect(calls.filter((x) => JSON.parse(x.body).entityId === id)).toHaveLength(6); // nothing more on its own
    // sent again by hand
    await expect(I().redeliver(T.tenantId, S.hr.principal, failed.id)).rejects.toMatchObject({ status: 403 });
    await I().redeliver(T.tenantId, S.owner.principal, failed.id);
    await I().sweep(T.tenantId);
    expect(calls.filter((x) => JSON.parse(x.body).entityId === id)).toHaveLength(7);
    await expect(I().redeliver(T.tenantId, S.owner.principal, failed.id)).rejects.toMatchObject({ status: 409, code: "not_failed" });
    // a 4xx will not get better
    answers = [400];
    const id2 = await newEmployeeViaApi();
    await I().sweep(T.tenantId);
    ctx.clock.advance(86_400_000);
    await I().sweep(T.tenantId);
    expect(calls.filter((x) => JSON.parse(x.body).entityId === id2)).toHaveLength(1);
    expect(((await I().listDeliveries(T.tenantId, S.owner.principal, { status: "failed" })).items as any[]).some((x) => x.lastStatus === 400)).toBe(true);
  });

  it("topics filter what an endpoint hears, switching it off stops deliveries, and another tenant's events never arrive", async () => {
    const quiet = await I().createEndpoint(T.tenantId, S.owner.principal, { name: "Leave only", url: "http://localhost:9999/leave", topics: ["leave.*"] });
    calls.length = 0;
    await newEmployeeViaApi();
    await I().sweep(T.tenantId);
    expect(calls.some((x) => x.url.endsWith("/leave"))).toBe(false);
    expect(calls.some((x) => x.url.endsWith("/hook"))).toBe(true);
    await I().setEndpointActive(T.tenantId, S.owner.principal, hook.id, false);
    calls.length = 0;
    await newEmployeeViaApi();
    await I().sweep(T.tenantId);
    expect(calls).toEqual([]);
    await I().setEndpointActive(T.tenantId, S.owner.principal, hook.id, true);
    // tenant B's activity is not tenant A's event
    const B = await ctx.newTenant("ac31c", { seatLimit: 10 });
    const SB = await staff(ctx, B);
    const bKey = (await I().createClient(B.tenantId, SB.owner.principal, { name: "B", scopes: ["employees:write"] })) as any;
    await I().sweep(T.tenantId); // catch up on anything pending
    calls.length = 0;
    await api("POST", "/v1/employees", bKey.key, employeeInput());
    await I().sweep(T.tenantId);
    expect(calls).toEqual([]);
    await I().deleteEndpoint(T.tenantId, S.owner.principal, quiet.id);
    expect((await I().listEndpoints(T.tenantId, S.owner.principal)).items.map((x) => x["id"])).not.toContain(quiet.id);
  });

  it("the sweep job runs for every tenant with an endpoint and reports what it did", async () => {
    answers = [];
    calls.length = 0;
    await newEmployeeViaApi();
    const r = await I().sweepAll();
    expect(r.tenants).toBeGreaterThanOrEqual(1);
    expect(r.delivered).toBeGreaterThanOrEqual(1);
  });
});
