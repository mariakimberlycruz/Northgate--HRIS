import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-08: reusing a revoked/rotated refresh token is rejected and revokes the whole session family.
let ctx: TestContext;
let T: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("tok");
});
afterAll(() => ctx.close());

const refresh = (token: string) => ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: token } });

describe("AC-08 token and session security", () => {
  it("rotates refresh tokens, and reuse of an old one revokes the entire family", async () => {
    const user = await ctx.addUser(T, "employee");
    const s0 = await ctx.signIn(T, user);
    const r1 = await refresh(s0.refreshToken!);
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(s0.refreshToken);
    expect((await ctx.http("GET", "/v1/sessions", { token: r1.body.accessToken })).status).toBe(200);

    const reuse = await refresh(s0.refreshToken!); // attacker replays the old token
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe("refresh_reuse_detected");

    expect((await refresh(r1.body.refreshToken)).status).toBe(401); // the newest token of the family is dead too
    expect((await ctx.http("GET", "/v1/sessions", { token: r1.body.accessToken })).status).toBe(401); // and so is the session

    const ev = (await ctx.admin.query(
      `SELECT actor_user_id FROM audit_log WHERE tenant_id=$1 AND action='auth.refresh_reuse'`, [T.tenantId])).rows;
    expect(ev.some((e) => e.actor_user_id === user.userId)).toBe(true);
  });

  it("only the compromised family is revoked; the user's other sessions survive", async () => {
    const user = await ctx.addUser(T, "employee");
    const a = await ctx.signIn(T, user);
    const b = await ctx.signIn(T, user);
    await refresh(a.refreshToken!);
    await refresh(a.refreshToken!); // reuse -> family A revoked
    expect((await ctx.http("GET", "/v1/sessions", { token: b.accessToken })).status).toBe(200);
  });

  it("rejects an unknown, malformed or expired refresh token", async () => {
    expect((await refresh("garbage")).status).toBe(401);
    expect((await refresh(`rt.${T.tenantId}.deadbeef`)).status).toBe(401);
    const user = await ctx.addUser(T, "employee");
    const s = await ctx.signIn(T, user);
    ctx.clock.advance(8 * 24 * 3600_000); // beyond the 7 day refresh lifetime
    expect((await refresh(s.refreshToken!)).status).toBe(401);
  });

  it("access tokens are short lived (15 minutes)", async () => {
    const user = await ctx.addUser(T, "employee");
    const s = await ctx.signIn(T, user);
    const claims = decodeJwt(s.accessToken);
    expect(claims.exp! - claims.iat!).toBe(15 * 60);
    expect((await ctx.http("GET", "/v1/sessions", { token: s.accessToken })).status).toBe(200);
    ctx.clock.advance(16 * 60_000);
    expect((await ctx.http("GET", "/v1/sessions", { token: s.accessToken })).status).toBe(401);
  });

  it("logout revokes the session immediately, before the access token expires", async () => {
    const user = await ctx.addUser(T, "employee");
    const s = await ctx.signIn(T, user);
    expect((await ctx.http("POST", "/v1/auth/logout", { token: s.accessToken })).status).toBe(204);
    expect((await ctx.http("GET", "/v1/sessions", { token: s.accessToken })).status).toBe(401);
    expect((await refresh(s.refreshToken!)).status).toBe(401);
  });

  it("revoke-all kills every session of the user at once", async () => {
    const user = await ctx.addUser(T, "employee");
    const a = await ctx.signIn(T, user);
    const b = await ctx.signIn(T, user);
    expect((await ctx.http("POST", "/v1/auth/revoke-all", { token: a.accessToken })).status).toBe(204);
    expect((await ctx.http("GET", "/v1/sessions", { token: a.accessToken })).status).toBe(401);
    expect((await ctx.http("GET", "/v1/sessions", { token: b.accessToken })).status).toBe(401);
  });

  it("a user can revoke one of their own sessions but not someone else's", async () => {
    const u1 = await ctx.addUser(T, "employee");
    const u2 = await ctx.addUser(T, "employee");
    const a1 = await ctx.signIn(T, u1);
    const a2 = await ctx.signIn(T, u1);
    const other = await ctx.signIn(T, u2);
    const list = await ctx.http("GET", "/v1/sessions", { token: a1.accessToken });
    const mine = list.body.sessions.find((s: any) => !s.current);
    expect((await ctx.http("DELETE", `/v1/sessions/${mine.id}`, { token: a1.accessToken })).status).toBe(204);
    expect((await ctx.http("GET", "/v1/sessions", { token: a2.accessToken })).status).toBe(401);
    const theirs = await ctx.http("GET", "/v1/sessions", { token: other.accessToken });
    expect((await ctx.http("DELETE", `/v1/sessions/${theirs.body.sessions[0].id}`, { token: a1.accessToken })).status).toBe(404);
    expect((await ctx.http("GET", "/v1/sessions", { token: other.accessToken })).status).toBe(200);
  });

  it("role changes reach the access token on the next refresh; disabling a user takes effect immediately", async () => {
    const user = await ctx.addUser(T, "employee");
    const s = await ctx.signIn(T, user);
    expect(decodeJwt(s.accessToken)["roles"]).toEqual(["employee"]);

    const owner = await ctx.signIn(T, T.owner);
    const changed = await ctx.http("PUT", `/v1/users/${user.userId}/roles`, { token: owner.accessToken, body: { roleKeys: ["auditor"] } });
    expect(changed.status).toBe(200);
    const r = await refresh(s.refreshToken!);
    expect(r.status).toBe(200);
    expect(decodeJwt(r.body.accessToken)["roles"]).toEqual(["auditor"]);

    const off = await ctx.services.users.setStatus(T.tenantId, user.userId, "disabled");
    expect(off).toBe("disabled");
    expect((await ctx.http("GET", "/v1/sessions", { token: r.body.accessToken })).status).toBe(401);
  });
});
