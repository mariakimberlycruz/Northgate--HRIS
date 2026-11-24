import "./dom-install";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant, type TestUser } from "../../../tests/integration/harness";
import { payrollWorld, type PayrollWorld } from "../../../tests/integration/payroll-helpers";
import { platformSetup, type PlatformSetup } from "../../../tests/integration/rules-helpers";
import { expectAccessible, openApp, openLogin, type Page } from "./driver";

// 13b-4 end to end: users and roles (invite, activate, change roles, disable, end sessions, reset two-step verification and password), the
// audit and access logs with the chain check, reports and the dashboard, announcements, company settings and templates, the company's
// rules, and the platform's Country Pack screen with its two-person steps. Real app, real API, real Postgres. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let hr: TestUser;
let employee: TestUser;
let auditor: TestUser;
const pages: Page[] = [];
const open = async (tenant: Pick<TestTenant, "slug">, who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, tenant, who, route);
  pages.push(p);
  return p;
};
const tokenOf = async (who: { email: string; password: string }) => (await ctx.signIn(T, who)).accessToken;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-admin", { seatLimit: 40 });
  hr = await ctx.addUser(T, "hr_admin");
  employee = await ctx.addUser(T, "employee");
  auditor = await ctx.addUser(T, "auditor");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("users and roles", () => {
  let p: Page;
  let link = "";
  it("shows the people, the seats in use, and offers invitation", async () => {
    p = await open(T, T.owner, "#/admin/users");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Users and roles", "the page");
    await p.waitFor(() => p.text().includes("hr_admin user") && /of 40 seats in use/.test(p.text()), "the users and seats");
    await expectAccessible(p, "Users and roles");
    // the owner cannot act on their own account from here
    const ownerRow = [...p.host.querySelectorAll("tbody tr")].find((r) => r.textContent!.includes("Owner"))!;
    expect(ownerRow.querySelectorAll("button").length).toBe(0);
    expect(ownerRow.textContent).toContain("This is you");
  });

  it("invites a person, who then activates the account from the link", async () => {
    await p.click(p.button("Invite a user"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Work email"), "new.hire@e2e-admin.test");
    await p.type(p.field("Name"), "New Hire");
    await p.check(p.field("Employee"));
    await p.click(p.button("Send invitation"));
    // the link is e-mailed to the person and never shown: the screen says the e-mail went and shows no link
    await p.waitFor(() => p.text().includes("Invitation e-mailed to new.hire@e2e-admin.test"), "the confirmation");
    expect(p.host.querySelector("code.wrap")).toBeNull();
    expect(p.text()).not.toMatch(/#\/activate|token=/);
    await p.waitFor(() => p.text().includes("New Hire"), "the invited person in the list");
    expect(p.text()).toMatch(/Invited/);
    link = ctx.email.linkFor("new.hire@e2e-admin.test")!;
    expect(link).toMatch(/#\/activate\?company=.+&token=.+/);

    const a = await openLogin(ctx);
    pages.push(a);
    await a.go(link.slice(link.indexOf("#")));
    await a.waitFor(() => a.host.querySelector("h1")?.textContent === "Activate your account", "the activation page");
    await expectAccessible(a, "Activate your account");
    await a.type(a.field("New password"), "short");
    await a.type(a.field("Repeat the password"), "short");
    await a.submit(a.host.querySelector("form")!);
    await a.waitFor(() => a.host.querySelector("[role='alert']"), "the weak password refusal");
    await a.type(a.field("New password"), "A-Long-Passphrase-2026");
    await a.type(a.field("Repeat the password"), "different");
    await a.submit(a.host.querySelector("form")!);
    expect(a.text()).toContain("do not match");
    await a.type(a.field("Repeat the password"), "A-Long-Passphrase-2026");
    await a.submit(a.host.querySelector("form")!);
    await a.waitFor(() => a.text().includes("Your account is ready"), "the success message");
    expect((await ctx.admin.query(`SELECT status FROM app_user WHERE tenant_id = $1 AND email = 'new.hire@e2e-admin.test'`, [T.tenantId])).rows[0].status).toBe("active");
  });

  it("changes roles, and every action asks first and works", async () => {
    p = await open(T, T.owner, "#/admin/users");
    await p.waitFor(() => p.text().includes("New Hire"), "the list");
    await p.click(p.button("Change roles of New Hire"));
    expect(await p.axe()).toEqual([]);
    await p.check(p.field("Manager"));
    await p.click(p.button("Save roles"));
    await p.waitFor(() => /Employee, Manager|Manager, Employee/.test(p.text()), "the new roles");

    await p.click(p.button("End sessions of New Hire"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("signed out");
    await p.click(p.button("End sessions"));
    await p.waitFor(() => p.text().includes("Sessions ended"), "the confirmation");

    // the person activated above, so they are active: reset their password; the link goes to them by e-mail, not to the screen
    const mailsBefore = ctx.email.to("new.hire@e2e-admin.test").length;
    await p.click(p.button("Reset password of New Hire"));
    await p.click(p.button("Reset password"));
    await p.waitFor(() => p.text().includes("Reset link e-mailed to New Hire"), "the confirmation");
    expect(p.host.querySelector("code.wrap")).toBeNull();
    expect(ctx.email.to("new.hire@e2e-admin.test")).toHaveLength(mailsBefore + 1);
    expect((await ctx.admin.query(`SELECT status FROM app_user WHERE tenant_id = $1 AND email = 'new.hire@e2e-admin.test'`, [T.tenantId])).rows[0].status).toBe("invited");

    await p.click(p.button("Disable hr_admin user"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Cancel"));
    await p.click(p.button("Disable hr_admin user"));
    await p.click(p.button("Disable account"));
    await p.waitFor(() => /Disabled/.test(p.text()), "the disabled status");
    expect((await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [hr.userId])).rows[0].status).toBe("disabled");
    await expectAccessible(p, "Users and roles");
  });

  it("when the mail does not go, the person is still invited and 'Resend invitation' sends it again", async () => {
    ctx.email.failNext = 1;
    const p3 = await open(T, T.owner, "#/admin/users");
    await p3.waitFor(() => p3.host.querySelector("button[aria-label='Invite a user']"), "the page");
    await p3.click(p3.button("Invite a user"));
    await p3.type(p3.field("Work email"), "late.hire@e2e-admin.test");
    await p3.type(p3.field("Name"), "Late Hire");
    await p3.check(p3.field("Employee"));
    await p3.click(p3.button("Send invitation"));
    await p3.waitFor(() => p3.host.querySelector("[role='alert']")?.textContent?.includes("could not be sent"), "the warning");
    expect(ctx.email.to("late.hire@e2e-admin.test")).toEqual([]);
    await p3.waitFor(() => p3.text().includes("Late Hire"), "the person in the list");
    await expectAccessible(p3, "Users and roles");
    await p3.click(p3.button("Resend invitation to Late Hire"));
    await p3.click(p3.button("Send invitation"));
    await p3.waitFor(() => p3.text().includes("Invitation e-mailed to Late Hire"), "the resent invitation");
    expect(ctx.email.to("late.hire@e2e-admin.test")).toHaveLength(1);
  });

  it("an owner can bring a disabled person back; an HR administrator is not offered it", async () => {
    const p4 = await open(T, T.owner, "#/admin/users");
    await p4.waitFor(() => p4.text().includes("Disabled"), "a disabled person in the list");
    await p4.click(p4.button("Enable hr_admin user"));
    expect(await p4.axe()).toEqual([]);
    await p4.click(p4.button("Enable account"));
    await p4.waitFor(() => p4.text().includes("Account enabled"), "the confirmation");
    expect((await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [hr.userId])).rows[0].status).toBe("active");
    await ctx.http("POST", `/v1/users/${hr.userId}/disable`, { token: await tokenOf(T.owner) });
    const hrNow = await ctx.addUser(T, "hr_admin");
    const ph = await open(T, hrNow, "#/admin/users");
    await ph.waitFor(() => ph.text().includes("Disabled"), "a disabled person in the list");
    expect([...ph.host.querySelectorAll("button")].some((b) => /Enable /.test(b.getAttribute("aria-label") ?? ""))).toBe(false);
  });

  it("at the seat limit the owner is refused, the dialog says why in plain words, and the person stays disabled (D168)", async () => {
    await ctx.admin.query(`UPDATE tenant SET seat_limit = 0 WHERE id = $1`, [T.tenantId]);
    try {
      const p5 = await open(T, T.owner, "#/admin/users");
      await p5.waitFor(() => p5.text().includes("Disabled"), "a disabled person in the list");
      await p5.click(p5.button("Enable hr_admin user"));
      await p5.click(p5.button("Enable account"));
      await p5.waitFor(() => /seat limit/i.test(p5.host.querySelector("[role='alert']")?.textContent ?? ""), "the seat limit message");
      expect(p5.host.querySelector("[role='alert']")?.textContent).toMatch(/add seats|end someone/i);
      expect((await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [hr.userId])).rows[0].status).toBe("disabled");
      expect(await p5.axe()).toEqual([]);
    } finally {
      await ctx.admin.query(`UPDATE tenant SET seat_limit = 40 WHERE id = $1`, [T.tenantId]);
    }
  });

  it("an HR administrator may manage ordinary users but is not offered the privileged ones, and an employee has no such menu", async () => {
    const hr2 = await ctx.addUser(T, "hr_admin");
    const p2 = await open(T, hr2, "#/admin/users");
    await p2.waitFor(() => p2.host.querySelector("h1")?.textContent === "Users and roles", "the page");
    await p2.waitFor(() => p2.text().includes("employee user"), "the list");
    const ownerRow = [...p2.host.querySelectorAll("tbody tr")].find((r) => r.textContent!.includes("Tenant Owner") || r.textContent!.includes("Owner"));
    if (ownerRow) expect(ownerRow.querySelectorAll("button").length, "no actions on the owner").toBe(0);
    const empRow = [...p2.host.querySelectorAll("tbody tr")].find((r) => r.textContent!.includes("employee user"))!;
    expect(empRow.querySelectorAll("button").length).toBeGreaterThan(0);
    const pe = await open(T, employee, "#/admin/users");
    expect(pe.text()).toContain("You do not have access to this screen.");
    expect(() => pe.link("Administration")).toThrow();
  });
});

describe("audit log, access log and the chain check", () => {
  it("an owner and an auditor read them; HR does not see them", async () => {
    const reveal = await ctx.http("POST", "/v1/employees", { token: await tokenOf(T.owner), body: { firstName: "Log", lastName: "Subject", birthDate: "1990-01-01", sex: "F", emailWork: "log.subject@e2e.test", dateHired: "2024-01-01", employmentType: "regular", sssNo: "33-1234567-8" } });
    await ctx.http("POST", `/v1/employees/${reveal.body.id}/reveal`, { token: await tokenOf(T.owner), body: { fields: ["sss_no"], reason: "Checking the number for the log test" } });

    const p = await open(T, auditor, "#/admin/audit");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Audit log", "the page");
    await p.waitFor(() => p.host.querySelectorAll("tbody tr").length > 3, "the entries");
    await expectAccessible(p, "Audit log");
    expect(p.text()).toMatch(/employee\.create|user\.invited/);
    await p.type(p.field("Action starts with"), "user.");
    await p.click(p.button("Search"));
    await p.waitFor(() => [...p.host.querySelectorAll("tbody tr th")].every((c) => /^user\./.test(c.textContent ?? "")) && p.host.querySelectorAll("tbody tr").length > 0, "only user actions");
    await p.click(p.button("Check the chain"));
    await p.waitFor(() => p.text().includes("Every month is intact"), "the chain result");
    await expectAccessible(p, "Audit log");

    await p.go("#/admin/access");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Access log", "the access log");
    await p.waitFor(() => p.text().includes("Checking the number for the log test"), "the reason");
    expect(p.text()).toContain("sss_no");
    expect(p.text()).not.toMatch(/3312345678/);
    await expectAccessible(p, "Access log");

    const hr3 = await ctx.addUser(T, "hr_admin");
    const ph = await open(T, hr3, "#/admin/audit");
    expect(ph.text()).toContain("You do not have access to this screen.");
  });
});

describe("reports, dashboard, announcements and settings", () => {
  it("runs a report, exports it, saves it and schedules it", async () => {
    const p = await open(T, T.owner, "#/reports");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Reports", "the page");
    await p.waitFor(() => p.text().includes("Headcount"), "the catalogue");
    await expectAccessible(p, "Reports");
    await p.click(p.button("Run Headcount"));
    await p.waitFor(() => p.host.querySelector('[role="dialog"] table') !== null, "the result");
    // the result opens in a window over the report tiles; Close puts the page back
    const resultBox = p.host.querySelector('[role="dialog"]');
    expect(resultBox?.textContent).toMatch(/Result: Headcount/);
    expect(resultBox?.querySelector("table")).toBeTruthy();
    // the CSV | PDF download sits in the result window and exports what it shows
    let blob: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => { blob = b; return "blob:test"; }) as typeof URL.createObjectURL;
    await p.click(p.button("Export Headcount as CSV"));
    await p.waitFor(() => blob !== null, "the downloaded file");
    expect(await blob!.text()).toContain("Headcount");
    await p.click(p.button("Close"));
    await p.waitFor(() => !p.host.querySelector('[role="dialog"]'), "the result window to close");
    // saved reports, schedules and downloads open from icons beside the title
    await p.click(p.button("Recent downloads"));
    await p.waitFor(() => p.host.querySelector('[role="dialog"]')?.textContent?.includes("CSV") === true, "the stored download");
    await p.click(p.button("Close"));
    await p.click(p.button("Save Headcount…"));
    await p.type(p.field("Name"), "Headcount by department (test)");
    await p.click(p.button("Save report"));
    await p.waitFor(() => p.text().includes("Headcount by department (test)"), "the saved report");
    await p.click(p.button("Schedule Headcount by department (test)"));
    await p.choose(p.field("How often"), "weekly");
    await p.click(p.button("Schedule it"));
    await p.waitFor(() => /Weekly/.test(p.text()), "the schedule");
    await expectAccessible(p, "Reports");
    await p.click(p.button("Close"));
    await p.click(p.button("Saved reports"));
    await p.click(p.button("Delete saved report: Headcount by department (test)"));
    await p.click(p.button("Delete saved report"));
    await p.waitFor(() => !p.text().includes("Headcount by department (test)"), "the report to go");
  });

  it("shows the dashboard with the meaning of each figure", async () => {
    const p = await open(T, T.owner, "#/reports/dashboard");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Dashboard", "the page");
    await p.waitFor(() => p.text().includes("Headcount") && p.text().includes("People employed today"), "the metrics");
    await expectAccessible(p, "Dashboard");
  });

  it("publishes and deletes an announcement", async () => {
    const p = await open(T, T.owner, "#/admin/announcements");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Announcements", "the page");
    await expectAccessible(p, "Announcements");
    await p.click(p.button("New announcement"));
    await p.type(p.field("Title"), "Holiday schedule (test)");
    await p.type(p.field("Message"), "Offices close on 24 December.");
    await p.click(p.button("Publish announcement"));
    await p.waitFor(() => p.text().includes("Holiday schedule (test)"), "the announcement");
    await p.click(p.button("Delete announcement: Holiday schedule (test)"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Delete announcement"));
    await p.waitFor(() => !p.text().includes("Holiday schedule (test)"), "the announcement to go");
  });

  it("changes company settings, the look of messages, a template, and my own notification settings", async () => {
    const p = await open(T, T.owner, "#/admin/settings");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Company settings", "the page");
    await p.waitFor(() => p.host.querySelectorAll("table").length > 0, "the templates");
    await expectAccessible(p, "Company settings");
    await p.type(p.field("Company name"), "Acme Renamed (test)");
    await p.type(p.field("Minimum password length"), "14");
    await p.click(p.button("Save company settings"));
    await p.waitFor(() => p.text().includes("Company settings saved"), "the message");
    const t = (await ctx.admin.query(`SELECT name, password_min_length FROM tenant WHERE id = $1`, [T.tenantId])).rows[0];
    expect(t).toMatchObject({ name: "Acme Renamed (test)", password_min_length: 14 });
    await p.type(p.field("Footer text"), "Sent by Acme (test)");
    await p.click(p.button("Save the look of messages"));
    await p.waitFor(() => p.text().includes("Branding saved"), "the branding message");
    await p.click(p.button("Edit template: workflow.task_assigned"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Subject"), "Please decide: {{requesterName}}");
    await p.click(p.button("Save template"));
    await p.waitFor(() => /Customised/.test(p.text()), "the customised template");
    await p.click(p.button("Reset template: workflow.task_assigned"));
    await p.click(p.button("Reset to the standard text"));
    await p.waitFor(() => !/Customised/.test(p.text()), "the reset");
    await p.type(p.field("Quiet hours start"), "21:00");
    await p.type(p.field("Quiet hours end"), "06:00");
    await p.click(p.button("Save my notification settings"));
    await p.waitFor(() => p.text().includes("Notification settings saved"), "the message");
    await expectAccessible(p, "Company settings");
  });
});

describe("rules and the Country Pack", () => {
  let W: PayrollWorld;
  let P: PlatformSetup;
  it("a company's staff can see every rule and its verification status; publishing needs a different person from the writer", async () => {
    W = await payrollWorld(ctx, "e2e-admin-pay");
    const owner = (await ctx.signIn(W.T, W.T.owner)).accessToken;
    const set = (await ctx.http("POST", "/v1/rules/sets", { token: owner, body: { key: "policy.admin_test", ruleType: "other", name: "Admin screen test rule" } })).body;
    const v = (await ctx.http("POST", `/v1/rules/sets/${set.id}/versions`, { token: owner, body: { effectiveFrom: "2030-01-01", body: { variables: [{ name: "gross", type: "number" }], expression: "gross", examples: [] } } })).body;
    const officerPage = await open(W.T, W.S.payroll.user, "#/admin/rules");
    await officerPage.waitFor(() => officerPage.host.querySelector("h1")?.textContent === "Rules and Country Pack", "the page");
    await officerPage.waitFor(() => officerPage.text().includes("Admin screen test rule"), "the rule list");
    await expectAccessible(officerPage, "Rules and Country Pack");
    await officerPage.click(officerPage.link("Admin screen test rule"));
    await officerPage.waitFor(() => officerPage.text().includes("Draft"), "the versions");
    expect(officerPage.text()).toMatch(/different person/i);
    await expectAccessible(officerPage, "Admin screen test rule");

    const approverPage = await open(W.T, W.S.approver.user, `#/admin/rules/${set.id}`);
    await approverPage.waitFor(() => approverPage.text().includes("Draft"), "the versions");
    await approverPage.click(approverPage.button("Publish version 1…"));
    expect(await approverPage.axe()).toEqual([]);
    await approverPage.click(approverPage.button("Publish version"));
    await approverPage.waitFor(() => approverPage.text().includes("Published"), "the published version");
    expect(approverPage.text()).toMatch(/Unverified/);
    expect((await ctx.admin.query(`SELECT status FROM rule_version WHERE id = $1`, [v.id])).rows[0].status).toBe("published");
  });

  it("platform staff install a pack, a second administrator publishes it, the specialist verifies a rule, and production mode stays refused until then", async () => {
    P = await platformSetup(ctx);
    const manifest = readFileSync(new URL("../../../platform/country-packs/ph/v1/manifest.json", import.meta.url), "utf8");
    const plat = { slug: P.slug };
    const p1 = await open(plat, { email: P.admin1.email, password: PASSWORD }, "#/admin/country-pack");
    await p1.waitFor(() => p1.host.querySelector("h1")?.textContent === "Country Pack (platform)", "the page");
    await p1.waitFor(() => p1.host.querySelectorAll("select option").length > 1, "the company list");
    await expectAccessible(p1, "Country Pack (platform)");
    await p1.choose(p1.field("Company"), W.T.tenantId);
    await p1.type(p1.field("Pack manifest (JSON)"), manifest);
    await p1.click(p1.button("Install pack"));
    await p1.waitFor(() => /Installed/.test(p1.text()), "the install result", 20000);
    // the same administrator cannot also publish it
    await p1.click(p1.button("Publish pack"));
    await p1.waitFor(() => p1.host.querySelector("[role='alert']"), "the refusal");
    expect(p1.host.querySelector("[role='alert']")!.textContent).toMatch(/someone other/i);

    const p2 = await open(plat, { email: P.admin2.email, password: PASSWORD }, "#/admin/country-pack");
    await p2.waitFor(() => p2.host.querySelectorAll("select option").length > 1, "the company list");
    await p2.choose(p2.field("Company"), W.T.tenantId);
    await p2.type(p2.field("Pack manifest (JSON)"), manifest);
    await p2.click(p2.button("Publish pack"));
    await p2.waitFor(() => /Published/.test(p2.text()), "the publish result", 20000);

    // production mode is refused while a statutory rule is unverified, and says which
    await p2.click(p2.button("Turn production mode on"));
    await p2.waitFor(() => p2.host.querySelector("[role='alert']"), "the refusal");
    expect(p2.host.querySelector("[role='alert']")!.textContent).toMatch(/not verified|unverified/i);

    // the payroll specialist verifies one rule version, naming it
    const versionId = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE s.tenant_id = $1 AND s.origin = 'platform_pack' ORDER BY s.key LIMIT 1`, [W.T.tenantId])).rows[0].id;
    const ps = await open(plat, { email: P.specialist.email, password: PASSWORD }, "#/admin/country-pack");
    // the specialist's role may list companies (id and name only), so the company is picked, not pasted
    await ps.waitFor(() => ps.host.querySelectorAll("select option").length > 1, "the company list");
    expect(ps.text()).not.toContain("Your role cannot list companies");
    await ps.choose(ps.field("Company"), W.T.tenantId);
    // M7: once the company is named, its rule versions are a pick-list (no pasted version id)
    await ps.waitFor(() => ps.host.querySelectorAll("select option").length > 1, "the rule version list");
    expect(ps.text()).not.toContain("Rule version id");
    await ps.choose(ps.field("Rule version"), versionId);
    await ps.type(ps.field("Note"), "Checked against the cited issuance (test)");
    await ps.click(ps.button("Verify rule version"));
    await ps.waitFor(() => /Verified/.test(ps.text()), "the verification result");
    expect((await ctx.admin.query(`SELECT verification FROM rule_version WHERE id = $1`, [versionId])).rows[0].verification).toBe("verified");
    await expectAccessible(ps, "Country Pack (platform)");
  });
});
