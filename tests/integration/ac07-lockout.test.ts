import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";

// AC-07: 5 failed logins lock the account for 15 minutes and write an audit event.
let ctx: TestContext;
let T: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("lock");
});
afterAll(() => ctx.close());

describe("AC-07 lockout", () => {
  it("locks for 15 minutes after 5 failures, even for the correct password, and audits it", async () => {
    const user = await ctx.addUser(T, "employee");
    for (let i = 1; i <= 5; i++) {
      const res = await ctx.rawLogin(T.slug, { email: user.email, password: "wrong-password-" + i });
      expect(res.status, `attempt ${i}`).toBe(401);
      expect(res.body.code).toBe("invalid_credentials");
    }
    const locked = await ctx.rawLogin(T.slug, user);
    expect(locked.status).toBe(423);
    expect(locked.body.code).toBe("account_locked");

    const events = (await ctx.admin.query(
      `SELECT action, actor_user_id, entity_id FROM audit_log WHERE tenant_id=$1 AND action='auth.lockout'`,
      [T.tenantId],
    )).rows;
    expect(events.some((e) => e.entity_id === user.userId)).toBe(true);

    ctx.clock.advance(14 * 60_000);
    expect((await ctx.rawLogin(T.slug, user)).status).toBe(423);

    ctx.clock.advance(2 * 60_000); // 16 minutes in total
    const ok = await ctx.rawLogin(T.slug, user);
    expect(ok.status).toBe(200);
    const counter = (await ctx.admin.query(`SELECT failed_login_count, locked_until FROM app_user WHERE id=$1`, [user.userId])).rows[0];
    expect(counter.failed_login_count).toBe(0);
  });

  it("a successful login resets the failure counter", async () => {
    const user = await ctx.addUser(T, "employee");
    for (let i = 0; i < 4; i++) await ctx.rawLogin(T.slug, { email: user.email, password: "nope-nope-nope" });
    expect((await ctx.rawLogin(T.slug, user)).status).toBe(200);
    for (let i = 0; i < 4; i++) await ctx.rawLogin(T.slug, { email: user.email, password: "nope-nope-nope" });
    expect((await ctx.rawLogin(T.slug, user)).status).toBe(200); // 4 + 4 failures, never 5 in a row
  });

  it("does not reveal whether an account exists", async () => {
    const real = await ctx.addUser(T, "employee");
    const a = await ctx.rawLogin(T.slug, { email: real.email, password: "wrong-wrong-wrong" });
    const b = await ctx.rawLogin(T.slug, { email: `ghost@${T.slug}.test`, password: "wrong-wrong-wrong" });
    const c = await ctx.rawLogin("no-such-tenant", { email: real.email, password: PASSWORD });
    for (const r of [a, b, c]) {
      expect(r.status).toBe(401);
      expect(r.body.code).toBe("invalid_credentials");
    }
    expect(a.body.message).toBe(b.body.message);
    expect(b.body.message).toBe(c.body.message);
  });

  it("failed logins in one tenant never lock the same email in another tenant", async () => {
    const other = await ctx.newTenant("lock2");
    const shared = "shared@example.test";
    const t1 = await ctx.services.users.inviteDirect(T.tenantId, { email: shared, displayName: "s", roleKeys: ["employee"] });
    const t2 = await ctx.services.users.inviteDirect(other.tenantId, { email: shared, displayName: "s", roleKeys: ["employee"] });
    await ctx.services.auth.activate({ tenantSlug: T.slug, token: t1.inviteToken, password: PASSWORD });
    await ctx.services.auth.activate({ tenantSlug: other.slug, token: t2.inviteToken, password: PASSWORD });
    for (let i = 0; i < 5; i++) await ctx.rawLogin(T.slug, { email: shared, password: "wrong-wrong-wrong" });
    expect((await ctx.rawLogin(T.slug, { email: shared, password: PASSWORD })).status).toBe(423);
    expect((await ctx.rawLogin(other.slug, { email: shared, password: PASSWORD })).status).toBe(200);
  });
});
