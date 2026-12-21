import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";
import { employeeInput, principalOf, principalOfOwner } from "./hr-helpers";
import { drain, newNotifier } from "./notification-helpers";
import { leaveDefinition, newWorkflow, ownerId, publishDefinition, submit } from "./workflow-helpers";

// AC-01: user of tenant A requests tenant B IDs -> 404/403 for 100% of endpoints, generated from the OpenAPI spec.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
let bUser: TestUser;
let aToken: string;
const targets: Record<string, string> = {};

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("a");
  B = await ctx.newTenant("b");
  bUser = await ctx.addUser(B, "employee");
  aToken = (await ctx.signIn(A, A.owner)).accessToken;
  const bOwner = (await ctx.signIn(B, B.owner)).accessToken;
  const bRoles = await ctx.http("GET", "/v1/roles", { token: bOwner });
  const bSessions = await ctx.http("GET", "/v1/sessions", { token: bOwner });
  targets["/v1/users/{id}"] = bUser.userId;
  targets["/v1/users/{id}/roles"] = bUser.userId;
  for (const op of ["disable", "revoke-sessions", "reset-mfa", "reset-password", "enable", "resend-invitation", "starting-password"]) targets[`/v1/users/{id}/${op}`] = bUser.userId;
  targets["/v1/roles/{id}"] = bRoles.body.roles[0].id;
  targets["/v1/sessions/{id}"] = bSessions.body.sessions[0].id;
  targets["/v1/platform/tenants/{id}"] = B.tenantId;
  // D345: support access requests; a request or company of tenant B is nothing to tenant A's owner
  for (const p of ["approve", "deny", "revoke"]) targets[`/v1/support/requests/{id}/${p}`] = B.tenantId;
  for (const p of ["session", "end"]) targets[`/v1/platform/support/requests/{id}/${p}`] = B.tenantId;
  targets["/v1/platform/support/companies/{id}/requests"] = B.tenantId;

  // workflow objects that belong to tenant B
  const wf = newWorkflow(ctx);
  const bOwnerId = await ownerId(ctx, B);
  const draft = await wf.createDefinition(B.tenantId, bOwnerId, leaveDefinition({ key: "b_draft" }));
  await publishDefinition(ctx, wf, B, leaveDefinition({ key: "b_flow", steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }] }));
  const bHr = await ctx.addUser(B, "hr_admin");
  const inst = await submit(ctx, wf, B, { definitionKey: "b_flow", requester: bUser.userId, payload: {} });
  const bNotifier = newNotifier(ctx, B);
  await drain(bNotifier.outbox);
  const bNotice = (await bNotifier.svc.list(B.tenantId, bHr.userId, {})).notifications[0]!;
  targets["/v1/notifications/{id}/read"] = bNotice.id;

  // HR and document objects that belong to tenant B
  const bOwnerP = await principalOfOwner(ctx, B);
  const bDept = (await ctx.services.org.create(B.tenantId, bOwnerP, "department", { code: "OPS", name: "Operations" })).id as string;
  const bPos = (await ctx.services.org.create(B.tenantId, bOwnerP, "position", { code: "DEV", title: "Developer" })).id as string;
  const bEmp = (await ctx.services.employees.create(B.tenantId, bOwnerP, employeeInput({ departmentId: bDept, positionId: bPos }))).id as string;
  const bDoc = await ctx.services.documents.upload(B.tenantId, bOwnerP, bEmp, {
    docType: "contract", title: "Contract", contentType: "application/pdf", filename: "c.pdf", content: Buffer.from("%PDF-1.4 b-tenant"),
  });
  for (const p of ["", "/employment", "/events", "/compensation", "/reveal", "/documents"]) targets[`/v1/employees/{id}${p}`] = bEmp;
  // privacy objects that belong to tenant B (a request, a breach); a retention class is not an object of anyone's, so an unknown one stands in
  const bPrivReq = await ctx.services.privacy.requests.create(B.tenantId, bOwnerP, { employeeId: bEmp, requestType: "access", channel: "email", details: "B company request" });
  const bBreach = await ctx.services.privacy.breaches.create(B.tenantId, bOwnerP, { title: "B company breach", description: "Nothing real", breachKind: "availability" });
  for (const p of ["", "/assign", "/verify-identity", "/notes", "/corrections", "/holds", "/export", "/erase", "/decision", "/withdraw"]) targets[`/v1/privacy/requests/{id}${p}`] = bPrivReq.id;
  for (const p of ["", "/events", "/notify-npc", "/notify-subjects", "/file-report", "/close"]) targets[`/v1/privacy/breaches/{id}${p}`] = bBreach.id;
  for (const p of ["", "/confirm"]) targets[`/v1/privacy/retention/{dataClass}${p}`] = "not_a_class";
  // paths whose parameter is a name, not a record id: there is no tenant-B record to point at, so the target is a name that no company has
  targets["/v1/help/articles/{key}"] = "not_an_article";
  targets["/v1/auth/sso/{provider}/start"] = "not_a_provider";
  await ctx.services.privacy.consent.record(B.tenantId, bOwnerP, { employeeId: bEmp, purpose: "emergency_contact", legalBasis: "consent", status: "given", source: "signed_form" });
  const bAction = (await ctx.services.privacy.consent.record(B.tenantId, bOwnerP, { employeeId: bEmp, purpose: "emergency_contact", legalBasis: "consent", status: "withdrawn", source: "verbal_noted" })) as { action: { id: string } };
  targets["/v1/privacy/consent-actions/{id}/resolve"] = bAction.action.id;
  targets["/v1/privacy/purge-runs/{id}/review"] = (await ctx.services.privacy.retention.dryRun(B.tenantId, bOwnerP, { dataClasses: ["outbox"] })).runs[0]!.id;
  // rules that belong to tenant B
  const bRuleSet = await ctx.services.rules.createSet(B.tenantId, bOwnerP, { key: "policy.b_rule", ruleType: "other", name: "B rule" });
  const bRuleVersion = await ctx.services.rules.createVersion(B.tenantId, bOwnerP, bRuleSet.id, { effectiveFrom: "2025-01-01", body: { variables: [], expression: "1 + 1" } });
  targets["/v1/rules/sets/{id}"] = bRuleSet.id;
  targets["/v1/rules/sets/{id}/versions"] = bRuleSet.id;
  for (const p of ["", "/publish", "/retire", "/verify"]) targets[`/v1/rules/versions/{id}${p}`] = bRuleVersion.id;
  // an uploaded source document of tenant B (D337); the row alone is enough, access is refused before any file is read
  targets["/v1/rules/sources/{id}/file"] = (await ctx.admin.query(
    `INSERT INTO rule_source_document (id, tenant_id, cited_path, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by)
     VALUES (gen_random_uuid(), $1, 'test/b.pdf', 'none', 1, repeat('0', 64), 'application/pdf', 'b.pdf', 'skipped', gen_random_uuid()) RETURNING id`, [B.tenantId])).rows[0].id;
  for (const p of ["/country-pack", "/country-pack/publish", "/production-mode", "/rules"]) targets[`/v1/platform/tenants/{id}${p}`] = B.tenantId;
  targets["/v1/platform/tenants/{id}/rule-versions/{versionId}/verify"] = B.tenantId;
  // leave objects that belong to tenant B: a request, a holiday and the employee they belong to
  const bLeaveEmp = (await ctx.services.employees.create(B.tenantId, bOwnerP, employeeInput({ userId: bUser.userId }))).id as string;
  await ctx.services.leave.setupWorkflow(B.tenantId, bOwnerP);
  const bType = await ctx.services.leave.createType(B.tenantId, bOwnerP, { code: "VL", name: "Vacation", dayCount: "working", attachment: "optional" });
  const bPolicy = await ctx.services.leave.createPolicy(B.tenantId, bOwnerP, { leaveTypeId: bType.id, name: "p", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01" });
  await ctx.services.leave.runDaily(B.tenantId, "2030-01-02");
  const bHoliday = await ctx.services.leave.addHoliday(B.tenantId, bOwnerP, { date: "2030-12-25", name: "B holiday", dayType: "regular_holiday" });
  const bUserP = await principalOf(ctx, B, bUser.userId);
  const bLeave = await ctx.services.leave.request(B.tenantId, bUserP, {
    leaveTypeId: bType.id, startDate: "2030-03-04", endDate: "2030-03-04", attachments: [{ filename: "b.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 b leave").toString("base64") }],
  });
  targets["/v1/leave/holidays/{id}"] = bHoliday.id;
  targets["/v1/leave/files/{id}"] = bLeave.attachments[0]!.id;
  for (const p of ["", "/change-unit"]) targets[`/v1/leave/types/{id}${p}`] = bType.id;
  targets["/v1/leave/policies/{id}"] = bPolicy.id;
  for (const p of ["", "/cancel", "/change-decision"]) targets[`/v1/leave/requests/{id}${p}`] = bLeave.id;
  for (const p of ["/balance", "/ledger", "/adjustments"]) targets[`/v1/leave/employees/{id}${p}`] = bLeaveEmp;
  // attendance objects that belong to tenant B: a shift assignment, an overtime request and a correction
  await ctx.services.attendance.setupWorkflows(B.tenantId, bOwnerP);
  const bShift = await ctx.services.attendance.createShift(B.tenantId, bOwnerP, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 });
  await ctx.services.attendance.assignShift(B.tenantId, bOwnerP, bLeaveEmp, { shiftId: bShift.id, effectiveFrom: "2025-01-01" });
  const bOt = await ctx.services.attendance.requestOvertime(B.tenantId, bUserP, { workDate: "2025-03-03", minutes: 60 });
  const bCorr = await ctx.services.attendance.requestCorrection(B.tenantId, bUserP, { workDate: "2025-03-03", direction: "in", correctedAt: "2025-03-03T08:00:00+08:00", reason: "B" });
  for (const p of ["/assignments", "/roster", "/punches", "/days", "/recompute", "/punch-fix", "/time-entries"]) targets[`/v1/attendance/employees/{id}${p}`] = bLeaveEmp;
  for (const p of ["/cancel", "/change-decision"]) targets[`/v1/attendance/overtime/{id}${p}`] = bOt.id;
  targets["/v1/attendance/corrections/{id}/cancel"] = bCorr.id;
  // a schedule change request of tenant B (D225), and the schedule of its employee
  const soon = new Date(ctx.clock.now().getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
  const bSched = await ctx.services.attendance.requestScheduleChange(B.tenantId, bUserP, { kind: "days", days: [{ date: soon, shiftId: null }], reason: "B" });
  targets["/v1/attendance/schedule-changes/{id}/cancel"] = bSched.id;
  targets["/v1/attendance/employees/{id}/schedule"] = bLeaveEmp;
  targets["/v1/attendance/shifts/{id}"] = bShift.id; // D277: editing B's shift
  // D317: B's biometric device (the serial is made up and unique to this run)
  const bDevice = (await ctx.services.biometric.create(B.tenantId, bOwnerP, { serialNo: `ISO${Date.now().toString(36).toUpperCase()}`, name: "B gate" })).id;
  targets["/v1/attendance/devices/{id}"] = bDevice;
  targets["/v1/attendance/devices/{id}/token"] = bDevice;
  targets["/v1/attendance/devices/{id}/pull"] = bDevice;
  targets["/v1/attendance/devices/{id}/import"] = bDevice;
  targets["/v1/employees/{id}/swap-with-manager"] = bLeaveEmp; // D247: a person of tenant B
  targets["/v1/employees/{id}/separation/correct"] = bLeaveEmp; // D328: fixing a separation
  targets["/v1/employees/{id}/separation/cancel"] = bLeaveEmp;
  // payroll objects that belong to tenant B: a pay group, a pay component, a run, an adjustment and a loan
  const bGroup = await ctx.services.payroll.createGroup(B.tenantId, bOwnerP, { code: "BGRP", name: "B group", frequency: "monthly", hoursPerDay: "8" });
  const bComp = await ctx.services.payroll.createComponent(B.tenantId, bOwnerP, { code: "BALLOW", name: "B allowance", kind: "earning", source: "allowance" });
  const bPayrollRole = await ctx.addUser(B, "payroll_officer");
  const bOfficer = await principalOf(ctx, B, bPayrollRole.userId);
  const bRun = await ctx.services.payroll.createRun(B.tenantId, bOfficer, { payGroupId: bGroup.id, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" });
  const bAdj = await ctx.services.payroll.createAdjustment(B.tenantId, bOfficer, { employeeId: bLeaveEmp, description: "B adjustment", amount: "10", reason: "B" });
  const bLoan = await ctx.services.payroll.createLoan(B.tenantId, bOfficer, { employeeId: bLeaveEmp, description: "B loan", principal: "100", installments: 1, firstDue: "2025-03-01" });
  for (const p of ["", "/members", "/periods"]) targets[`/v1/payroll/groups/{id}${p}`] = bGroup.id;
  targets["/v1/payroll/components/{id}"] = bComp.id;
  for (const p of ["", "/compute", "/review", "/approve", "/lock", "/pay", "/post", "/void", "/exclude", "/include", "/employees", "/lines", "/verify"]) targets[`/v1/payroll/runs/{id}${p}`] = bRun.id;
  targets["/v1/payroll/adjustments/{id}/cancel"] = bAdj.id;
  for (const p of ["", "/cancel"]) targets[`/v1/payroll/loans/{id}${p}`] = bLoan.id;
  // D181, D182: a recurring pay item and a certificate request that belong to tenant B
  const bItem = await ctx.services.payroll.createComponent(B.tenantId, bOwnerP, { code: "BITEM", name: "B item", kind: "earning", source: "item" });
  const bPayItem = await ctx.services.payroll.createPayItem(B.tenantId, bOfficer, { employeeId: bLeaveEmp, componentId: bItem.id, amount: "10", startDate: "2025-03-01" });
  targets["/v1/payroll/pay-items/{id}/stop"] = bPayItem.id;
  const bCoe = await ctx.services.coe.request(B.tenantId, bUserP, { purpose: "B" });
  for (const p of ["/issue", "/reject", "/pdf"]) targets[`/v1/coe/{id}${p}`] = bCoe.id;
  targets["/v1/me/coe/{id}/cancel"] = bCoe.id;
  // D284: a certificate type of tenant B, and a document attached to one of B's requests
  const bCertType = await ctx.services.coe.createType(B.tenantId, bOwnerP, { name: "B certificate", delivery: "uploaded", requirements: [{ label: "B document" }] });
  targets["/v1/certificate-types/{id}"] = bCertType.id;
  targets["/v1/certificate-types/{id}/template"] = bCertType.id;
  const bWithFile = await ctx.services.coe.request(B.tenantId, bUserP, {
    certificateTypeId: bCertType.id, purpose: "B", attachments: [{ requirementKey: bCertType.requirements[0]!.key, filename: "b.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 b").toString("base64") }],
  });
  targets["/v1/coe/attachments/{id}"] = bWithFile.attachments[0]!.id;
  // Block 12: outputs of a run, a parallel-run import, and downloads (tenant B has no output to point at yet, so an import's id stands in: it is B's, and A must not see it)
  const bImport = await ctx.services.payrollOutputs.importParallel(B.tenantId, bOfficer, { payGroupId: bGroup.id, periodStart: "2025-03-01", periodEnd: "2025-03-15", label: "B import", csv: ["employee_no,component_code,amount", "B1,BASIC,1.00"].join(String.fromCharCode(10)) });
  for (const p of ["/outputs", "/payslips", "/register", "/bank-file", "/journal", "/variance"]) targets[`/v1/payroll/runs/{id}${p}`] = bRun.id;
  targets["/v1/payroll/outputs/{id}/download"] = bImport.id;
  targets["/v1/payroll/parallel-imports/{id}/compare"] = bImport.id;
  targets["/v1/payroll/groups/{id}/convergence"] = bGroup.id;
  targets["/v1/me/payslips/{id}/download"] = bImport.id;
  // Block 13: saved and scheduled reports, exports, announcements, API clients and webhooks that belong to tenant B
  const bSaved = await ctx.services.reporting.saveReport(B.tenantId, bOwnerP, { name: "B headcount", reportKey: "headcount", shared: true });
  const bSchedule = await ctx.services.reporting.schedule(B.tenantId, bOwnerP, { savedReportId: bSaved.id, frequency: "daily" });
  const bExport = await ctx.services.reporting.exportReport(B.tenantId, bOwnerP, "headcount", { format: "csv" });
  const bAnn = await ctx.services.portal.createAnnouncement(B.tenantId, bOwnerP, { title: "B notice", body: "B only" });
  const bClient = await ctx.services.integration.createClient(B.tenantId, bOwnerP, { name: "B client", scopes: ["employees:read"] });
  const bHook = await ctx.services.integration.createEndpoint(B.tenantId, bOwnerP, { name: "B hook", url: "http://localhost:9/b", topics: ["employee.*"] });
  for (const p of ["run", "export"]) targets[`/v1/reports/{id}/${p}`] = bSaved.id; // a report's id is its key; B's saved-report id is no key of ours
  for (const p of ["/run", ""]) targets[`/v1/reports/saved/{id}${p}`] = bSaved.id;
  targets["/v1/reports/schedules/{id}"] = bSchedule.id;
  targets["/v1/reports/exports/{id}/download"] = bExport.id;
  targets["/v1/announcements/{id}"] = bAnn.id;
  targets["/v1/integration/clients/{id}/revoke"] = bClient.id;
  targets["/v1/integration/webhooks/{id}"] = bHook.id;
  targets["/v1/integration/deliveries/{id}/redeliver"] = bHook.id;
  targets["/v1/org/positions/{id}"] = bPos;
  targets["/v1/org/departments/{id}"] = bDept;
  targets["/v1/org/job-grades/{id}"] = (await ctx.services.org.create(B.tenantId, bOwnerP, "job_grade", { code: "G1", name: "Grade 1", rank: 1, category: "rank_and_file" })).id as string;
  for (const p of ["", "/versions", "/download-link"]) targets[`/v1/documents/{id}${p}`] = bDoc.id;
  const delegation = await wf.createDelegation(B.tenantId, { userId: bUser.userId, canManage: false }, {
    delegateUserId: bOwnerId, startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 86_400_000),
  });
  targets["/v1/workflows/definitions/{id}"] = draft.id;
  targets["/v1/workflows/definitions/{id}/publish"] = draft.id;
  targets["/v1/workflows/instances/{id}"] = inst.id;
  targets["/v1/workflows/instances/{id}/approve"] = inst.id;
  targets["/v1/workflows/instances/{id}/reject"] = inst.id;
  targets["/v1/workflows/instances/{id}/cancel"] = inst.id;
  targets["/v1/workflows/delegations/{id}"] = delegation.id;
  // D199: a named approver that belongs to tenant B, and a workflow only B has published (A has no map for it)
  const bOverride = await wf.setOverride(B.tenantId, bOwnerId, { employeeId: bLeaveEmp, approverUserId: bOwnerId });
  targets["/v1/workflows/approvers/{id}"] = bOverride.id;
  targets["/v1/workflows/approval-map/{key}"] = "b_flow";
  // KPI scorecards (D304-D311): tenant B's scale, KPI, template, cycle, a scorecard of B's employee, one of its KPIs and a file on it
  const P = ctx.services.performance;
  const bScale = (await P.listScales(B.tenantId, bOwnerP)).items[0]!;
  const bKpi = await P.createKpi(B.tenantId, bOwnerP, { code: "BKPI", name: "B KPI", measureType: "percent" });
  const bTpl = await P.createTemplate(B.tenantId, bOwnerP, { name: "B template", items: [{ kpiId: bKpi.id, weight: "100" }] });
  const bCycle = await P.createCycle(B.tenantId, bOwnerP, {
    name: "B cycle", periodStart: "2030-01-01", periodEnd: "2030-12-31", goalSettingOpen: "2030-01-01", goalSettingClose: "2030-01-31",
    assessmentOpen: "2030-12-01", assessmentClose: "2030-12-31", defaultTemplateId: bTpl.id,
  });
  await P.openGoalSetting(B.tenantId, bOwnerP, bCycle.id);
  const bCard = (await P.listScorecards(B.tenantId, bOwnerP, { view: "all", cycleId: bCycle.id })).items.find((s) => s.employeeId === bLeaveEmp)!;
  const bWithItem = await P.addItem(B.tenantId, bOwnerP, bCard.id, { title: "B own KPI", measureType: "binary", weight: "1" });
  const bPerfItem = bWithItem.items.find((i) => i.title === "B own KPI")!;
  const bPerfFile = (await P.attachFile(B.tenantId, bOwnerP, bPerfItem.id, { filename: "b.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 b kpi").toString("base64") }))
    .items.find((i) => i.id === bPerfItem.id)!.files[0]!;
  targets["/v1/performance/rating-scales/{id}"] = bScale.id;
  targets["/v1/performance/kpis/{id}"] = bKpi.id;
  targets["/v1/performance/templates/{id}"] = bTpl.id;
  for (const p of ["", "/open-goal-setting", "/add-eligible", "/start", "/open-assessment", "/close", "/cancel", "/report", "/export"]) targets[`/v1/performance/cycles/{id}${p}`] = bCycle.id;
  for (const p of ["", "/items", "/submit-goals", "/revise-goals", "/check-ins", "/self", "/self/submit", "/self-eval-setting", "/waive-self", "/return-to-employee",
    "/reviewer", "/manager", "/manager/submit", "/return-to-manager", "/acknowledge", "/withdraw", "/reopen"]) targets[`/v1/performance/scorecards/{id}${p}`] = bCard.id;
  for (const p of ["", "/files", "/remove"]) targets[`/v1/performance/items/{id}${p}`] = bPerfItem.id;
  targets["/v1/performance/files/{id}"] = bPerfFile.id;
});
afterAll(() => ctx.close());

const bodies: Record<string, unknown> = {
  PUT: { roleKeys: ["owner"] },
  PATCH: { status: "suspended" },
  POST: {},
};

describe("AC-01 tenant isolation at the API layer", () => {
  it("covers every OpenAPI path that takes an id, so new endpoints cannot be forgotten", () => {
    const paths = Object.keys(ctx.openApi().paths).filter((p) => p.includes("{"));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => targets[p] === undefined), "paths with no tenant-B target; add one for each").toEqual([]);
  });

  it("returns 403/404 for tenant B ids on every endpoint (generated from the spec)", async () => {
    const doc = ctx.openApi();
    let checked = 0;
    const wrong: string[] = [];
    for (const [template, ops] of Object.entries<any>(doc.paths)) {
      if (!template.includes("{")) continue;
      const id = targets[template]!;
      for (const method of Object.keys(ops)) {
        const m = method.toUpperCase();
        const res = await ctx.http(m, template.replace(/\{[^}]+\}/, id), {
          token: aToken,
          ...(bodies[m] !== undefined ? { body: bodies[m] } : {}),
        });
        if (![403, 404].includes(res.status)) wrong.push(`${m} ${template} returned ${res.status}`);
        checked++;
      }
    }
    expect(wrong, "endpoints that did not answer 403/404 for a tenant-B id").toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(90);
  });

  it("left tenant B's data untouched by those attempts", async () => {
    const bOwner = (await ctx.signIn(B, B.owner)).accessToken;
    const user = await ctx.http("GET", `/v1/users/${bUser.userId}`, { token: bOwner });
    expect(user.status).toBe(200);
    expect(user.body.roles).toEqual(["employee"]);
    expect(user.body.status).toBe("active");
    const sessions = await ctx.http("GET", "/v1/sessions", { token: bOwner });
    expect(sessions.body.sessions.length).toBeGreaterThan(0);
    const tenants = await ctx.http("GET", "/v1/tenant", { token: bOwner });
    expect(tenants.body.status).toBe("active");
  });

  it("list endpoints only ever show the caller's tenant", async () => {
    for (const path of ["/v1/users", "/v1/roles", "/v1/sessions"]) {
      const res = await ctx.http("GET", path, { token: aToken });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(B.slug);
      expect(JSON.stringify(res.body)).not.toContain(bUser.userId);
    }
  });

  it("ignores a tenantId supplied in the query or body", async () => {
    const q = await ctx.http("GET", `/v1/users?tenantId=${B.tenantId}`, { token: aToken });
    expect(JSON.stringify(q.body)).not.toContain(B.slug);
    const email = `smuggled@${A.slug}.test`;
    const created = await ctx.http("POST", "/v1/users", {
      token: aToken,
      body: { email, displayName: "x", roleKeys: ["employee"], tenantId: B.tenantId },
    });
    // an unknown field is refused outright (every body is strict since Block 14), so nothing is created anywhere
    expect(created.status).toBe(400);
    const bOwner = (await ctx.signIn(B, B.owner)).accessToken;
    const bUsers = await ctx.http("GET", "/v1/users", { token: bOwner });
    expect(JSON.stringify(bUsers.body)).not.toContain(email);
  });

  it("aborts with 403 when a signed token carries no tenant context", async () => {
    const token = await ctx.signRawToken({ sub: bUser.userId, sid: bUser.userId, roles: ["owner"], scope: "full", tk: "customer" });
    const res = await ctx.http("GET", "/v1/users", { token });
    expect(res.status).toBe(403);
  });

  it("rejects missing, malformed and wrongly signed tokens with 401", async () => {
    expect((await ctx.http("GET", "/v1/users")).status).toBe(401);
    expect((await ctx.http("GET", "/v1/users", { token: "garbage" })).status).toBe(401);
    expect((await ctx.http("GET", "/v1/users", { token: aToken.slice(0, -3) + "abc" })).status).toBe(401);
  });

  it("a platform admin cannot read tenant HR data", async () => {
    const platform = await ctx.platformToken();
    expect((await ctx.http("GET", "/v1/users", { token: platform })).status).toBe(403);
    expect((await ctx.http("GET", `/v1/users/${bUser.userId}`, { token: platform })).status).toBe(403);
    const list = await ctx.http("GET", "/v1/platform/tenants", { token: platform });
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(bUser.userId);
  });

  it("a tenant user cannot use platform endpoints", async () => {
    expect((await ctx.http("GET", "/v1/platform/tenants", { token: aToken })).status).toBe(403);
    expect(
      (await ctx.http("POST", "/v1/platform/tenants", { token: aToken, body: { name: "x", slug: "x", seatLimit: 1, ownerEmail: "a@b.co", ownerName: "x" } })).status,
    ).toBe(403);
  });
});
