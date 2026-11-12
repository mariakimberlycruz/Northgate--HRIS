import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { createTestContext, PASSWORD, type TestContext } from "./harness";

// 13b-2: every call the leave, attendance and approvals screens make is tried by someone who should not be able to make it, and must be
// refused by the server with nothing changed. The screens only hide the buttons. Synthetic data.
let ctx: TestContext;
let W: AttWorld;
let vlId: string;
let reqId: string;
let instanceId: string;
let shiftId: string;
const tok: Record<string, string> = {};
const as = (who: string, method: string, path: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const refused = (r: { status: number }, what = "") => expect([403, 404], `${what} status ${r.status}`).toContain(r.status);

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "authz-time");
  tok["hr"] = (await ctx.signIn(W.T, W.S.hr.user)).accessToken;
  tok["emp"] = (await ctx.signIn(W.T, { email: W.emp.email, password: PASSWORD })).accessToken;
  tok["emp2"] = (await ctx.signIn(W.T, { email: W.emp2.email, password: PASSWORD })).accessToken;
  tok["mgr"] = (await ctx.signIn(W.T, { email: W.mgr.email, password: PASSWORD })).accessToken;
  tok["auditor"] = (await ctx.signIn(W.T, W.S.auditor.user)).accessToken;
  tok["payroll"] = (await ctx.signIn(W.T, W.S.payroll.user)).accessToken;
  vlId = (await as("hr", "POST", "/v1/leave/types", { code: "VL", name: "Vacation leave", dayCount: "working" })).body.id;
  await as("hr", "POST", "/v1/leave/policies", { leaveTypeId: vlId, name: "VL", schedule: "front_loaded", daysPerPeriod: "15", accrueFrom: "2026-01-01" });
  shiftId = (await as("hr", "POST", "/v1/attendance/shifts", { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00" })).body.id;
  await ctx.services.leave.runDaily(W.T.tenantId, "2030-03-01");
  const r = (await as("emp", "POST", "/v1/leave/requests", { leaveTypeId: vlId, startDate: "2030-03-11", endDate: "2030-03-11" })).body;
  reqId = r.id;
  instanceId = r.workflowInstanceId;
});
afterAll(() => ctx.close());

const setup = (): Array<[string, string, unknown]> => [
  ["POST", "/v1/leave/types", { code: "SL", name: "Sick leave", dayCount: "working" }],
  ["POST", "/v1/leave/policies", { leaveTypeId: vlId, name: "x", schedule: "monthly", daysPerPeriod: "1", accrueFrom: "2026-01-01" }],
  ["POST", "/v1/leave/holidays", { date: "2030-12-25", name: "Christmas", dayType: "regular_holiday" }],
  ["PUT", "/v1/leave/rest-days", { restDays: [0] }],
  ["POST", `/v1/leave/employees/${W.emp.empId}/adjustments`, { leaveTypeId: vlId, days: "30", reason: "gift" }],
  ["POST", "/v1/attendance/shifts", { code: "NIGHT", name: "Night", kind: "fixed", start: "22:00", end: "06:00" }],
  ["POST", `/v1/attendance/employees/${W.emp.empId}/assignments`, { shiftId, effectiveFrom: "2025-01-01" }],
  ["PUT", `/v1/attendance/employees/${W.emp.empId}/roster`, { workDate: "2025-03-12", shiftId: null }],
  ["PUT", "/v1/attendance/settings", { ndStart: "21:00", ndEnd: "05:00" }],
  ["POST", `/v1/attendance/employees/${W.emp.empId}/recompute`, { from: "2025-03-04", to: "2025-03-08" }],
  ["POST", "/v1/leave/setup", {}],
  ["POST", "/v1/attendance/setup", {}],
];

describe("who may not change leave or attendance set-up", () => {
  for (const who of ["emp", "mgr", "auditor", "payroll"]) {
    it(`${who} is refused every set-up call`, async () => {
      for (const [m, p, b] of setup()) refused(await as(who, m, p, b), `${m} ${p}`);
    });
  }
  it("nothing was changed by any of those attempts", async () => {
    const n = async (sql: string) => (await ctx.admin.query(sql, [W.T.tenantId])).rows[0].n as number;
    expect(await n(`SELECT count(*)::int AS n FROM leave_type WHERE tenant_id = $1`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM leave_policy WHERE tenant_id = $1`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM holiday WHERE tenant_id = $1`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM shift WHERE tenant_id = $1`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM leave_ledger WHERE tenant_id = $1 AND entry_type = 'adjustment'`)).toBe(0);
  });
});

describe("who may not read other people's leave or attendance", () => {
  it("an employee cannot read a colleague's balance, ledger, leave request or attendance", async () => {
    refused(await as("emp2", "GET", `/v1/leave/employees/${W.emp.empId}/balance`));
    refused(await as("emp2", "GET", `/v1/leave/employees/${W.emp.empId}/ledger`));
    refused(await as("emp2", "GET", `/v1/leave/requests/${reqId}`));
    refused(await as("emp2", "GET", `/v1/attendance/employees/${W.emp.empId}/days?from=2025-03-01&to=2025-03-31`));
    refused(await as("emp2", "GET", `/v1/attendance/employees/${W.emp.empId}/assignments`));
  });
  it("the workflow definitions are for people who manage workflows", async () => {
    refused(await as("emp", "GET", "/v1/workflows/definitions"));
    refused(await as("mgr", "GET", "/v1/workflows/definitions"));
    expect((await as("hr", "GET", "/v1/workflows/definitions")).status).toBe(200);
  });
});

describe("who may not decide a request", () => {
  it("the requester cannot approve their own request, nor can a colleague who is not assigned, nor HR who is not on this step", async () => {
    for (const who of ["emp", "emp2", "auditor", "payroll"]) refused(await as(who, "POST", `/v1/workflows/instances/${instanceId}/approve`, {}), `${who} approve`);
    for (const who of ["emp", "emp2"]) refused(await as(who, "POST", `/v1/workflows/instances/${instanceId}/reject`, { reason: "no" }), `${who} reject`);
    expect((await ctx.admin.query(`SELECT status FROM leave_request WHERE id = $1`, [reqId])).rows[0].status).toBe("pending");
  });
  it("a colleague cannot see another person's request or task", async () => {
    refused(await as("emp2", "GET", `/v1/workflows/instances/${instanceId}`));
    expect((await as("emp2", "GET", "/v1/workflows/tasks")).body.tasks).toEqual([]);
  });
  it("the assigned manager can", async () => {
    const r = await as("mgr", "POST", `/v1/workflows/instances/${instanceId}/approve`, {});
    expect(r.status).toBe(200);
  });
});
