import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { leaveWorld, MON, type LeaveWorld } from "./leave-helpers";

// The leave HTTP surface, end to end: setup by HR, a request by an employee, approval by the manager, the ledger and the calendar.
let ctx: TestContext;
let W: LeaveWorld;
let vl: string;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) =>
  ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "lapi");
  const login = async (who: string, email: string) => (tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken);
  await login("hr", W.S.hr.user.email);
  await login("emp", W.emp.email);
  await login("emp2", W.emp2.email);
  await login("mgr", W.mgr.email);
  await login("auditor", W.S.auditor.user.email);
});
afterAll(() => ctx.close());

describe("leave over HTTP", () => {
  it("HR sets up types, policies and holidays; nobody else may; bodies are checked", async () => {
    expect((await api("POST", "/v1/leave/types", null, {})).status).toBe(401);
    for (const who of ["emp", "mgr", "auditor"]) expect((await api("POST", "/v1/leave/types", who, { code: "VL", name: "Vacation", dayCount: "working" })).status).toBe(403);
    expect((await api("POST", "/v1/leave/types", "hr", { code: "vl", name: "Vacation", dayCount: "working" })).status).toBe(400);
    expect((await api("POST", "/v1/leave/types", "hr", { code: "VL", name: "Vacation", dayCount: "working", surprise: 1 })).status).toBe(400);
    const t = await api("POST", "/v1/leave/types", "hr", { code: "VL", name: "Vacation", dayCount: "working", allowHalfDay: true });
    expect(t.status).toBe(201);
    vl = t.body.id;
    expect((await api("POST", "/v1/leave/types", "hr", { code: "VL", name: "Again", dayCount: "working" })).body.code).toBe("duplicate_code");

    const p = await api("POST", "/v1/leave/policies", "hr", { leaveTypeId: vl, name: "Vacation", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "0" });
    expect(p.status).toBe(201);
    expect((await api("POST", "/v1/leave/policies", "hr", { leaveTypeId: vl, name: "bad", schedule: "weekly", daysPerPeriod: "1", accrueFrom: "2030-01-01" })).status).toBe(400);
    expect((await api("GET", "/v1/leave/policies", "emp")).status).toBe(403);
    expect((await api("GET", "/v1/leave/policies", "hr")).body.items).toHaveLength(1);

    expect((await api("POST", "/v1/leave/holidays", "hr", { date: "2030-12-25", name: "Test holiday", dayType: "regular_holiday" })).status).toBe(201);
    expect((await api("POST", "/v1/leave/holidays", "hr", { date: "2030-12-25", name: "Again", dayType: "regular_holiday" })).status).toBe(409);
    expect((await api("GET", "/v1/leave/holidays?year=2030", "emp")).body.items).toHaveLength(1);
    expect((await api("GET", "/v1/leave/types", "emp")).body.items).toHaveLength(1);
    expect((await api("PUT", "/v1/leave/rest-days", "hr", { restDays: [0, 6] })).body.restDays).toEqual([0, 6]);
    expect((await api("PUT", "/v1/leave/rest-days", "emp", { restDays: [0] })).status).toBe(403);
    expect((await api("POST", "/v1/leave/setup", "hr")).body).toEqual({ created: false }); // the world already has its approval
    await ctx.services.leave.runDaily(W.T.tenantId, "2030-01-02");
  });

  let requestId: string;
  it("an employee files a request, sees their balance, and the manager approves it through the workflow API", async () => {
    expect((await api("POST", "/v1/leave/requests", "emp", { leaveTypeId: vl, startDate: MON })).status).toBe(400);
    expect((await api("POST", "/v1/leave/requests", "hr", { leaveTypeId: vl, startDate: MON, endDate: MON })).status).toBe(403); // HR has no employee record of their own
    const r = await api("POST", "/v1/leave/requests", "emp", { leaveTypeId: vl, startDate: MON, endDate: "2030-03-05", reason: "Family event" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: "pending", days: "2.00", leaveType: "VL", employeeId: W.emp.empId });
    requestId = r.body.id;

    const bal = await api("GET", `/v1/leave/employees/${W.emp.empId}/balance?asOf=2030-12-31`, "emp");
    expect(bal.body.balances[0]).toMatchObject({ code: "VL", balance: "10.00", pending: "2.00", available: "8.00" });
    expect((await api("GET", `/v1/leave/employees/${W.emp.empId}/balance`, "emp2")).status).toBe(403);
    expect((await api("GET", `/v1/leave/employees/${W.emp.empId}/balance`, "mgr")).status).toBe(200);
    expect((await api("GET", `/v1/leave/employees/${W.emp.empId}/balance?asOf=31-12-2030`, "emp")).status).toBe(400);

    expect((await api("GET", `/v1/leave/requests/${requestId}`, "emp2")).status).toBe(403);
    expect((await api("GET", `/v1/leave/requests/${requestId}`, "mgr")).body.status).toBe("pending");
    const list = await api("GET", "/v1/leave/requests?status=pending", "mgr");
    expect(list.body.items.map((x: any) => x.id)).toContain(requestId);
    expect((await api("GET", "/v1/leave/requests?status=bogus", "mgr")).status).toBe(400);

    const approve = await api("POST", `/v1/workflows/instances/${r.body.workflowInstanceId}/approve`, "mgr", {});
    expect(approve.status).toBe(200);
    await W.dispatch();
    expect((await api("GET", `/v1/leave/requests/${requestId}`, "emp")).body.status).toBe("approved");
    const ledger = await api("GET", `/v1/leave/employees/${W.emp.empId}/ledger?leaveTypeId=${vl}`, "emp");
    expect(ledger.body.entries.map((e: any) => [e.entryType, e.days])).toEqual(expect.arrayContaining([["accrual", "10.00"], ["use", "-2.00"]]));
    expect((await api("GET", `/v1/leave/employees/${W.emp.empId}/ledger`, "emp2")).status).toBe(403);
  });

  it("the calendar, adjustments and cancellation", async () => {
    const cal = await api("GET", "/v1/leave/calendar?from=2030-03-01&to=2030-03-31", "mgr");
    expect(cal.body.entries.map((e: any) => e.requestId)).toContain(requestId);
    expect((await api("GET", "/v1/leave/calendar?from=2030-03-01&to=2030-03-31", "emp2")).body.entries).toHaveLength(0);
    expect((await api("GET", "/v1/leave/calendar?from=2030-03-01", "mgr")).status).toBe(400);

    expect((await api("POST", `/v1/leave/employees/${W.emp.empId}/adjustments`, "emp", { leaveTypeId: vl, days: "5", reason: "mine" })).status).toBe(403);
    expect((await api("POST", `/v1/leave/employees/${W.emp.empId}/adjustments`, "hr", { leaveTypeId: vl, days: "1", reason: "" })).status).toBe(400);
    const adj = await api("POST", `/v1/leave/employees/${W.emp.empId}/adjustments`, "hr", { leaveTypeId: vl, days: "1.5", reason: "Granted for working a holiday", effectiveDate: "2030-04-01" });
    expect(adj.status).toBe(201);
    expect(adj.body).toMatchObject({ entryType: "adjustment", days: "1.50", refType: "adjustment" });

    expect((await api("POST", `/v1/leave/requests/${requestId}/cancel`, "emp2", {})).status).toBe(403);
    const c = await api("POST", `/v1/leave/requests/${requestId}/cancel`, "emp", { reason: "Plans changed" });
    expect(c.status).toBe(200);
    expect(c.body.status).toBe("cancelled");
    expect((await api("POST", `/v1/leave/requests/${requestId}/cancel`, "emp", {})).body.code).toBe("not_cancellable");
    const bal = await api("GET", `/v1/leave/employees/${W.emp.empId}/balance?asOf=2030-12-31`, "emp");
    expect(bal.body.balances[0]).toMatchObject({ balance: "11.50", pending: "0.00", available: "11.50" });
  });

  it("removing a holiday is HR's call", async () => {
    const list = (await api("GET", "/v1/leave/holidays?year=2030", "hr")).body.items;
    expect((await api("DELETE", `/v1/leave/holidays/${list[0].id}`, "emp")).status).toBe(403);
    expect((await api("DELETE", `/v1/leave/holidays/${list[0].id}`, "hr")).status).toBe(204);
    expect((await api("GET", "/v1/leave/holidays?year=2030", "hr")).body.items).toHaveLength(0);
    expect((await api("DELETE", "/v1/leave/holidays/not-a-uuid", "hr")).status).toBe(404);
  });
});
