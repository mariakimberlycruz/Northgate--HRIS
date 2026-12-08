import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// The outputs over HTTP: who may generate, list and download, and what an employee can reach. Synthetic data.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) => ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "outapi", { banks: true });
  const login = async (who: string, email: string) => (tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken);
  await login("officer", W.S.payroll.user.email);
  await login("approver", W.S.approver.user.email);
  await login("hr", W.S.hr.user.email);
  await login("emp", W.emp.email);
  await login("emp2", W.emp2.email);
  const P = ctx.services.payroll;
  runId = (await P.createRun(W.T.tenantId, W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
  await P.compute(W.T.tenantId, W.officer, runId, {});
  await P.review(W.T.tenantId, W.officer, runId, {});
  await P.approve(W.T.tenantId, W.approver, runId);
});
afterAll(() => ctx.close());

describe("payroll outputs over HTTP", () => {
  it("is closed to the unauthenticated and to those without payroll permissions", async () => {
    expect((await api("GET", `/v1/payroll/runs/${runId}/outputs`, null)).status).toBe(401);
    for (const who of ["emp", "hr"]) {
      expect((await api("GET", `/v1/payroll/runs/${runId}/outputs`, who)).status).toBe(403);
      expect((await api("POST", `/v1/payroll/runs/${runId}/register`, who)).status).toBe(403);
      expect((await api("GET", "/v1/payroll/bank-templates", who)).status).toBe(403);
      expect((await api("POST", "/v1/payroll/remittance", who, {})).status).toBe(403);
    }
    expect((await api("GET", "/v1/me/payslips", null)).status).toBe(401);
    // HR Admin reads its own payslips like any worker (D194); with no employee record of its own that is an empty list, never anyone else's
    const hrMine = await api("GET", "/v1/me/payslips", "hr");
    expect(hrMine.status).toBe(200);
    expect(hrMine.body.items).toEqual([]);
  });

  it("refuses outputs before the lock, and a made-up run is a 404 before any body is judged", async () => {
    expect((await api("POST", `/v1/payroll/runs/${runId}/register`, "officer")).status).toBe(409);
    expect((await api("POST", `/v1/payroll/runs/00000000-0000-4000-8000-000000000000/bank-file`, "officer", {})).status).toBe(404);
    expect((await api("POST", `/v1/payroll/runs/${runId}/bank-file`, "officer", { nonsense: true })).status).toBe(400);
  });

  it("generates, lists and downloads a register after the lock; the download is a CSV", async () => {
    expect((await api("POST", `/v1/payroll/runs/${runId}/lock`, "approver")).status).toBe(200);
    const made = await api("POST", `/v1/payroll/runs/${runId}/register`, "officer");
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ kind: "register", contentType: "text/csv", runId });
    const list = await api("GET", `/v1/payroll/runs/${runId}/outputs?kind=register`, "officer");
    expect(list.body.items).toHaveLength(1);
    const dl = await api("GET", `/v1/payroll/outputs/${made.body.id}/download`, "officer");
    expect(dl.status).toBe(200);
    expect(String(dl.body)).toContain("employee_no,name,");
    expect((await api("GET", `/v1/payroll/outputs/${made.body.id}/download`, "emp")).status).toBe(403);
    expect((await api("GET", `/v1/payroll/outputs/not-an-id/download`, "officer")).status).toBe(404);
  });

  it("an employee reads only their own payslip, and only after the run is paid", async () => {
    expect((await api("POST", `/v1/payroll/runs/${runId}/payslips`, "officer")).body).toEqual({ generated: 0, unchanged: 3 }); // locking made them already (D318)
    expect((await api("GET", "/v1/me/payslips", "emp")).body.items).toEqual([]);
    expect((await api("POST", `/v1/payroll/runs/${runId}/pay`, "approver", { paymentReference: "API-TEST" })).status).toBe(200);
    const mine = await api("GET", "/v1/me/payslips", "emp");
    expect(mine.body.items).toHaveLength(1);
    const theirs = await api("GET", "/v1/me/payslips", "emp2");
    expect(theirs.body.items).toHaveLength(1);
    expect((await api("GET", `/v1/me/payslips/${mine.body.items[0].id}/download`, "emp")).status).toBe(200);
    expect((await api("GET", `/v1/me/payslips/${theirs.body.items[0].id}/download`, "emp")).status).toBe(404);
    expect((await api("GET", `/v1/me/payslips/${mine.body.items[0].id}/download`, "emp2")).status).toBe(404);
  });

  it("bank layouts and journal accounts: managed by payroll, listed for those who read it", async () => {
    const layout = { format: "delimited", columns: [{ field: "employee_no" }, { field: "amount" }] };
    expect((await api("POST", "/v1/payroll/bank-templates", "approver", { code: "API", name: "API bank", layout })).status).toBe(403);
    expect((await api("POST", "/v1/payroll/bank-templates", "officer", { code: "API", name: "API bank", layout })).status).toBe(201);
    expect((await api("GET", "/v1/payroll/bank-templates", "approver")).body.items).toHaveLength(1);
    expect((await api("POST", "/v1/payroll/journal-mappings", "officer", { code: "BASIC", account: "5000" })).status).toBe(200);
    expect((await api("GET", "/v1/payroll/journal-mappings", "approver")).body.items).toEqual([{ code: "BASIC", account: "5000", counterAccount: null }]);
    const bank = await api("POST", `/v1/payroll/runs/${runId}/bank-file`, "officer", { templateCode: "API" });
    expect(bank.status).toBe(200);
    expect(bank.body).toMatchObject({ included: 2 });
  });

  it("parallel-run import and comparison over HTTP", async () => {
    const csv = ["employee_no,component_code,amount", ...(await ctx.admin.query(`SELECT e.employee_no, 'NET' AS c, re.net::text AS a FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed'`, [runId])).rows.map((r) => `${r.employee_no},${r.c},${r.a}`)].join("\n");
    const imp = await api("POST", "/v1/payroll/parallel-imports", "officer", { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, label: "API cycle", csv });
    expect(imp.status).toBe(201);
    const cmp = await api("POST", `/v1/payroll/parallel-imports/${imp.body.id}/compare`, "officer", { runId });
    expect(cmp.status).toBe(200);
    expect(cmp.body).toMatchObject({ mismatches: 0, missingInNorthgate: 0, matches: 3 }); // the three nets match; Northgate's other lines are listed as missing in the import
    expect((await api("GET", `/v1/payroll/groups/${W.groupId}/convergence`, "approver")).body.cycles).toHaveLength(1);
    expect((await api("POST", "/v1/payroll/parallel-imports", "emp", {})).status).toBe(403);
    expect((await api("GET", `/v1/payroll/runs/${runId}/variance`, "approver")).status).toBe(200);
  });
});
