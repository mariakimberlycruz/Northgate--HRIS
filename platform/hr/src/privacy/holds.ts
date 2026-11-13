// The legal-retention check behind an erasure request, and the retention classes. Pure: the periods come in as arguments (a company's
// retention policy). The defaults below are the BRS 8.5 figures, which are assumption A6 ("configurable per tenant, subject to counsel
// review"): they are not a legal finding, and a destructive run in production mode needs counsel's confirmation of the period.

export type PeriodUnit = "days" | "months" | "years";
export interface Period {
  value: number;
  unit: PeriodUnit;
}

export const DATA_CLASSES = ["outbox", "notifications", "employee_anonymisation", "report_exports", "time_attendance", "payroll", "audit_log"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

export interface ClassInfo {
  label: string;
  /** BRS 8.5 default; null means "not set" (nothing of the class is purged). */
  defaultPeriod: Period | null;
  /** This job never purges it, and why. */
  protectedWhy: string | null;
  describes: string;
}

export const CLASS_INFO: Record<DataClass, ClassInfo> = {
  outbox: { label: "Delivered system messages (outbox)", defaultPeriod: { value: 90, unit: "days" }, protectedWhy: null, describes: "Delivered outbox rows; dead ones are kept as evidence of a failure." },
  notifications: { label: "In-app notices and e-mail deliveries", defaultPeriod: null, protectedWhy: null, describes: "Notices and their e-mail delivery records past the period." },
  employee_anonymisation: {
    label: "Employee records (after separation)",
    defaultPeriod: { value: 5, unit: "years" },
    protectedWhy: null,
    describes: "People separated for longer than the period, with no payroll or attendance inside theirs: identity is replaced by irreversible placeholders.",
  },
  report_exports: {
    label: "Report exports (stored files)",
    defaultPeriod: null,
    protectedWhy: null,
    describes: "The stored files of report exports past the period. The export's record stays, marked as removed.",
  },
  time_attendance: {
    label: "Time logs and attendance",
    defaultPeriod: { value: 5, unit: "years" },
    protectedWhy: "Raw punches are append-only by design (a database rule); purging them needs a decision on how payroll that used them stays explainable. Reported here, not purged.",
    describes: "Punches and computed days older than the period.",
  },
  payroll: {
    label: "Payroll runs and payslips",
    defaultPeriod: { value: 10, unit: "years" },
    protectedWhy: "Locked payroll is immutable by database triggers, and the legal period must be confirmed by counsel before anything is removed. Reported here, not purged.",
    describes: "Locked, paid or posted runs older than the period.",
  },
  audit_log: {
    label: "Audit log",
    defaultPeriod: { value: 7, unit: "years" },
    protectedWhy: "The log is hash-chained and append-only. Removing a month needs the chain's closing hash archived first (retention schedule, step 3), which is not built. Reported here, not purged.",
    describes: "Entries older than the period.",
  },
};

export const periodText = (p: Period | null): string => (p ? `${p.value} ${p.value === 1 ? p.unit.replace(/s$/, "") : p.unit}` : "not set");

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A calendar date plus a period; a month or year that has no such day ends on its last day. */
export function addPeriod(date: string, p: Period, sign: 1 | -1 = 1): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  if (p.unit === "days") {
    const t = new Date(Date.UTC(y, m - 1, d + sign * p.value));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  const months = p.unit === "years" ? p.value * 12 : p.value;
  const total = y * 12 + (m - 1) + sign * months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(d, lastDay(ny, nm)))}`;
}

export interface HoldFacts {
  status: string;
  separatedOn: string | null;
  lastPayrollPeriodEnd: string | null;
  lastAttendanceDate: string | null;
  hasAuditHistory: boolean;
}
export interface HoldPeriods {
  employee: Period | null;
  payroll: Period | null;
  attendance: Period | null;
  audit: Period | null;
}
export interface Hold {
  kind: "employee_record" | "payroll" | "time_attendance" | "audit_log";
  blocking: boolean;
  reason: string;
  /** The day the hold ends; null while it lasts as long as the employment does. */
  until: string | null;
}
export interface HoldResult {
  holds: Hold[];
  blocking: boolean;
}

/** What legal retention requires to be kept about one person on a given day. A blocking hold stops an erasure; the audit log never does. */
export function evaluateHolds(f: HoldFacts, periods: HoldPeriods, today: string): HoldResult {
  const holds: Hold[] = [];
  if (f.status !== "separated" || !f.separatedOn) {
    holds.push({ kind: "employee_record", blocking: true, until: null, reason: "The person is not separated, so their employee record must be kept for the whole of their employment and for the retention period after it." });
  } else if (!periods.employee) {
    holds.push({ kind: "employee_record", blocking: true, until: null, reason: "No retention period is set for employee records, so nothing says this record may be removed." });
  } else {
    const until = addPeriod(f.separatedOn, periods.employee);
    if (until > today) holds.push({ kind: "employee_record", blocking: true, until, reason: `The employee record is kept for ${periodText(periods.employee)} after separation, until ${until}.` });
  }
  if (f.lastPayrollPeriodEnd) {
    const p = periods.payroll;
    const until = p ? addPeriod(f.lastPayrollPeriodEnd, p) : null;
    if (!p || (until && until > today)) holds.push({ kind: "payroll", blocking: true, until, reason: p ? `Locked payroll is kept for ${periodText(p)} after its period, until ${until}.` : "Locked payroll exists and no retention period is set for it, so it must be kept." });
  }
  if (f.lastAttendanceDate) {
    const p = periods.attendance;
    const until = p ? addPeriod(f.lastAttendanceDate, p) : null;
    if (!p || (until && until > today)) holds.push({ kind: "time_attendance", blocking: true, until, reason: p ? `Time and attendance records are kept for ${periodText(p)}, until ${until}.` : "Time and attendance records exist and no retention period is set for them, so they must be kept." });
  }
  if (f.hasAuditHistory) {
    holds.push({
      kind: "audit_log",
      blocking: false,
      until: null,
      reason: `The audit log is kept for ${periodText(periods.audit)} and holds ids, field names and times, never values (whether that is enough once the record is anonymised is for the DPO to confirm).`,
    });
  }
  return { holds, blocking: holds.some((h) => h.blocking) };
}
