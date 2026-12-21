/**
 * Pay calendar (D339): the cut-off days of a pay group, moved off non-working days by the group's own rule, and the pay periods that follow.
 * Pure date arithmetic on YYYY-MM-DD strings. Which days are non-working (rest days, holidays) is handed in, never assumed.
 *
 * A cut-off day of 28 or more in the LAST position means "end of the month" whatever the month's length (so 30 covers February and
 * 31-day months alike). Any other cut-off day is literal, and is clamped to the month's last day.
 */
import { addDays } from "./calc.js";

export type WeekendRule = "none" | "previous_workday" | "next_workday";
export type DeductionTiming = "each_period" | "last_period_of_month";

export interface CalendarConfig {
  frequency: "monthly" | "semi_monthly";
  /** Ascending cut-off days of the month; null = the default for the frequency (15 and month end, or month end). */
  cutoffDays: number[] | null;
  rule: WeekendRule;
  /** Days between the (moved) cut-off and the pay date; the pay date is then moved off a non-working day by the same rule. */
  payDayOffset: number;
}

export interface PayPeriod {
  /** The month the cut-off belongs to, before any move (YYYY-MM). */
  month: string;
  /** 1-based position in the month. */
  index: number;
  count: number;
  start: string;
  end: string;
  /** The cut-off date before it was moved. */
  nominalEnd: string;
  payDate: string;
  moved: boolean;
  isLastOfMonth: boolean;
  /** First day of the month's first period (where the month's attendance deductions start). */
  monthStart: string;
}

export const defaultCutoffs = (frequency: "monthly" | "semi_monthly"): number[] => (frequency === "monthly" ? [31] : [15, 31]);

/** Checks a list of cut-off days against the frequency; returns the problem or null. */
export function cutoffProblem(frequency: "monthly" | "semi_monthly", days: number[]): string | null {
  const want = frequency === "monthly" ? 1 : 2;
  if (days.length !== want) return frequency === "monthly" ? "A monthly pay group has one cut-off day." : "A twice-a-month pay group has two cut-off days.";
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) return "Cut-off days are whole numbers from 1 to 31.";
  for (let i = 1; i < days.length; i++) if (days[i]! <= days[i - 1]!) return "Cut-off days must be in ascending order, each different.";
  if (days.length === 2 && days[0]! >= 28) return "The first cut-off day must be before the month end.";
  return null;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const lastDay = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();
const monthOf = (date: string): { y: number; m: number } => ({ y: Number(date.slice(0, 4)), m: Number(date.slice(5, 7)) });
const shiftMonth = (y: number, m: number, by: number): { y: number; m: number } => {
  const t = y * 12 + (m - 1) + by;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
};

/** Moves a date off non-working days by the rule (at most 31 steps, so a calendar with every day off cannot loop). */
export function moveOffDay(date: string, rule: WeekendRule, isOff: (d: string) => boolean): string {
  if (rule === "none") return date;
  const step = rule === "previous_workday" ? -1 : 1;
  let d = date;
  for (let i = 0; i < 31 && isOff(d); i++) d = addDays(d, step);
  return isOff(d) ? date : d;
}

function nominalEnds(cfg: CalendarConfig, y: number, m: number): string[] {
  const days = cfg.cutoffDays ?? defaultCutoffs(cfg.frequency);
  const ld = lastDay(y, m);
  return days.map((d, i) => `${y}-${pad(m)}-${pad(i === days.length - 1 && d >= 28 ? ld : Math.min(d, ld))}`);
}

/** The moved end of the last period of a month: where the next month's first period starts after. */
function lastEnd(cfg: CalendarConfig, y: number, m: number, isOff: (d: string) => boolean): string {
  const ends = nominalEnds(cfg, y, m);
  return moveOffDay(ends[ends.length - 1]!, cfg.rule, isOff);
}

/** The pay periods whose cut-off belongs to the given month. */
export function periodsForMonth(cfg: CalendarConfig, month: string, isOff: (d: string) => boolean): PayPeriod[] {
  const { y, m } = monthOf(`${month}-01`);
  const prev = shiftMonth(y, m, -1);
  const ends = nominalEnds(cfg, y, m);
  let start = addDays(lastEnd(cfg, prev.y, prev.m, isOff), 1);
  const monthStart = start;
  return ends.map((nominal, i) => {
    let end = moveOffDay(nominal, cfg.rule, isOff);
    if (end < start) end = start; // cut-off days too close together to move: keep the period at least one day
    const pay = moveOffDay(addDays(end, cfg.payDayOffset), cfg.rule, isOff);
    const p: PayPeriod = { month, index: i + 1, count: ends.length, start, end, nominalEnd: nominal, payDate: pay, moved: end !== nominal, isLastOfMonth: i === ends.length - 1, monthStart };
    start = addDays(end, 1);
    return p;
  });
}

/** The period that ends on the given date, found among the months around it; null when the dates were not made from the calendar. */
export function periodEndingOn(cfg: CalendarConfig, periodEnd: string, isOff: (d: string) => boolean): PayPeriod | null {
  const { y, m } = monthOf(periodEnd);
  for (const by of [0, -1, 1]) {
    const t = shiftMonth(y, m, by);
    const hit = periodsForMonth(cfg, `${t.y}-${pad(t.m)}`, isOff).find((p) => p.end === periodEnd);
    if (hit) return hit;
  }
  return null;
}

/** The days to look at when asking which days are off, around a month: its neighbours too, because a move can cross a month end. */
export function monthWindow(month: string): { from: string; to: string } {
  return { from: addDays(`${month}-01`, -12), to: addDays(`${month}-28`, 20) };
}
