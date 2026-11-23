import { Decimal } from "decimal.js";

/**
 * Payroll arithmetic as pure functions. Money is decimal.js throughout and never a JavaScript number. Lines are rounded half
 * up to 2 decimals (BRS 8.4); everything before that is carried at full precision. Nothing here is a statutory figure.
 */

export const round2 = (v: Decimal.Value): Decimal => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const ms = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const fmt = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number): string => fmt(ms(d) + n * 86_400_000);
export const periodDays = (start: string, end: string): number => Math.round((ms(end) - ms(start)) / 86_400_000) + 1;
export const periodsPerMonth = (frequency: "monthly" | "semi_monthly"): number => (frequency === "monthly" ? 1 : 2);

/** d plus n calendar months, counted from d itself (so 31 January + 1 month is 28 February, and + 2 months is 31 March). */
export function addMonths(d: string, n: number): string {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  const total = y * 12 + (m - 1) + n;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return `${String(ty).padStart(4, "0")}-${String(tm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/**
 * The share of the period a person was employed: calendar days from their hire date (or the period start) to the day before
 * separation (or the period end), over the days in the period.
 */
export function employedFraction(periodStart: string, periodEnd: string, hired: string, separatedOn: string | null): Decimal {
  const first = hired > periodStart ? hired : periodStart;
  const lastEmployed = separatedOn ? addDays(separatedOn, -1) : periodEnd;
  const last = lastEmployed < periodEnd ? lastEmployed : periodEnd;
  if (last < first) return new Decimal(0);
  return new Decimal(periodDays(first, last)).div(periodDays(periodStart, periodEnd));
}

export interface WorkPayInput {
  payBasis: "monthly" | "daily" | "hourly";
  rate: Decimal.Value;
  /** Days-per-year divisor (monthly rate to daily rate), the employee's own setting. */
  factor: number;
  /** The pay group's length of a working day, in hours. */
  hoursPerDay: Decimal.Value;
  periodsPerMonth: number;
  /** The share of the period employed (monthly pay only). */
  fraction: Decimal.Value;
  daysPresent: number;
  daysLeave: number;
  /** Minutes worked within the schedule, over the period (hourly pay). */
  regularMinutes: number;
  /** Hourly pay with part-day leave (D270): the whole days of leave, and the paid minutes of part-day leave. Absent: every leave day is whole. */
  wholeLeaveDays?: number;
  partLeaveMinutes?: number;
}
export interface WorkPay {
  basic: Decimal;
  dailyRate: Decimal;
  hourlyRate: Decimal;
  minuteRate: Decimal;
}

export function workPay(i: WorkPayInput): WorkPay {
  const hpd = new Decimal(i.hoursPerDay);
  const rate = new Decimal(i.rate);
  let daily: Decimal;
  let hourly: Decimal;
  let basic: Decimal;
  if (i.payBasis === "monthly") {
    daily = rate.times(12).div(i.factor);
    hourly = daily.div(hpd);
    basic = rate.div(i.periodsPerMonth).times(i.fraction);
  } else if (i.payBasis === "daily") {
    daily = rate;
    hourly = daily.div(hpd);
    basic = daily.times(i.daysPresent + i.daysLeave);
  } else {
    hourly = rate;
    daily = hourly.times(hpd);
    const leaveHours = hpd.times(i.wholeLeaveDays ?? i.daysLeave).plus(new Decimal(i.partLeaveMinutes ?? 0).div(60));
    basic = hourly.times(new Decimal(i.regularMinutes).div(60).plus(leaveHours));
  }
  return { basic, dailyRate: daily, hourlyRate: hourly, minuteRate: hourly.div(60) };
}

export interface LoanInstallment {
  seq: number;
  dueDate: string;
  principalPart: Decimal;
  interestPart: Decimal;
  amount: Decimal;
}

/**
 * An amortization schedule: a level payment (principal over n when there is no interest), interest on the remaining balance each
 * period, and a last installment that settles exactly what is left, so the principal parts always add up to the principal.
 * The rate is per installment period. Due dates are monthly from the first.
 */
export function buildLoanSchedule(o: { principal: Decimal.Value; installments: number; periodicRate: Decimal.Value; firstDue: string }): LoanInstallment[] {
  const principal = round2(o.principal);
  const r = new Decimal(o.periodicRate);
  const n = o.installments;
  const payment = r.isZero() ? round2(principal.div(n)) : round2(principal.times(r).div(new Decimal(1).minus(new Decimal(1).plus(r).pow(-n))));
  const out: LoanInstallment[] = [];
  let balance = principal;
  for (let k = 1; k <= n; k++) {
    const interest = round2(balance.times(r));
    const last = k === n;
    const principalPart = last ? balance : Decimal.min(balance, payment.minus(interest));
    out.push({ seq: k, dueDate: addMonths(o.firstDue, k - 1), principalPart, interestPart: interest, amount: principalPart.plus(interest) });
    balance = balance.minus(principalPart);
  }
  return out;
}

export interface Deduction {
  id: string;
  amount: Decimal;
  /** The highest number is deferred first. */
  priority: number;
  /** Statutory, tax and the like are not deferrable. */
  deferrable: boolean;
}
export interface Deferral {
  deferred: Deduction[];
  net: Decimal;
  /** Still below zero after everything deferrable was deferred. */
  negative: boolean;
}

/**
 * Net pay must not go below zero (BRS 8.4): deductions are deferred whole, highest priority number first, until it does not.
 * `available` is the pay before these deductions.
 */
export function deferToKeepNetPositive(available: Decimal, deductions: Deduction[]): Deferral {
  let net = deductions.reduce((n, d) => n.minus(d.amount), available);
  const deferred: Deduction[] = [];
  const order = deductions.filter((d) => d.deferrable).sort((a, b) => b.priority - a.priority);
  for (const d of order) {
    if (net.gte(0)) break;
    deferred.push(d);
    net = net.plus(d.amount);
  }
  return { deferred, net, negative: net.lt(0) };
}
