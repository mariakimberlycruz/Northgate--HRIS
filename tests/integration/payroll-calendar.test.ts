import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// D339: the pay calendar of a pay group (cut-offs moved off weekends) and attendance deductions taken in the last payroll of the month.
// Synthetic world from payroll-helpers.ts, all figures made up. March 2025: the 15th is a Saturday, the 31st a Monday.
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "paycal");
});
afterAll(() => ctx.close());

const codes = async (runId: string, employeeId: string) =>
  Object.fromEntries((await P().listLines(T(), W.officer, runId, { employeeId })).lines.map((l) => [l.componentCode, l.amount]));
const normal = (d: string): Array<[string, string, "in" | "out"]> => [[d, "08:00", "in"], [d, "17:00", "out"]];

describe("pay calendar", () => {
  it("lists the periods with a weekend cut-off moved to the Friday before, and the next period starting the day after", async () => {
    // before any setting: the plain 15th and month end
    const plain = (await P().groupPeriods(T(), W.officer, W.groupId, { from: "2025-03", count: 1 })).items;
    expect(plain.map((p) => [p["periodStart"], p["periodEnd"], p["moved"]])).toEqual([["2025-03-01", "2025-03-15", false], ["2025-03-16", "2025-03-31", false]]);

    await P().updateGroup(T(), W.owner, W.groupId, { cutoffWeekendRule: "previous_workday" });
    const moved = (await P().groupPeriods(T(), W.officer, W.groupId, { from: "2025-03", count: 2 })).items;
    expect(moved.slice(0, 2).map((p) => [p["periodStart"], p["periodEnd"], p["nominalEnd"], p["moved"], p["lastOfMonth"]])).toEqual([
      ["2025-03-01", "2025-03-14", "2025-03-15", true, false],
      ["2025-03-15", "2025-03-31", "2025-03-31", false, true],
    ]);
    // April: 15 is a Tuesday, 30 a Wednesday
    expect(moved.slice(2).map((p) => [p["periodStart"], p["periodEnd"]])).toEqual([["2025-04-01", "2025-04-15"], ["2025-04-16", "2025-04-30"]]);
  });

  it("takes the company's rest days and, when asked, holidays; custom cut-off days and a pay date offset", async () => {
    await P().updateGroup(T(), W.owner, W.groupId, { cutoffDays: [10, 25], cutoffWeekendRule: "next_workday", payDayOffset: 2 });
    const p = (await P().groupPeriods(T(), W.officer, W.groupId, { from: "2025-03", count: 1 })).items;
    // 10 March 2025 is a Monday, 25 March a Tuesday: not moved; pay dates 2 days after
    expect(p.map((x) => [x["periodEnd"], x["payDate"]])).toEqual([["2025-03-10", "2025-03-12"], ["2025-03-25", "2025-03-27"]]);
    await ctx.admin.query(`INSERT INTO holiday (id, tenant_id, holiday_date, name, day_type) VALUES (gen_random_uuid(), $1, '2025-03-10', 'Test holiday', 'special_nonworking')`, [T()]);
    await P().updateGroup(T(), W.owner, W.groupId, { cutoffSkipHolidays: true });
    const h = (await P().groupPeriods(T(), W.officer, W.groupId, { from: "2025-03", count: 1 })).items;
    expect(h[0]).toMatchObject({ periodEnd: "2025-03-11", nominalEnd: "2025-03-10", moved: true });
    await ctx.admin.query(`DELETE FROM holiday WHERE tenant_id = $1`, [T()]);
  });

  it("refuses cut-off days that do not fit the frequency, and a change by someone who may not manage payroll", async () => {
    await expect(P().updateGroup(T(), W.owner, W.groupId, { cutoffDays: [15] })).rejects.toMatchObject({ status: 400 });
    await expect(P().updateGroup(T(), W.owner, W.groupId, { cutoffDays: [20, 10] })).rejects.toMatchObject({ status: 400 });
    await expect(P().updateGroup(T(), W.emp.principal, W.groupId, { payDayOffset: 1 })).rejects.toMatchObject({ status: 403 });
    await expect(P().createGroup(T(), W.owner, { code: "BAD", name: "Bad", frequency: "monthly", hoursPerDay: "8", cutoffDays: [15, 30] })).rejects.toMatchObject({ status: 400 });
    const monthly = await P().createGroup(T(), W.owner, { code: "MON", name: "Monthly", frequency: "monthly", hoursPerDay: "8", cutoffDays: [30], cutoffWeekendRule: "previous_workday" });
    const items = (await P().groupPeriods(T(), W.officer, monthly.id, { from: "2025-11", count: 1 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ periodStart: "2025-11-01", periodEnd: "2025-11-28", moved: true }); // 30 Nov 2025 is a Sunday
  });
});

describe("late, undertime and absence in the last payroll of the month", () => {
  let first: string;
  let last: string;
  beforeAll(async () => {
    await P().updateGroup(T(), W.owner, W.groupId, { cutoffDays: null, cutoffWeekendRule: "previous_workday", payDayOffset: 0, cutoffSkipHolidays: false, deductionTiming: "last_period_of_month" });
    // the second half of March: every weekday present, except 18 March when the monthly person is 30 minutes late
    const days = ["17", "18", "19", "20", "21", "24", "25", "26", "27", "28", "31"];
    for (const who of [W.emp2, W.emp3]) await W.punches(who, days.flatMap((d) => normal(`2025-03-${d}`)));
    await W.punches(W.emp, days.flatMap((d) => (d === "18" ? [["2025-03-18", "08:30", "in"], ["2025-03-18", "17:00", "out"]] as Array<[string, string, "in" | "out"]> : normal(`2025-03-${d}`))));
  });

  it("takes nothing in the first period of the month, and says why the period is not the last", async () => {
    const run = await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-14", payDate: "2025-03-14" });
    first = run.id;
    expect((await P().compute(T(), W.officer, first, {})).errors).toBe(0);
    const l = await codes(first, W.emp.empId);
    expect(l["BASIC"]).toBeDefined();
    expect(l["ABSENCE"]).toBeUndefined();
    expect(l["LATE"]).toBeUndefined();
    expect(l["UNDERTIME"]).toBeUndefined();
    const [r] = (await ctx.admin.query(`SELECT period_month, month_last, to_char(month_start,'YYYY-MM-DD') AS ms, deduction_timing FROM payroll_run WHERE id = $1`, [first])).rows;
    expect(r).toMatchObject({ period_month: "2025-03", month_last: false, ms: "2025-03-01", deduction_timing: "last_period_of_month" });
  });

  it("takes the whole month's late, undertime and absence in the last period", async () => {
    const run = await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-15", periodEnd: "2025-03-31", payDate: "2025-03-31" });
    last = run.id;
    expect((await P().compute(T(), W.officer, last, {})).errors).toBe(0);
    const l = await codes(last, W.emp.empId);
    // first half: 1 absence (1200), 30 minutes late (75), 1 hour short (150); second half: 30 minutes late (75)
    expect(l["ABSENCE"]).toBe("-1200.00");
    expect(l["LATE"]).toBe("-150.00");
    expect(l["UNDERTIME"]).toBe("-150.00");
    const [r] = (await ctx.admin.query(`SELECT month_last, to_char(month_start,'YYYY-MM-DD') AS ms FROM payroll_run WHERE id = $1`, [last])).rows;
    expect(r).toMatchObject({ month_last: true, ms: "2025-03-01" });
  });

  it("a locked run is still checked the way it was computed, even after the group's timing changes", async () => {
    await P().review(T(), W.officer, last, {});
    await P().approve(T(), W.approver, last);
    await P().lock(T(), W.approver, last);
    await P().updateGroup(T(), W.owner, W.groupId, { deductionTiming: "each_period", cutoffWeekendRule: "none" });
    const v = await P().verifyLocked(T(), W.officer, last);
    expect(v).toMatchObject({ employees: 3, matched: 3, mismatches: [] });
    const [r] = (await ctx.admin.query(`SELECT deduction_timing FROM payroll_run WHERE id = $1`, [last])).rows;
    expect(r.deduction_timing).toBe("last_period_of_month");
  });

  it("each-period groups are unchanged: the period's own deductions", async () => {
    await P().voidRun(T(), W.officer, first, { reason: "test: back to deducting every period" });
    const run = await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-14", payDate: "2025-03-14" });
    await P().compute(T(), W.officer, run.id, {});
    const l = await codes(run.id, W.emp.empId);
    expect(l["ABSENCE"]).toBe("-1200.00");
    expect(l["LATE"]).toBe("-75.00");
    expect(l["UNDERTIME"]).toBe("-150.00");
  });
});
