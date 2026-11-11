import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-06: a privileged role cannot use the system until MFA is enrolled.
let ctx: TestContext;
let T: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("mfa");
});
afterAll(() => ctx.close());

describe("AC-06 MFA required for privileged roles", () => {
  it.each(["hr_admin", "payroll_officer", "payroll_approver"])("%s is denied until MFA is enrolled", async (role) => {
    const user = await ctx.addUser(T, role);
    const login = await ctx.rawLogin(T.slug, user);
    expect(login.status).toBe(200);
    expect(login.body.scope).toBe("mfa_enrollment");
    expect(login.body.refreshToken).toBeUndefined();

    const denied = await ctx.http("GET", "/v1/users", { token: login.body.accessToken });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("mfa_enrollment_required");

    const enroll = await ctx.http("POST", "/v1/auth/mfa/enroll", { token: login.body.accessToken });
    expect(enroll.status).toBe(200);
    expect(enroll.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);

    const wrong = await ctx.http("POST", "/v1/auth/mfa/verify", { token: login.body.accessToken, body: { code: "000000" } });
    expect(wrong.status).toBe(401);

    const verified = await ctx.http("POST", "/v1/auth/mfa/verify", {
      token: login.body.accessToken,
      body: { code: ctx.totpOf(enroll.body.secret) },
    });
    expect(verified.status).toBe(200);
    expect(verified.body.scope).toBe("full");
    expect((await ctx.http("GET", "/v1/users", { token: verified.body.accessToken })).status).toBe(200);
  });

  it("grants full access after enrollment and requires a TOTP on every later login", async () => {
    const user = await ctx.addUser(T, "hr_admin");
    const first = await ctx.signIn(T, user); // enrolls
    expect(first.scope).toBe("full");
    expect((await ctx.http("GET", "/v1/users", { token: first.accessToken })).status).toBe(200);

    const noCode = await ctx.rawLogin(T.slug, user);
    expect(noCode.status).toBe(401);
    expect(noCode.body.code).toBe("mfa_required");

    const badCode = await ctx.rawLogin(T.slug, user, { totpCode: "000000" });
    expect(badCode.status).toBe(401);

    ctx.clock.advance(30_000);
    const ok = await ctx.rawLogin(T.slug, user, { totpCode: ctx.totpCode(user, T.slug) });
    expect(ok.status).toBe(200);
    expect(ok.body.scope).toBe("full");

    const replay = await ctx.rawLogin(T.slug, user, { totpCode: ctx.totpCode(user, T.slug) });
    expect(replay.status).toBe(401); // same code, same step: replay rejected
  });

  it("issues one-time recovery codes at enrollment and accepts each only once", async () => {
    const user = await ctx.addUser(T, "payroll_officer");
    const login = await ctx.rawLogin(T.slug, user);
    const enroll = await ctx.http("POST", "/v1/auth/mfa/enroll", { token: login.body.accessToken });
    const verify = await ctx.http("POST", "/v1/auth/mfa/verify", {
      token: login.body.accessToken,
      body: { code: ctx.totpOf(enroll.body.secret) },
    });
    expect(verify.status).toBe(200);
    expect(verify.body.recoveryCodes).toHaveLength(10);
    const rc = verify.body.recoveryCodes[0];
    const used = await ctx.rawLogin(T.slug, user, { recoveryCode: rc });
    expect(used.status).toBe(200);
    expect(used.body.scope).toBe("full");
    const again = await ctx.rawLogin(T.slug, user, { recoveryCode: rc });
    expect(again.status).toBe(401);
  });

  it("does not force MFA on non-privileged roles", async () => {
    const emp = await ctx.addUser(T, "employee");
    const login = await ctx.rawLogin(T.slug, emp);
    expect(login.body.scope).toBe("full");
    expect(login.body.refreshToken).toBeTruthy();
  });

  it("a tenant owner is privileged too (MFA at first login)", async () => {
    const fresh = await ctx.newTenant("mfa-owner"); // earlier tests already enrolled T's owner
    const login = await ctx.rawLogin(fresh.slug, fresh.owner);
    expect(login.body.scope).toBe("mfa_enrollment");
  });

  it("MFA-enrollment tokens cannot be refreshed into full access", async () => {
    const user = await ctx.addUser(T, "payroll_approver");
    const login = await ctx.rawLogin(T.slug, user);
    const res = await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: login.body.accessToken } });
    expect(res.status).toBe(401);
  });
});
