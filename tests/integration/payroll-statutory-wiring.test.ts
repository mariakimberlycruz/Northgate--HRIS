import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";
import { platformSetup, type PlatformSetup } from "./rules-helpers";
import { loadManifest } from "../golden/ph/pack";

// D92: the Philippine pack's statutory rules, wired into payroll runs through pay components. The pack is unverified, so this is
// development only. The expected figures here are worked in the test from the BIR tables (Annex E semi-monthly and the RR 11-2018
// annual table, as printed) and from the SSS and PhilHealth figures of the cited documents, not read back from the code.
let ctx: TestContext;
let W: PayrollWorld;
let P: PlatformSetup;
const S = () => ctx.services.payroll;
const T = () => W.T.tenantId;

// Annex E, semi-monthly: [from, base, rate, over]
const SEMI: Array<[number, number, number, number]> = [[0, 0, 0, 0], [10417, 0, 0.15, 10417], [16667, 937.5, 0.2, 16667], [33333, 4270.7, 0.25, 33333], [83333, 16770.7, 0.3, 83333], [333333, 91770.7, 0.35, 333333]];
// RR 11-2018 annualized method, table for 2023 onwards
const ANNUAL: Array<[number, number, number, number]> = [[0, 0, 0, 0], [250000, 0, 0.15, 250000], [400000, 22500, 0.2, 400000], [800000, 102500, 0.25, 800000], [2000000, 402500, 0.3, 2000000], [8000000, 2202500, 0.35, 8000000]];
const tax = (table: typeof SEMI, x: number): number => {
  const row = [...table].reverse().find((r) => x >= r[0])!;
  return Math.round((row[1] + (x - row[3]) * row[2]) * 100) / 100;
};
const num = (v: unknown) => Number(v);
const q = async (sql: string, args: unknown[]) => (await ctx.admin.query(sql, args)).rows;
const lineRows = (runId: string, employeeId: string) =>
  q(`SELECT component_code AS code, kind, amount::float AS amount, taxable, pre_tax, formula_ref FROM payroll_line WHERE run_id = $1 AND employee_id = $2 ORDER BY seq`, [runId, employeeId]);
const amountOf = (rows: Array<{ code: string; amount: number }>, code: string) => rows.filter((r) => r.code === code).reduce((n, r) => n + r.amount, 0);
const weekdays = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) out.push(d.toISOString().slice(0, 10));
  }
  return out;
};
const fullDays = (from: string, to: string): Array<[string, string, "in" | "out"]> => weekdays(from, to).flatMap((d) => [[d, "08:00", "in"], [d, "17:00", "out"]] as Array<[string, string, "in" | "out"]>);
const lock = async (runId: string) => {
  await S().review(T(), W.officer, runId, {});
  await S().approve(T(), W.approver, runId);
  await S().lock(T(), W.approver, runId);
};

beforeAll(async () => {
  ctx = await createTestContext();
  P = await platformSetup(ctx);
  W = await payrollWorld(ctx, "wire", { rules: false });
  const manifest = loadManifest();
  await ctx.services.countryPacks.install(T(), P.admin1.principal, manifest);
  await ctx.services.countryPacks.publish(T(), P.admin2.principal, "ph", "v1");
  const c = (o: Record<string, unknown>) => S().createComponent(T(), W.owner, { source: "rule", ...o });
  await c({ code: "SSS_EE", name: "SSS employee", kind: "deduction", ruleKey: "ph.sss_employee", preTax: true, monthlyBasis: "split", remitAgency: "sss", remitPart: "employee", sortOrder: 10 });
  await c({ code: "SSS_ER", name: "SSS employer", kind: "employer_contribution", ruleKey: "ph.sss_employer", monthlyBasis: "split", remitAgency: "sss", remitPart: "employer", sortOrder: 10 });
  await c({ code: "SSS_EC", name: "SSS EC", kind: "employer_contribution", ruleKey: "ph.sss_ec", monthlyBasis: "split", remitAgency: "sss", remitPart: "ec", sortOrder: 11 });
  await c({ code: "PHIC_EE", name: "PhilHealth employee", kind: "deduction", ruleKey: "ph.philhealth_employee", preTax: true, monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employee", sortOrder: 11 });
  await c({ code: "PHIC_ER", name: "PhilHealth employer", kind: "employer_contribution", ruleKey: "ph.philhealth_employer", monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employer", sortOrder: 12 });
  // D336: Pag-IBIG, on the monthly basic salary, all in the last period of the month
  await c({ code: "HDMF_EE", name: "Pag-IBIG employee", kind: "deduction", ruleKey: "ph.pagibig_employee", preTax: true, monthlyBasis: "last_period", remitAgency: "pagibig", remitPart: "employee", sortOrder: 12 });
  await c({ code: "HDMF_ER", name: "Pag-IBIG employer", kind: "employer_contribution", ruleKey: "ph.pagibig_employer", monthlyBasis: "last_period", remitAgency: "pagibig", remitPart: "employer", sortOrder: 13 });
  await c({ code: "WHT", name: "Withholding tax", kind: "tax", ruleKey: "ph.bir_withholding_semi_monthly", applyWhen: "not_year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 10 });
  await c({ code: "WHT_YE", name: "Year-end tax adjustment", kind: "tax", ruleKey: "ph.bir_year_end_adjustment", applyWhen: "year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 11 });
});
afterAll(() => ctx.close());

describe("D92: the pack's statutory rules run in a payroll run", () => {
  let first: string;

  it("accepts the rules' variables, and still refuses one payroll cannot supply", async () => {
    const set = await ctx.services.rules.createSet(T(), W.owner, { key: "policy.wants_nonsense", ruleType: "other", name: "Needs an unknown variable (test)" });
    const v = await ctx.services.rules.createVersion(T(), W.owner, set.id, { effectiveFrom: "2020-01-01", body: { variables: [{ name: "shoe_size", type: "number" }], expression: "shoe_size" } });
    await ctx.services.rules.publish(T(), W.approver, v.id);
    await expect(S().createComponent(T(), W.owner, { code: "NOPE", name: "x", kind: "deduction", source: "rule", ruleKey: "policy.wants_nonsense" })).rejects.toMatchObject({ code: "unknown_variable" });
    await expect(S().createComponent(T(), W.owner, { code: "NOPE", name: "x", kind: "earning", source: "rule", ruleKey: "ph.bir_withholding_semi_monthly" })).rejects.toMatchObject({ code: "unknown_variable" }); // taxable_income is not known for an earning
    await expect(S().createComponent(T(), W.owner, { code: "NOPE", name: "x", kind: "tax", source: "rule", ruleKey: "ph.sss_employee", remitAgency: "sss", remitPart: "employee" })).rejects.toMatchObject({ status: 400 }); // an employee part is a deduction, not a tax
  });

  it("first period: contributions on the monthly pay split over the two periods, tax on what is left, the rule version on each line", async () => {
    first = (await S().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" })).id;
    expect(await S().compute(T(), W.officer, first, {})).toMatchObject({ computed: 3, errors: 0 });
    for (const p of [W.emp, W.emp2, W.emp3]) {
      const rows = await lineRows(first, p.empId);
      // 26,100 a month in every pay basis: SSS salary credit 26,000 (circular 2024-006): employee 1,000 + 300, employer 2,000 + 600, EC 30
      expect(amountOf(rows, "SSS_EE"), "SSS employee, half of 1,300").toBe(650);
      expect(amountOf(rows, "SSS_ER"), "SSS employer, half of 2,600").toBe(1300);
      expect(amountOf(rows, "SSS_EC"), "SSS EC, half of 30").toBe(15);
      expect(amountOf(rows, "PHIC_EE"), "PhilHealth is all in the last period of the month").toBe(0);
      expect(amountOf(rows, "HDMF_EE"), "Pag-IBIG is all in the last period of the month").toBe(0);
      expect(rows.find((r) => r.code === "SSS_EE")!.formula_ref).toBe("ph.sss_employee@v1");
      const taxable = rows.filter((r) => r.taxable).reduce((n, r) => n + r.amount, 0) - rows.filter((r) => r.pre_tax).reduce((n, r) => n + r.amount, 0);
      expect(amountOf(rows, "WHT"), "withholding is the semi-monthly table on taxable income").toBe(tax(SEMI, taxable));
      expect(rows.some((r) => r.code === "WHT_YE")).toBe(false);
    }
    const e = (await S().listRunEmployees(T(), W.officer, first)).items.find((x) => x.employeeId === W.emp.empId)!;
    expect(num(e.net)).toBeCloseTo(num(e.gross) - num(e.totalDeductions), 2);
  });

  it("second period of the month: PhilHealth in full, the premium on the monthly basic salary shared equally", async () => {
    await lock(first);
    await W.punches(W.emp, fullDays("2025-03-17", "2025-03-31")); // a full second half, so the person has pay to take contributions from
    const second = (await S().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: "2025-04-05" })).id;
    await S().compute(T(), W.officer, second, {});
    const rows = await lineRows(second, W.emp.empId);
    expect(amountOf(rows, "PHIC_EE"), "26,100 x 5% = 1,305.00, half is 652.50").toBe(652.5);
    expect(amountOf(rows, "PHIC_ER")).toBe(652.5);
    expect(amountOf(rows, "SSS_EE")).toBe(650);
    // D336: 26,100 is over the Maximum Fund Salary of 10,000 (Circular 460): 2% of 10,000 = 200.00 each, and the employee part is pre-tax
    expect(amountOf(rows, "HDMF_EE")).toBe(200);
    expect(amountOf(rows, "HDMF_ER")).toBe(200);
    expect(rows.find((r) => r.code === "HDMF_EE")).toMatchObject({ pre_tax: true, formula_ref: "ph.pagibig_employee@v1" });
    await S().voidRun(T(), W.officer, second, { reason: "test only" });
  });

  it("year end: the adjustment replaces the ordinary withholding, and is the year's tax less what was withheld before", async () => {
    // December 2025 closes the year; the March run (locked above) is this person's year to date
    await W.punches(W.emp, fullDays("2025-12-16", "2025-12-31"));
    const dec = (await S().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-12-16", periodEnd: "2025-12-31", payDate: "2026-01-05" })).id;
    await S().compute(T(), W.officer, dec, {});
    const rows = await lineRows(dec, W.emp.empId);
    expect(rows.some((r) => r.code === "WHT"), "no ordinary withholding in the closing period").toBe(false);
    const before = await lineRows(first, W.emp.empId);
    const ytdTaxable = before.filter((r) => r.taxable).reduce((n, r) => n + r.amount, 0) - before.filter((r) => r.pre_tax).reduce((n, r) => n + r.amount, 0);
    const ytdTax = amountOf(before, "WHT");
    const taxableNow = rows.filter((r) => r.taxable).reduce((n, r) => n + r.amount, 0) - rows.filter((r) => r.pre_tax).reduce((n, r) => n + r.amount, 0);
    const expected = Math.round((tax(ANNUAL, ytdTaxable + taxableNow) - ytdTax) * 100) / 100;
    const got = amountOf(rows, "WHT_YE");
    if (expected === 0) expect(rows.some((r) => r.code === "WHT_YE")).toBe(false);
    else expect(got).toBeCloseTo(expected, 2);
    await S().voidRun(T(), W.officer, dec, { reason: "test only" });
  });

  it("a run in production mode refuses an unverified statutory rule, naming it", async () => {
    await ctx.admin.query(`UPDATE tenant SET production_mode = true WHERE id = $1`, [T()]);
    try {
      await expect(S().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-04-01", periodEnd: "2025-04-15", payDate: "2025-04-20" })).rejects.toMatchObject({ status: 409, code: "unverified_rule" });
    } finally {
      await ctx.admin.query(`UPDATE tenant SET production_mode = false WHERE id = $1`, [T()]);
    }
  });
});
