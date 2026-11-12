import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// 13b-4: every call the administration and reporting screens make is tried by someone who should not be able to make it, and must be refused
// by the server with nothing changed. (The user controls and the audit, access, settings and rest-day endpoints have their own tests.)
let ctx: TestContext;
let T: TestTenant;
let ruleSetId: string;
let versionId: string;
let savedId: string;
const tok: Record<string, string> = {};
const as = (who: string, method: string, path: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const refused = (r: { status: number }, what = "") => expect([403, 404], `${what} status ${r.status}`).toContain(r.status);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("authz-admin", { seatLimit: 30 });
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  for (const role of ["auditor", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) tok[role] = (await ctx.signIn(T, await ctx.addUser(T, role))).accessToken;
  ruleSetId = (await as("owner", "POST", "/v1/rules/sets", { key: "policy.authz_test", ruleType: "other", name: "Authz test" })).body.id;
  versionId = (await as("owner", "POST", `/v1/rules/sets/${ruleSetId}/versions`, { effectiveFrom: "2030-01-01", body: { variables: [{ name: "gross", type: "number" }], expression: "gross", examples: [] } })).body.id;
  savedId = (await as("owner", "POST", "/v1/reports/saved", { name: "Owner's report", reportKey: "headcount" })).body.id;
});
afterAll(() => ctx.close());

describe("who may not change rules, or do the platform's work", () => {
  it("only the right roles publish or retire a rule version, and nobody in a company verifies or installs", async () => {
    for (const who of ["auditor", "hr_admin", "payroll_officer", "manager", "employee"]) {
      refused(await as(who, "POST", `/v1/rules/versions/${versionId}/publish`), `${who} publish`);
      refused(await as(who, "POST", `/v1/rules/versions/${versionId}/retire`), `${who} retire`);
    }
    for (const who of ["owner", "auditor", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) {
      refused(await as(who, "POST", `/v1/rules/versions/${versionId}/verify`, { note: "x" }), `${who} verify`);
      refused(await as(who, "POST", `/v1/platform/tenants/${T.tenantId}/country-pack`, { manifest: {} }), `${who} install`);
      refused(await as(who, "POST", `/v1/platform/tenants/${T.tenantId}/country-pack/publish`, { packKey: "ph", packVersion: "v1" }), `${who} publish pack`);
      refused(await as(who, "PATCH", `/v1/platform/tenants/${T.tenantId}/production-mode`, { enabled: true }), `${who} production`);
      refused(await as(who, "GET", "/v1/platform/tenants"), `${who} list companies`);
    }
    expect((await ctx.admin.query(`SELECT status FROM rule_version WHERE id = $1`, [versionId])).rows[0].status).toBe("draft");
    expect((await ctx.admin.query(`SELECT production_mode FROM tenant WHERE id = $1`, [T.tenantId])).rows[0].production_mode).toBe(false);
  });
  it("the writer of a version cannot publish it (two people), but a different publisher can", async () => {
    const r = await as("owner", "POST", `/v1/rules/versions/${versionId}/publish`);
    expect([403, 409], `status ${r.status}`).toContain(r.status);
    expect((await as("payroll_approver", "POST", `/v1/rules/versions/${versionId}/publish`)).status).toBe(200);
  });
});

describe("who may not manage announcements, templates or branding, or other people's reports", () => {
  it("is refused to everyone without the right", async () => {
    for (const who of ["auditor", "payroll_officer", "payroll_approver", "manager", "employee"]) {
      refused(await as(who, "POST", "/v1/announcements", { title: "x", body: "y" }), `${who} announce`);
      refused(await as(who, "GET", "/v1/announcements/manage"), `${who} manage list`);
    }
    for (const who of ["auditor", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) {
      refused(await as(who, "PUT", "/v1/notifications/branding", { displayName: "Hijacked" }), `${who} branding`);
      refused(await as(who, "PUT", "/v1/notifications/templates", { key: "workflow.task_assigned", subject: "x", body: "y" }), `${who} template`);
      refused(await as(who, "DELETE", "/v1/notifications/templates?key=workflow.task_assigned"), `${who} reset template`);
    }
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM announcement WHERE tenant_id = $1`, [T.tenantId])).rows[0].n).toBe(0);
  });
  it("a person cannot run, delete or schedule someone else's saved report, and an employee cannot save or schedule at all", async () => {
    for (const who of ["employee", "manager", "payroll_officer"]) {
      refused(await as(who, "POST", `/v1/reports/saved/${savedId}/run`), `${who} run`);
      refused(await as(who, "DELETE", `/v1/reports/saved/${savedId}`), `${who} delete`);
      refused(await as(who, "POST", "/v1/reports/schedules", { savedReportId: savedId, frequency: "daily" }), `${who} schedule`);
    }
    refused(await as("employee", "POST", "/v1/reports/saved", { name: "x", reportKey: "headcount" }), "employee save");
    refused(await as("employee", "POST", "/v1/reports/headcount/run", {}), "employee run");
    refused(await as("employee", "GET", "/v1/dashboard"), "employee dashboard");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM saved_report WHERE tenant_id = $1 AND deleted_at IS NULL`, [T.tenantId])).rows[0].n).toBe(1);
  });
});
