import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";
import { MON } from "./leave-helpers";

// AC-30: an employee files leave, their manager approves it, and the employee reads their payslip, with no HR involvement in the flow.
// HR sets the company up first (a leave type, an accrual, the approval workflow) and is then never called. The screens do this through
// the same HTTP calls; the layout on a phone is checked in the browser (see progress.md). Synthetic data.
let ctx: TestContext;
let W: PayrollWorld;
let vl: string;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) => ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "ac30");
  // set-up, by HR, before anyone self-serves
  vl = (await ctx.services.leave.createType(W.T.tenantId, W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await ctx.services.leave.createPolicy(W.T.tenantId, W.hr, { leaveTypeId: vl, name: "Vacation", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "0" });
  await ctx.services.leave.adjust(W.T.tenantId, W.hr, W.emp.empId, { leaveTypeId: vl, days: "10", reason: "Opening balance (test)", effectiveDate: "2030-01-01" });
  const login = async (who: string, email: string) => (tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken);
  await login("emp", W.emp.email);
  await login("mgr", W.mgr.email);
  await login("officer", W.S.payroll.user.email);
  await login("approver", W.S.approver.user.email);
});
afterAll(() => ctx.close());

describe("AC-30 the employee and manager do it themselves", () => {
  let requestId: string;
  let instanceId: string;

  it("the employee sees who they are, what they may do, and their balance", async () => {
    const me = await api("GET", "/v1/me", "emp");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ employee: { id: W.emp.empId }, isManager: false, roles: ["employee"] });
    expect(me.body.permissions).toEqual(expect.arrayContaining(["leave.request", "payslip.read", "directory.read"]));
    expect(me.body.permissions).not.toContain("payroll.read");
    const bal = await api("GET", `/v1/leave/employees/${me.body.employee.id}/balance`, "emp");
    expect(bal.status).toBe(200);
    expect(bal.body.balances.find((b: any) => b.leaveTypeCode === "VL" || b.code === "VL" || b.leaveType === "VL")?.balance ?? bal.body.balances[0].balance).toBeDefined();
    expect((await api("GET", "/v1/me", "mgr")).body).toMatchObject({ isManager: true });
  });

  it("the employee files leave; the manager finds it in their approval inbox and approves it; the employee sees it approved", async () => {
    const r = await api("POST", "/v1/leave/requests", "emp", { leaveTypeId: vl, startDate: MON, endDate: MON, reason: "Family event" });
    expect(r.status).toBe(201);
    requestId = r.body.id;
    instanceId = r.body.workflowInstanceId;
    const tasks = await api("GET", "/v1/workflows/tasks", "mgr");
    expect(tasks.status).toBe(200);
    const mine = (tasks.body.tasks ?? tasks.body).find((t: any) => t.instanceId === instanceId || t.instance_id === instanceId || t.id === instanceId);
    expect(mine, "the request is in the manager's inbox").toBeDefined();
    expect((await api("POST", `/v1/workflows/instances/${instanceId}/approve`, "emp", {})).status).toBe(403); // not their own
    expect((await api("POST", `/v1/workflows/instances/${instanceId}/approve`, "mgr", { comment: "Enjoy" })).status).toBe(200);
    await W.dispatch();
    expect((await api("GET", `/v1/leave/requests/${requestId}`, "emp")).body.status).toBe("approved");
    // the notification centre answers (routing of outcome events into notices is the worker's job and is covered by the notification tests)
    expect((await api("GET", "/v1/notifications", "emp")).status).toBe(200);
  });

  it("the payroll team runs payroll; after the pay date the employee reads and downloads their own payslip, and nobody else's", async () => {
    const P = ctx.services.payroll;
    const T = W.T.tenantId;
    const run = await P.createRun(T, W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay });
    await P.compute(T, W.officer, run.id, {});
    await P.review(T, W.officer, run.id, {});
    await P.approve(T, W.approver, run.id);
    await P.lock(T, W.approver, run.id);
    expect((await api("POST", `/v1/payroll/runs/${run.id}/payslips`, "officer")).status).toBe(200);
    expect((await api("GET", "/v1/me/payslips", "emp")).body.items).toEqual([]); // locked, not yet paid
    expect((await api("POST", `/v1/payroll/runs/${run.id}/pay`, "approver", { paymentReference: "AC30" })).status).toBe(200);
    const list = await api("GET", "/v1/me/payslips", "emp");
    expect(list.body.items).toHaveLength(1);
    const dl = await api("GET", `/v1/me/payslips/${list.body.items[0].id}/download`, "emp");
    expect(dl.status).toBe(200);
    expect(String(dl.body).startsWith("%PDF-")).toBe(true);
    const other = await api("GET", "/v1/me/payslips", "mgr");
    expect(other.body.items).toEqual([]); // the manager has no payslip in this run, and cannot see the team's
    expect((await api("GET", `/v1/me/payslips/${list.body.items[0].id}/download`, "mgr")).status).toBe(404);
  });

  it("team view for the manager, the directory for everyone, announcements for all, and no salary anywhere on the way", async () => {
    await ctx.services.portal.createAnnouncement(W.T.tenantId, W.S.hr.principal, { title: "Holiday schedule", body: "Offices close on 24 December." });
    const a = await api("GET", "/v1/announcements", "emp");
    expect(a.body.items.map((x: any) => x.title)).toContain("Holiday schedule");
    const dir = await api("GET", "/v1/directory?q=" + encodeURIComponent("reyes"), "emp");
    expect(dir.status).toBe(200);
    expect(dir.body.total).toBeGreaterThan(0);
    expect(Object.keys(dir.body.items[0]).sort()).toEqual(["department", "email", "id", "manager", "name", "position"]);
    const cal = await api("GET", "/v1/leave/calendar?from=2030-03-01&to=2030-03-31", "mgr");
    expect(cal.status).toBe(200);
    // nothing the employee or the manager touched in this flow carried a salary or a government number
    for (const who of ["emp", "mgr"]) {
      const people = await api("GET", "/v1/employees", who);
      expect(JSON.stringify(people.body)).not.toMatch(/26100|1200\.00|basicRate/);
    }
  });
});
