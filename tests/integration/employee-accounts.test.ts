import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// D239: sign-in accounts for employees without e-mail. HR sets a starting password and turns automatic accounts on; each new hire with a work
// e-mail gets an account (e-mail as sign-in name, Employee role, linked to their record). The starting password works once, only to choose
// the person's own, and stops working after 14 days. People already on file get theirs in bulk; HR can give the starting password again.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const START = "Welcome-Northgate-2026";
const A = () => ctx.services.accounts;
const login = (email: string, password: string) => ctx.http("POST", "/v1/auth/login", { body: { tenantSlug: T.slug, email, password } });
const accountOf = async (employeeId: string) =>
  (
    await ctx.admin.query(
      `SELECT u.id, u.email, u.status, u.must_change_password, array(SELECT r.key FROM user_role ur JOIN role r ON r.id = ur.role_id WHERE ur.user_id = u.id AND ur.deleted_at IS NULL) AS roles
         FROM employee e JOIN app_user u ON u.id = e.user_id WHERE e.id = $1`,
      [employeeId],
    )
  ).rows[0];
const hire = async (over: Record<string, unknown> = {}) => (await ctx.services.employees.create(T.tenantId, S.hr.principal, employeeInput(over))) as Record<string, any>;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("accts", { seatLimit: 100 });
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("the setting", () => {
  it("is off until HR sets a starting password and turns it on; the password follows the company's rules and is never shown", async () => {
    expect(await A().settings(T.tenantId)).toMatchObject({ autoCreate: false, startingPasswordSet: false, validDays: 14 });
    const off = await hire();
    expect(await accountOf(off["id"])).toBeUndefined(); // nothing happens while it is off

    await expect(A().setSettings(T.tenantId, S.hr.user.userId, { autoCreate: true })).rejects.toMatchObject({ status: 400, code: "starting_password_needed" });
    await expect(A().setSettings(T.tenantId, S.hr.user.userId, { startingPassword: "short" })).rejects.toMatchObject({ status: 400, code: "weak_password" });
    const on = await A().setSettings(T.tenantId, S.hr.user.userId, { startingPassword: START, autoCreate: true });
    expect(on).toMatchObject({ autoCreate: true, startingPasswordSet: true });
    expect(JSON.stringify(on)).not.toContain(START);
    const audit = await ctx.admin.query(`SELECT to_jsonb(a) AS row FROM audit_log a WHERE tenant_id = $1 AND action = 'account_setting.updated' ORDER BY seq DESC LIMIT 1`, [T.tenantId]);
    expect(audit.rows[0]).toBeTruthy();
    expect(JSON.stringify(audit.rows[0].row)).not.toContain(START);

    // only those who manage users may see or change it
    const bad = await ctx.http("GET", "/v1/employee-accounts/settings", { token: (await ctx.signIn(T, S.employeeRole.user)).accessToken });
    expect(bad.status).toBe(403);
  });
});

describe("a new hire", () => {
  it("gets an account at once, signs in with the starting password, may only choose a new one, then uses the system", async () => {
    const e = await hire();
    const acct = await accountOf(e["id"]);
    expect(acct).toMatchObject({ email: e["emailWork"], status: "active", must_change_password: true, roles: ["employee"] });

    const first = await login(e["emailWork"], START);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ scope: "password_change" });
    expect(first.body.refreshToken).toBeUndefined();
    // nothing else works until the password is changed
    const blocked = await ctx.http("GET", "/v1/me", { token: first.body.accessToken });
    expect(blocked).toMatchObject({ status: 403, body: { code: "password_change_required" } });
    expect((await ctx.http("POST", "/v1/auth/mfa/enroll", { token: first.body.accessToken })).status).toBe(403);

    expect((await ctx.http("POST", "/v1/auth/starting-password", { token: first.body.accessToken, body: { password: "short" } })).body.code).toBe("weak_password");
    expect((await ctx.http("POST", "/v1/auth/starting-password", { token: first.body.accessToken, body: { password: START } })).body.code).toBe("same_as_starting");
    const changed = await ctx.http("POST", "/v1/auth/starting-password", { token: first.body.accessToken, body: { password: "my-own-password-123" } });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ scope: "full" });
    expect(changed.body.refreshToken).toBeTruthy();
    expect((await ctx.http("GET", "/v1/me", { token: changed.body.accessToken })).status).toBe(200);

    // the starting password no longer works for them; their own does, straight in
    expect((await login(e["emailWork"], START)).status).toBe(401);
    expect((await login(e["emailWork"], "my-own-password-123")).body).toMatchObject({ scope: "full" });
  });

  it("a starting password nobody used stops working after 14 days, and HR can give it again", async () => {
    const e = await hire();
    ctx.clock.advance(15 * 24 * 3600_000);
    expect((await login(e["emailWork"], START)).body).toMatchObject({ code: "starting_password_expired" });
    const acct = await accountOf(e["id"]);
    const r = await ctx.http("POST", `/v1/users/${acct.id}/starting-password`, { token: (await ctx.signIn(T, S.hr.user)).accessToken });
    expect(r.status).toBe(200);
    expect((await login(e["emailWork"], START)).body).toMatchObject({ scope: "password_change" });
  });

  it("is skipped when HR says so for that person (import column create_login = no)", async () => {
    const tag = `NL${Date.now().toString(36)}`;
    const csv = `employee_no,first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,create_login\n${tag}-1,Ana,Lim,1990-01-02,F,ana.${tag}@example.test,2025-02-03,regular,no\n${tag}-2,Ben,Lim,1990-01-02,M,ben.${tag}@example.test,2025-02-03,regular,\n`;
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false });
    expect(r).toMatchObject({ imported: 2, rejected: 0 });
    const ids = (await ctx.admin.query(`SELECT employee_no, user_id FROM employee WHERE tenant_id = $1 AND employee_no LIKE $2 ORDER BY employee_no`, [T.tenantId, `${tag}-%`])).rows;
    expect(ids.map((x) => x.user_id !== null)).toEqual([false, true]);
  });
});

describe("people already on file", () => {
  it("get accounts in bulk after a dry run; someone whose e-mail is an account of another person is said, not merged", async () => {
    await A().setSettings(T.tenantId, S.hr.user.userId, { autoCreate: false });
    const a = await hire();
    const b = await hire();
    // an unlinked account with b's e-mail already exists (for example invited earlier): it is linked, not duplicated
    const invited = await ctx.services.users.inviteDirect(T.tenantId, { email: b["emailWork"], displayName: "B", roleKeys: ["employee"] });
    // c's work e-mail is the sign-in of an account that already belongs to another employee's record: skipped and said, never merged
    const other = await ctx.addUser(T, "employee");
    await hire({ userId: other.userId });
    const c = await hire();
    await ctx.admin.query(`UPDATE employee SET email_work = $2 WHERE id = $1`, [c["id"], other.email]);

    const dry = await A().createMissing(T.tenantId, S.hr.user.userId, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(await accountOf(a["id"])).toBeUndefined(); // a dry run changes nothing
    const run = await A().createMissing(T.tenantId, S.hr.user.userId, { dryRun: false });
    expect(run).toMatchObject({ created: dry.created, linked: dry.linked });
    expect(run.linked).toBeGreaterThanOrEqual(1);
    expect(await accountOf(a["id"])).toMatchObject({ must_change_password: true, roles: ["employee"] });
    expect((await accountOf(b["id"])).id).toBe(invited.userId);
    expect(run.skipped.find((x) => x.reason === "email_in_use")).toBeTruthy();
    expect(await accountOf(c["id"])).toBeUndefined();
    expect((await A().settings(T.tenantId)).withoutAccount).toBe(run.skipped.length);
  });

  it("staff accounts never get the starting password", async () => {
    const r = await ctx.http("POST", `/v1/users/${S.payroll.user.userId}/starting-password`, { token: (await ctx.signIn(T, T.owner)).accessToken });
    expect(r.body.code).toBe("staff_account");
  });
});

describe("managers get the Manager role (D240)", () => {
  const rolesOf = async (employeeId: string) => ((await accountOf(employeeId))?.roles as string[] | undefined)?.slice().sort();

  it("when someone is hired to report to them, at sign-in, and in the daily job; never on a staff account, never taken away", async () => {
    await A().setSettings(T.tenantId, S.hr.user.userId, { startingPassword: START, autoCreate: true });
    const boss = await hire();
    expect(await rolesOf(boss["id"])).toEqual(["employee"]);
    await hire({ managerEmployeeId: boss["id"] });
    expect(await rolesOf(boss["id"])).toEqual(["employee", "manager"]); // at once, with the hire

    // taken away by hand (or missed): the next sign-in gives it back before the session starts
    await ctx.admin.query(`UPDATE user_role SET deleted_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM role WHERE tenant_id = $2 AND key = 'manager')`, [(await accountOf(boss["id"])).id, T.tenantId]);
    expect(await rolesOf(boss["id"])).toEqual(["employee"]);
    const signIn = await login(boss["emailWork"], START);
    expect(signIn.status).toBe(200);
    expect(await rolesOf(boss["id"])).toEqual(["employee", "manager"]);

    // a staff account is left as it is, however many reports
    const payrollRecord = await hire({ userId: S.payroll.user.userId });
    await hire({ managerEmployeeId: payrollRecord["id"] });
    expect(await rolesOf(payrollRecord["id"])).toEqual(["payroll_officer"]);

    // a reporting line dated ahead: nothing changes now (the day has not come); the daily job gives the role on that day
    const lead = await hire();
    const member = await hire();
    const ahead = new Date(ctx.clock.now().getTime() + 10 * 86_400_000).toISOString().slice(0, 10);
    await ctx.services.employees.recordEvent(T.tenantId, S.hr.principal, member["id"], { eventType: "transfer", effectiveFrom: ahead, reason: "Joins the lead's team", managerEmployeeId: lead["id"] });
    expect(await rolesOf(lead["id"])).toEqual(["employee"]);
    const added = await ctx.services.db.withTenant(T.tenantId, async (tx) => {
      const { syncManagerRolesIn } = await import("@northgate/platform-identity");
      return syncManagerRolesIn(tx, T.tenantId, null, ahead, new Date());
    });
    expect(added).toBeGreaterThanOrEqual(1);
    expect(await rolesOf(lead["id"])).toEqual(["employee", "manager"]);
  });
});

describe("the New employee form (D241)", () => {
  it("makes the account unless createLogin is false, and refuses anything but true or false", async () => {
    await A().setSettings(T.tenantId, S.hr.user.userId, { startingPassword: START, autoCreate: true });
    const token = (await ctx.signIn(T, S.hr.user)).accessToken;
    const withLogin = await ctx.http("POST", "/v1/employees", { token, body: employeeInput() });
    expect(withLogin.status).toBe(201);
    expect(await accountOf(withLogin.body.id)).toMatchObject({ roles: ["employee"], must_change_password: true });
    const without = await ctx.http("POST", "/v1/employees", { token, body: { ...employeeInput(), createLogin: false } });
    expect(without.status).toBe(201);
    expect(await accountOf(without.body.id)).toBeUndefined();
    expect((await ctx.http("POST", "/v1/employees", { token, body: { ...employeeInput(), createLogin: "no" } })).status).toBe(400);
  });
});
