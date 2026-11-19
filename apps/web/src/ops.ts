// The figures behind the Operations overview, worked out from what the existing API returns (the same logic as apps/mobile/src/lib).
// Pure functions, unit tested in ops.test.ts. Money is summed in whole centavos with BigInt, never as floating point.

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

export const toCentavos = (v: string | null | undefined): bigint => {
  if (!v) return 0n;
  const s = v.trim();
  const neg = s.startsWith("-");
  const [w = "0", f = ""] = (neg || s.startsWith("+") ? s.slice(1) : s).split(".");
  if (!/^\d+$/.test(w || "0") || !/^\d*$/.test(f)) return 0n;
  const c = BigInt(w || "0") * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -c : c;
};
export const fromCentavos = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
};
export const sumMoney = (values: Array<string | null | undefined>): string => fromCentavos(values.reduce<bigint>((n, v) => n + toCentavos(v), 0n));
/** ₱514.3k for a tile. Display only. */
export const pesoCompact = (v: string): string => {
  const c = toCentavos(v);
  const neg = c < 0n;
  const whole = Number((neg ? -c : c) / 100n);
  const s = whole >= 1_000_000 ? `${(whole / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : whole >= 1000 ? `${(whole / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(whole);
  return `${neg ? "-" : ""}₱${s}`;
};
/** "+2.3%" between two exact decimals; null when there is no base. */
export const pctChange = (now: string, before: string | null | undefined): string | null => {
  const b = toCentavos(before);
  if (b === 0n) return null;
  const tenths = ((toCentavos(now) - b) * 1000n) / (b < 0n ? -b : b);
  const sign = tenths > 0n ? "+" : tenths < 0n ? "-" : "";
  const a = tenths < 0n ? -tenths : tenths;
  return `${sign}${a / 10n}.${a % 10n}%`;
};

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

export interface AttendanceSummary { present: number; late: number; onLeave: number; absent: number; incomplete: number; flagged: number }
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
export interface ExceptionRow { kind: ExceptionKind; employeeId: string; workDate: string; detail: string; severity: "danger" | "warn" | "info" }
const hm = (n: number) => (n >= 60 ? `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m` : `${n} min`);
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

export interface PersonDates { dateHired?: string; separatedOn?: string | null; status?: string }
/** Headcount at the end of each of the last `n` months (oldest first), from hire and separation dates. */
export function headcountSeries(people: PersonDates[], today: string, n = 12): Array<{ month: string; label: string; count: number }> {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const out: Array<{ month: string; label: string; count: number }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const month = d.toISOString().slice(0, 7);
    const end = i === 0 ? today : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const count = people.filter((p) => p.dateHired && p.dateHired <= end && !(p.separatedOn && p.separatedOn <= end) && p.status !== "pre_hire").length;
    out.push({ month, label: "JFMAMJJASOND"[d.getUTCMonth()]!, count });
  }
  return out;
}

export const PIPELINE = ["draft", "computed", "reviewed", "approved", "locked", "posted"] as const;
/** Where a run status sits on the six steps ("paid" shows as locked done); -1 for a cancelled run. */
export const pipelineIndex = (status: string): number => (status === "paid" ? 4 : (PIPELINE as readonly string[]).indexOf(status));
/** "PR-2026-21": the run's number in its year (two a month for semi-monthly). */
export function runCode(periodStart: string, frequency: string | undefined): string {
  const month = Number(periodStart.slice(5, 7));
  const day = Number(periodStart.slice(8, 10));
  const n = frequency === "monthly" ? month : (month - 1) * 2 + (day > 15 ? 2 : 1);
  return `PR-${periodStart.slice(0, 4)}-${String(n).padStart(2, "0")}`;
}

const manila = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
const hm24 = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Manila" });
/** Manila clock time, 24-hour "HH:MM": for time inputs and minute arithmetic, never for display. */
export const hhmm24 = (iso: string): string => hm24.format(new Date(iso));
/** Manila clock time for people to read, 12-hour: "8:30 AM", "5:05 PM". */
export const hhmm = (iso: string): string => {
  const [h = 0, m = 0] = hhmm24(iso).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
/** A clock time kept as 24-hour "HH:MM" (a shift's start or end), for people to read in 12-hour: "08:00" → "8:00 AM", "17:30" → "5:30 PM". */
export const clock12 = (hm: string | null | undefined): string => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hm ?? "");
  if (!m) return hm ?? "";
  const h = Number(m[1]) % 24;
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
};
/** Event-stream stamp: today 9:42 AM, yesterday "Yesterday", older "Nov 15". */
export function streamStamp(iso: string, now: Date = new Date()): string {
  const day = manila(new Date(iso));
  const today = manila(now);
  if (day === today) return hhmm(iso);
  const y = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (day === y) return "Yesterday";
  return new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

/** Points of a line chart in a box, the lowest value a little above the bottom so a trend is visible. */
export function linePoints(values: number[], w: number, h: number, pad = 6): Array<{ x: number; y: number }> {
  if (values.length === 0) return [];
  const max = Math.max(...values);
  const lo = Math.min(...values);
  const min = lo - (max - lo) * 0.25;
  const span = max - min || 1;
  return values.map((v, i) => ({ x: pad + (values.length === 1 ? (w - 2 * pad) / 2 : (i * (w - 2 * pad)) / (values.length - 1)), y: pad + (h - 2 * pad) * (1 - (v - min) / span) }));
}
