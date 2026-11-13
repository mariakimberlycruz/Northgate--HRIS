import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";

// Block 14b (security review O6): what an administrator can do about a compromised or departing user. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let other: TestTenant;
let ownerTok: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("uadm", { seatLimit: 20 });
  other = await ctx.newTenant("uadm2");
  ownerTok = (await ctx.signIn(T, T.owner)).accessToken;
});
afterAll(() => ctx.close());

const post = (path: string, token: string) => ctx.http("POST", path, { token });
const audited = async (action: string, entityId: string) =>
  (await ctx.admin.query(`SELECT actor_user_id, after FROM audit_log WHERE tenant_id = $1 AND action = $2 AND entity_id = $3`, [T.tenantId, action, entityId])).rows;

describe("who may use the controls", () => {
  it("an employee cannot, another company's owner sees nothing, and nobody can act on themselves", async () => {
    const victim = await ctx.addUser(T, "employee");
    const emp = await ctx.addUser(T, "employee");
    const empTok = (await ctx.signIn(T, emp)).accessToken;
    const otherOwner = (await ctx.signIn(other, other.owner)).accessToken;
    const ownerId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id;
    for (const op of ["disable", "revoke-sessions", "reset-mfa", "reset-password"]) {
      expect((await post(`/v1/users/${victim.userId}/${op}`, empTok)).status, `employee ${op}`).toBe(403);
      expect((await post(`/v1/users/${victim.userId}/${op}`, otherOwner)).status, `other company ${op}`).toBe(404);
      expect((await post(`/v1/users/${ownerId}/${op}`, ownerTok)).status, `self ${op}`).toBe(409);
      expect((await post(`/v1/users/not-an-id/${op}`, ownerTok)).status, `bad id ${op}`).toBe(404);
    }
  });

  it("only an owner may act on a person who holds a privileged role", async () => {
    const hr = await ctx.addUser(T, "hr_admin");
    const target = await ctx.addUser(T, "payroll_officer");
    const hrTok = (await ctx.signIn(T, hr)).accessToken;
    // whether or not hr_admin holds user.manage, it must not be able to touch a payroll officer
    expect([403]).toContain((await post(`/v1/users/${target.userId}/disable`, hrTok)).status);
    expect((await post(`/v1/users/${target.userId}/disable`, ownerTok)).status).toBe(200);
  });
});

describe("disable", () => {
  it("ends every session at once, refuses sign-in, is audited, and a repeat is harmless", async () => {
    const u = await ctx.addUser(T, "employee");
    const s1 = await ctx.signIn(T, u);
    expect((await ctx.http("GET", "/v1/me", { token: s1.accessToken })).status).toBe(200);
    const r = await post(`/v1/users/${u.userId}/disable`, ownerTok);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("disabled");
    expect([401, 403]).toContain((await ctx.http("GET", "/v1/me", { token: s1.accessToken })).status);
    expect((await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: s1.refreshToken } })).status).toBe(401);
    expect((await ctx.rawLogin(T.slug, u)).status).toBe(401);
    expect((await post(`/v1/users/${u.userId}/disable`, ownerTok)).status).toBe(200);
    const rows = await audited("user.disabled", u.userId);
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe("revoke sessions", () => {
  it("ends the person's sessions but leaves the account usable", async () => {
    const u = await ctx.addUser(T, "employee");
    const s1 = await ctx.signIn(T, u);
    const r = await post(`/v1/users/${u.userId}/revoke-sessions`, ownerTok);
    expect(r.status).toBe(200);
    expect(r.body.revoked).toBeGreaterThanOrEqual(1);
    expect([401, 403]).toContain((await ctx.http("GET", "/v1/me", { token: s1.accessToken })).status);
    expect((await ctx.rawLogin(T.slug, u)).status).toBe(200);
    expect((await audited("user.sessions_revoked", u.userId)).length).toBe(1);
  });
});

describe("reset two-factor", () => {
  it("clears the enrolment and recovery codes, ends sessions, and the person must enrol again", async () => {
    const u = await ctx.addUser(T, "payroll_officer");
    const s1 = await ctx.signIn(T, u); // enrols
    expect(s1.scope).toBe("full");
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM recovery_code WHERE user_id = $1 AND deleted_at IS NULL`, [u.userId])).rows[0].n;
    expect(before).toBeGreaterThan(0);
    const r = await post(`/v1/users/${u.userId}/reset-mfa`, ownerTok);
    expect(r.status).toBe(200);
    const row = (await ctx.admin.query(`SELECT mfa_enrolled_at, totp_secret_enc, totp_pending_secret_enc FROM app_user WHERE id = $1`, [u.userId])).rows[0];
    expect(row.mfa_enrolled_at).toBeNull();
    expect(row.totp_secret_enc).toBeNull();
    expect(row.totp_pending_secret_enc).toBeNull();
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM recovery_code WHERE user_id = $1 AND deleted_at IS NULL AND used_at IS NULL`, [u.userId])).rows[0].n).toBe(0);
    expect([401, 403]).toContain((await ctx.http("GET", "/v1/me", { token: s1.accessToken })).status);
    // the old authenticator no longer matters: a plain sign-in works and only allows enrolment
    const login = await ctx.rawLogin(T.slug, u);
    expect(login.status).toBe(200);
    expect(login.body.scope).toBe("mfa_enrollment");
    expect((await audited("user.mfa_reset", u.userId)).length).toBe(1);
  });
});

describe("reset password", () => {
  it("gives a one-time link, kills the old password and sessions, and the new password works once", async () => {
    const u = await ctx.addUser(T, "employee");
    const s1 = await ctx.signIn(T, u);
    const r = await post(`/v1/users/${u.userId}/reset-password`, ownerTok);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ emailed: true, revoked: expect.any(Number) });
    expect(JSON.stringify(r.body)).not.toMatch(/token|activate/i); // the link is e-mailed, never returned
    const resetToken = ctx.email.tokenFor(u.email)!;
    expect(resetToken).toBeTruthy();
    expect([401, 403]).toContain((await ctx.http("GET", "/v1/me", { token: s1.accessToken })).status);
    expect((await ctx.rawLogin(T.slug, u)).status).toBe(401); // the old password is gone
    const newPw = `${PASSWORD}-new`;
    const act = (token: string, password: string) => ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: T.slug, token, password } });
    expect((await act(resetToken, newPw)).status).toBe(204);
    expect((await act(resetToken, newPw)).status).toBe(400); // used
    expect((await ctx.rawLogin(T.slug, { email: u.email, password: newPw })).status).toBe(200);
    // the audit entry names the person and never carries the token
    const rows = await audited("user.password_reset", u.userId);
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows[0])).not.toContain(resetToken);
  });

  it("a reset of a person who has not activated yet, or of a disabled one, is refused", async () => {
    const inv = await ctx.http("POST", "/v1/users", { token: ownerTok, body: { email: `inv.${Date.now()}@${T.slug}.test`, displayName: "Inv", roleKeys: ["employee"] } });
    expect(inv.status).toBe(201);
    expect((await post(`/v1/users/${inv.body.userId}/reset-password`, ownerTok)).status).toBe(409);
    const d = await ctx.addUser(T, "employee");
    await post(`/v1/users/${d.userId}/disable`, ownerTok);
    expect((await post(`/v1/users/${d.userId}/reset-password`, ownerTok)).status).toBe(409);
  });
});
