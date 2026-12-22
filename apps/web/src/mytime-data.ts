// Pure helpers behind the "My time" dashboard: turn raw punches into one row per day (first time in, last time out, in Manila time),
// pick the hour range the chart should show, and spot the company's offset leave type. No fetching here, so it is easy to test.

export interface RawPunch {
  id: string;
  direction: string; // "in" | "out"
  punchedAt: string; // ISO instant
  /** where the person was when they punched on the web or phone (D355); not part of the day's figures */
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus?: string | null;
}
export interface PunchDay {
  date: string; // YYYY-MM-DD in Manila
  timeIn: string | null; // ISO of the first "in"
  timeOut: string | null; // ISO of the last "out" after the first "in"
  inMin: number | null; // minutes after midnight, Manila
  outMin: number | null;
  punches: number;
}

const DAY = 86_400_000;
const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Manila" });

export const manilaDate = (iso: string): string => dateFmt.format(new Date(iso));
export const manilaMinutes = (iso: string): number => {
  const [h = "0", m = "0"] = timeFmt.format(new Date(iso)).split(":");
  return (Number(h) % 24) * 60 + Number(m);
};
export const addDays = (isoDate: string, n: number): string => new Date(Date.parse(`${isoDate}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** Every date from `from` to `to`, inclusive, oldest first. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** One row per date in the range. A day with only a time in (still at work, or a missed time out) has timeOut null. */
export function punchDays(punches: RawPunch[], from: string, to: string): PunchDay[] {
  const byDate = new Map<string, RawPunch[]>();
  for (const p of punches) {
    const d = manilaDate(p.punchedAt);
    byDate.set(d, [...(byDate.get(d) ?? []), p]);
  }
  return datesBetween(from, to).map((date) => {
    const list = [...(byDate.get(date) ?? [])].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
    const firstIn = list.find((p) => p.direction === "in") ?? null;
    const lastOut = firstIn ? ([...list].reverse().find((p) => p.direction === "out" && p.punchedAt > firstIn.punchedAt) ?? null) : null;
    return {
      date,
      timeIn: firstIn?.punchedAt ?? null,
      timeOut: lastOut?.punchedAt ?? null,
      inMin: firstIn ? manilaMinutes(firstIn.punchedAt) : null,
      outMin: lastOut ? manilaMinutes(lastOut.punchedAt) : null,
      punches: list.length,
    };
  });
}

/** The hours the chart shows: the punches plus an hour either side, on even hours, at least 8 hours tall; 06:00-20:00 with no data. */
export function hourRange(days: PunchDay[]): { start: number; end: number } {
  const mins = days.flatMap((d) => [d.inMin, d.outMin]).filter((m): m is number => m !== null);
  if (mins.length === 0) return { start: 6, end: 20 };
  let start = Math.max(0, Math.floor((Math.min(...mins) - 60) / 120) * 2);
  let end = Math.min(24, Math.ceil((Math.max(...mins) + 60) / 120) * 2);
  while (end - start < 8) {
    if (start > 0) start -= 2;
    if (end - start < 8 && end < 24) end += 2;
  }
  return { start, end };
}

/** Monday of the week that holds `isoDate`. */
export const mondayOf = (isoDate: string): string => {
  const dow = new Date(`${isoDate}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(isoDate, -((dow + 6) % 7));
};

/** Is this leave type the company's offset (time off in exchange for extra hours worked)? Matched by name or code. */
export const isOffsetType = (t: { name: string; code?: string; earnedFromOvertime?: boolean }): boolean =>
  // the type HR marked as earned from overtime (D270); servers before it only have the name to go by
  t.earnedFromOvertime !== undefined && t.earnedFromOvertime ? true : /\boffset\b|\bcto\b|compensatory|time off in lieu|\btoil\b/i.test(`${t.name} ${t.code ?? ""}`);

export const hm = (n: number): string => `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`;

/** A team member's state on one day, for the manager's "Team time in / time out" card. */
export type TeamState = "in" | "out" | "none" | "missing-out";
export interface TeamDay {
  state: TeamState; // in: clocked in now (today only); out: last punch is a time out; none: no punches; missing-out: a past day that ended on a time in
  timeIn: string | null; // ISO of the first "in"
  timeOut: string | null; // ISO of the last "out" after the first "in"
  workedMin: number | null; // first time in to last time out, null until both exist
  punches: RawPunch[]; // every punch of the day, oldest first
}

export function teamDay(punches: RawPunch[], isToday: boolean): TeamDay {
  const list = [...punches].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  const firstIn = list.find((p) => p.direction === "in") ?? null;
  const lastOut = firstIn ? ([...list].reverse().find((p) => p.direction === "out" && p.punchedAt > firstIn.punchedAt) ?? null) : null;
  const last = list[list.length - 1];
  const state: TeamState = !last ? "none" : last.direction === "in" ? (isToday ? "in" : "missing-out") : "out";
  const workedMin = firstIn && lastOut ? Math.max(0, Math.round((Date.parse(lastOut.punchedAt) - Date.parse(firstIn.punchedAt)) / 60_000)) : null;
  return { state, timeIn: firstIn?.punchedAt ?? null, timeOut: lastOut?.punchedAt ?? null, workedMin, punches: list };
}

export const TEAM_STATE_LABEL: Record<TeamState, string> = { in: "Clocked in", out: "Clocked out", none: "No time in", "missing-out": "No time out" };
