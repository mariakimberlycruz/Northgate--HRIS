import { describe, expect, it } from "vitest";
import { cutoffProblem, moveOffDay, periodEndingOn, periodsForMonth, type CalendarConfig } from "./calendar.js";

// Sat/Sun are off. Date.UTC weekday: 0 = Sunday.
const weekend = (d: string): boolean => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
const base: CalendarConfig = { frequency: "semi_monthly", cutoffDays: null, rule: "previous_workday", payDayOffset: 0 };

describe("pay calendar (D339)", () => {
  it("moves a weekend cut-off to the Friday before and starts the next period the day after", () => {
    // 15 Nov 2025 is a Saturday; 30 Nov 2025 is a Sunday
    const nov = periodsForMonth(base, "2025-11", weekend);
    expect(nov.map((p) => [p.start, p.end, p.payDate, p.moved])).toEqual([
      ["2025-11-01", "2025-11-14", "2025-11-14", true],
      ["2025-11-15", "2025-11-28", "2025-11-28", true],
    ]);
    const dec = periodsForMonth(base, "2025-12", weekend);
    expect(dec[0]!.start).toBe("2025-11-29"); // the day after November's moved cut-off
    expect(dec[0]!.end).toBe("2025-12-15"); // a Monday: not moved
    expect(dec[0]!.moved).toBe(false);
    expect(dec[0]!.monthStart).toBe("2025-11-29");
  });

  it("leaves weekday cut-offs alone and handles February and 31-day months with the same 30", () => {
    const cfg: CalendarConfig = { ...base, cutoffDays: [15, 30], rule: "none" };
    expect(periodsForMonth(cfg, "2026-02", weekend).map((p) => p.end)).toEqual(["2026-02-15", "2026-02-28"]);
    expect(periodsForMonth(cfg, "2026-01", weekend).map((p) => p.end)).toEqual(["2026-01-15", "2026-01-31"]);
    expect(periodsForMonth(cfg, "2026-01", weekend).every((p) => !p.moved)).toBe(true);
  });

  it("supports the next-workday rule, which can cross a month end", () => {
    const cfg: CalendarConfig = { ...base, rule: "next_workday" };
    const nov = periodsForMonth(cfg, "2025-11", weekend);
    expect(nov[1]!.end).toBe("2025-12-01"); // 30 Nov is a Sunday
    expect(periodsForMonth(cfg, "2025-12", weekend)[0]!.start).toBe("2025-12-02");
    // the period ending 1 Dec still belongs to November and is its last
    const hit = periodEndingOn(cfg, "2025-12-01", weekend)!;
    expect(hit.month).toBe("2025-11");
    expect(hit.isLastOfMonth).toBe(true);
  });

  it("finds the period a run was made for, and null for dates typed by hand", () => {
    const hit = periodEndingOn(base, "2025-11-28", weekend)!;
    expect(hit.month).toBe("2025-11");
    expect(hit.isLastOfMonth).toBe(true);
    expect(hit.monthStart).toBe("2025-11-01");
    expect(periodEndingOn(base, "2025-11-20", weekend)).toBeNull();
  });

  it("takes any list of off days: holidays move a cut-off too, and the pay date follows its own offset", () => {
    const off = (d: string): boolean => weekend(d) || d === "2025-12-15";
    const cfg: CalendarConfig = { ...base, payDayOffset: 3 };
    const dec = periodsForMonth(cfg, "2025-12", off);
    expect(dec[0]!.end).toBe("2025-12-12"); // Monday 15 Dec is a holiday, so the cut-off goes back past the weekend to Friday
    expect(dec[0]!.payDate).toBe("2025-12-12"); // Fri + 3 days lands on the holiday Monday, which is moved back as well
  });

  it("works for a monthly group and for custom cut-off days", () => {
    const monthly: CalendarConfig = { frequency: "monthly", cutoffDays: null, rule: "previous_workday", payDayOffset: 0 };
    const p = periodsForMonth(monthly, "2025-11", weekend);
    expect(p).toHaveLength(1);
    expect(p[0]!.end).toBe("2025-11-28");
    const custom: CalendarConfig = { frequency: "semi_monthly", cutoffDays: [10, 25], rule: "none", payDayOffset: 5 };
    const c = periodsForMonth(custom, "2026-03", weekend);
    expect(c.map((x) => [x.start, x.end, x.payDate])).toEqual([["2026-02-26", "2026-03-10", "2026-03-15"], ["2026-03-11", "2026-03-25", "2026-03-30"]]);
    // a last cut-off below 28 is literal, so the periods still join up day by day (March starts on 26 Feb)
    expect(periodsForMonth({ ...custom, cutoffDays: [10, 25] }, "2026-03", weekend)[1]!.end).toBe("2026-03-25");
  });

  it("never loops when every day is off, and validates cut-off lists", () => {
    expect(moveOffDay("2025-11-30", "previous_workday", () => true)).toBe("2025-11-30");
    expect(cutoffProblem("semi_monthly", [15, 30])).toBeNull();
    expect(cutoffProblem("monthly", [31])).toBeNull();
    expect(cutoffProblem("semi_monthly", [15])).not.toBeNull();
    expect(cutoffProblem("semi_monthly", [20, 15])).not.toBeNull();
    expect(cutoffProblem("monthly", [0])).not.toBeNull();
    expect(cutoffProblem("semi_monthly", [29, 31])).not.toBeNull();
  });
});
