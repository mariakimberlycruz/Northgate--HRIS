/**
 * Daily attendance computation (BRS C9), as pure functions: raw punches in, minutes out. No database, no clock.
 *
 * All times are local time in Manila (UTC+8, no daylight saving). An "absolute minute" is minutes since the Unix epoch; a
 * local time of day on a date is turned into one with `absMinute`. Seconds are dropped from every punch before it gets here.
 * Nothing here is a statutory figure: the grace period, break, night window and required minutes are the tenant's settings.
 */

export const MANILA_OFFSET_MIN = 8 * 60;
const DAY_MIN = 1440;

export type Direction = "in" | "out";
export type HolidayType = "regular_holiday" | "special_nonworking" | "special_working";
export type DayType = "ordinary" | "rest_day" | HolidayType;
export type DayStatus = "present" | "absent" | "leave" | "holiday" | "restday" | "incomplete";

const utcMidnightMin = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 60_000;
/** The absolute minute of a local time of day (minutes after local midnight, may exceed 1440) on a local date. */
export const absMinute = (date: string, minuteOfDay: number): number => utcMidnightMin(date) - MANILA_OFFSET_MIN + minuteOfDay;
/** The local calendar date (YYYY-MM-DD) of an absolute minute. */
export const localDate = (abs: number): string => new Date((abs + MANILA_OFFSET_MIN) * 60_000).toISOString().slice(0, 10);
export const addDaysTo = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** An instant as an absolute minute, seconds dropped. */
export const toAbs = (d: Date): number => Math.floor(d.getTime() / 60_000);
export const fromAbs = (abs: number): Date => new Date(abs * 60_000);

export interface Punch {
  atAbs: number;
  direction: Direction;
}
export interface Session {
  inAbs: number;
  outAbs: number;
}
export interface Paired {
  sessions: Session[];
  /** In-punches with no out-punch after them. */
  openIns: number[];
  /** Out-punches with no in-punch before them (or more than a day after it). */
  orphanOuts: number[];
}

/** Pairs each in-punch with the next out-punch, in time order (an in before an out when they are in the same minute). */
export function pairPunches(punches: Punch[]): Paired {
  const sorted = [...punches].sort((a, b) => a.atAbs - b.atAbs || (a.direction === b.direction ? 0 : a.direction === "in" ? -1 : 1));
  const out: Paired = { sessions: [], openIns: [], orphanOuts: [] };
  let open: number | null = null;
  for (const p of sorted) {
    if (p.direction === "in") {
      if (open !== null) out.openIns.push(open);
      open = p.atAbs;
    } else if (open !== null) {
      if (p.atAbs - open > DAY_MIN) {
        out.openIns.push(open);
        out.orphanOuts.push(p.atAbs);
      } else out.sessions.push({ inAbs: open, outAbs: p.atAbs });
      open = null;
    } else out.orphanOuts.push(p.atAbs);
  }
  if (open !== null) out.openIns.push(open);
  return out;
}

const ATTRIBUTION_RADIUS_MIN = 12 * 60;

/**
 * The work date a punch (the start of a session) belongs to. With a schedule, the nearest scheduled shift start within twelve
 * hours, so a night shift that crosses midnight belongs to the date it started; otherwise the local calendar date.
 */
export function attribute(atAbs: number, shiftStartAbs: (date: string) => number | null): string {
  const base = localDate(atAbs);
  let best: { date: string; dist: number } | null = null;
  for (const date of [addDaysTo(base, -1), base, addDaysTo(base, 1)]) {
    const start = shiftStartAbs(date);
    if (start === null) continue;
    const dist = Math.abs(atAbs - start);
    if (dist <= ATTRIBUTION_RADIUS_MIN && (best === null || dist < best.dist)) best = { date, dist };
  }
  return best ? best.date : base;
}

export interface ShiftSpec {
  kind: "fixed" | "flexible";
  /** Minutes after local midnight. For a night shift endMin exceeds 1440 (22:00 to 06:00 is 1320 to 1800). */
  startMin: number;
  endMin: number;
  breakMin: number;
  graceMin: number;
  /** Flexible shifts: the minutes that must be worked in a day. */
  requiredMin: number;
}

export interface DayInput {
  /** The work date, local. */
  date: string;
  shift: ShiftSpec | null;
  restDay: boolean;
  holiday: HolidayType | null;
  sessions: Session[];
  openIns: number[];
  orphanOuts: number[];
  approvedOtMin: number;
  /** Approved leave for the whole day. */
  onLeave: boolean;
  /**
   * Approved leave for part of the day (D270): a half day or hours. startMin / endMin place it in the day (minutes from midnight, as a
   * shift's); null when it cannot be placed (no fixed shift). Its minutes are paid leave: late and undertime inside it are not counted.
   */
  partialLeave?: Array<{ startMin: number | null; endMin: number | null; minutes: number }>;
  /** True when the date is before today: an unpaired punch is then "incomplete" and a missed day "absent". */
  isPast: boolean;
  nd: { startMin: number; endMin: number };
}

export interface DayResult {
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otAvailableMinutes: number;
  otApprovedMinutes: number;
  ndMinutes: number;
  /** Paid minutes of part-day leave (0 for a whole day of leave, which the status says). */
  leaveMinutes: number;
  dayType: DayType;
  restDay: boolean;
  /** null: nothing to record for the day (no punches, nothing scheduled or owed). */
  status: DayStatus | null;
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Minutes of a session that fall in the night window (which may cross midnight). */
function nightMinutes(s: Session, nd: { startMin: number; endMin: number }): number {
  const len = (nd.endMin - nd.startMin + DAY_MIN) % DAY_MIN || DAY_MIN;
  let total = 0;
  for (let d = addDaysTo(localDate(s.inAbs), -1); d <= localDate(s.outAbs); d = addDaysTo(d, 1)) {
    const w0 = absMinute(d, nd.startMin);
    total += overlap(s.inAbs, s.outAbs, w0, w0 + len);
  }
  return total;
}

export function computeDay(i: DayInput): DayResult {
  const sorted = [...i.sessions].sort((a, b) => a.inAbs - b.inAbs);
  const incompletePunches = i.openIns.length > 0 || i.orphanOuts.length > 0;
  const incomplete = incompletePunches && i.isPast;
  const hasWork = sorted.length > 0 || incompletePunches;
  const fixed = i.shift?.kind === "fixed" ? i.shift : null;
  const flexible = i.shift?.kind === "flexible" ? i.shift : null;

  const scheduledMinutes = fixed ? fixed.endMin - fixed.startMin - fixed.breakMin : flexible ? flexible.requiredMin : 0;

  // worked: the sum of the sessions, less the part of an unpaid break that the punches did not already leave out
  let worked = sorted.reduce((n, s) => n + (s.outAbs - s.inAbs), 0);
  if (fixed && sorted.length > 0 && fixed.breakMin > 0) {
    let gaps = 0;
    for (let k = 1; k < sorted.length; k++) gaps += Math.max(0, sorted[k]!.inAbs - sorted[k - 1]!.outAbs);
    worked = Math.max(0, worked - Math.max(0, fixed.breakMin - gaps));
  }

  let late = 0;
  let undertime = 0;
  let otAvailable = 0;
  const mid = absMinute(i.date, 0);
  const ins = [...sorted.map((s) => s.inAbs), ...i.openIns];
  const firstIn = ins.length > 0 ? Math.min(...ins) : null;
  const lastOut = sorted.length > 0 ? Math.max(...sorted.map((s) => s.outAbs)) : null;
  if (fixed) {
    if (firstIn !== null && firstIn > mid + fixed.startMin + fixed.graceMin) late = firstIn - (mid + fixed.startMin);
    if (lastOut !== null && !incompletePunches) {
      undertime = Math.max(0, mid + fixed.endMin - lastOut);
      otAvailable = Math.max(0, lastOut - (mid + fixed.endMin));
    }
  } else if (flexible && !incompletePunches && sorted.length > 0) {
    undertime = Math.max(0, flexible.requiredMin - worked);
    otAvailable = Math.max(0, worked - flexible.requiredMin);
  }

  const nd = sorted.reduce((n, s) => n + nightMinutes(s, i.nd), 0);

  // part-day leave (D270): what is late or short inside the leave is excused; a leave that cannot be placed excuses up to its minutes
  const partial = i.onLeave ? [] : (i.partialLeave ?? []);
  const leaveMinutes = Math.min(partial.reduce((n, l) => n + l.minutes, 0), scheduledMinutes || Number.MAX_SAFE_INTEGER);
  if (partial.length > 0) {
    if (fixed) {
      const s0 = mid + fixed.startMin;
      const e0 = mid + fixed.endMin;
      let unplaced = partial.filter((l) => l.startMin === null).reduce((n, l) => n + l.minutes, 0);
      if (late > 0) {
        const lateEnd = s0 + late;
        const covered = partial.reduce((n, l) => (l.startMin === null ? n : n + overlap(mid + l.startMin, mid + l.endMin!, s0, lateEnd)), 0);
        late = Math.max(0, late - covered);
        const used = Math.min(late, unplaced);
        late -= used;
        unplaced -= used;
        if (late <= fixed.graceMin) late = 0;
      }
      if (undertime > 0) {
        const covered = partial.reduce((n, l) => (l.startMin === null ? n : n + overlap(mid + l.startMin, mid + l.endMin!, e0 - undertime, e0)), 0);
        undertime = Math.max(0, undertime - covered - unplaced);
      }
    } else if (flexible && sorted.length > 0 && !incompletePunches) {
      undertime = Math.max(0, flexible.requiredMin - worked - leaveMinutes);
    }
  }

  let status: DayStatus | null;
  if (incomplete) status = "incomplete";
  else if (hasWork) status = "present";
  else if (i.onLeave) status = "leave";
  else if (partial.length > 0) {
    // part of the day on leave and nothing worked: a leave day, short by what the leave does not cover once the day has passed
    status = "leave";
    if (i.isPast) undertime = Math.max(0, scheduledMinutes - leaveMinutes);
  }
  else if (i.holiday === "regular_holiday" || i.holiday === "special_nonworking") status = "holiday";
  else if (i.restDay) status = "restday";
  else if (i.shift && i.isPast) status = "absent";
  else status = null;

  return {
    scheduledMinutes, workedMinutes: worked, lateMinutes: late, undertimeMinutes: undertime, otAvailableMinutes: otAvailable,
    otApprovedMinutes: Math.min(Math.max(0, i.approvedOtMin), otAvailable), ndMinutes: nd, leaveMinutes,
    dayType: i.holiday ?? (i.restDay ? "rest_day" : "ordinary"), restDay: i.restDay, status,
  };
}
