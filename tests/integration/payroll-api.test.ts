import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// The payroll HTTP surface, end to end: a run from draft to posted, with the people and permissions that apply.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) =>
  ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "payapi");
  const login = async (who: string, email: string) => (tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken);
  await login("officer", W.S.payroll.user.email);
  await login("approver", W.S.approver.user.email);
  await login("hr", W.S.hr.user.email);
  await login("emp", W.emp.email);
  tok["owner"] = (await ctx.signIn(W.T, W.T.owner)).accessToken;
});
afterAll(() => ctx.close());

describe("payroll over HTTP", () => {
  it("is closed to people without payroll permissions, and to the unauthenticated", async () => {
    expect((await api("GET", "/v1/payroll/runs", null)).status).toBe(401);
    for (const who of ["emp", "hr"]) {
      expect((await api("GET", "/v1/payroll/runs", who)).status).toBe(403);
      expect((await api("POST", "/v1/payroll/runs", who, {})).status).toBe(403);
      expect((await api("GET", "/v1/payroll/loans", who)).status).toBe(403);
    }
  });

  it("setup: pay groups and components, by those who manage payroll", async () => {
    expect((await api("POST", "/v1/payroll/groups", "approver", { code: "NEW", name: "x", frequency: "monthly", hoursPerDay: "8" })).status).toBe(403);
    expect((await api("POST", "/v1/payroll/groups", "officer", { code: "NEW", name: "x", frequency: "weekly", hoursPerDay: "8" })).status).toBe(400);
    expect((await api("POST", "/v1/payroll/groups", "officer", { code: "NEW", name: "x", frequency: "monthly", hoursPerDay: "30" })).status).toBe(400);
    const g = await api("POST", "/v1/payroll/groups", "officer", { code: "NEW", name: "Monthly", frequency: "monthly", hoursPerDay: "8" });
    expect(g.status).toBe(201);
    expect((await api("POST", "/v1/payroll/groups", "officer", { code: "NEW", name: "again", frequency: "monthly", hoursPerDay: "8" })).body.code).toBe("duplicate_code");
    expect((await api("GET", "/v1/payroll/groups", "owner")).body.items.map((x: any) => x.code).sort()).toEqual(["NEW", "SEMI"]);
    expect((await api("GET", `/v1/payroll/groups/${W.groupId}/members`, "officer")).body.items).toHaveLength(3);
    expect((await api("POST", `/v1/payroll/groups/${W.groupId}/members`, "officer", { employeeId: W.emp.empId, effectiveFrom: "2025-06-01" })).body.code).toBe("overlapping_membership");
    const comps = (await api("GET", "/v1/payroll/components", "officer")).body.items;
    expect(comps.map((c: any) => c.code)).toEqual(expect.arrayContaining(["RICE", "OT", "CONTRIB", "ERSHARE", "WHT"]));
    expect((await api("POST", "/v1/payroll/components", "officer", { code: "BASIC", name: "x", kind: "earning", source: "allowance" })).body.code).toBe("reserved_code");
    expect((await api("POST", "/v1/payroll/components", "officer", { code: "X1", name: "x", kind: "tax", source: "allowance" })).status).toBe(400);
    const off = await api("PATCH", `/v1/payroll/components/${comps.find((c: any) => c.code === "RICE").id}`, "officer", { active: false });
    expect(off.body).toMatchObject({ active: false });
    await api("PATCH", `/v1/payroll/components/${comps.find((c: any) => c.code === "RICE").id}`, "officer", { active: true });
    expect((await api("PATCH", `/v1/payroll/components/${comps[0].id}`, "officer", { active: "yes" })).status).toBe(400);
  });

  it("a run goes from draft to posted, each step by the right person", async () => {
    const body = { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay };
    expect((await api("POST", "/v1/payroll/runs", "officer", { ...body, periodEnd: "nope" })).status).toBe(400);
    const run = await api("POST", "/v1/payroll/runs", "officer", body);
    expect(run.status).toBe(201);
    runId = run.body.id;
    expect(run.body).toMatchObject({ status: "draft", preparedBy: W.officer.userId });
    expect((await api("POST", "/v1/payroll/runs", "officer", body)).body.code).toBe("overlapping_run");

    expect((await api("POST", `/v1/payroll/runs/${runId}/compute`, "approver", {})).status).toBe(403);
    const c = await api("POST", `/v1/payroll/runs/${runId}/compute`, "officer", {});
    expect(c.status).toBe(200);
    expect(c.body).toEqual({ computed: 3, skipped: 0, errors: 0 });
    expect((await api("POST", `/v1/payroll/runs/${runId}/compute`, "officer", { batchSize: 0 })).status).toBe(400);

    const emps = await api("GET", `/v1/payroll/runs/${runId}/employees`, "officer");
    expect(emps.body.items.map((x: any) => x.net).sort()).toEqual(["11216.25", "2610.00", "3150.00"]);
    const lines = await api("GET", `/v1/payroll/runs/${runId}/lines?employeeId=${W.emp.empId}`, "approver");
    expect(lines.body.lines.map((l: any) => l.componentCode)).toEqual(["BASIC", "ABSENCE", "LATE", "UNDERTIME", "RICE", "OT", "CONTRIB", "ERSHARE", "WHT"]);
    expect((await api("GET", `/v1/payroll/runs/${runId}/lines?employeeId=nope`, "officer")).status).toBe(400);
    expect((await api("GET", `/v1/payroll/runs/${runId}`, "emp")).status).toBe(403);

    expect((await api("POST", `/v1/payroll/runs/${runId}/approve`, "approver")).status).toBe(409); // not reviewed yet
    expect((await api("POST", `/v1/payroll/runs/${runId}/review`, "officer", { comment: "Checked against attendance" })).body.status).toBe("reviewed");
    expect((await api("POST", `/v1/payroll/runs/${runId}/approve`, "officer")).status).toBe(403);
    expect((await api("POST", `/v1/payroll/runs/${runId}/approve`, "approver")).body).toMatchObject({ status: "approved", approvedBy: W.approver.userId });
    expect((await api("POST", `/v1/payroll/runs/${runId}/lock`, "approver")).body.status).toBe("locked");
    expect((await api("POST", `/v1/payroll/runs/${runId}/compute`, "officer", {})).body.code).toBe("run_locked");
    expect((await api("POST", `/v1/payroll/runs/${runId}/void`, "officer", { reason: "no" })).body.code).toBe("run_locked");
    expect((await api("POST", `/v1/payroll/runs/${runId}/pay`, "approver", {})).status).toBe(400);
    expect((await api("POST", `/v1/payroll/runs/${runId}/pay`, "approver", { paymentReference: "TEST-1" })).body.status).toBe("paid");
    expect((await api("POST", `/v1/payroll/runs/${runId}/post`, "approver")).body.status).toBe("posted");
    expect((await api("GET", "/v1/payroll/runs?status=posted", "owner")).body.items.map((x: any) => x.id)).toEqual([runId]);
    expect((await api("GET", "/v1/payroll/runs?status=bogus", "owner")).status).toBe(400);
  });

  it("adjustments and loans", async () => {
    const adj = await api("POST", "/v1/payroll/adjustments", "officer", { employeeId: W.emp3.empId, description: "Correction (test)", amount: "25.5", effectiveDate: "2025-03-16", reason: "Fix", correctsRunId: runId });
    expect(adj.status).toBe(201);
    expect(adj.body).toMatchObject({ amount: "25.50", status: "pending", correctsRunId: runId });
    expect((await api("POST", "/v1/payroll/adjustments", "officer", { employeeId: W.emp3.empId, description: "x", amount: "abc", reason: "x" })).status).toBe(400);
    expect((await api("GET", `/v1/payroll/adjustments?employeeId=${W.emp3.empId}&status=pending`, "officer")).body.items).toHaveLength(1);
    expect((await api("POST", `/v1/payroll/adjustments/${adj.body.id}/cancel`, "officer")).body.status).toBe("cancelled");
    expect((await api("POST", `/v1/payroll/adjustments/${adj.body.id}/cancel`, "officer")).body.code).toBe("not_cancellable");

    const loan = await api("POST", "/v1/payroll/loans", "officer", { employeeId: W.emp3.empId, description: "Loan (test)", principal: "900", installments: 3, firstDue: "2025-04-01", periodicRate: "0" });
    expect(loan.status).toBe(201);
    expect(loan.body.schedule.map((s: any) => s.amount)).toEqual(["300.00", "300.00", "300.00"]);
    expect((await api("GET", `/v1/payroll/loans/${loan.body.id}`, "approver")).body.id).toBe(loan.body.id);
    expect((await api("GET", `/v1/payroll/loans?employeeId=${W.emp3.empId}`, "officer")).body.items).toHaveLength(1);
    expect((await api("POST", "/v1/payroll/loans", "officer", { employeeId: W.emp3.empId, description: "x", principal: "900", installments: 3, firstDue: "2025-04-01", periodicRate: "1.5" })).status).toBe(400);
    expect((await api("POST", `/v1/payroll/loans/${loan.body.id}/cancel`, "officer")).body.status).toBe("cancelled");
  });
});
