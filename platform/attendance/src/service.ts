import { createHash } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { accessLevel, businessDate, CsvError, CURRENT_EMPLOYMENT, hrPolicyIn, loadScope, parseCsv, type HrScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import type { WorkflowService } from "@northgate/platform-workflow";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { absMinute, addDaysTo, attribute, computeDay, fromAbs, localDate, pairPunches, pairPunchesDetailed, toAbs, type DayResult, type HolidayType, type ShiftSpec } from "./compute.js";

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !ISO_DATE.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const weekday = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const parseHm = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const fmtHm = (min: number): string => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
/** An instant with an explicit zone (Z or +hh:mm), as an absolute minute. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const parseInstant = (s: unknown): Date | null => {
  if (typeof s !== "string" || !INSTANT.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t) : null;
};
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const SPAN_LIMIT_DAYS = 366;
const MAX_IMPORT_ROWS = 5000;
const DUPLICATE_CLICK_SECONDS = 60;

const zfail = (e: z.ZodError) => fail(400, "validation_error", `Invalid request: ${e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
const parseWith = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw zfail(r.error);
  return r.data;
};

const shiftInput = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/, "capital letters, digits and underscore, starting with a letter"),
    name: z.string().trim().min(1).max(100),
    kind: z.enum(["fixed", "flexible"]),
    start: z.string().regex(HM, "a time like 08:00"),
    end: z.string().regex(HM, "a time like 17:00"),
    breakMinutes: z.number().int().min(0).max(240).optional(),
    graceMinutes: z.number().int().min(0).max(120).optional(),
    requiredMinutes: z.number().int().min(1).max(1440).optional(),
    restDays: z.array(z.number().int().min(0).max(6)).max(6).optional(),
  })
  .strict();
/** Editing a shift (D277): all of it but the code. restDays empty or null: the company's rest days. */
const shiftUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(["fixed", "flexible"]),
    start: z.string().regex(HM, "a time like 08:00"),
    end: z.string().regex(HM, "a time like 17:00"),
    breakMinutes: z.number().int().min(0).max(240).optional(),
    graceMinutes: z.number().int().min(0).max(120).optional(),
    requiredMinutes: z.number().int().min(1).max(1440).nullable().optional(),
    restDays: z.array(z.number().int().min(0).max(6)).max(6).nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
const assignInput =z.object({ shiftId: z.string(), effectiveFrom: z.string(), effectiveTo: z.string().optional() }).strict();
const rosterInput = z.object({ workDate: z.string(), shiftId: z.string().nullable() }).strict();
const punchLocation = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100000).optional() }).strict();
const punchInput = z
  .object({
    direction: z.enum(["in", "out"]).optional(),
    deviceId: z.string().max(100).optional(),
    // where the person was (D355). Required by the check below, so a clear message can be given instead of a generic validation error.
    location: punchLocation.optional(),
  })
  .strict();
const otInput = z
  .object({
    workDate: z.string(),
    minutes: z.number().int().min(1).max(720),
    reason: z.string().trim().max(500).optional(),
    /** Paid, or added to the person's offset hours instead (D270). What may be chosen follows the person's overtime handling. */
    creditAs: z.enum(["pay", "offset"]).optional(),
  })
  .strict();
const corrInput = z
  .object({ workDate: z.string(), direction: z.enum(["in", "out"]), correctedAt: z.string(), reason: z.string().trim().min(1).max(500) })
  .strict();
const fixInput = z
  .object({
    reason: z.string().trim().min(3, "give a reason").max(500),
    add: z.array(z.object({ direction: z.enum(["in", "out"]), punchedAt: z.string() }).strict()).max(6).optional(),
    void: z.array(z.string()).max(10).optional(),
  })
  .strict();
const settingsInput = z.object({ ndStart: z.string().regex(HM, "a time like 22:00"), ndEnd: z.string().regex(HM, "a time like 06:00") }).strict();
const scheduleReason = z.string().trim().min(1, "give a reason").max(500);
const scheduleInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("regular"), shiftId: z.string(), effectiveFrom: z.string(), reason: scheduleReason }).strict(),
  z
    .object({
      kind: z.literal("days"),
      days: z.array(z.object({ date: z.string(), shiftId: z.string().nullable() }).strict()).min(1, "choose at least one day").max(31, "at most 31 days in one request"),
      reason: scheduleReason,
    })
    .strict(),
]);
/** A schedule change for particular days may be asked for up to this many days back (a swap agreed on the day) and ahead. */
const SCHEDULE_DAYS_BACK = 7;
const SCHEDULE_DAYS_AHEAD = 90;
/** A new regular shift can start from today up to this many days ahead. */
const REGULAR_DAYS_AHEAD = 180;
const SCHEDULE_VIEW_DAYS = 62;
const TIME_ENTRIES_DAYS = 62;

/** One raw punch in the Time entries view, and what became of it (D333). */
export interface EntryPunch {
  id: string;
  at: string;
  direction: "in" | "out";
  /** web, device (a biometric clock), import, api or correction */
  source: string;
  /** the clock's name, for a device punch */
  device: string | null;
  /** counted in the day's time in / out and hours: false when merged into another punch of the same arrival or departure */
  used: boolean;
  /** where the person was when they punched on the web or phone (D355); null when not allowed, not available, or a clock punch */
  location: { latitude: number; longitude: number; accuracyM: number | null } | null;
  /** why there is no location: "denied" or "unavailable"; null when captured or never asked (clock, import) */
  locationStatus: string | null;
  /** why a punch needs a look, or what it was merged into, in words */
  note: string | null;
}
export interface EntryDay {
  date: string;
  /** the first time in and last time out the day's hours come from (ISO instants), null when there is none */
  timeIn: string | null;
  timeOut: string | null;
  status: string | null;
  dayType: string | null;
  restDay: boolean;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otMinutesApproved: number;
  otMinutesAvailable: number;
  ndMinutes: number;
  locked: boolean;
  shift: { code: string; start: string; end: string } | null;
  /** problems in words: a missing time out, a missing time in */
  problems: string[];
  punches: EntryPunch[];
}
export interface TimeEntries {
  employeeId: string;
  from: string;
  to: string;
  days: EntryDay[];
  /** scans from IDs nobody has yet, in the whole company (HR gives the ID to a person to release them) */
  waitingForAPerson: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------------

export interface DayView {
  employeeId: string;
  workDate: string;
  status: string;
  dayType: string;
  restDay: boolean;
  shiftId: string | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otMinutesAvailable: number;
  otMinutesApproved: number;
  ndMinutes: number;
  /** Paid minutes of part-day leave (a half day or hours) on this day (D270). */
  leaveMinutes: number;
  settingsVersion: number;
  locked: boolean;
  computedAt: string;
}
const dayView = (r: Row): DayView => ({
  employeeId: r["employee_id"], workDate: r["work_s"], status: r["status"], dayType: r["day_type"], restDay: r["rest_day"], shiftId: r["shift_id"],
  scheduledMinutes: r["scheduled_minutes"], workedMinutes: r["worked_minutes"], lateMinutes: r["late_minutes"], undertimeMinutes: r["undertime_minutes"],
  otMinutesAvailable: r["ot_minutes_available"], otMinutesApproved: r["ot_minutes_approved"], ndMinutes: r["nd_minutes"], leaveMinutes: r["leave_minutes"] ?? 0, settingsVersion: r["settings_version"],
  locked: r["locked_at"] !== null, computedAt: (r["computed_at"] as Date).toISOString(),
});
const DAY_SQL = `SELECT d.*, to_char(d.work_date,'YYYY-MM-DD') AS work_s FROM attendance_day d`;

export interface OvertimeView {
  id: string;
  employeeId: string;
  workDate: string;
  minutes: number;
  /** pay: paid in payroll; offset: added to the person's offset hours on approval and never paid (D270). */
  creditAs: "pay" | "offset";
  reason: string | null;
  status: string;
  workflowInstanceId: string;
}
export interface CorrectionView {
  id: string;
  employeeId: string;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
  workflowInstanceId: string;
}
const OT_SQL = `SELECT o.*, to_char(o.work_date,'YYYY-MM-DD') AS work_s, e.user_id AS emp_user_id, e.company_id AS emp_company_id
                  FROM overtime_request o JOIN employee e ON e.id = o.employee_id AND e.tenant_id = o.tenant_id`;
const CORR_SQL = `SELECT c.*, to_char(c.work_date,'YYYY-MM-DD') AS work_s, e.user_id AS emp_user_id, e.company_id AS emp_company_id
                    FROM attendance_correction c JOIN employee e ON e.id = c.employee_id AND e.tenant_id = c.tenant_id`;
const otView = (r: Row): OvertimeView => ({
  id: r["id"], employeeId: r["employee_id"], workDate: r["work_s"], minutes: r["minutes"], creditAs: r["credit_as"], reason: r["reason"], status: r["status"], workflowInstanceId: r["workflow_instance_id"],
});

/** The company's offset leave type (D270), if one is set up and in use. */
async function offsetTypeIn(tx: Tx): Promise<Row | null> {
  const [t] = await tx.query(`SELECT id, unit FROM leave_type WHERE earned_from_overtime AND active AND deleted_at IS NULL`);
  return t ?? null;
}
/** Overtime minutes as an amount of the offset type: hours, or days of the pay group's length. */
async function offsetAmount(tx: Tx, type: Row, employeeId: string, workDate: string, minutes: number): Promise<string> {
  // hours or days of leave, not money: rounded half up to hundredths from whole numbers
  const hundredths = (num: number, den: number): string => (Math.round((num * 100) / den) / 100).toFixed(2);
  if (type["unit"] === "hours") return hundredths(minutes, 60);
  const [g] = await tx.query(
    `SELECT g.hours_per_day FROM pay_group_member m JOIN pay_group g ON g.id = m.pay_group_id AND g.tenant_id = m.tenant_id
      WHERE m.employee_id = $1 AND m.deleted_at IS NULL AND m.effective_from <= $2::date AND (m.effective_to IS NULL OR m.effective_to >= $2::date)`,
    [employeeId, workDate],
  );
  if (!g) throw fail(409, "day_length_unknown", "The offset type is counted in days, and this person has no pay group to tell how long a day is. Count offset in hours instead.");
  return hundredths(minutes, Math.round(Number(g["hours_per_day"]) * 60));
}
/**
 * Approved leave on one day, as attendance needs it (D270): a whole day off, or paid minutes inside the day with where they sit, so late
 * and undertime inside the leave are not counted. A half day sits in the first or second half of the fixed shift.
 */
function leaveOn(rows: Row[], shift: ShiftSpec | null): { onLeave: boolean; partialLeave: Array<{ startMin: number | null; endMin: number | null; minutes: number }> } {
  const partialLeave: Array<{ startMin: number | null; endMin: number | null; minutes: number }> = [];
  const paid = shift ? (shift.kind === "fixed" ? shift.endMin - shift.startMin - shift.breakMin : shift.requiredMin) : 0;
  for (const l of rows) {
    if (l["start_min"] !== null) {
      const len = (l["end_min"] as number) - (l["start_min"] as number);
      partialLeave.push({ startMin: l["start_min"], endMin: l["end_min"], minutes: paid > 0 ? Math.min(len, paid) : len });
    } else if (l["day_part"] !== "full") {
      const fixed = shift?.kind === "fixed" ? shift : null;
      const mid = fixed ? fixed.startMin + Math.floor((fixed.endMin - fixed.startMin) / 2) : 0;
      partialLeave.push({
        startMin: fixed ? (l["day_part"] === "am" ? fixed.startMin : mid) : null, endMin: fixed ? (l["day_part"] === "am" ? mid : fixed.endMin) : null,
        minutes: Math.floor(paid / 2),
      });
    } else return { onLeave: true, partialLeave: [] };
  }
  return { onLeave: false, partialLeave };
}
const corrView = (r: Row): CorrectionView => ({
  id: r["id"], employeeId: r["employee_id"], workDate: r["work_s"], direction: r["direction"], correctedAt: (r["corrected_at"] as Date).toISOString(), reason: r["reason"],
  status: r["status"], workflowInstanceId: r["workflow_instance_id"],
});

export interface ScheduleChangeView {
  id: string;
  employeeId: string;
  /** regular: a new regular shift from effectiveFrom; days: particular days on another shift (shiftId) or off (shiftId null). */
  kind: "regular" | "days";
  shiftId: string | null;
  shiftCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  days: Array<{ date: string; shiftId: string | null; shiftCode: string | null }>;
  reason: string;
  status: string;
  workflowInstanceId: string;
  appliedAt: string | null;
  createdAt: string;
}
const SCHED_SQL = `SELECT r.*, to_char(r.effective_from,'YYYY-MM-DD') AS from_s, to_char(r.effective_to,'YYYY-MM-DD') AS to_s, s.code AS shift_code,
                          e.user_id AS emp_user_id, e.company_id AS emp_company_id
                     FROM schedule_change_request r JOIN employee e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id
                     LEFT JOIN shift s ON s.id = r.shift_id AND s.tenant_id = r.tenant_id`;

/** One day of a person's schedule: the shift they work (with its time in and out) or a rest day, and where that comes from. */
export interface ScheduleDay {
  date: string;
  shiftId: string | null;
  shiftCode: string | null;
  shiftName: string | null;
  start: string | null;
  end: string | null;
  restDay: boolean;
  /** roster: a one-day change; assignment: their regular shift; default: no shift, the company's rest days. */
  source: "roster" | "assignment" | "default";
}
type Scheduled = { shift: Row | null; restDay: boolean; source: ScheduleDay["source"] };

export interface AssignmentImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
}
/** A whole team's schedule changed at once (D276): what happened to each person. */
export interface TeamScheduleReport {
  dryRun: boolean;
  mode: "from" | "days";
  total: number;
  changed: number;
  skipped: number;
  people: Array<{ employeeId: string; employeeNo: string; name: string; outcome: "changed" | "skipped"; note?: string; keptDays?: string[] }>;
}
const MAX_TEAM = 1000;
const teamInput = z.object({ by: z.enum(["department", "branch", "manager"]), id: z.string() }).strict();
const teamScheduleInput = z.discriminatedUnion("mode", [
  z
    .object({ mode: z.literal("from"), team: teamInput, shiftId: z.string(), effectiveFrom: z.string(), exclude: z.array(z.string()).max(MAX_TEAM).optional(), dryRun: z.boolean().optional() })
    .strict(),
  z
    .object({
      mode: z.literal("days"),
      team: teamInput,
      days: z.array(z.object({ date: z.string(), shiftId: z.string().nullable() }).strict()).min(1).max(SCHEDULE_VIEW_DAYS, `at most ${SCHEDULE_VIEW_DAYS} days`),
      replaceExisting: z.boolean().optional(),
      exclude: z.array(z.string()).max(MAX_TEAM).optional(),
      dryRun: z.boolean().optional(),
    })
    .strict(),
]);

class DryRunDone extends Error {
  constructor() {
    super("dry run");
  }
}

export interface RecomputeResult {
  /** Days that have a record (a status) after the recompute. */
  days: number;
  /** Days whose record was created, changed or removed. */
  changed: number;
  /** Days skipped because payroll has locked them. */
  locked: number;
}
export interface ImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  duplicates: number;
  errors: Array<{ row: number; message: string }>;
}

const DEFAULT_WORKFLOWS: Record<string, unknown> = {
  overtime_request: {
    key: "overtime_request",
    steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" }],
    on_approve: "approve_overtime",
    on_reject: "notify_requester",
  },
  attendance_correction: {
    key: "attendance_correction",
    steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" }],
    on_approve: "add_corrected_punch",
    on_reject: "notify_requester",
  },
  // D343: the approval used for the employment types the company routes to HR (OJT trainees by default); HR can change the steps in the workflow editor.
  attendance_correction_hr: {
    key: "attendance_correction_hr",
    steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" }, sla_hours: 48, on_timeout: "escalate" }],
    on_approve: "add_corrected_punch",
    on_reject: "notify_requester",
  },
  // D225: the person's manager (or named approver), then HR. HR can change the steps in the workflow editor.
  schedule_change: {
    key: "schedule_change",
    steps: [
      { id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" },
      { id: "hr", approver: { type: "role", role: "hr_admin" } },
    ],
    on_approve: "apply_schedule_change",
    on_reject: "notify_requester",
  },
};
const OUTCOME_TOPICS = ["workflow.approved", "workflow.rejected", "workflow.cancelled", "workflow.expired"] as const;
const CORRECTION_HR_KEY = "attendance_correction_hr";
/** A punch not yet voided (D343): HR takes a wrong punch out of the hours with a void row; the punch itself stays. */
const LIVE = (alias: string): string => `NOT EXISTS (SELECT 1 FROM time_log_void v WHERE v.time_log_id = ${alias}.id)`;
const ENTITIES = ["overtime_request", "attendance_correction", "schedule_change_request"];
type RequestTable = "overtime_request" | "attendance_correction" | "schedule_change_request";

export interface AttendanceDeps {
  db: Db;
  clock: Clock;
  workflow: WorkflowService;
}

/**
 * Time and attendance (BRS C9). Punches are raw and append-only; the day's figures are computed from them, the schedule, the
 * holiday calendar and approvals, and can be recomputed at any time until payroll locks the day. A missing or wrong punch is
 * corrected by a new punch that a manager approves, never by an edit.
 */
export class AttendanceService {
  constructor(private readonly d: AttendanceDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private anyone(p: Principal, tenantId: string): void {
    if (p.tenantId !== tenantId) throw forbidden();
  }
  private manager(p: Principal, tenantId: string): void {
    if (!authorize(p, "attendance.manage", { tenantId }).allowed) throw forbidden();
  }
  private resource(e: Row) {
    return { tenantId: e["tenant_id"] as string, ...(e["user_id"] ? { ownerUserId: e["user_id"] as string } : {}), subjectId: e["id"] as string, companyId: e["company_id"] as string };
  }
  private can(p: Principal, permission: string, e: Row, scope: HrScope): boolean {
    return accessLevel(p, permission, this.resource(e), scope) !== null;
  }
  private async employeeFor(tx: Tx, employeeId: string, principal: Principal, permission: string, full = false): Promise<{ emp: Row; scope: HrScope }> {
    if (!isUuid(employeeId)) throw notFound("Employee");
    const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!emp) throw notFound("Employee");
    const scope = await loadScope(tx, principal, this.today());
    const level = accessLevel(principal, permission, this.resource(emp), scope);
    if (level === null || (full && level !== "full")) throw forbidden();
    return { emp, scope };
  }
  /** The principal's own employee record, for the things a person does for themselves. */
  private async ownEmployee(tx: Tx, principal: Principal, permission: string): Promise<Row> {
    const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
    if (!emp) throw forbidden("Only an employee can do this.");
    const scope = await loadScope(tx, principal, this.today());
    if (!authorize(principal, permission, this.resource(emp), scope).allowed) throw forbidden();
    if (!["active", "on_leave"].includes(emp["status"])) throw fail(409, "not_employed", "This is only available to someone who is currently employed.");
    return emp;
  }
  private range(from: unknown, to: unknown): { from: string; to: string } {
    if (!isDate(from) || !isDate(to)) throw fail(400, "validation_error", "from and to must be real dates like 2025-03-03.");
    if (to < from) throw fail(400, "validation_error", "to is before from.");
    if (daysBetween(from, to) + 1 > SPAN_LIMIT_DAYS) throw fail(400, "validation_error", "The range can be at most one year.");
    return { from, to };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------------------------------------------

  private async settingsIn(tx: Tx): Promise<{ ndStartMin: number; ndEndMin: number; version: number }> {
    const [s] = await tx.query(`SELECT nd_start_min, nd_end_min, version FROM attendance_setting WHERE deleted_at IS NULL`);
    return s ? { ndStartMin: s["nd_start_min"], ndEndMin: s["nd_end_min"], version: s["version"] } : { ndStartMin: 1320, ndEndMin: 360, version: 0 };
  }

  async getSettings(tenantId: string, principal: Principal): Promise<{ ndStart: string; ndEnd: string; version: number }> {
    this.anyone(principal, tenantId);
    const s = await this.d.db.withTenant(tenantId, (tx) => this.settingsIn(tx));
    return { ndStart: fmtHm(s.ndStartMin), ndEnd: fmtHm(s.ndEndMin), version: s.version };
  }

  async setSettings(tenantId: string, principal: Principal, input: unknown): Promise<{ ndStart: string; ndEnd: string; version: number }> {
    this.manager(principal, tenantId);
    const v = parseWith(settingsInput, input);
    await this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO attendance_setting (id, tenant_id, nd_start_min, nd_end_min, created_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id) DO UPDATE SET nd_start_min = EXCLUDED.nd_start_min, nd_end_min = EXCLUDED.nd_end_min, updated_by = EXCLUDED.created_by`,
        [newId(), tenantId, parseHm(v.ndStart), parseHm(v.ndEnd), principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "attendance_setting.update", entity: "attendance_setting", entityId: tenantId, actorUserId: principal.userId, after: { ndStart: v.ndStart, ndEnd: v.ndEnd }, occurredAt: this.d.clock.now() });
    });
    return this.getSettings(tenantId, principal);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Shifts, assignments and the roster
  // ---------------------------------------------------------------------------------------------------------------

  async createShift(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; code: string }> {
    this.manager(principal, tenantId);
    const v = parseWith(shiftInput, input);
    const start = parseHm(v.start);
    const end0 = parseHm(v.end);
    if (end0 === start) throw fail(400, "validation_error", "Invalid request: a shift cannot start and end at the same time.");
    const end = end0 < start ? end0 + 1440 : end0;
    if (v.kind === "flexible" && v.requiredMinutes === undefined) throw fail(400, "validation_error", "Invalid request: a flexible shift needs requiredMinutes.");
    if (v.kind === "fixed" && v.requiredMinutes !== undefined) throw fail(400, "validation_error", "Invalid request: requiredMinutes is only for flexible shifts.");
    if ((v.breakMinutes ?? 0) >= end - start) throw fail(400, "validation_error", "Invalid request: the break is as long as the shift.");
    if (v.restDays && new Set(v.restDays).size !== v.restDays.length) throw fail(400, "validation_error", "Invalid request: a weekday appears twice.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM shift WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A shift with that code already exists.");
      const id = newId();
      await tx.query(
        `INSERT INTO shift (id, tenant_id, code, name, kind, start_min, end_min, break_min, grace_min, required_min, rest_days, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, tenantId, v.code, v.name, v.kind, start, end, v.breakMinutes ?? 0, v.graceMinutes ?? 0, v.requiredMinutes ?? null, v.restDays ? [...v.restDays].sort() : null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "shift.create", entity: "shift", entityId: id, actorUserId: principal.userId, after: { code: v.code }, occurredAt: this.d.clock.now() });
      return { id, code: v.code };
    });
  }

  /**
   * Edits a shift (D277): everything but its code, which files and imports refer to. It applies to everyone on the shift. Days already
   * computed keep their figures until they are recomputed (then the new hours are used); days payroll has locked never change.
   * active: false takes it out of the pickers; people already on it stay on it.
   */
  async updateShift(tenantId: string, principal: Principal, shiftId: string, input: unknown): Promise<{ id: string; code: string }> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!isUuid(shiftId)) throw notFound("Shift");
      const [before] = await tx.query(`SELECT * FROM shift WHERE id = $1 AND deleted_at IS NULL`, [shiftId]);
      if (!before) throw notFound("Shift");
      const v = parseWith(shiftUpdateInput, input);
      const start = parseHm(v.start);
      const end0 = parseHm(v.end);
      if (end0 === start) throw fail(400, "validation_error", "Invalid request: a shift cannot start and end at the same time.");
      const end = end0 < start ? end0 + 1440 : end0;
      if (v.kind === "flexible" && (v.requiredMinutes ?? null) === null) throw fail(400, "validation_error", "Invalid request: a flexible shift needs requiredMinutes.");
      if (v.kind === "fixed" && (v.requiredMinutes ?? null) !== null) throw fail(400, "validation_error", "Invalid request: requiredMinutes is only for flexible shifts.");
      if ((v.breakMinutes ?? 0) >= end - start) throw fail(400, "validation_error", "Invalid request: the break is as long as the shift.");
      if (v.restDays && new Set(v.restDays).size !== v.restDays.length) throw fail(400, "validation_error", "Invalid request: a weekday appears twice.");
      const rest = v.restDays && v.restDays.length > 0 ? [...v.restDays].sort() : null;
      await tx.query(
        `UPDATE shift SET name = $2, kind = $3, start_min = $4, end_min = $5, break_min = $6, grace_min = $7, required_min = $8, rest_days = $9, active = $10, updated_by = $11 WHERE id = $1`,
        [shiftId, v.name, v.kind, start, end, v.breakMinutes ?? 0, v.graceMinutes ?? 0, v.requiredMinutes ?? null, rest, v.active ?? before["active"], principal.userId],
      );
      const pick = (r: Row) => ({ name: r["name"], kind: r["kind"], start: fmtHm(r["start_min"]), end: fmtHm(r["end_min"]), breakMinutes: r["break_min"], graceMinutes: r["grace_min"], requiredMinutes: r["required_min"], restDays: r["rest_days"], active: r["active"] });
      await recordAudit(tx, {
        tenantId, action: "shift.update", entity: "shift", entityId: shiftId, actorUserId: principal.userId, before: pick(before),
        after: { name: v.name, kind: v.kind, start: v.start, end: v.end, breakMinutes: v.breakMinutes ?? 0, graceMinutes: v.graceMinutes ?? 0, requiredMinutes: v.requiredMinutes ?? null, restDays: rest, active: v.active ?? before["active"] },
        occurredAt: this.d.clock.now(),
      });
      return { id: shiftId, code: before["code"] as string };
    });
  }

  async listShifts(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.anyone(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM shift WHERE deleted_at IS NULL ORDER BY code`));
    return {
      items: rows.map((r) => ({
        id: r["id"], code: r["code"], name: r["name"], kind: r["kind"], start: fmtHm(r["start_min"]), end: fmtHm(r["end_min"]), breakMinutes: r["break_min"],
        graceMinutes: r["grace_min"], requiredMinutes: r["required_min"], restDays: r["rest_days"], active: r["active"],
      })),
    };
  }

  /**
   * Assigns a shift from a date. A newer assignment closes the open one before it (the day before it starts); one that would
   * overlap a later assignment, or cut a hole in a longer one, is refused.
   */
  async assignShift(tenantId: string, principal: Principal, employeeId: string, input: unknown): Promise<{ id: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.manage", true);
      const v = parseWith(assignInput, input);
      return { id: await this.assignIn(tx, tenantId, principal.userId, employeeId, v.shiftId, v.effectiveFrom, v.effectiveTo) };
    });
  }

  /**
   * Assigns a shift inside the caller's transaction (the caller has checked who may). Used by "Assign a shift", the bulk shift file and
   * the hire import (D225). A newer assignment closes the open one before it; one that would overlap a later one is refused.
   */
  async assignIn(tx: Tx, tenantId: string, actorUserId: string, employeeId: string, shiftId: string, effectiveFrom: string, effectiveTo?: string): Promise<string> {
    if (!isDate(effectiveFrom) || (effectiveTo !== undefined && !isDate(effectiveTo))) throw fail(400, "validation_error", "Invalid request: dates must be real dates like 2025-01-01.");
    if (effectiveTo !== undefined && effectiveTo < effectiveFrom) throw fail(400, "validation_error", "Invalid request: effectiveTo is before effectiveFrom.");
    if (!isUuid(shiftId)) throw notFound("Shift");
    const [shift] = await tx.query(`SELECT id FROM shift WHERE id = $1 AND deleted_at IS NULL`, [shiftId]);
    if (!shift) throw notFound("Shift");
    const overlapping = await tx.query(
      `SELECT id, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM shift_assignment
        WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [employeeId, effectiveFrom, effectiveTo ?? null],
    );
    const toClose: string[] = [];
    for (const o of overlapping) {
      const startsBefore = o["from_s"] < effectiveFrom;
      const endsWithin = effectiveTo === undefined || (o["to_s"] !== null && o["to_s"] <= effectiveTo);
      if (startsBefore && endsWithin) toClose.push(o["id"]);
      else throw fail(409, "overlapping_assignment", "That overlaps another shift assignment of this person.");
    }
    for (const id of toClose) await tx.query(`UPDATE shift_assignment SET effective_to = $2::date, updated_by = $3 WHERE id = $1`, [id, addDaysTo(effectiveFrom, -1), actorUserId]);
    const id = newId();
    await tx.query(`INSERT INTO shift_assignment (id, tenant_id, employee_id, shift_id, effective_from, effective_to, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)`, [id, tenantId, employeeId, shiftId, effectiveFrom, effectiveTo ?? null, actorUserId]);
    await recordAudit(tx, { tenantId, action: "shift_assignment.create", entity: "shift_assignment", entityId: id, actorUserId, after: { employeeId, shiftId, effectiveFrom }, occurredAt: this.d.clock.now() });
    return id;
  }

  /** The id of a live shift by its code, in any case; null when there is none. */
  async shiftIdByCode(tx: Tx, code: string): Promise<string | null> {
    const [s] = await tx.query(`SELECT id FROM shift WHERE code = upper($1) AND deleted_at IS NULL`, [code.trim()]);
    return s ? (s["id"] as string) : null;
  }

  /**
   * Shifts for people already on file, in bulk (D225). Columns: employee_no, shift_code, effective_from (required); effective_to and name
   * (for the reader) are optional. One bad row never stops the file; a dry run does everything and keeps nothing.
   */
  async importAssignments(tenantId: string, principal: Principal, body: { csv?: unknown; dryRun?: unknown } | undefined): Promise<AssignmentImportReport> {
    this.manager(principal, tenantId); // before the file is looked at
    const bad = (m: string) => fail(400, "bad_file", m);
    const csv = body?.csv;
    const dryRun = body?.dryRun === true;
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > 5 * 1024 * 1024) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const header = parsed.header.map((h) => h.toLowerCase());
    const known = ["employee_no", "shift_code", "effective_from", "effective_to", "name"];
    const unknown = header.filter((h) => !known.includes(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${known.join(", ")}.`);
    const missing = ["employee_no", "shift_code", "effective_from"].filter((c) => !header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);
    if (parsed.rows.length > MAX_IMPORT_ROWS) throw bad(`At most ${MAX_IMPORT_ROWS} rows per file.`);

    const report: AssignmentImportReport = { dryRun, total: parsed.rows.length, imported: 0, rejected: 0, rows: [] };
    try {
      await this.d.db.withTenant(tenantId, async (tx) => {
        const scope = await loadScope(tx, principal, this.today());
        for (const [i, cells] of parsed.rows.entries()) {
          const line = parsed.lines[i]!;
          const at = (c: string) => (cells[header.indexOf(c)] ?? "").trim();
          const no = at("employee_no");
          const reject = (errors: string[]) => {
            report.rejected++;
            report.rows.push({ line, ...(no ? { employeeNo: no } : {}), errors });
          };
          if (cells.length !== header.length) {
            reject([`the row has ${cells.length} columns, the header has ${header.length}`]);
            continue;
          }
          const errors: string[] = [];
          let emp: Row | undefined;
          if (!no) errors.push("employee_no: missing");
          else {
            [emp] = await tx.query(`SELECT id, tenant_id, user_id, company_id FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [no]);
            if (!emp) errors.push(`employee_no: no employee has the number "${no}"`);
            else if (accessLevel(principal, "attendance.manage", this.resource(emp), scope) !== "full") errors.push("employee_no: you may not set this person's shift");
          }
          const code = at("shift_code");
          const shiftId = code ? await this.shiftIdByCode(tx, code) : null;
          if (!code) errors.push("shift_code: missing");
          else if (!shiftId) errors.push(`shift_code: unknown shift "${code}"`);
          const from = at("effective_from");
          const to = at("effective_to") || undefined;
          if (!isDate(from)) errors.push("effective_from: write the date like 2026-12-01");
          if (to !== undefined && !isDate(to)) errors.push("effective_to: write the date like 2026-12-31, or leave it empty");
          if (errors.length > 0 || !emp || !shiftId) {
            reject(errors);
            continue;
          }
          await tx.query("SAVEPOINT assign_row");
          try {
            await this.assignIn(tx, tenantId, principal.userId, emp["id"], shiftId, from, to);
            // a shift from a past date changes days already computed: the daily job recomputes them (locked days stay as they are)
            if (from < this.today()) await this.queueRecompute(tx, tenantId, emp["id"], from, "shifts imported", principal.userId);
            await tx.query("RELEASE SAVEPOINT assign_row");
            report.imported++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT assign_row");
            const msg = err instanceof DomainError ? err.message.replace(/^Invalid request:\s*/, "") : `could not be saved: ${err instanceof Error ? err.message : String(err)}`;
            reject([err instanceof DomainError && err.code === "overlapping_assignment" ? "effective_from: overlaps a shift this person already has from a later date" : msg]);
          }
        }
        if (dryRun) throw new DryRunDone();
        // counts only (each assignment has its own entry)
        await recordAudit(tx, { tenantId, action: "shift_assignment.import", entity: "shift_assignment", entityId: tenantId, actorUserId: principal.userId, after: { total: report.total, imported: report.imported, rejected: report.rejected, dryRun: false }, occurredAt: this.d.clock.now() });
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
    }
    return report;
  }

  /**
   * A whole team's schedule at once (D276): a department, a branch, or a manager's direct reports, as they are today.
   *   from: a new regular shift from a date, one assignment per person (as "Assign a shift").
   *   days: a list of days (a whole month, say), each a shift or a day off, written as one-day roster changes; after the last day each
   *         person is back on their usual shift. A day a person already has changed is kept unless replaceExisting.
   * People HR leaves out (exclude), or may not manage, are skipped and said. One person's problem never stops the others; a dry run keeps nothing.
   */
  async teamSchedule(tenantId: string, principal: Principal, input: unknown): Promise<TeamScheduleReport> {
    this.manager(principal, tenantId);
    const v = parseWith(teamScheduleInput, input);
    const dryRun = v.dryRun === true;
    if (!isUuid(v.team.id)) throw notFound(v.team.by === "manager" ? "Manager" : v.team.by === "branch" ? "Branch" : "Department");
    if (v.mode === "from" && !isDate(v.effectiveFrom)) throw fail(400, "validation_error", "Invalid request: effectiveFrom must be a real date like 2026-12-01.");
    const days = v.mode === "days" ? [...v.days].sort((a, b) => a.date.localeCompare(b.date)) : [];
    if (v.mode === "days") {
      if (days.some((d) => !isDate(d.date))) throw fail(400, "validation_error", "Invalid request: every day must be a real date like 2026-12-01.");
      if (new Set(days.map((d) => d.date)).size !== days.length) throw fail(400, "validation_error", "Invalid request: a day appears twice.");
      if (daysBetween(days[0]!.date, days[days.length - 1]!.date) + 1 > SCHEDULE_VIEW_DAYS) throw fail(400, "validation_error", `Invalid request: the days can span at most ${SCHEDULE_VIEW_DAYS} days.`);
    }
    const excluded = new Set(v.exclude ?? []);
    const report: TeamScheduleReport = { dryRun, mode: v.mode, total: 0, changed: 0, skipped: 0, people: [] };
    try {
      await this.d.db.withTenant(tenantId, async (tx) => {
        const today = this.today();
        // the team must exist
        const teamTable = v.team.by === "manager" ? "employee" : v.team.by;
        if ((await tx.query(`SELECT 1 FROM ${teamTable} WHERE id = $1 AND deleted_at IS NULL`, [v.team.id])).length === 0) throw notFound(v.team.by === "manager" ? "Manager" : v.team.by === "branch" ? "Branch" : "Department");
        // the shifts must exist
        const shiftIds = v.mode === "from" ? [v.shiftId] : [...new Set(days.map((d) => d.shiftId).filter((s): s is string => s !== null))];
        for (const s of shiftIds) {
          if (!isUuid(s) || (await tx.query(`SELECT 1 FROM shift WHERE id = $1 AND deleted_at IS NULL`, [s])).length === 0) throw notFound("Shift");
        }
        const col = v.team.by === "manager" ? "manager_employee_id" : v.team.by === "branch" ? "branch_id" : "department_id";
        const members = await tx.query(
          `SELECT DISTINCT e.id, e.tenant_id, e.user_id, e.company_id, e.employee_no, e.first_name, e.last_name FROM employee e
             JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
            WHERE e.deleted_at IS NULL AND e.status IN ('active', 'on_leave') AND m.${col} = $1
            ORDER BY e.last_name, e.first_name, e.employee_no`,
          [v.team.id, today],
        );
        if (members.length > MAX_TEAM) throw fail(400, "validation_error", `This team has more than ${MAX_TEAM} people; use the shifts file instead.`);
        const scope = await loadScope(tx, principal, today);
        report.total = members.length;
        for (const emp of members) {
          const who = { employeeId: emp["id"] as string, employeeNo: emp["employee_no"] as string, name: `${emp["first_name"]} ${emp["last_name"]}` };
          const skip = (note: string) => {
            report.skipped++;
            report.people.push({ ...who, outcome: "skipped", note });
          };
          if (excluded.has(who.employeeId)) {
            skip("left out");
            continue;
          }
          if (accessLevel(principal, "attendance.manage", this.resource(emp), scope) !== "full") {
            skip("you may not set this person's shift");
            continue;
          }
          await tx.query("SAVEPOINT team_row");
          try {
            let keptDays: string[] = [];
            if (v.mode === "from") {
              await this.assignIn(tx, tenantId, principal.userId, who.employeeId, v.shiftId, v.effectiveFrom);
              if (v.effectiveFrom < today) await this.queueRecompute(tx, tenantId, who.employeeId, v.effectiveFrom, "team shift changed", principal.userId);
            } else {
              const lo = days[0]!.date;
              const hi = days[days.length - 1]!.date;
              if (!v.replaceExisting) {
                const existing = new Set(
                  (await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM roster_entry WHERE employee_id = $1 AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date`, [who.employeeId, lo, hi])).map((r) => r["d"] as string),
                );
                keptDays = days.filter((d) => existing.has(d.date)).map((d) => d.date);
              }
              const kept = new Set(keptDays);
              const write = days.filter((d) => !kept.has(d.date));
              for (const d of write) {
                await tx.query(
                  `INSERT INTO roster_entry (id, tenant_id, employee_id, work_date, shift_id, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)
                   ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, deleted_at = NULL, updated_by = EXCLUDED.created_by`,
                  [newId(), tenantId, who.employeeId, d.date, d.shiftId, principal.userId],
                );
              }
              if (write.length > 0) {
                await recordAudit(tx, {
                  tenantId, action: "roster_entry.team_set", entity: "employee", entityId: who.employeeId, actorUserId: principal.userId,
                  after: { team: v.team, from: lo, to: hi, days: write.length, kept: keptDays.length, replaceExisting: v.replaceExisting === true }, occurredAt: this.d.clock.now(),
                });
                if (write[0]!.date < today) await this.queueRecompute(tx, tenantId, who.employeeId, write[0]!.date, "team schedule changed", principal.userId);
              }
              if (write.length === 0) {
                await tx.query("RELEASE SAVEPOINT team_row");
                skip("every day is already changed for this person");
                continue;
              }
            }
            await tx.query("RELEASE SAVEPOINT team_row");
            report.changed++;
            report.people.push({ ...who, outcome: "changed", ...(keptDays.length > 0 ? { keptDays } : {}) });
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT team_row");
            if (!(err instanceof DomainError)) throw err;
            skip(err.code === "overlapping_assignment" ? "already has a shift change planned from a later date" : err.message.replace(/^Invalid request:\s*/, ""));
          }
        }
        if (dryRun) throw new DryRunDone();
        // counts only (each person has their own entry)
        await recordAudit(tx, {
          tenantId, action: "team_schedule.apply", entity: v.team.by, entityId: v.team.id, actorUserId: principal.userId,
          after: { mode: v.mode, total: report.total, changed: report.changed, skipped: report.skipped }, occurredAt: this.d.clock.now(),
        });
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
    }
    return report;
  }

  async listAssignments(tenantId: string, principal: Principal, employeeId: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.read");
      const rows = await tx.query(
        `SELECT id, shift_id, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM shift_assignment WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY effective_from`,
        [employeeId],
      );
      return { items: rows.map((r) => ({ id: r["id"], shiftId: r["shift_id"], effectiveFrom: r["from_s"], effectiveTo: r["to_s"] })) };
    });
  }

  /** One day's shift for one person, over their assignment (a rotating roster). A null shift is a day off. */
  async setRoster(tenantId: string, principal: Principal, employeeId: string, input: unknown): Promise<{ id: string; workDate: string; shiftId: string | null }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.manage", true);
      const v = parseWith(rosterInput, input);
      if (!isDate(v.workDate)) throw fail(400, "validation_error", "Invalid request: workDate must be a real date.");
      if (v.shiftId !== null) {
        if (!isUuid(v.shiftId)) throw notFound("Shift");
        if ((await tx.query(`SELECT 1 FROM shift WHERE id = $1 AND deleted_at IS NULL`, [v.shiftId])).length === 0) throw notFound("Shift");
      }
      const [row] = await tx.query(
        `INSERT INTO roster_entry (id, tenant_id, employee_id, work_date, shift_id, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)
         ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, deleted_at = NULL, updated_by = EXCLUDED.created_by RETURNING id`,
        [newId(), tenantId, employeeId, v.workDate, v.shiftId, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "roster_entry.set", entity: "roster_entry", entityId: row!["id"], actorUserId: principal.userId, after: { employeeId, workDate: v.workDate, shiftId: v.shiftId }, occurredAt: this.d.clock.now() });
      if (v.workDate < this.today()) await this.queueRecompute(tx, tenantId, employeeId, v.workDate, "roster changed", principal.userId);
      return { id: row!["id"], workDate: v.workDate, shiftId: v.shiftId };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Punches
  // ---------------------------------------------------------------------------------------------------------------

  /** Asks for the person's days from `fromDate` to be recomputed (once per person; an earlier date widens the open request). Also used by device uploads. */
  async queueRecompute(tx: Tx, tenantId: string, employeeId: string, fromDate: string, reason: string, actor: string | null): Promise<void> {
    const [open] = await tx.query(`SELECT id, to_char(from_date,'YYYY-MM-DD') AS from_s FROM attendance_recompute_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL ORDER BY from_date LIMIT 1`, [employeeId]);
    if (open) {
      if (fromDate < open["from_s"]) await tx.query(`UPDATE attendance_recompute_request SET from_date = $2::date WHERE id = $1`, [open["id"], fromDate]);
      return;
    }
    await tx.query(`INSERT INTO attendance_recompute_request (id, tenant_id, employee_id, from_date, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)`, [newId(), tenantId, employeeId, fromDate, reason, actor]);
  }

  /** The web clock. The server's time is used; the person cannot choose it. A second click within a minute is ignored. */
  async punch(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; direction: string; punchedAt: string; duplicate: boolean }> {
    this.anyone(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.ownEmployee(tx, principal, "attendance.punch");
      // HR can mark a person as not clocking in and out (D194): their web clock is hidden and a punch is refused
      if (emp["clocks_in_out"] === false) throw fail(409, "does_not_clock", "Your record is set to not clock in and out. Ask HR if this is wrong.");
      const v = parseWith(punchInput, input);
      // the web and phone clock only record a punch with the person's location (D355): without it nothing is stored
      if (!v.location) throw fail(400, "location_required", "Location is needed to clock in or out. Allow location for this site or app, then try again.");
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 41))`, [`punch:${emp["id"]}`]);
      const now = new Date(Math.floor(this.d.clock.now().getTime() / 1000) * 1000);
      const [last] = await tx.query(`SELECT id, direction, source, punched_at FROM time_log WHERE employee_id = $1 AND ${LIVE("time_log")} ORDER BY punched_at DESC, created_at DESC LIMIT 1`, [emp["id"]]);
      if (last && last["source"] === "web" && Math.abs(now.getTime() - (last["punched_at"] as Date).getTime()) < DUPLICATE_CLICK_SECONDS * 1000) {
        return { id: last["id"], direction: last["direction"], punchedAt: (last["punched_at"] as Date).toISOString(), duplicate: true };
      }
      const direction = v.direction ?? (last && last["direction"] === "in" ? "out" : "in");
      const hash = sha(`${emp["id"]}|${Math.floor(now.getTime() / 1000)}|${direction}|web|`);
      const id = newId();
      const rows = await tx.query(
        `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, device_id, source_hash, created_by, latitude, longitude, accuracy_m, location_status)
         VALUES ($1,$2,$3,$4,$5,'web',$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (tenant_id, employee_id, source_hash) DO NOTHING RETURNING id`,
        [id, tenantId, emp["id"], now, direction, v.deviceId ?? null, hash, principal.userId,
          v.location.latitude.toFixed(6), v.location.longitude.toFixed(6),
          v.location.accuracyM !== undefined ? Math.round(v.location.accuracyM) : null, "captured"],
      );
      if (rows.length === 0) {
        const [dup] = await tx.query(`SELECT id, direction, punched_at FROM time_log WHERE employee_id = $1 AND source_hash = $2`, [emp["id"], hash]);
        return { id: dup!["id"], direction: dup!["direction"], punchedAt: (dup!["punched_at"] as Date).toISOString(), duplicate: true };
      }
      return { id, direction, punchedAt: now.toISOString(), duplicate: false };
    });
  }

  /**
   * Bulk punches from a device export or CSV (the fallback for device adapters). Each row is checked on its own; the same punch
   * twice is stored once. A dry run reports exactly what a real run would do and stores nothing.
   */
  async importPunches(tenantId: string, principal: Principal, input: { rows?: unknown; dryRun?: unknown }): Promise<ImportReport> {
    this.manager(principal, tenantId);
    if (!Array.isArray(input?.rows)) throw fail(400, "validation_error", "Invalid request: rows must be a list.");
    if (input.rows.length > MAX_IMPORT_ROWS) throw fail(400, "validation_error", `Invalid request: at most ${MAX_IMPORT_ROWS} rows per import.`);
    if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") throw fail(400, "validation_error", "Invalid request: dryRun is true or false.");
    const dryRun = input.dryRun === true;
    const rows = input.rows as unknown[];
    const limit = this.d.clock.now().getTime() + 24 * 3600_000;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emps = await tx.query(`SELECT id, employee_no, status FROM employee WHERE deleted_at IS NULL`);
      const byNo = new Map(emps.map((e) => [e["employee_no"] as string, e]));
      const report: ImportReport = { dryRun, total: rows.length, imported: 0, duplicates: 0, errors: [] };
      const seen = new Set<string>();
      const earliest = new Map<string, string>();
      for (const [i, raw] of rows.entries()) {
        const n = i + 1;
        const bad = (message: string) => void report.errors.push({ row: n, message });
        const r = (raw ?? {}) as Row;
        const emp = typeof r["employeeNo"] === "string" ? byNo.get(r["employeeNo"]) : undefined;
        if (!emp) { bad("Unknown employee number."); continue; }
        if (emp["status"] === "pre_hire") { bad("That employee has not started yet."); continue; }
        const at = parseInstant(r["punchedAt"]);
        if (!at) { bad("punchedAt must be a date and time with a zone, like 2025-03-03T08:00:00+08:00."); continue; }
        if (at.getTime() > limit) { bad("The punch is more than 24 hours in the future."); continue; }
        if (r["direction"] !== "in" && r["direction"] !== "out") { bad('direction must be "in" or "out".'); continue; }
        if (r["deviceId"] !== undefined && (typeof r["deviceId"] !== "string" || r["deviceId"].length > 100)) { bad("deviceId must be text of at most 100 characters."); continue; }
        const device = (r["deviceId"] as string | undefined) ?? "";
        const hash = sha(`${emp["id"]}|${Math.floor(at.getTime() / 1000)}|${r["direction"]}|import|${device}`);
        const key = `${emp["id"]}|${hash}`;
        const exists = seen.has(key) || (await tx.query(`SELECT 1 FROM time_log WHERE employee_id = $1 AND source_hash = $2`, [emp["id"], hash])).length > 0;
        seen.add(key);
        if (exists) { report.duplicates++; continue; }
        report.imported++;
        const day = addDaysTo(localDate(toAbs(at)), -1);
        const prev = earliest.get(emp["id"]);
        if (!prev || day < prev) earliest.set(emp["id"], day);
        if (!dryRun) {
          await tx.query(
            `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, device_id, source_hash, created_by) VALUES ($1,$2,$3,$4,$5,'import',$6,$7,$8)`,
            [newId(), tenantId, emp["id"], at, r["direction"], device || null, hash, principal.userId],
          );
        }
      }
      if (!dryRun) {
        for (const [empId, from] of earliest) await this.queueRecompute(tx, tenantId, empId, from, "punches imported", principal.userId);
        await recordAudit(tx, { tenantId, action: "time_log.import", entity: "time_log", entityId: tenantId, actorUserId: principal.userId, after: { total: report.total, imported: report.imported, duplicates: report.duplicates, errors: report.errors.length }, occurredAt: this.d.clock.now() });
      }
      return report;
    });
  }

  async listPunches(tenantId: string, principal: Principal, employeeId: string, o: { from?: unknown; to?: unknown }): Promise<{ punches: Array<Record<string, unknown>> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.read");
      const { from, to } = this.range(o.from, o.to);
      const rows = await tx.query(`SELECT l.id, l.direction, l.source, l.device_id, l.punched_at, l.latitude, l.longitude, l.accuracy_m, l.location_status, v.reason AS void_reason FROM time_log l LEFT JOIN time_log_void v ON v.time_log_id = l.id WHERE l.employee_id = $1 AND l.punched_at >= $2 AND l.punched_at < $3 ORDER BY l.punched_at, l.created_at`, [
        employeeId, fromAbs(absMinute(from, 0)), fromAbs(absMinute(addDaysTo(to, 1), 0)),
      ]);
      return { punches: rows.map((r) => ({ id: r["id"], direction: r["direction"], source: r["source"], deviceId: r["device_id"], punchedAt: (r["punched_at"] as Date).toISOString(), voided: r["void_reason"] !== null, voidReason: r["void_reason"] ?? null,
        location: r["latitude"] === null || r["latitude"] === undefined ? null : { latitude: Number(r["latitude"]), longitude: Number(r["longitude"]), accuracyM: r["accuracy_m"] ?? null },
        locationStatus: r["location_status"] ?? null })) };
    });
  }

  /**
   * Every in and out of one person over a period, with the day's time in and time out that payroll's hours come from, and what became of
   * each punch: used, merged into another (the same arrival on the web and a clock), or left without its pair (D333). It runs the same
   * pairing and the same work-date rule as the daily computation, so what it shows is what the day was worked out from. At most 62 days.
   */
  async timeEntries(tenantId: string, principal: Principal, employeeId: string, o: { from?: unknown; to?: unknown }): Promise<TimeEntries> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.read");
      const { from, to } = this.range(o.from, o.to);
      if (daysBetween(from, to) + 1 > TIME_ENTRIES_DAYS) throw fail(400, "validation_error", `The range can be at most ${TIME_ENTRIES_DAYS} days.`);
      const lo = addDaysTo(from, -3);
      const hi = addDaysTo(to, 3);
      const scheduleFor = await this.scheduler(tx, employeeId, lo, hi);
      const startAbsFor = (date: string): number | null => {
        const s = scheduleFor(date).shift;
        return s ? absMinute(date, s["start_min"]) : null;
      };
      const names = new Map((await tx.query(`SELECT serial_no, name FROM biometric_device`)).map((r) => [r["serial_no"] as string, r["name"] as string]));
      const rows = await tx.query(`SELECT id, direction, source, device_id, punched_at, latitude, longitude, accuracy_m, location_status FROM time_log WHERE employee_id = $1 AND punched_at >= $2 AND punched_at < $3 AND ${LIVE("time_log")}`, [
        employeeId, fromAbs(absMinute(lo, 0)), fromAbs(absMinute(addDaysTo(hi, 1), 0)),
      ]);
      const raw = rows.map((r) => ({ id: r["id"] as string, atAbs: toAbs(r["punched_at"] as Date), direction: r["direction"] as "in" | "out", source: r["source"] as string, deviceId: (r["device_id"] as string | null) ?? null,
        location: r["latitude"] === null || r["latitude"] === undefined ? null : { latitude: Number(r["latitude"]), longitude: Number(r["longitude"]), accuracyM: (r["accuracy_m"] as number | null) ?? null },
        locationStatus: (r["location_status"] as string | null) ?? null }));
      const punches = raw.map((r) => ({ id: r.id, atAbs: r.atAbs, direction: r.direction, source: r.source }));
      const { paired, outcomes } = pairPunchesDetailed(punches);
      const dateOf = new Map<string, string>();
      for (const o2 of outcomes) {
        if (o2.role === "in" || o2.role === "out") dateOf.set(o2.punch.id!, attribute(paired.sessions[o2.session!]!.inAbs, startAbsFor));
        else if (o2.role === "open_in" || o2.role === "orphan_out") dateOf.set(o2.punch.id!, attribute(o2.punch.atAbs, startAbsFor));
      }
      for (const o2 of outcomes) if (o2.role === "merged") dateOf.set(o2.punch.id!, dateOf.get(o2.into!.id!) ?? attribute(o2.punch.atAbs, startAbsFor));
      const byId = new Map(raw.map((r) => [r.id, r]));
      const dayRows = new Map((await tx.query(`${DAY_SQL} WHERE d.employee_id = $1 AND d.work_date BETWEEN $2::date AND $3::date`, [employeeId, from, to])).map((r) => [r["work_s"] as string, dayView(r)]));
      const shiftRows = new Map((await tx.query(`SELECT id, code, start_min, end_min FROM shift WHERE deleted_at IS NULL`)).map((r) => [r["id"] as string, r]));
      const clock = (abs: number) => fromAbs(abs).toISOString();
      const days = new Map<string, EntryDay>();
      const dayFor = (date: string): EntryDay => {
        let d = days.get(date);
        if (!d) {
          const v = dayRows.get(date);
          // the shift the day was worked out under, or else the one the person is scheduled for (a day not worked out yet)
          const planned = scheduleFor(date);
          const sh = (v?.shiftId ? shiftRows.get(v.shiftId) : undefined) ?? planned.shift;
          days.set(
            date,
            (d = {
              date, timeIn: null, timeOut: null, status: v?.status ?? null, dayType: v?.dayType ?? null, restDay: v?.restDay ?? planned.restDay, scheduledMinutes: v?.scheduledMinutes ?? 0,
              workedMinutes: v?.workedMinutes ?? 0, lateMinutes: v?.lateMinutes ?? 0, undertimeMinutes: v?.undertimeMinutes ?? 0, otMinutesApproved: v?.otMinutesApproved ?? 0,
              otMinutesAvailable: v?.otMinutesAvailable ?? 0, ndMinutes: v?.ndMinutes ?? 0, locked: v?.locked ?? false,
              shift: sh ? { code: sh["code"] as string, start: fmtHm(sh["start_min"] as number), end: fmtHm(sh["end_min"] as number) } : null, problems: [], punches: [],
            }),
          );
        }
        return d;
      };
      for (const date of dayRows.keys()) dayFor(date);
      const note = (role: string, into?: { id?: string }): string | null => {
        if (role === "open_in") return "No time out after this";
        if (role === "orphan_out") return "No time in before this";
        if (role === "merged") {
          const kept = into?.id ? byId.get(into.id) : undefined;
          return kept ? `Same ${kept.direction === "in" ? "arrival" : "departure"} as the ${kept.source === "device" ? "clock" : kept.source} punch kept` : "Same event as another punch";
        }
        return null;
      };
      for (const o2 of outcomes) {
        const date = dateOf.get(o2.punch.id!);
        if (!date || date < from || date > to) continue;
        const r = byId.get(o2.punch.id!)!;
        const d = dayFor(date);
        d.punches.push({
          id: r.id, at: clock(r.atAbs), direction: r.direction, source: r.source, device: r.deviceId ? names.get(r.deviceId) ?? r.deviceId : null,
          used: o2.role !== "merged", note: note(o2.role, o2.into), location: r.location, locationStatus: r.locationStatus,
        });
        if (o2.role === "open_in" && !d.problems.includes("Missing time out")) d.problems.push("Missing time out");
        if (o2.role === "orphan_out" && !d.problems.includes("Missing time in")) d.problems.push("Missing time in");
      }
      for (const d of days.values()) {
        d.punches.sort((a, b) => a.at.localeCompare(b.at) || (a.direction === b.direction ? 0 : a.direction === "in" ? -1 : 1));
        const used = d.punches.filter((p) => p.used);
        const ins = used.filter((p) => p.direction === "in");
        const outs = used.filter((p) => p.direction === "out");
        d.timeIn = ins.length ? ins[0]!.at : null;
        d.timeOut = outs.length ? outs[outs.length - 1]!.at : null;
      }
      const [held] = await tx.query(`SELECT count(*)::int AS n FROM biometric_held_punch WHERE resolved_at IS NULL`);
      return { employeeId, from, to, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)), waitingForAPerson: (held?.["n"] as number) ?? 0 };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Computing days
  // ---------------------------------------------------------------------------------------------------------------

  /** Recomputes an employee's days from `from` to `to` (inclusive), writing a record for each day that has something to show. */
  /**
   * Which shift a person works on each date from `lo` to `hi`: a one-day roster entry first (a null shift is a day off), else their
   * assignment with its rest days (or the company's rest days when the shift names none), else no shift and the company's rest days.
   */
  private async scheduler(tx: Tx, employeeId: string, lo: string, hi: string): Promise<(date: string) => Scheduled> {
    const shifts = new Map((await tx.query(`SELECT * FROM shift WHERE deleted_at IS NULL`)).map((s) => [s["id"] as string, s]));
    const assignments = await tx.query(
      `SELECT shift_id, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM shift_assignment
        WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [employeeId, lo, hi],
    );
    const roster = new Map(
      (await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, shift_id FROM roster_entry WHERE employee_id = $1 AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date`, [employeeId, lo, hi])).map((r) => [r["d"] as string, r["shift_id"] as string | null]),
    );
    const [setting] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL`);
    const tenantRest = new Set<number>((setting?.["rest_days"] as number[] | undefined) ?? [0, 6]);
    const cache = new Map<string, Scheduled>();
    return (date: string): Scheduled => {
      const hit = cache.get(date);
      if (hit) return hit;
      let out: Scheduled;
      if (roster.has(date)) {
        const id = roster.get(date)!;
        out = id === null ? { shift: null, restDay: true, source: "roster" } : { shift: shifts.get(id) ?? null, restDay: false, source: "roster" };
      } else {
        const a = assignments.find((x) => x["from_s"] <= date && (x["to_s"] === null || x["to_s"] >= date));
        const s = a ? shifts.get(a["shift_id"]) ?? null : null;
        const rest = s ? new Set<number>((s["rest_days"] as number[] | null) ?? [...tenantRest]).has(weekday(date)) : tenantRest.has(weekday(date));
        const source = s ? "assignment" : "default";
        out = rest ? { shift: null, restDay: true, source } : { shift: s, restDay: false, source };
      }
      cache.set(date, out);
      return out;
    };
  }

  /** A person's schedule, day by day (D225): what they work and when, or that it is a rest day. At most 62 days at a time. */
  async schedule(tenantId: string, principal: Principal, employeeId: string, o: { from?: unknown; to?: unknown }): Promise<{ days: ScheduleDay[] }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.read");
      const { from, to } = this.range(o.from, o.to);
      if (daysBetween(from, to) + 1 > SCHEDULE_VIEW_DAYS) throw fail(400, "validation_error", `The range can be at most ${SCHEDULE_VIEW_DAYS} days.`);
      const at = await this.scheduler(tx, employeeId, from, to);
      const days: ScheduleDay[] = [];
      for (let date = from; date <= to; date = addDaysTo(date, 1)) {
        const s = at(date);
        days.push({
          date, shiftId: s.shift?.["id"] ?? null, shiftCode: s.shift?.["code"] ?? null, shiftName: s.shift?.["name"] ?? null,
          start: s.shift ? fmtHm(s.shift["start_min"]) : null, end: s.shift ? fmtHm(s.shift["end_min"]) : null, restDay: s.restDay, source: s.source,
        });
      }
      return { days };
    });
  }

  private async computeRange(tx: Tx, tenantId: string, emp: Row, from: string, to: string, today: string): Promise<RecomputeResult> {
    const lo = addDaysTo(from, -3);
    const hi = addDaysTo(to, 3);
    const settings = await this.settingsIn(tx);
    const scheduleFor = await this.scheduler(tx, emp["id"], lo, hi);
    const holidays = new Map(
      (await tx.query(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, day_type FROM holiday WHERE deleted_at IS NULL AND holiday_date BETWEEN $1::date AND $2::date`, [from, to])).map((r) => [r["d"] as string, r["day_type"] as HolidayType]),
    );
    const otMinutes = new Map<string, number>();
    // overtime taken as offset was credited as leave when approved (D270), so it is never paid: only paid overtime counts here
    for (const r of await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, SUM(minutes)::int AS m FROM overtime_request WHERE employee_id = $1 AND status = 'approved' AND credit_as = 'pay' AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date GROUP BY work_date`, [emp["id"], from, to])) otMinutes.set(r["d"], r["m"]);
    const leaves = await tx.query(
      `SELECT to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e, day_part, start_min, end_min FROM leave_request
        WHERE employee_id = $1 AND status = 'approved' AND deleted_at IS NULL AND start_date <= $3::date AND end_date >= $2::date`,
      [emp["id"], from, to],
    );
    const punches = (
      await tx.query(`SELECT punched_at, direction, source FROM time_log WHERE employee_id = $1 AND punched_at >= $2 AND punched_at < $3 AND ${LIVE("time_log")}`, [emp["id"], fromAbs(absMinute(lo, 0)), fromAbs(absMinute(addDaysTo(hi, 1), 0))])
    ).map((r) => ({ atAbs: toAbs(r["punched_at"] as Date), direction: r["direction"] as "in" | "out", source: r["source"] as string }));
    const paired = pairPunches(punches);

    const specOf = (s: Row): ShiftSpec => ({ kind: s["kind"], startMin: s["start_min"], endMin: s["end_min"], breakMin: s["break_min"], graceMin: s["grace_min"], requiredMin: s["required_min"] ?? 0 });
    const startAbsFor = (date: string): number | null => {
      const s = scheduleFor(date).shift;
      return s ? absMinute(date, s["start_min"]) : null;
    };

    // which work date each session and each unpaired punch belongs to
    const byDate = new Map<string, { sessions: Array<{ inAbs: number; outAbs: number }>; openIns: number[]; orphanOuts: number[] }>();
    const bucket = (date: string) => {
      let b = byDate.get(date);
      if (!b) byDate.set(date, (b = { sessions: [], openIns: [], orphanOuts: [] }));
      return b;
    };
    for (const s of paired.sessions) bucket(attribute(s.inAbs, startAbsFor)).sessions.push(s);
    for (const t of paired.openIns) bucket(attribute(t, startAbsFor)).openIns.push(t);
    for (const t of paired.orphanOuts) bucket(attribute(t, startAbsFor)).orphanOuts.push(t);

    const existing = new Map((await tx.query(`SELECT id, to_char(work_date,'YYYY-MM-DD') AS d, inputs_hash, locked_at FROM attendance_day WHERE employee_id = $1 AND work_date BETWEEN $2::date AND $3::date`, [emp["id"], from, to])).map((r) => [r["d"] as string, r]));
    const result: RecomputeResult = { days: 0, changed: 0, locked: 0 };
    const now = this.d.clock.now();

    for (let date = from; date <= to; date = addDaysTo(date, 1)) {
      if (date < emp["hired_s"] || (emp["sep_s"] && date >= emp["sep_s"])) continue;
      const old = existing.get(date);
      if (old && old["locked_at"] !== null) { result.locked++; continue; }
      const sched = scheduleFor(date);
      const b = byDate.get(date) ?? { sessions: [], openIns: [], orphanOuts: [] };
      const input = {
        date, shift: sched.shift ? specOf(sched.shift) : null, restDay: sched.restDay, holiday: holidays.get(date) ?? null, sessions: b.sessions, openIns: b.openIns,
        orphanOuts: b.orphanOuts, approvedOtMin: otMinutes.get(date) ?? 0, isPast: date < today,
        ...leaveOn(leaves.filter((l) => l["s"] <= date && l["e"] >= date), sched.shift ? specOf(sched.shift) : null),
        nd: { startMin: settings.ndStartMin, endMin: settings.ndEndMin },
      };
      const r: DayResult = computeDay(input);
      const hash = sha(JSON.stringify({ input, shiftId: sched.shift?.["id"] ?? null }));
      if (r.status === null) {
        if (old) {
          await tx.query(`DELETE FROM attendance_day WHERE id = $1`, [old["id"]]);
          result.changed++;
        }
        continue;
      }
      result.days++;
      if (old && old["inputs_hash"] === hash) continue;
      await tx.query(
        `INSERT INTO attendance_day (id, tenant_id, employee_id, work_date, shift_id, scheduled_minutes, worked_minutes, late_minutes, undertime_minutes, ot_minutes_available,
                                     ot_minutes_approved, nd_minutes, day_type, rest_day, status, settings_version, inputs_hash, computed_at, leave_minutes)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, scheduled_minutes = EXCLUDED.scheduled_minutes, worked_minutes = EXCLUDED.worked_minutes,
           late_minutes = EXCLUDED.late_minutes, undertime_minutes = EXCLUDED.undertime_minutes, ot_minutes_available = EXCLUDED.ot_minutes_available,
           ot_minutes_approved = EXCLUDED.ot_minutes_approved, nd_minutes = EXCLUDED.nd_minutes, day_type = EXCLUDED.day_type, rest_day = EXCLUDED.rest_day, status = EXCLUDED.status,
           settings_version = EXCLUDED.settings_version, inputs_hash = EXCLUDED.inputs_hash, computed_at = EXCLUDED.computed_at, leave_minutes = EXCLUDED.leave_minutes`,
        [newId(), tenantId, emp["id"], date, sched.shift?.["id"] ?? null, r.scheduledMinutes, r.workedMinutes, r.lateMinutes, r.undertimeMinutes, r.otAvailableMinutes, r.otApprovedMinutes,
         r.ndMinutes, r.dayType, r.restDay, r.status, settings.version, hash, now, r.leaveMinutes],
      );
      result.changed++;
    }
    return result;
  }

  /**
   * HR fixes a person's time card directly (D343): adds the missing or right in and out, and takes wrong punches out of the hours, in one
   * step with a reason. Nothing is edited or deleted: an added punch is a new punch with source "manual", a removed one gets a void row saying who
   * and why. It is the same for everyone, but the company can switch it off or limit how far back it reaches (Company settings > HR policy), and
   * a day payroll has locked is refused. The audit record keeps the reason, so HR is answerable for every change.
   */
  async fixPunches(tenantId: string, principal: Principal, employeeId: string, input: unknown): Promise<{ added: string[]; voided: string[]; recompute: RecomputeResult }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { emp } = await this.employeeFor(tx, employeeId, principal, "attendance.manage", true);
      const v = parseWith(fixInput, input);
      const adds = v.add ?? [];
      const voids = [...new Set(v.void ?? [])];
      if (adds.length === 0 && voids.length === 0) throw fail(400, "validation_error", "Invalid request: add a punch or choose one to remove.");
      const policy = await hrPolicyIn(tx);
      if (!policy.hrPunchEntry) throw fail(409, "hr_entry_off", "Entering punches directly is turned off for this company (Company settings > HR policy).");
      if (emp["status"] === "pre_hire") throw fail(409, "not_employed", "That employee has not started yet.");
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 41))`, [`punch:${emp["id"]}`]);
      const now = this.d.clock.now();
      const today = this.today();
      const touched: Array<{ date: string; early: boolean }> = [];
      const note = (at: Date) => {
        const abs = toAbs(at);
        touched.push({ date: localDate(abs), early: ((abs % 1440) + 1440) % 1440 < 720 });
      };
      const added: string[] = [];
      const seen = new Set<string>();
      for (const a of adds) {
        const at = parseInstant(a.punchedAt);
        if (!at) throw fail(400, "validation_error", "Invalid request: punchedAt must be a date and time with a zone, like 2025-03-03T08:00:00+08:00.");
        if (at.getTime() > now.getTime() + 60_000) throw fail(400, "validation_error", "Invalid request: a punch cannot be in the future.");
        if (localDate(toAbs(at)) < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the punch is before the hire date.");
        const sec = Math.floor(at.getTime() / 1000);
        const key = `${sec}|${a.direction}`;
        const [dup] = await tx.query(`SELECT 1 FROM time_log l WHERE l.employee_id = $1 AND l.punched_at = $2 AND l.direction = $3 AND ${LIVE("l")}`, [emp["id"], new Date(sec * 1000), a.direction]);
        if (seen.has(key) || dup) throw fail(409, "duplicate_punch", `There is already ${a.direction === "in" ? "an in" : "an out"} punch at that time.`);
        seen.add(key);
        const id = newId();
        await tx.query(
          `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, source_hash, created_by) VALUES ($1,$2,$3,$4,$5,'manual',$6,$7)`,
          [id, tenantId, emp["id"], new Date(sec * 1000), a.direction, sha(`manual|${id}`), principal.userId],
        );
        added.push(id);
        note(at);
      }
      for (const id of voids) {
        if (!isUuid(id)) throw notFound("Punch");
        const [row] = await tx.query(`SELECT l.punched_at, ${LIVE("l")} AS live FROM time_log l WHERE l.id = $1 AND l.employee_id = $2`, [id, emp["id"]]);
        if (!row) throw notFound("Punch");
        if (!row["live"]) throw fail(409, "already_removed", "That punch has already been removed.");
        await tx.query(`INSERT INTO time_log_void (id, tenant_id, time_log_id, employee_id, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), tenantId, id, emp["id"], v.reason, principal.userId]);
        note(row["punched_at"] as Date);
      }
      const oldest = addDaysTo(today, -policy.hrPunchMaxDaysBack);
      for (const t of touched) {
        if (t.date < oldest) throw fail(409, "too_old", `HR can fix a day up to ${policy.hrPunchMaxDaysBack} days back. Change the limit in Company settings > HR policy.`);
      }
      // a punch in the morning may belong to the night shift that began the day before
      const dates = [...new Set(touched.flatMap((t) => (t.early ? [t.date, addDaysTo(t.date, -1)] : [t.date])))];
      const locked = await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM attendance_day WHERE employee_id = $1 AND work_date = ANY($2::date[]) AND locked_at IS NOT NULL`, [emp["id"], dates]);
      const lockedOwn = locked.filter((r) => touched.some((t) => r["d"] === t.date || (t.early && r["d"] === addDaysTo(t.date, -1))));
      if (lockedOwn.length > 0) throw fail(409, "day_locked", `Payroll has locked ${lockedOwn.map((r) => r["d"]).join(", ")}, so its punches cannot change.`);
      const sorted = touched.map((t) => t.date).sort();
      const recompute = await this.computeRange(tx, tenantId, emp, addDaysTo(sorted[0]!, -1), addDaysTo(sorted[sorted.length - 1]!, 1), today);
      await recordAudit(tx, {
        tenantId, action: "time_log.hr_fix", entity: "employee", entityId: employeeId, actorUserId: principal.userId,
        after: { reason: v.reason, added: added.length, voided: voids.length, days: dates }, occurredAt: now,
      });
      return { added, voided: voids, recompute };
    });
  }

  async recompute(tenantId: string, principal: Principal, employeeId: string, o: { from?: unknown; to?: unknown }): Promise<RecomputeResult> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { emp } = await this.employeeFor(tx, employeeId, principal, "attendance.manage", true);
      const { from, to } = this.range(o.from, o.to);
      const r = await this.computeRange(tx, tenantId, emp, from, to, this.today());
      await recordAudit(tx, { tenantId, action: "attendance.recompute", entity: "employee", entityId: employeeId, actorUserId: principal.userId, after: { from, to, days: r.days, changed: r.changed, locked: r.locked }, occurredAt: this.d.clock.now() });
      return r;
    });
  }

  async listDays(tenantId: string, principal: Principal, employeeId: string, o: { from?: unknown; to?: unknown }): Promise<{ days: DayView[] }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "attendance.read");
      const { from, to } = this.range(o.from, o.to);
      const rows = await tx.query(`${DAY_SQL} WHERE d.employee_id = $1 AND d.work_date BETWEEN $2::date AND $3::date ORDER BY d.work_date`, [employeeId, from, to]);
      return { days: rows.map(dayView) };
    });
  }

  /** Everyone's day for one date, limited to the people the viewer may see (a simple "who is in" view for HR and managers). */
  async daysOn(tenantId: string, principal: Principal, date: unknown): Promise<{ days: DayView[] }> {
    if (!isDate(date)) throw fail(400, "validation_error", "date must be a real date like 2025-03-03.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      const rows = await tx.query(
        `SELECT d.*, to_char(d.work_date,'YYYY-MM-DD') AS work_s, e.user_id AS emp_user_id, e.company_id AS emp_company_id, e.tenant_id AS emp_tenant_id
           FROM attendance_day d JOIN employee e ON e.id = d.employee_id AND e.tenant_id = d.tenant_id WHERE d.work_date = $1::date ORDER BY e.employee_no LIMIT 2000`,
        [date],
      );
      const allowed = rows.filter((r) => this.can(principal, "attendance.read", { tenant_id: r["emp_tenant_id"], user_id: r["emp_user_id"], id: r["employee_id"], company_id: r["emp_company_id"] }, scope));
      return { days: allowed.map(dayView) };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // For payroll (called inside payroll's own transaction; payroll has already checked who may ask)
  // ---------------------------------------------------------------------------------------------------------------

  /** Brings an employee's days for a period up to date before payroll reads them. Locked days are left as they are. */
  async ensureDays(tx: Tx, tenantId: string, employeeId: string, from: string, to: string): Promise<RecomputeResult> {
    const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!emp) throw notFound("Employee");
    return this.computeRange(tx, tenantId, emp, from, to, this.today());
  }

  /** The computed days of an employee in a period, for payroll. */
  async daysInPeriod(tx: Tx, employeeId: string, from: string, to: string): Promise<Array<Record<string, any>>> {
    const rows = await tx.query(`${DAY_SQL} WHERE d.employee_id = $1 AND d.work_date BETWEEN $2::date AND $3::date ORDER BY d.work_date`, [employeeId, from, to]);
    return rows.map((r) => ({ ...dayView(r), workDate: r["work_s"] as string }));
  }

  /** Payroll locks the days a locked run used; from then on they never change (D65). Returns how many were locked. */
  async lockDays(tx: Tx, employeeIds: string[], from: string, to: string): Promise<number> {
    if (employeeIds.length === 0) return 0;
    const rows = await tx.query(
      `UPDATE attendance_day SET locked_at = $4 WHERE employee_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date AND locked_at IS NULL RETURNING id`,
      [employeeIds, from, to, this.d.clock.now()],
    );
    return rows.length;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The daily job
  // ---------------------------------------------------------------------------------------------------------------

  /** Every active customer tenant; per-tenant failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<{ tenants: number; requests: number; days: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: tenants.length, requests: 0, days: 0 };
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.runDaily(t["id"]);
        total.requests += r.requests;
        total.days += r.days;
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`attendance daily job failed for ${failures.length} tenant(s): ${failures.slice(0, 5).join("; ")}`);
    return total;
  }

  /** Consumes the queued recompute requests, then computes yesterday and today for everyone who has a schedule or a punch. */
  async runDaily(tenantId: string, asOf?: string): Promise<{ requests: number; days: number }> {
    const today = asOf ?? this.today();
    if (!isDate(today)) throw fail(400, "validation_error", "asOf must be a real date.");
    const yesterday = addDaysTo(today, -1);
    return this.d.db.withTenant(tenantId, async (tx) => {
      let days = 0;
      const reqs = await tx.query(`SELECT id, employee_id, to_char(from_date,'YYYY-MM-DD') AS from_s FROM attendance_recompute_request WHERE status = 'pending' AND deleted_at IS NULL ORDER BY created_at, id`);
      for (const q of reqs) {
        const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [q["employee_id"]]);
        if (emp) {
          const from = q["from_s"] < addDaysTo(today, -(SPAN_LIMIT_DAYS - 1)) ? addDaysTo(today, -(SPAN_LIMIT_DAYS - 1)) : q["from_s"];
          if (from <= today) days += (await this.computeRange(tx, tenantId, emp, from, today, today)).days;
        }
        await tx.query(`UPDATE attendance_recompute_request SET status = 'done' WHERE id = $1`, [q["id"]]);
      }
      const people = await tx.query(
        `SELECT e.*, to_char(e.date_hired,'YYYY-MM-DD') AS hired_s, to_char(e.separated_on,'YYYY-MM-DD') AS sep_s FROM employee e
          WHERE e.deleted_at IS NULL AND e.status IN ('active','on_leave') AND (
                EXISTS (SELECT 1 FROM shift_assignment a WHERE a.employee_id = e.id AND a.deleted_at IS NULL AND daterange(a.effective_from, a.effective_to, '[]') && daterange($1::date, $2::date, '[]'))
             OR EXISTS (SELECT 1 FROM roster_entry r WHERE r.employee_id = e.id AND r.deleted_at IS NULL AND r.work_date BETWEEN $1::date AND $2::date)
             OR EXISTS (SELECT 1 FROM time_log t WHERE t.employee_id = e.id AND t.punched_at >= $3 AND t.punched_at < $4 AND ${LIVE("t")}))
          ORDER BY e.id`,
        [yesterday, today, fromAbs(absMinute(addDaysTo(yesterday, -1), 0)), fromAbs(absMinute(addDaysTo(today, 2), 0))],
      );
      for (const emp of people) days += (await this.computeRange(tx, tenantId, emp, yesterday, today, today)).days;
      return { requests: reqs.length, days };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Overtime and corrections: requests through the workflow engine
  // ---------------------------------------------------------------------------------------------------------------

  /** Creates and publishes the default overtime and correction approvals a tenant does not have yet. */
  async setupWorkflows(tenantId: string, principal: Principal): Promise<{ created: string[] }> {
    this.manager(principal, tenantId);
    const created: string[] = [];
    for (const [key, def] of Object.entries(DEFAULT_WORKFLOWS)) {
      const existing = await this.d.workflow.listDefinitions(tenantId, key);
      if (existing.some((x) => x.status === "published")) continue;
      const draft = await this.d.workflow.createDefinition(tenantId, principal.userId, def);
      await this.d.workflow.publish(tenantId, principal.userId, draft.id);
      created.push(key);
    }
    return { created };
  }

  private async needWorkflow(tx: Tx, key: string): Promise<void> {
    if ((await tx.query(`SELECT 1 FROM workflow_definition WHERE key = $1 AND status = 'published'`, [key])).length === 0) {
      throw fail(409, "attendance_workflow_missing", "This approval has not been set up for this company yet.");
    }
  }

  async requestOvertime(tenantId: string, principal: Principal, input: unknown): Promise<OvertimeView> {
    this.anyone(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.ownEmployee(tx, principal, "attendance.request");
      const v = parseWith(otInput, input);
      if (!isDate(v.workDate)) throw fail(400, "validation_error", "Invalid request: workDate must be a real date.");
      if (v.workDate < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the date is before the hire date.");
      if (daysBetween(this.today(), v.workDate) > 31) throw fail(400, "validation_error", "Invalid request: overtime can be requested at most 31 days ahead.");
      await this.needWorkflow(tx, "overtime_request");
      // paid, offset or the person's choice, per employee (D270): offset-only people never have overtime paid, paid-only people cannot bank it
      const handling = (emp["overtime_handling"] ?? "paid") as "paid" | "offset" | "choice";
      const creditAs = handling === "offset" ? "offset" : handling === "paid" ? "pay" : (v.creditAs ?? "pay");
      if (v.creditAs !== undefined && v.creditAs !== creditAs) {
        throw fail(422, "credit_not_allowed", handling === "offset" ? "Your overtime is taken as offset hours, not paid." : "Your overtime is paid; it cannot be taken as offset hours.");
      }
      if (creditAs === "offset" && !(await offsetTypeIn(tx))) throw fail(409, "no_offset_type", "HR has not set up a leave type for offset yet, so overtime cannot be taken as offset.");
      const id = newId();
      await tx.query(`INSERT INTO overtime_request (id, tenant_id, employee_id, work_date, minutes, reason, credit_as, created_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8)`, [id, tenantId, emp["id"], v.workDate, v.minutes, v.reason ?? null, creditAs, principal.userId]);
      const inst = await this.d.workflow.submit(tx, { tenantId, definitionKey: "overtime_request", entityType: "overtime_request", entityId: id, requesterUserId: principal.userId, payload: { minutes: v.minutes, workDate: v.workDate, employeeId: emp["id"], creditAs } });
      await tx.query(`UPDATE overtime_request SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, { tenantId, action: "overtime_request.create", entity: "overtime_request", entityId: id, actorUserId: principal.userId, after: { workDate: v.workDate, minutes: v.minutes, creditAs }, occurredAt: this.d.clock.now() });
      return otView((await tx.query(`${OT_SQL} WHERE o.id = $1`, [id]))[0]!);
    });
  }

  /**
   * Which approval a person's punch correction follows (D343): the usual one, or the HR one when the company routes their employment type to HR
   * (OJT trainees by default, set in Company settings > HR policy). The HR approval is created on first use when the company has none yet, so
   * the setting works without anyone setting up a workflow first; HR can then edit its steps like any other.
   */
  private async correctionKey(tenantId: string, principal: Principal): Promise<string> {
    const viaHr = await this.d.db.withTenant(tenantId, async (tx) => {
      const policy = await hrPolicyIn(tx);
      if (policy.correctionHrTypes.length === 0) return false;
      const [m] = await tx.query(
        `SELECT m.employment_type FROM employee e JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")} WHERE e.user_id = $1 AND e.deleted_at IS NULL`,
        [principal.userId, this.today()],
      );
      return m !== undefined && policy.correctionHrTypes.includes(m["employment_type"]);
    });
    if (!viaHr) return "attendance_correction";
    if (!(await this.d.workflow.listDefinitions(tenantId, CORRECTION_HR_KEY)).some((x) => x.status === "published")) {
      const draft = await this.d.workflow.createDefinition(tenantId, principal.userId, DEFAULT_WORKFLOWS[CORRECTION_HR_KEY]);
      await this.d.workflow.publish(tenantId, principal.userId, draft.id);
    }
    return CORRECTION_HR_KEY;
  }

  async requestCorrection(tenantId: string, principal: Principal, input: unknown): Promise<CorrectionView> {
    this.anyone(principal, tenantId);
    const flowKey = await this.correctionKey(tenantId, principal);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.ownEmployee(tx, principal, "attendance.request");
      const v = parseWith(corrInput, input);
      if (!isDate(v.workDate)) throw fail(400, "validation_error", "Invalid request: workDate must be a real date.");
      const at = parseInstant(v.correctedAt);
      if (!at) throw fail(400, "validation_error", "Invalid request: correctedAt must be a date and time with a zone, like 2025-03-03T17:00:00+08:00.");
      if (Math.abs(daysBetween(v.workDate, localDate(toAbs(at)))) > 1) throw fail(400, "validation_error", "Invalid request: the corrected time must be on the work date or the day either side of it.");
      if (at.getTime() > this.d.clock.now().getTime() + 60_000) throw fail(400, "validation_error", "Invalid request: the corrected time is in the future.");
      if (v.workDate < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the date is before the hire date.");
      await this.needWorkflow(tx, flowKey);
      const id = newId();
      await tx.query(`INSERT INTO attendance_correction (id, tenant_id, employee_id, work_date, direction, corrected_at, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8)`, [id, tenantId, emp["id"], v.workDate, v.direction, at, v.reason, principal.userId]);
      const inst = await this.d.workflow.submit(tx, { tenantId, definitionKey: flowKey, entityType: "attendance_correction", entityId: id, requesterUserId: principal.userId, payload: { workDate: v.workDate, direction: v.direction, employeeId: emp["id"] } });
      await tx.query(`UPDATE attendance_correction SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, { tenantId, action: "attendance_correction.create", entity: "attendance_correction", entityId: id, actorUserId: principal.userId, after: { workDate: v.workDate, direction: v.direction, approval: flowKey }, occurredAt: this.d.clock.now() });
      return corrView((await tx.query(`${CORR_SQL} WHERE c.id = $1`, [id]))[0]!);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Schedule changes (D225): the employee asks, the approval workflow decides, an approved change applies itself
  // ---------------------------------------------------------------------------------------------------------------

  private async scheduleViews(tx: Tx, rows: Row[]): Promise<ScheduleChangeView[]> {
    if (rows.length === 0) return [];
    const days = await tx.query(
      `SELECT d.request_id, to_char(d.work_date,'YYYY-MM-DD') AS d, d.shift_id, s.code FROM schedule_change_day d LEFT JOIN shift s ON s.id = d.shift_id AND s.tenant_id = d.tenant_id
        WHERE d.request_id = ANY($1::uuid[]) AND d.deleted_at IS NULL ORDER BY d.work_date`,
      [rows.map((r) => r["id"])],
    );
    return rows.map((r) => ({
      id: r["id"], employeeId: r["employee_id"], kind: r["kind"], shiftId: r["shift_id"], shiftCode: r["shift_code"] ?? null, effectiveFrom: r["from_s"], effectiveTo: r["to_s"],
      days: days.filter((d) => d["request_id"] === r["id"]).map((d) => ({ date: d["d"], shiftId: d["shift_id"], shiftCode: d["code"] ?? null })),
      reason: r["reason"], status: r["status"], workflowInstanceId: r["workflow_instance_id"],
      appliedAt: r["applied_at"] ? (r["applied_at"] as Date).toISOString() : null, createdAt: (r["created_at"] as Date).toISOString(),
    }));
  }

  /**
   * An employee asks for a schedule change: a new regular shift from a date (today up to 180 days ahead), or particular days (up to 31,
   * from 7 days back to 90 ahead) worked on another shift or taken as a day off. It waits for the schedule_change approval.
   */
  async requestScheduleChange(tenantId: string, principal: Principal, input: unknown): Promise<ScheduleChangeView> {
    this.anyone(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.ownEmployee(tx, principal, "attendance.request");
      const v = parseWith(scheduleInput, input);
      const today = this.today();
      const bad = (m: string) => fail(400, "validation_error", `Invalid request: ${m}`);
      const liveShift = async (id: string) => {
        if (!isUuid(id)) throw notFound("Shift");
        const [s] = await tx.query(`SELECT id FROM shift WHERE id = $1 AND deleted_at IS NULL AND active`, [id]);
        if (!s) throw notFound("Shift");
      };
      let from: string;
      let to: string | null = null;
      let shiftId: string | null = null;
      let days: Array<{ date: string; shiftId: string | null }> = [];
      if (v.kind === "regular") {
        if (!isDate(v.effectiveFrom)) throw bad("effectiveFrom must be a real date like 2026-12-01.");
        if (v.effectiveFrom < today) throw bad("a new regular shift can start today at the earliest.");
        if (daysBetween(today, v.effectiveFrom) > REGULAR_DAYS_AHEAD) throw bad(`a new regular shift can start at most ${REGULAR_DAYS_AHEAD} days ahead.`);
        if (v.effectiveFrom < emp["hired_s"]) throw bad("the date is before your hire date.");
        await liveShift(v.shiftId);
        const [later] = await tx.query(
          `SELECT to_char(effective_from,'YYYY-MM-DD') AS f FROM shift_assignment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from >= $2::date ORDER BY effective_from LIMIT 1`,
          [emp["id"], v.effectiveFrom],
        );
        if (later) throw fail(409, "schedule_planned", `HR has already planned a shift change for you from ${later["f"]}. Ask HR to change it.`);
        const [current] = await tx.query(
          `SELECT shift_id FROM shift_assignment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)`,
          [emp["id"], v.effectiveFrom],
        );
        if (current && current["shift_id"] === v.shiftId) throw fail(409, "same_schedule", "That is already your shift on that date.");
        const [waiting] = await tx.query(`SELECT 1 FROM schedule_change_request WHERE employee_id = $1 AND kind = 'regular' AND status = 'pending' AND deleted_at IS NULL`, [emp["id"]]);
        if (waiting) throw fail(409, "already_requested", "You already have a regular shift change waiting for approval. Cancel it first to ask for another.");
        from = v.effectiveFrom;
        shiftId = v.shiftId;
      } else {
        const seen = new Set<string>();
        for (const d of v.days) {
          if (!isDate(d.date)) throw bad(`${String(d.date)} is not a real date like 2026-12-01.`);
          if (seen.has(d.date)) throw bad(`${d.date} appears twice.`);
          seen.add(d.date);
          if (daysBetween(d.date, today) > SCHEDULE_DAYS_BACK) throw bad(`${d.date} is more than ${SCHEDULE_DAYS_BACK} days ago; ask HR to change past days.`);
          if (daysBetween(today, d.date) > SCHEDULE_DAYS_AHEAD) throw bad(`${d.date} is more than ${SCHEDULE_DAYS_AHEAD} days ahead.`);
          if (d.date < emp["hired_s"]) throw bad(`${d.date} is before your hire date.`);
          if (emp["sep_s"] && d.date >= emp["sep_s"]) throw bad(`${d.date} is after your last day.`);
          if (d.shiftId !== null) await liveShift(d.shiftId);
        }
        days = [...v.days].sort((a, b) => a.date.localeCompare(b.date));
        const [taken] = await tx.query(
          `SELECT to_char(d.work_date,'YYYY-MM-DD') AS d FROM schedule_change_day d JOIN schedule_change_request r ON r.id = d.request_id AND r.tenant_id = d.tenant_id
            WHERE r.employee_id = $1 AND r.status = 'pending' AND r.deleted_at IS NULL AND d.deleted_at IS NULL AND d.work_date = ANY($2::date[]) ORDER BY d.work_date LIMIT 1`,
          [emp["id"], days.map((d) => d.date)],
        );
        if (taken) throw fail(409, "already_requested", `You already asked to change ${taken["d"]}, and that request is still waiting. Cancel it first to ask again.`);
        from = days[0]!.date;
        to = days[days.length - 1]!.date;
      }
      await this.needWorkflow(tx, "schedule_change");
      const id = newId();
      await tx.query(
        `INSERT INTO schedule_change_request (id, tenant_id, employee_id, kind, shift_id, effective_from, effective_to, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9)`,
        [id, tenantId, emp["id"], v.kind, shiftId, from, to, v.reason, principal.userId],
      );
      for (const d of days) {
        await tx.query(`INSERT INTO schedule_change_day (id, tenant_id, request_id, work_date, shift_id, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)`, [newId(), tenantId, id, d.date, d.shiftId, principal.userId]);
      }
      // `days` lets HR write a condition such as request.days > 3 in the workflow editor (0 for a regular shift change)
      const inst = await this.d.workflow.submit(tx, {
        tenantId, definitionKey: "schedule_change", entityType: "schedule_change_request", entityId: id, requesterUserId: principal.userId,
        payload: { kind: v.kind, days: days.length, effectiveFrom: from, employeeId: emp["id"] },
      });
      await tx.query(`UPDATE schedule_change_request SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, { tenantId, action: "schedule_change_request.create", entity: "schedule_change_request", entityId: id, actorUserId: principal.userId, after: { kind: v.kind, effectiveFrom: from, effectiveTo: to, days: days.length }, occurredAt: this.d.clock.now() });
      return (await this.scheduleViews(tx, await tx.query(`${SCHED_SQL} WHERE r.id = $1`, [id])))[0]!;
    });
  }

  /** Schedule change requests the viewer may see (their own, their team's, or everyone's for HR), newest first. */
  async listScheduleChanges(tenantId: string, principal: Principal, o: { status?: unknown; employeeId?: unknown }): Promise<{ items: ScheduleChangeView[] }> {
    if (o.status !== undefined && !["pending", "approved", "rejected", "cancelled", "expired"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      const rows = await tx.query(
        `${SCHED_SQL} WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR r.status = $1) AND ($2::uuid IS NULL OR r.employee_id = $2) ORDER BY r.created_at DESC, r.id LIMIT 500`,
        [o.status ?? null, o.employeeId ?? null],
      );
      const allowed = rows.filter((r) => this.can(principal, "attendance.read", { tenant_id: r["tenant_id"], user_id: r["emp_user_id"], id: r["employee_id"], company_id: r["emp_company_id"] }, scope)).slice(0, 200);
      return { items: await this.scheduleViews(tx, allowed) };
    });
  }

  async cancelScheduleChange(tenantId: string, principal: Principal, id: string): Promise<ScheduleChangeView> {
    await this.cancelRequest(tenantId, principal, id, "schedule_change_request", SCHED_SQL, "r", (r) => r);
    return this.d.db.withTenant(tenantId, async (tx) => (await this.scheduleViews(tx, await tx.query(`${SCHED_SQL} WHERE r.id = $1`, [id])))[0]!);
  }

  /**
   * Writes an approved schedule change into the schedule. Never throws for a clash: a regular change ends the day before a later
   * assignment HR made meanwhile (or replaces one that starts the same day); days become roster entries. Runs once (applied_at).
   */
  private async applyScheduleChange(tx: Tx, tenantId: string, r: Row, actor: string | null): Promise<void> {
    if (r["applied_at"] !== null) return;
    const now = this.d.clock.now();
    const empId = r["employee_id"] as string;
    const from = r["from_s"] as string;
    let recomputeFrom: string | null = null;
    let recomputeTo: string = this.today();
    if (r["kind"] === "regular") {
      const [same] = await tx.query(`SELECT id FROM shift_assignment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from = $2::date`, [empId, from]);
      if (same) {
        await tx.query(`UPDATE shift_assignment SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [same["id"], now, actor]);
        await recordAudit(tx, { tenantId, action: "shift_assignment.replace", entity: "shift_assignment", entityId: same["id"], actorUserId: actor, after: { by: "schedule_change_request", requestId: r["id"] }, occurredAt: now });
      }
      const [later] = await tx.query(
        `SELECT to_char(effective_from,'YYYY-MM-DD') AS f FROM shift_assignment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from > $2::date ORDER BY effective_from LIMIT 1`,
        [empId, from],
      );
      await tx.query(
        `UPDATE shift_assignment SET effective_to = $2::date, updated_by = $3
          WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from < $4::date AND (effective_to IS NULL OR effective_to >= $4::date)`,
        [empId, addDaysTo(from, -1), actor, from],
      );
      const id = newId();
      await tx.query(
        `INSERT INTO shift_assignment (id, tenant_id, employee_id, shift_id, effective_from, effective_to, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)`,
        [id, tenantId, empId, r["shift_id"], from, later ? addDaysTo(later["f"], -1) : null, actor],
      );
      await recordAudit(tx, { tenantId, action: "shift_assignment.create", entity: "shift_assignment", entityId: id, actorUserId: actor, after: { employeeId: empId, shiftId: r["shift_id"], effectiveFrom: from, via: "schedule_change_request" }, occurredAt: now });
      if (from <= recomputeTo) recomputeFrom = from;
    } else {
      const days = await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, shift_id FROM schedule_change_day WHERE request_id = $1 AND deleted_at IS NULL ORDER BY work_date`, [r["id"]]);
      for (const d of days) {
        await tx.query(
          `INSERT INTO roster_entry (id, tenant_id, employee_id, work_date, shift_id, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)
           ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, deleted_at = NULL, updated_by = EXCLUDED.created_by`,
          [newId(), tenantId, empId, d["d"], d["shift_id"], actor],
        );
      }
      const first = days[0]?.["d"] as string | undefined;
      const last = days[days.length - 1]?.["d"] as string | undefined;
      if (first && first <= recomputeTo) {
        recomputeFrom = first;
        if (last && last < recomputeTo) recomputeTo = last;
      }
    }
    await tx.query(`UPDATE schedule_change_request SET applied_at = $2 WHERE id = $1`, [r["id"], now]);
    await recordAudit(tx, { tenantId, action: "schedule_change_request.apply", entity: "schedule_change_request", entityId: r["id"], actorUserId: actor, after: { kind: r["kind"], effectiveFrom: from }, occurredAt: now });
    // days that have already begun are recomputed now (payroll-locked days stay as they are); future days are computed when they come
    if (recomputeFrom) {
      const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [empId]);
      if (emp) await this.computeRange(tx, tenantId, emp, recomputeFrom, recomputeTo, this.today());
    }
  }

  private async listRequests<T>(tenantId: string, principal: Principal, sql: string, alias: string, o: { status?: unknown; employeeId?: unknown }, view: (r: Row) => T): Promise<{ items: T[] }> {
    if (o.status !== undefined && !["pending", "approved", "rejected", "cancelled", "expired"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      const rows = await tx.query(
        `${sql} WHERE ${alias}.deleted_at IS NULL AND ($1::text IS NULL OR ${alias}.status = $1) AND ($2::uuid IS NULL OR ${alias}.employee_id = $2) ORDER BY ${alias}.work_date DESC, ${alias}.id LIMIT 500`,
        [o.status ?? null, o.employeeId ?? null],
      );
      return { items: rows.filter((r) => this.can(principal, "attendance.read", { tenant_id: r["tenant_id"], user_id: r["emp_user_id"], id: r["employee_id"], company_id: r["emp_company_id"] }, scope)).map(view).slice(0, 200) };
    });
  }
  listOvertime(tenantId: string, principal: Principal, o: { status?: unknown; employeeId?: unknown }) {
    return this.listRequests(tenantId, principal, OT_SQL, "o", o, otView);
  }
  listCorrections(tenantId: string, principal: Principal, o: { status?: unknown; employeeId?: unknown }) {
    return this.listRequests(tenantId, principal, CORR_SQL, "c", o, corrView);
  }

  /** A request still waiting can be cancelled by the person who filed it or by HR; the approval is cancelled with it. */
  private async cancelRequest<T>(tenantId: string, principal: Principal, id: string, table: RequestTable, sql: string, alias: string, view: (r: Row) => T): Promise<T> {
    if (!isUuid(id)) throw notFound("Request");
    const instanceId = await this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`${sql} WHERE ${alias}.id = $1 AND ${alias}.deleted_at IS NULL`, [id]);
      if (!r) throw notFound("Request");
      const scope = await loadScope(tx, principal, this.today());
      const res = { tenant_id: r["tenant_id"], user_id: r["emp_user_id"], id: r["employee_id"], company_id: r["emp_company_id"] };
      const hr = accessLevel(principal, "attendance.manage", this.resource(res), scope) === "full";
      if (!(hr || r["emp_user_id"] === principal.userId)) throw forbidden();
      if (r["status"] !== "pending") throw fail(409, "not_cancellable", `A ${r["status"]} request cannot be cancelled.`);
      return r["workflow_instance_id"] as string;
    });
    const canManage = authorize(principal, "workflow.manage", { tenantId }).allowed;
    await this.d.workflow.cancel(tenantId, { userId: principal.userId, canManage }, instanceId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(`UPDATE ${table} SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, updated_by = $2 WHERE id = $1 AND status = 'pending'`, [id, principal.userId, this.d.clock.now()]);
      await recordAudit(tx, { tenantId, action: `${table}.cancel`, entity: table, entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${sql} WHERE ${alias}.id = $1`, [id]))[0]!);
    });
  }
  cancelOvertime(tenantId: string, principal: Principal, id: string) {
    return this.cancelRequest(tenantId, principal, id, "overtime_request", OT_SQL, "o", otView);
  }
  cancelCorrection(tenantId: string, principal: Principal, id: string) {
    return this.cancelRequest(tenantId, principal, id, "attendance_correction", CORR_SQL, "c", corrView);
  }

  /**
   * The approver changes their own decision on overtime while its day is still ahead (D223). Nothing has been worked or paid yet, so only
   * the status changes; the decision change and the status commit together. Punch fixes are always about a past day, so they never qualify.
   */
  async changeOvertimeDecision(tenantId: string, principal: Principal, id: string, input: unknown): Promise<OvertimeView> {
    const b = (input ?? {}) as { to?: unknown; reason?: unknown };
    if (!isUuid(id)) throw notFound("Overtime request");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`${OT_SQL} WHERE o.id = $1 AND o.deleted_at IS NULL FOR UPDATE OF o`, [id]);
      if (!r) throw notFound("Overtime request"); // first, so another tenant's id is a 404 whatever the body says (AC-01)
      if (b.to !== "approved" && b.to !== "rejected") throw fail(400, "validation_error", "Invalid request: to must be approved or rejected.");
      if (typeof b.reason !== "string" || b.reason.trim().length === 0 || b.reason.length > 500) throw fail(400, "reason_required", "Give a reason for changing the decision (up to 500 characters).");
      const to = b.to;
      const reason = b.reason.trim();
      if (!["approved", "rejected"].includes(r["status"])) throw fail(409, "not_decided", `A ${r["status"]} request cannot be changed.`);
      if (!(r["work_s"] > this.today())) throw fail(409, "day_passed", "The day of this overtime has come, so the decision can no longer be changed.");
      if (!r["workflow_instance_id"]) throw fail(409, "not_decided", "This request has no approval to change.");
      const offsetEntries = r["credit_as"] === "offset"
        ? new Set((await tx.query(`SELECT entry_type FROM leave_ledger WHERE ref_type = 'overtime_request' AND ref_id = $1`, [id])).map((x) => x["entry_type"] as string))
        : new Set<string>();
      if (to === "approved" && offsetEntries.has("earned")) throw fail(409, "already_changed", "The offset hours of this overtime were already given once and taken back. Ask the employee to file it again.");
      await this.d.workflow.changeDecisionIn(tx, tenantId, principal.userId, r["workflow_instance_id"], to, reason);
      const now = this.d.clock.now();
      await tx.query(`UPDATE overtime_request SET status = $2, decided_at = $3, updated_by = $4 WHERE id = $1`, [id, to, now, principal.userId]);
      if (r["credit_as"] === "offset") {
        if (to === "approved") await this.creditOffset(tx, tenantId, r, principal.userId);
        else if (offsetEntries.has("earned") && !offsetEntries.has("reversal")) {
          const [earned] = await tx.query(`SELECT leave_type_id, days FROM leave_ledger WHERE ref_type = 'overtime_request' AND ref_id = $1 AND entry_type = 'earned'`, [id]);
          await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
             VALUES ($1,$2,$3,$4,'reversal',$5,'overtime_request',$6,$7::date,$8,$9) ON CONFLICT DO NOTHING`,
            [newId(), tenantId, r["employee_id"], earned!["leave_type_id"], `-${earned!["days"]}`, id, r["work_s"], reason, principal.userId],
          );
        }
      }
      await recordAudit(tx, {
        tenantId, action: "overtime_request.change_decision", entity: "overtime_request", entityId: id, actorUserId: principal.userId, reason,
        before: { status: r["status"] }, after: { status: to }, occurredAt: now,
      });
      return otView((await tx.query(`${OT_SQL} WHERE o.id = $1`, [id]))[0]!);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Workflow outcomes arrive as outbox events. Idempotent: delivered twice, they act once.
  // ---------------------------------------------------------------------------------------------------------------

  register(outbox: OutboxService): void {
    for (const topic of OUTCOME_TOPICS) outbox.register(topic, (m) => this.onWorkflowOutcome(m));
  }

  /**
   * Approved overtime taken as offset becomes leave of the company's offset type (D270): the approved minutes, in that type's unit, dated
   * the work day, pointing at the overtime request. Once per request however often the approval arrives. Credited on approval, before
   * the minutes are worked; the approver vouches for them (the paid kind is instead capped at the time actually worked).
   */
  private async creditOffset(tx: Tx, tenantId: string, r: Row, actor: string | null): Promise<void> {
    const type = await offsetTypeIn(tx);
    if (!type) throw fail(409, "no_offset_type", "There is no leave type for offset to credit this overtime to.");
    const amount = await offsetAmount(tx, type, r["employee_id"], r["work_s"], r["minutes"]);
    if (Number(amount) <= 0) return;
    const rows = await tx.query(
      `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
       VALUES ($1,$2,$3,$4,'earned',$5,'overtime_request',$6,$7::date,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
      [newId(), tenantId, r["employee_id"], type["id"], amount, r["id"], r["work_s"], `Overtime of ${r["work_s"]} (${r["minutes"]} minutes) taken as offset`, actor],
    );
    if (rows.length === 0) return;
    await recordAudit(tx, { tenantId, action: "overtime_request.credit_offset", entity: "overtime_request", entityId: r["id"], actorUserId: actor, after: { leaveTypeId: type["id"], amount, unit: type["unit"] }, occurredAt: this.d.clock.now() });
  }

  async onWorkflowOutcome(m: OutboxMessage): Promise<void> {
    const p = m.payload as Row;
    if (!ENTITIES.includes(p["entityType"]) || !isUuid(p["entityId"])) return;
    const table = p["entityType"] as RequestTable;
    const outcome = m.topic.slice("workflow.".length);
    const decidedBy = isUuid(p["decidedBy"]) ? (p["decidedBy"] as string) : null;
    if (table === "schedule_change_request") {
      await this.d.db.withTenant(m.tenantId, async (tx) => {
        const [r] = await tx.query(`SELECT *, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM schedule_change_request WHERE id = $1 FOR UPDATE`, [p["entityId"]]);
        if (!r) return;
        const now = this.d.clock.now();
        if (outcome !== "approved") {
          if (r["status"] !== "pending") return;
          await tx.query(`UPDATE schedule_change_request SET status = $2, decided_at = $3, updated_by = $4 WHERE id = $1`, [r["id"], outcome, now, decidedBy]);
          await recordAudit(tx, { tenantId: m.tenantId, action: `schedule_change_request.${outcome}`, entity: "schedule_change_request", entityId: r["id"], actorUserId: decidedBy, occurredAt: now });
          return;
        }
        if (r["status"] === "pending") {
          await tx.query(`UPDATE schedule_change_request SET status = 'approved', decided_at = $2, updated_by = $3 WHERE id = $1`, [r["id"], now, decidedBy]);
          await recordAudit(tx, { tenantId: m.tenantId, action: "schedule_change_request.approve", entity: "schedule_change_request", entityId: r["id"], actorUserId: decidedBy, occurredAt: now });
        } else if (r["status"] !== "approved") return;
        await this.applyScheduleChange(tx, m.tenantId, r, decidedBy);
      });
      return;
    }
    await this.d.db.withTenant(m.tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT *, to_char(work_date,'YYYY-MM-DD') AS work_s FROM ${table} WHERE id = $1 FOR UPDATE`, [p["entityId"]]);
      if (!r) return;
      if (outcome !== "approved") {
        if (r["status"] !== "pending") return;
        await tx.query(`UPDATE ${table} SET status = $2, decided_at = $3, updated_by = $4 WHERE id = $1`, [r["id"], outcome, this.d.clock.now(), decidedBy]);
        await recordAudit(tx, { tenantId: m.tenantId, action: `${table}.${outcome}`, entity: table, entityId: r["id"], actorUserId: decidedBy, occurredAt: this.d.clock.now() });
        return;
      }
      if (r["status"] === "pending") {
        await tx.query(`UPDATE ${table} SET status = 'approved', decided_at = $2, updated_by = $3 WHERE id = $1`, [r["id"], this.d.clock.now(), decidedBy]);
        await recordAudit(tx, { tenantId: m.tenantId, action: `${table}.approve`, entity: table, entityId: r["id"], actorUserId: decidedBy, occurredAt: this.d.clock.now() });
      } else if (r["status"] !== "approved") return;
      if (table === "attendance_correction") {
        // a new punch, never an edit; the id of the correction makes the punch unique however often this runs
        const hash = sha(`correction|${r["id"]}`);
        const logId = newId();
        const rows = await tx.query(
          `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, source_hash, created_by) VALUES ($1,$2,$3,$4,$5,'correction',$6,$7)
           ON CONFLICT (tenant_id, employee_id, source_hash) DO NOTHING RETURNING id`,
          [logId, m.tenantId, r["employee_id"], r["corrected_at"], r["direction"], hash, decidedBy],
        );
        if (rows.length > 0) await tx.query(`UPDATE attendance_correction SET time_log_id = $2 WHERE id = $1`, [r["id"], logId]);
      }
      if (table === "overtime_request" && r["credit_as"] === "offset") await this.creditOffset(tx, m.tenantId, r, decidedBy);
      const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [r["employee_id"]]);
      if (emp) {
        const from = table === "attendance_correction" ? addDaysTo(r["work_s"], -1) : r["work_s"];
        const to = table === "attendance_correction" ? addDaysTo(r["work_s"], 1) : r["work_s"];
        await this.computeRange(tx, m.tenantId, emp, from, to, this.today());
      }
    });
  }
}
