// The figures behind the Operations overview, worked out from what the existing API returns. Pure, so it is unit tested.

export interface Day {
  employeeId: string;
  workDate: string;
  status: string; // present | absent | leave | holiday | restday | incomplete
  dayType: string;
  restDay: boolean;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otMinutesAvailable: number;
  otMinutesApproved: number;
  ndMinutes: number;
  locked: boolean;
}

/** What needs a person's eye in a day: said in words, never by colour alone (same as the web app). */
export function flagsOf(d: Day): string[] {
  const f: string[] = [];
  if (d.status === "incomplete") f.push("Missing punch");
  if (d.lateMinutes > 0) f.push(`Late ${d.lateMinutes} min`);
  if (d.undertimeMinutes > 0) f.push(`Left early ${d.undertimeMinutes} min`);
  if (d.otMinutesAvailable > d.otMinutesApproved) f.push("Overtime available");
  if (d.ndMinutes > 0) f.push("Night work");
  if (d.status === "absent") f.push("Absent");
  return f;
}

export interface AttendanceSummary {
  present: number;
  late: number;
  onLeave: number;
  absent: number;
  incomplete: number;
  flagged: number;
}
/** "Present now" counts everyone who has worked or punched in today (late people are present, and also counted as late). */
export function summarise(days: Day[]): AttendanceSummary {
  const s: AttendanceSummary = { present: 0, late: 0, onLeave: 0, absent: 0, incomplete: 0, flagged: 0 };
  for (const d of days) {
    if (d.status === "present" || d.status === "incomplete") s.present++;
    if (d.status === "incomplete") s.incomplete++;
    if (d.lateMinutes > 0) s.late++;
    if (d.status === "leave") s.onLeave++;
    if (d.status === "absent") s.absent++;
    if (flagsOf(d).length > 0) s.flagged++;
  }
  return s;
}

export type ExceptionKind = "MISSING PUNCH" | "LATE" | "ABSENT" | "REST-DAY WORK" | "OVERTIME" | "UNDERTIME";
export interface ExceptionRow {
  kind: ExceptionKind;
  employeeId: string;
  workDate: string;
  detail: string;
  severity: "danger" | "warn" | "info";
}
const hm = (n: number) => (n >= 60 ? `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m` : `${n} min`);

/** One line per thing to look at, most serious first. */
export function exceptionsOf(days: Day[]): ExceptionRow[] {
  const out: ExceptionRow[] = [];
  for (const d of days) {
    if (d.status === "incomplete") out.push({ kind: "MISSING PUNCH", employeeId: d.employeeId, workDate: d.workDate, detail: "A time-in or time-out is missing", severity: "danger" });
    if (d.status === "absent") out.push({ kind: "ABSENT", employeeId: d.employeeId, workDate: d.workDate, detail: "No punches and no leave filed", severity: "danger" });
    if (d.lateMinutes > 0) out.push({ kind: "LATE", employeeId: d.employeeId, workDate: d.workDate, detail: `${hm(d.lateMinutes)} late`, severity: "warn" });
    if (d.restDay && d.workedMinutes > 0) out.push({ kind: "REST-DAY WORK", employeeId: d.employeeId, workDate: d.workDate, detail: `Worked ${hm(d.workedMinutes)} on a rest day`, severity: "warn" });
    if (d.otMinutesAvailable > d.otMinutesApproved) out.push({ kind: "OVERTIME", employeeId: d.employeeId, workDate: d.workDate, detail: `${hm(d.otMinutesAvailable - d.otMinutesApproved)} not yet approved`, severity: "info" });
    if (d.undertimeMinutes > 0) out.push({ kind: "UNDERTIME", employeeId: d.employeeId, workDate: d.workDate, detail: `Left ${hm(d.undertimeMinutes)} early`, severity: "info" });
  }
  const rank = { danger: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.workDate.localeCompare(a.workDate));
}

export interface PersonDates {
  dateHired: string;
  separatedOn?: string | null;
  status?: string;
}
/** Headcount at the end of each of the last `n` months (oldest first), from hire and separation dates. */
export function headcountSeries(people: PersonDates[], today: string, n = 12): Array<{ month: string; label: string; count: number }> {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const out: Array<{ month: string; label: string; count: number }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const month = d.toISOString().slice(0, 7);
    const end = i === 0 ? today : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const count = people.filter((p) => p.dateHired <= end && !(p.separatedOn && p.separatedOn <= end) && p.status !== "pre_hire").length;
    out.push({ month, label: "JFMAMJJASOND"[d.getUTCMonth()]!, count });
  }
  return out;
}

export const PIPELINE = ["draft", "computed", "reviewed", "approved", "locked", "posted"] as const;
/** Index of a run status on the six-step pipeline ("paid" sits between locked and posted, so it shows as locked done). */
export function pipelineIndex(status: string): number {
  if (status === "paid") return 4;
  const i = (PIPELINE as readonly string[]).indexOf(status);
  return i;
}

/** "PR-2026-21": the run's number in its year, counted from the period start (two runs a month for semi-monthly). */
export function runCode(periodStart: string, frequency: string | undefined): string {
  const y = periodStart.slice(0, 4);
  const month = Number(periodStart.slice(5, 7));
  const day = Number(periodStart.slice(8, 10));
  const n = frequency === "monthly" ? month : (month - 1) * 2 + (day > 15 ? 2 : 1);
  return `PR-${y}-${String(n).padStart(2, "0")}`;
}

/** A team member's state on one day, for the manager's "Team time in / time out" card (same rules as the web app). */
export type TeamState = "in" | "out" | "none" | "missing-out";
export interface TeamPunch {
  id: string;
  direction: string; // "in" | "out"
  punchedAt: string; // ISO instant
  /** where the person was when they punched on the web or phone (D355); null when not allowed, not available, or a clock punch */
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus?: string | null;
}
/** A map link for a stored position; coordinates are numbers from our own API. Opens the Maps app on a phone. */
export const mapUrl = (l: { latitude: number; longitude: number }) => `https://www.google.com/maps?q=${l.latitude.toFixed(6)},${l.longitude.toFixed(6)}`;
export interface TeamDay {
  state: TeamState; // in: clocked in now (today only); out: last punch is a time out; none: no punches; missing-out: a past day that ended on a time in
  timeIn: string | null;
  timeOut: string | null;
  workedMin: number | null;
  punches: TeamPunch[];
}

export function teamDay(punches: TeamPunch[], isToday: boolean): TeamDay {
  const list = [...punches].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  const firstIn = list.find((p) => p.direction === "in") ?? null;
  const lastOut = firstIn ? ([...list].reverse().find((p) => p.direction === "out" && p.punchedAt > firstIn.punchedAt) ?? null) : null;
  const last = list[list.length - 1];
  const state: TeamState = !last ? "none" : last.direction === "in" ? (isToday ? "in" : "missing-out") : "out";
  const workedMin = firstIn && lastOut ? Math.max(0, Math.round((Date.parse(lastOut.punchedAt) - Date.parse(firstIn.punchedAt)) / 60_000)) : null;
  return { state, timeIn: firstIn?.punchedAt ?? null, timeOut: lastOut?.punchedAt ?? null, workedMin, punches: list };
}

export const TEAM_STATE_LABEL: Record<TeamState, string> = { in: "Clocked in", out: "Clocked out", none: "No time in", "missing-out": "No time out" };

/** Late arrivals (D198), same rules as the web app: the late days of a month with the first time in, and the count per month. */
export interface LateDay {
  workDate: string;
  lateMinutes: number;
}
export const manilaDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(iso));
export const addMonth = (month: string, n: number): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
export function lateRows(days: LateDay[], punches: Array<{ direction: string; punchedAt: string }>, month: string): Array<{ date: string; minutes: number; timeIn: string | null }> {
  const firstIn = new Map<string, string>();
  for (const p of [...punches].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt))) if (p.direction === "in" && !firstIn.has(manilaDay(p.punchedAt))) firstIn.set(manilaDay(p.punchedAt), p.punchedAt);
  return days
    .filter((d) => d.lateMinutes > 0 && d.workDate.slice(0, 7) === month)
    .sort((a, b) => b.workDate.localeCompare(a.workDate))
    .map((d) => ({ date: d.workDate, minutes: d.lateMinutes, timeIn: firstIn.get(d.workDate) ?? null }));
}
export function lateByMonth(days: LateDay[], months: string[]): Array<{ month: string; count: number; minutes: number }> {
  return months.map((month) => {
    const late = days.filter((d) => d.lateMinutes > 0 && d.workDate.slice(0, 7) === month);
    return { month, count: late.length, minutes: late.reduce((n, d) => n + d.lateMinutes, 0) };
  });
}
