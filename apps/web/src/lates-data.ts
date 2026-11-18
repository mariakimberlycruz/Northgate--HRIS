// Pure helpers behind "Late arrivals" on the employee's Home page (D198): which days were late in a month, by how much, the time the
// person came in, and the count per month. From the attendance days the server worked out (late minutes after the shift's grace
// period) and the person's own punches. No fetching here, so it is easy to test.

import { manilaDate, type RawPunch } from "./mytime-data";

export interface LateDay {
  workDate: string;
  lateMinutes: number;
}
export interface LateRow {
  date: string; // YYYY-MM-DD
  minutes: number;
  timeIn: string | null; // ISO of the first time in that day
}
export interface LateMonth {
  month: string; // YYYY-MM
  count: number;
  minutes: number;
}

export const monthOf = (isoDate: string): string => isoDate.slice(0, 7);
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
/** First and last day of a month, the last capped at `today` for the current month. */
export function monthRange(month: string, today: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { from: `${month}-01`, to: last < today ? last : today };
}

/** The late days of one month, newest first, with the first time in of each. */
export function lateRows(days: LateDay[], punches: RawPunch[], month: string): LateRow[] {
  const firstIn = new Map<string, string>();
  for (const p of [...punches].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt))) {
    if (p.direction !== "in") continue;
    const d = manilaDate(p.punchedAt);
    if (!firstIn.has(d)) firstIn.set(d, p.punchedAt);
  }
  return days
    .filter((d) => d.lateMinutes > 0 && monthOf(d.workDate) === month)
    .sort((a, b) => b.workDate.localeCompare(a.workDate))
    .map((d) => ({ date: d.workDate, minutes: d.lateMinutes, timeIn: firstIn.get(d.workDate) ?? null }));
}

/** Times late and minutes late for each of the given months, oldest first. */
export function lateByMonth(days: LateDay[], months: string[]): LateMonth[] {
  return months.map((month) => {
    const late = days.filter((d) => d.lateMinutes > 0 && monthOf(d.workDate) === month);
    return { month, count: late.length, minutes: late.reduce((n, d) => n + d.lateMinutes, 0) };
  });
}

export const monthName = (month: string, long = true): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-PH", { month: long ? "long" : "short", year: long ? "numeric" : undefined, timeZone: "UTC" });
};
