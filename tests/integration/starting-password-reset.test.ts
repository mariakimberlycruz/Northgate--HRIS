import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// A person whose account was made with the company's starting password (D239), who never used it, gets HR's e-mailed reset link instead and
// chooses a password through it. That password is their own, so signing in gives a normal session, not the "choose your own password" one.
// Made-up people.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const login = (email: string, password: string) => ctx.http("POST", "/v1/auth/login", { body: { tenantSlug: T.slug, email, password } });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("spreset", { seatLimit: 100 });
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("reset link after a starting password", () => {
  it("the password chosen through the link is the person's own: a normal session, no second change asked", async () => {
    await ctx.services.accounts.setSettings(T.tenantId, S.hr.user.userId, { startingPassword: "Welcome-Northgate-2026", autoCreate: true });
    const e = (await ctx.services.employees.create(T.tenantId, S.hr.principal, employeeInput())) as Record<string, any>;
    const userId = (await ctx.admin.query(`SELECT user_id FROM employee WHERE id = $1`, [e["id"]])).rows[0].user_id as string;

    const { inviteToken } = await ctx.services.users.resetPassword(T.tenantId, userId, { userId: S.hr.user.userId, roles: ["hr_admin"] });
    const act = await ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: T.slug, token: inviteToken, password: "my-own-password-123" } });
    expect(act.status).toBe(204);

    const row = (await ctx.admin.query(`SELECT must_change_password, starting_password_expires_at FROM app_user WHERE id = $1`, [userId])).rows[0];
    expect(row).toMatchObject({ must_change_password: false, starting_password_expires_at: null });
    const r = await login(e["emailWork"], "my-own-password-123");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ scope: "full" });
    expect(r.body.refreshToken).toBeTruthy();
  });
});
