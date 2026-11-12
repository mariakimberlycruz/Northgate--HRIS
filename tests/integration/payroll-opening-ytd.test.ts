import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";
import { platformSetup } from "./rules-helpers";
import { loadManifest } from "../golden/ph/pack";

// The opening year-to-date import (go-live gate gap): a company that starts part-way through a year brings the taxable income and tax
// already withheld by its previous payroll, so annualised withholding is right from the first run. The opening figures here are
// made up for the tests; the expected tax is worked from the annual table as printed (RR 11-2018, the same table the wiring test uses),
// not read back from the code. Synthetic data only.
let ctx: TestContext;
let W: PayrollWorld;
const S = () => ctx.services.payroll;
const T = () => W.T.tenantId;
const ANNUAL: Array<[number, number, number, number]> = [[0, 0, 0, 0], [250000, 0, 0.15, 250000], [400000, 22500, 0.2, 400000], [800000, 102500, 0.25, 800000], [2000000, 402500, 0.3, 2000000], [8000000, 2202500, 0.35, 8000000]];
const annualTax = (x: number): number => {
  const row = [...ANNUAL].reverse().find((r) => x >= r[0])!;
  return Math.round((row[1] + (x - row[3]) * row[2]) * 100) / 100;
};
const q = async (sql: string, args: unknown[]) => (await ctx.admin.query(sql, args)).rows;
const lineRows = (runId: string, employeeId: string) => q(`SELECT component_code AS code, amount::float AS amount, taxable, pre_tax FROM payroll_line WHERE run_id = $1 AND employee_id = $2 ORDER BY seq`, [runId, employeeId]);
const sum = (rows: Array<{ code: string; amount: number }>, code: string) => rows.filter((r) => r.code === code).reduce((n, r) => n + r.amount, 0);
const weekdays = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) out.push(d.toISOString().slice(0, 10));
  }
  return out;
};
const fullDays = (from: string, to: string): Array<[string, string, "in" | "out"]> => weekdays(from, to).flatMap((d) => [[d, "08:00", "in"], [d, "17:00", "out"]] as Array<[string, string, "in" | "out"]>);
const noOf = async (empId: string) => (await q(`SELECT employee_no FROM employee WHERE id = $1`, [empId]))[0].employee_no as string;
const row = (employeeNo: string, over: Record<string, unknown> = {}) => ({ employeeNo, taxYear: 2025, throughDate: "2025-11-30", taxableIncome: "600000.00", taxWithheld: "62000.00", ...over });
const load = (rows: unknown[], extra: Record<string, unknown> = {}, who = W.officer) => S().importOpeningYtd(T(), who, { source: "Previous provider payroll register, January to November 2025 (test)", rows, ...extra });

let no1: string, no2: string;
let dec: string;

beforeAll(async () => {
  ctx = await createTestContext();
  const P = await platformSetup(ctx);
  W = await payrollWorld(ctx, "opening", { rules: false });
  await ctx.services.countryPacks.install(T(), P.admin1.principal, loadManifest());
  await ctx.services.countryPacks.publish(T(), P.admin2.principal, "ph", "v1");
  const c = (o: Record<string, unknown>) => S().createComponent(T(), W.owner, { source: "rule", ...o });
  await c({ code: "WHT", name: "Withholding tax", kind: "tax", ruleKey: "ph.bir_withholding_semi_monthly", applyWhen: "not_year_end", sortOrder: 10 });
  await c({ code: "WHT_YE", name: "Year-end tax adjustment", kind: "tax", ruleKey: "ph.bir_year_end_adjustment", applyWhen: "year_end", sortOrder: 11 });
  no1 = await noOf(W.emp.empId);
  no2 = await noOf(W.emp2.empId);
  await W.punches(W.emp, fullDays("2025-12-16", "2025-12-31"));
  dec = (await S().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-12-16", periodEnd: "2025-12-31", payDate: "2026-01-05" })).id;
});
afterAll(() => ctx.close());

describe("who may load it, and what is refused", () => {
  it("a payroll officer may; HR, an approver and an employee may not; another company's principal sees nothing", async () => {
    for (const who of [W.hr, W.approver, W.emp.principal]) await expect(load([row(no1)], {}, who)).rejects.toMatchObject({ status: 403 });
    for (const who of [W.hr, W.emp.principal]) await expect(S().listOpeningYtd(T(), who, {})).rejects.toMatchObject({ status: 403 });
    await expect(S().listOpeningYtd(T(), W.approver, {})).resolves.toMatchObject({ items: [] }); // an approver may read payroll, not load it
    const other = await ctx.newTenant("opening-other");
    const p = await ctx.services.access.loadPrincipal(other.tenantId, (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1`, [other.tenantId])).rows[0].id);
    await expect(S().listOpeningYtd(T(), p, {})).rejects.toMatchObject({ status: 403 });
  });

  it("is all or nothing: every bad row is named and not one row is written", async () => {
    const bad = [
      row(no1), // fine
      row("NO-SUCH-PERSON"),
      row(no2, { throughDate: "2024-12-31" }), // outside the tax year
      row(no2, { taxableIncome: "-1" }),
      row(no2, { taxWithheld: "abc" }),
      row(no1), // the same person and year twice in one file
      row(no2, { throughDate: "2025-02-30" }), // not a real date
    ];
    const err: any = await load(bad).catch((e) => e);
    expect(err.status).toBe(422);
    expect(err.code).toBe("opening_ytd_invalid");
    const rows = err.details.errors.map((e: any) => e.row).sort();
    expect(rows).toEqual([2, 3, 4, 5, 6, 7]); // rows are numbered from 1; row 1 is fine
    expect((await q(`SELECT count(*)::int AS n FROM payroll_opening_ytd WHERE tenant_id = $1`, [T()]))[0].n).toBe(0);
  });

  it("refuses unknown fields, a missing or too-short source, no rows, and too many rows", async () => {
    await expect(S().importOpeningYtd(T(), W.officer, { source: "Register (test)", rows: [{ ...row(no1), tenantId: "x" }] })).rejects.toMatchObject({ status: 400 });
    await expect(S().importOpeningYtd(T(), W.officer, { rows: [row(no1)] })).rejects.toMatchObject({ status: 400 });
    await expect(S().importOpeningYtd(T(), W.officer, { source: "ab", rows: [row(no1)] })).rejects.toMatchObject({ status: 400 });
    await expect(S().importOpeningYtd(T(), W.officer, { source: "Register (test)", rows: [] })).rejects.toMatchObject({ status: 400 });
    await expect(S().importOpeningYtd(T(), W.officer, { source: "Register (test)", rows: Array.from({ length: 5001 }, () => row(no1)) })).rejects.toMatchObject({ status: 400 });
  });
});

describe("loading, listing and replacing", () => {
  it("a dry run checks everything and writes nothing", async () => {
    const r = await load([row(no1)], { dryRun: true });
    expect(r).toMatchObject({ dryRun: true, rows: 1, created: 1, replaced: 0 });
    expect((await q(`SELECT count(*)::int AS n FROM payroll_opening_ytd WHERE tenant_id = $1`, [T()]))[0].n).toBe(0);
  });

  it("loads, lists, and audits the fact of the load without the amounts", async () => {
    const r = await load([row(no1)]);
    expect(r).toMatchObject({ dryRun: false, rows: 1, created: 1, replaced: 0 });
    const list = await S().listOpeningYtd(T(), W.officer, { taxYear: 2025 });
    expect(list.items).toEqual([expect.objectContaining({ employeeId: W.emp.empId, employeeNo: no1, taxYear: 2025, throughDate: "2025-11-30", taxableIncome: "600000.0000", taxWithheld: "62000.0000" })]);
    const audit = await q(`SELECT actor_user_id, after FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_opening_ytd.load' AND entity_id = $2`, [T(), W.emp.empId]);
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_user_id).toBe(W.officer.userId);
    expect(JSON.stringify(audit[0].after)).not.toMatch(/600000|62000/);
    expect(audit[0].after).toMatchObject({ taxYear: 2025, throughDate: "2025-11-30", replaced: false });
  });
});

describe("what it does to a run", () => {
  it("year-end withholding counts the opening figures: the year's tax on opening plus this period, less the tax already withheld", async () => {
    expect(await S().compute(T(), W.officer, dec, {})).toMatchObject({ errors: 0 });
    const rows = await lineRows(dec, W.emp.empId);
    const taxableNow = rows.filter((r) => r.taxable).reduce((n, r) => n + r.amount, 0) - rows.filter((r) => r.pre_tax).reduce((n, r) => n + r.amount, 0);
    const expected = Math.round((annualTax(600000 + taxableNow) - 62000) * 100) / 100;
    expect(expected).toBeGreaterThan(0);
    expect(sum(rows, "WHT_YE")).toBeCloseTo(expected, 2);
    // a person with no opening figures is worked out from this system's own history only, as before
    const rows2 = await lineRows(dec, W.emp2.empId);
    const taxable2 = rows2.filter((r) => r.taxable).reduce((n, r) => n + r.amount, 0) - rows2.filter((r) => r.pre_tax).reduce((n, r) => n + r.amount, 0);
    const exp2 = Math.round(annualTax(taxable2) * 100) / 100;
    if (exp2 === 0) expect(rows2.some((r) => r.code === "WHT_YE")).toBe(false);
    else expect(sum(rows2, "WHT_YE")).toBeCloseTo(exp2, 2);
  });

  it("replacing the figures changes the next compute (it is not skipped as unchanged), keeps the old row as history, and says it replaced", async () => {
    expect(await S().compute(T(), W.officer, dec, {})).toMatchObject({ computed: 0, skipped: 3 }); // nothing changed
    const r = await load([row(no1, { taxableIncome: "700000.00", taxWithheld: "80000.00" })]);
    expect(r).toMatchObject({ created: 0, replaced: 1 });
    expect(await S().compute(T(), W.officer, dec, {})).toMatchObject({ computed: 1, skipped: 2 });
    const rows = await lineRows(dec, W.emp.empId);
    const taxableNow = rows.filter((x) => x.taxable).reduce((n, x) => n + x.amount, 0) - rows.filter((x) => x.pre_tax).reduce((n, x) => n + x.amount, 0);
    expect(sum(rows, "WHT_YE")).toBeCloseTo(Math.round((annualTax(700000 + taxableNow) - 80000) * 100) / 100, 2);
    const history = await q(`SELECT taxable_income::float AS t, deleted_at IS NOT NULL AS gone FROM payroll_opening_ytd WHERE employee_id = $1 ORDER BY created_at`, [W.emp.empId]);
    expect(history).toEqual([{ t: 600000, gone: true }, { t: 700000, gone: false }]);
    expect((await q(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_opening_ytd.load' AND entity_id = $2 ORDER BY seq`, [T(), W.emp.empId])).map((a) => a.after.replaced)).toEqual([false, true]);
  });

  it("figures that cover the run's own period are refused for that person (they would count the same pay twice); the others go on", async () => {
    await load([row(no1, { throughDate: "2025-12-20" })]); // the run starts 16 December
    const r = await S().compute(T(), W.officer, dec, {});
    expect(r).toMatchObject({ errors: 1 });
    const bad = (await S().listRunEmployees(T(), W.officer, dec)).items.find((x) => x.employeeId === W.emp.empId)!;
    expect(bad.status).toBe("error");
    expect(String(bad.error)).toMatch(/opening/i);
    await load([row(no1, { throughDate: "2025-12-15" })]); // up to the day before is fine
    expect(await S().compute(T(), W.officer, dec, {})).toMatchObject({ errors: 0 });
  });
});

describe("once a run is locked", () => {
  it("the recompute check still matches, the person's opening figures for that year can no longer be changed, another year can", async () => {
    await S().review(T(), W.officer, dec, {});
    await S().approve(T(), W.approver, dec);
    await S().lock(T(), W.approver, dec);
    expect(await S().verifyLocked(T(), W.officer, dec)).toMatchObject({ employees: 3, matched: 3, mismatches: [] });
    await expect(load([row(no1, { taxableIncome: "1.00" })])).rejects.toMatchObject({ status: 422 });
    const err: any = await load([row(no1, { taxableIncome: "1.00" })]).catch((e) => e);
    expect(err.details.errors[0].message).toMatch(/locked/i);
    // the database refuses it too, whoever asks
    await expect(ctx.admin.query(`UPDATE payroll_opening_ytd SET taxable_income = 1 WHERE employee_id = $1`, [W.emp.empId])).rejects.toThrow(/locked/i);
    await expect(ctx.admin.query(`DELETE FROM payroll_opening_ytd WHERE employee_id = $1`, [W.emp.empId])).rejects.toThrow();
    // another tax year is not affected; and the verify result is unchanged by it
    expect(await load([row(no1, { taxYear: 2026, throughDate: "2026-01-31" })])).toMatchObject({ created: 1 });
    expect(await S().verifyLocked(T(), W.officer, dec)).toMatchObject({ matched: 3, mismatches: [] });
  });
});
