import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// D336: 13th month pay (timed, cumulative, split at the exemption ceiling), the opening figures it needs (CSV), and final pay at
// separation (13th month balance, convertible leave, every remaining loan installment). Synthetic world and synthetic rules only:
// the divisor and the ceiling below are made-up test values, not statutory figures.
let ctx: TestContext;
const P = () => ctx.services.payroll;

const rule = async (W: PayrollWorld, key: string, body: unknown) => {
  const set = await ctx.services.rules.createSet(W.T.tenantId, W.S.owner.principal, { key, ruleType: "other", name: `${key} (synthetic test rule)` });
  const v = await ctx.services.rules.createVersion(W.T.tenantId, W.S.owner.principal, set.id, { effectiveFrom: "2020-01-01", body });
  await ctx.services.rules.publish(W.T.tenantId, W.S.approver.principal, v.id);
};
/** A world with the two 13th month components: 1/12 of basic earned, and a made-up ceiling of 2,000 for the taxable part. */
const thirteenthWorld = async (label: string): Promise<PayrollWorld> => {
  const W = await payrollWorld(ctx, label);
  await rule(W, "policy.test_13m", {
    variables: [{ name: "basic_salary_earned_in_year", type: "number" }], parameters: { divisor: "12" },
    expression: "round(basic_salary_earned_in_year / param.divisor, 2)", examples: [{ inputs: { basic_salary_earned_in_year: "1200" }, expected: "100" }],
  });
  await rule(W, "policy.test_13m_excess", {
    variables: [{ name: "benefits_total", type: "number" }], parameters: { ceiling: "2000" },
    expression: "max(benefits_total - param.ceiling, 0)", examples: [{ inputs: { benefits_total: "2500" }, expected: "500" }],
  });
  await P().createComponent(W.T.tenantId, W.owner, { code: "M13", name: "13th month pay", kind: "earning", source: "rule", ruleKey: "policy.test_13m", special: "thirteenth_month", sortOrder: 50 });
  await P().createComponent(W.T.tenantId, W.owner, { code: "M13TAX", name: "13th month pay (taxable part)", kind: "earning", source: "rule", ruleKey: "policy.test_13m_excess", special: "thirteenth_month_taxable", sortOrder: 51 });
  return W;
};
const runFor = async (W: PayrollWorld, over: Record<string, string> = {}) =>
  (await P().createRun(W.T.tenantId, W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay, ...over })).id;
const linesOf = async (W: PayrollWorld, runId: string, employeeId: string) => (await P().listLines(W.T.tenantId, W.officer, runId, { employeeId })).lines;
const lockRun = async (W: PayrollWorld, runId: string) => {
  await P().review(W.T.tenantId, W.officer, runId, { comment: "Checked final pay and flags (test)" });
  await P().approve(W.T.tenantId, W.approver, runId);
  await P().lock(W.T.tenantId, W.approver, runId);
};

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());

describe("13th month components", () => {
  it("must be a rule earning, paid whole, one active per part", async () => {
    const W = await thirteenthWorld("m13set");
    const T = W.T.tenantId;
    await expect(P().createComponent(T, W.owner, { code: "M13B", name: "x", kind: "deduction", source: "rule", ruleKey: "policy.test_13m", special: "thirteenth_month" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createComponent(T, W.owner, { code: "M13C", name: "x", kind: "earning", source: "rule", ruleKey: "policy.test_13m", special: "thirteenth_month", monthlyBasis: "split" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createComponent(T, W.owner, { code: "M13D", name: "x", kind: "earning", source: "rule", ruleKey: "policy.test_13m", special: "thirteenth_month" })).rejects.toMatchObject({ status: 409, code: "duplicate_special" });
    const items = (await P().listComponents(T, W.owner)).items;
    expect(items.find((c) => c.code === "M13")).toMatchObject({ special: "thirteenth_month", taxable: false });
  });

  it("is not paid in an ordinary run (pay date outside December, no separation)", async () => {
    const W = await thirteenthWorld("m13none");
    const runId = await runFor(W);
    await P().compute(W.T.tenantId, W.officer, runId, {});
    expect((await linesOf(W, runId, W.emp.empId)).map((l) => l.componentCode)).not.toContain("M13");
  });
});

describe("13th month pay in December, with opening figures loaded from a CSV file", () => {
  let W: PayrollWorld;
  let runId: string;
  beforeAll(async () => {
    W = await thirteenthWorld("m13dec");
  });

  it("loads basic earned and 13th month already paid from the CSV, checking first (dry run)", async () => {
    const no = await W.empNo(W.emp);
    const csv = `employee_no;tax_year;through_date;taxable_income;tax_withheld;basic_earned;thirteenth_paid\n${no};2025;2025-02-28;"40,000.00";4000;20000;1000\n`;
    const dry = await P().importOpeningYtdCsv(W.T.tenantId, W.officer, { source: "previous payroll register (test)", dryRun: true, csv });
    expect(dry).toMatchObject({ dryRun: true, rows: 1, created: 1 });
    expect((await P().listOpeningYtd(W.T.tenantId, W.officer, {})).items).toHaveLength(0);
    await P().importOpeningYtdCsv(W.T.tenantId, W.officer, { source: "previous payroll register (test)", csv });
    expect((await P().listOpeningYtd(W.T.tenantId, W.officer, {})).items[0]).toMatchObject({ employeeNo: no, taxableIncome: "40000.0000", basicEarned: "20000.0000", thirteenthPaid: "1000.0000" });
  });

  it("refuses a file whose header does not match, or with an unreadable line, naming the line", async () => {
    await expect(P().importOpeningYtdCsv(W.T.tenantId, W.officer, { source: "test", csv: "employee,year\nX,2025\n" })).rejects.toMatchObject({ status: 422, code: "opening_ytd_invalid" });
    await expect(P().importOpeningYtdCsv(W.T.tenantId, W.officer, { source: "test", csv: "employee_no,tax_year,through_date,taxable_income,tax_withheld\nX,20x5,2025-01-31,1,1\n" }))
      .rejects.toMatchObject({ status: 422, details: { errors: [expect.objectContaining({ row: 1, message: expect.stringContaining("Line 2") })] } });
    await expect(P().importOpeningYtdCsv(W.T.tenantId, W.emp.principal, { source: "test", csv: "employee_no,tax_year,through_date,taxable_income,tax_withheld\nX,2025,2025-01-31,1,1\n" })).rejects.toMatchObject({ status: 403 });
  });

  it("pays what is due on the year's basic earned less what was paid, and moves the part over the ceiling to a taxable line", async () => {
    runId = await runFor(W, { payDate: "2025-12-10" });
    await P().compute(W.T.tenantId, W.officer, runId, {});
    // monthly person: basic earned this period 13,050 - 1,200 - 75 - 150 = 11,625; with the opening 20,000: 31,625 / 12 = 2,635.42
    // less 1,000 already paid = 1,635.42 due. The year's 13th month is then 2,635.42, 635.42 over the 2,000 ceiling: that part is taxable.
    const l = await linesOf(W, runId, W.emp.empId);
    expect(l.filter((x) => x.componentCode.startsWith("M13")).map((x) => [x.componentCode, x.amount, x.taxable])).toEqual([["M13", "1000.00", false], ["M13TAX", "635.42", true]]);
    // daily person, no opening figures: 3 days x 1,200 = 3,600 / 12 = 300.00, all under the ceiling, exempt
    const l2 = await linesOf(W, runId, W.emp2.empId);
    expect(l2.filter((x) => x.componentCode.startsWith("M13")).map((x) => [x.componentCode, x.amount, x.taxable])).toEqual([["M13", "300.00", false]]);
  });

  it("locks, and the locked run recomputes to the same figures", async () => {
    await lockRun(W, runId);
    const v = await P().verifyLocked(W.T.tenantId, W.officer, runId);
    expect(v.mismatches).toEqual([]);
    expect(v.matched).toBe(v.employees);
  });

  it("never pays twice: a later December run pays only the rest, or nothing", async () => {
    const run2 = await runFor(W, { periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: "2025-12-20" });
    await P().compute(W.T.tenantId, W.officer, run2, {});
    // the daily person worked no day in this period: nothing more was earned, so nothing more is due
    const l = await linesOf(W, run2, W.emp2.empId);
    expect(l.map((x) => x.componentCode)).not.toContain("M13");
    expect(l.map((x) => x.componentCode)).not.toContain("M13TAX");
  });
});

describe("final pay at separation", () => {
  let W: PayrollWorld;
  let runId: string;
  let leaveTypeId: string;
  beforeAll(async () => {
    W = await thirteenthWorld("finalpay");
    const T = W.T.tenantId;
    leaveTypeId = (await ctx.services.leave.createType(T, W.hr, { code: "VLCASH", name: "Vacation leave", dayCount: "working", convertOnSeparation: true })).id;
    await ctx.services.leave.adjust(T, W.hr, W.emp.empId, { leaveTypeId, days: "5", reason: "Opening balance (test)", effectiveDate: "2025-01-01" });
    await P().createLoan(T, W.officer, { employeeId: W.emp.empId, description: "Salary loan (test)", principal: "1000", installments: 4, firstDue: "2025-03-15" });
    // last day employed 12 March: separated_on is the first day no longer employed
    await ctx.services.employees.recordEvent(T, W.hr, W.emp.empId, { eventType: "separation", effectiveFrom: "2025-03-13", reason: "Resigned (test)" });
  });

  it("includes the 13th month balance, the convertible leave and every remaining installment, and flags the person for review", async () => {
    runId = await runFor(W);
    await P().compute(W.T.tenantId, W.officer, runId, {});
    const l = await linesOf(W, runId, W.emp.empId);
    const codes = l.map((x) => x.componentCode);
    expect(codes).toContain("M13");
    // 5 days at the daily rate (26,100 x 12 / 261 = 1,200)
    expect(l.find((x) => x.componentCode === "LEAVECONV")).toMatchObject({ amount: "6000.00", quantity: "5.0000", taxable: true, refType: "leave_type", refId: leaveTypeId });
    expect(l.filter((x) => x.componentCode === "LOAN")).toHaveLength(4);
    const me = (await P().listRunEmployees(W.T.tenantId, W.officer, runId)).items.find((x) => x.employeeId === W.emp.empId)!;
    expect(me.status).toBe("computed");
    expect(me.reviewFlags.map((f) => f["type"])).toContain("final_pay");
    // the others in the run are not separating: no final pay for them
    expect((await linesOf(W, runId, W.emp2.empId)).map((x) => x.componentCode)).not.toContain("LEAVECONV");
  });

  it("on lock, takes the converted days off the leave ledger (pointing at the run), clears the loan, and still verifies", async () => {
    await lockRun(W, runId);
    const led = (await ctx.admin.query(`SELECT entry_type, days, ref_type, ref_id FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 ORDER BY created_at`, [W.emp.empId, leaveTypeId])).rows;
    expect(led.at(-1)).toMatchObject({ entry_type: "conversion", days: "-5.00", ref_type: "payroll_run", ref_id: runId });
    expect(led.reduce((n, r) => n + Number(r.days), 0)).toBe(0);
    expect((await ctx.admin.query(`SELECT status FROM loan WHERE employee_id = $1`, [W.emp.empId])).rows[0].status).toBe("completed");
    const v = await P().verifyLocked(W.T.tenantId, W.officer, runId);
    expect(v.mismatches).toEqual([]);
  });
});
