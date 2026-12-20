import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// 13b-3: every call the payroll screens make is tried by someone who should not be able to make it, and must be refused by the server with
// nothing changed. The screens hide the buttons; the API decides. Synthetic data and synthetic rules only.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const tok: Record<string, string> = {};
const as = (who: string, method: string, path: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const refused = (r: { status: number }, what = "") => expect([403, 404], `${what} status ${r.status}`).toContain(r.status);

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "authz-pay");
  tok["officer"] = (await ctx.signIn(W.T, W.S.payroll.user)).accessToken;
  tok["approver"] = (await ctx.signIn(W.T, W.S.approver.user)).accessToken;
  tok["hr"] = (await ctx.signIn(W.T, W.S.hr.user)).accessToken;
  tok["auditor"] = (await ctx.signIn(W.T, W.S.auditor.user)).accessToken;
  tok["employee"] = (await ctx.signIn(W.T, { email: W.emp.email, password: "Correct-Horse-9" })).accessToken;
  tok["manager"] = (await ctx.signIn(W.T, { email: W.mgr.email, password: "Correct-Horse-9" })).accessToken;
  runId = (await as("officer", "POST", "/v1/payroll/runs", { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).body.id;
  await as("officer", "POST", `/v1/payroll/runs/${runId}/compute`, {});
});
afterAll(() => ctx.close());

const writes = (): Array<[string, string, unknown]> => [
  ["POST", "/v1/payroll/groups", { code: "NEW", name: "New", frequency: "monthly", hoursPerDay: "8" }],
  ["POST", `/v1/payroll/groups/${W.groupId}/members`, { employeeId: W.emp.empId, effectiveFrom: "2025-01-01" }],
  ["POST", "/v1/payroll/components", { code: "NEWC", name: "New", kind: "earning", source: "allowance" }],
  ["POST", "/v1/payroll/runs", { payGroupId: W.groupId, periodStart: "2025-04-01", periodEnd: "2025-04-15", payDate: "2025-04-20" }],
  ["POST", `/v1/payroll/runs/${runId}/compute`, {}],
  ["POST", `/v1/payroll/runs/${runId}/review`, { comment: "x" }],
  ["POST", `/v1/payroll/runs/${runId}/exclude`, { employeeId: W.emp.empId, reason: "x" }],
  ["POST", "/v1/payroll/adjustments", { employeeId: W.emp.empId, description: "x", amount: "100", reason: "x" }],
  ["POST", "/v1/payroll/loans", { employeeId: W.emp.empId, description: "x", principal: "1000", installments: 2, firstDue: "2025-04-15" }],
  ["POST", "/v1/payroll/opening-ytd/import", { source: "test register", rows: [{ employeeNo: "EMP-000002", taxYear: 2024, throughDate: "2024-12-31", taxableIncome: "1.00", taxWithheld: "0.00" }] }],
  ["POST", "/v1/payroll/opening-ytd/import-csv", { source: "test register", csv: "employee_no,tax_year,through_date,taxable_income,tax_withheld\nEMP-000002,2024,2024-12-31,1.00,0.00\n" }],
  ["POST", "/v1/payroll/bank-templates", { code: "BANK", name: "Bank", layout: {} }],
  ["POST", "/v1/payroll/journal-mappings", { code: "NET_PAY", account: "2100" }],
];
const approvals = (): Array<[string, string, unknown]> => [
  ["POST", `/v1/payroll/runs/${runId}/approve`, undefined],
  ["POST", `/v1/payroll/runs/${runId}/lock`, undefined],
  ["POST", `/v1/payroll/runs/${runId}/pay`, { paymentReference: "X" }],
  ["POST", `/v1/payroll/runs/${runId}/post`, undefined],
];
const reads = (): string[] => [
  "/v1/payroll/groups", "/v1/payroll/components", "/v1/payroll/runs", `/v1/payroll/runs/${runId}`, `/v1/payroll/runs/${runId}/employees`, `/v1/payroll/runs/${runId}/lines`,
  "/v1/payroll/adjustments", "/v1/payroll/loans", "/v1/payroll/opening-ytd", "/v1/payroll/bank-templates", "/v1/payroll/journal-mappings", `/v1/payroll/runs/${runId}/variance`, `/v1/payroll/runs/${runId}/outputs`, "/v1/payroll/parallel-imports",
];

describe("who may not change payroll", () => {
  for (const who of ["employee", "manager", "hr", "auditor", "approver"]) {
    it(`${who} is refused every set-up and preparation call`, async () => {
      for (const [m, p, b] of writes()) refused(await as(who, m, p, b), `${m} ${p}`);
    });
  }
  for (const who of ["employee", "manager", "hr", "auditor", "officer"]) {
    it(`${who} is refused every approval, lock, payment and posting call (and the preparer may not approve their own run)`, async () => {
      for (const [m, p, b] of approvals()) refused(await as(who, m, p, b), `${m} ${p}`);
    });
  }
  it("only someone who prepares or approves payroll may cancel a run (an approver may, by design, before it is locked)", async () => {
    for (const who of ["employee", "manager", "hr", "auditor"]) refused(await as(who, "POST", `/v1/payroll/runs/${runId}/void`, { reason: "x" }), who);
  });
  it("nothing was changed by any of those attempts", async () => {
    const n = async (sql: string) => (await ctx.admin.query(sql, [W.T.tenantId])).rows[0].n as number;
    expect((await ctx.admin.query(`SELECT status FROM payroll_run WHERE id = $1`, [runId])).rows[0].status).toBe("computed");
    expect(await n(`SELECT count(*)::int AS n FROM payroll_run WHERE tenant_id = $1`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM pay_group WHERE tenant_id = $1`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM payroll_adjustment WHERE tenant_id = $1`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM loan WHERE tenant_id = $1`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM payroll_opening_ytd WHERE tenant_id = $1`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM payroll_run_employee WHERE tenant_id = $1 AND status = 'excluded'`)).toBe(0);
  });
});

describe("who may not read payroll", () => {
  for (const who of ["employee", "manager", "hr", "auditor"]) {
    it(`${who} is refused every payroll read`, async () => {
      for (const p of reads()) refused(await as(who, "GET", p), p);
    });
  }
  it("the statutory data files are for people who prepare or approve payroll", async () => {
    for (const who of ["employee", "manager", "hr", "auditor"]) {
      refused(await as(who, "POST", "/v1/payroll/remittance", { agency: "sss", month: "2025-03" }), who);
      refused(await as(who, "POST", "/v1/payroll/bir-data", { form: "1601C", month: "2025-03" }), who);
    }
  });
  it("importing the old provider's results for the parallel run is for people who prepare or approve payroll", async () => {
    for (const who of ["employee", "manager", "hr", "auditor"]) refused(await as(who, "POST", "/v1/payroll/parallel-imports", { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", label: "x", csv: "employee_no,component_code,amount" }), who);
  });
  it("an employee cannot generate or download payroll outputs", async () => {
    for (const [m, p] of [["POST", `/v1/payroll/runs/${runId}/payslips`], ["POST", `/v1/payroll/runs/${runId}/register`], ["POST", `/v1/payroll/runs/${runId}/journal`]] as const) refused(await as("employee", m, p), p);
  });
});
