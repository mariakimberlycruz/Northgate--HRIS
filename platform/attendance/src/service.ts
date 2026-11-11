import { createHash } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { accessLevel, businessDate, loadScope, type HrScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import type { WorkflowService } from "@northgate/platform-workflow";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { absMinute, addDaysTo, attribute, computeDay, fromAbs, localDate, pairPunches, toAbs, type DayResult, type HolidayType, type ShiftSpec } from "./compute.js";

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
const assignInput = z.object({ shiftId: z.string(), effectiveFrom: z.string(), effectiveTo: z.string().optional() }).strict();
const rosterInput = z.object({ workDate: z.string(), shiftId: z.string().nullable() }).strict();
const punchInput = z.object({ direction: z.enum(["in", "out"]).optional(), deviceId: z.string().max(100).optional() }).strict();
const otInput = z.object({ workDate: z.string(), minutes: z.number().int().min(1).max(720), reason: z.string().trim().max(500).optional() }).strict();
const corrInput = z
  .object({ workDate: z.string(), direction: z.enum(["in", "out"]), correctedAt: z.string(), reason: z.string().trim().min(1).max(500) })
  .strict();
const settingsInput = z.object({ ndStart: z.string().regex(HM, "a time like 22:00"), ndEnd: z.string().regex(HM, "a time like 06:00") }).strict();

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
  settingsVersion: number;
  locked: boolean;
  computedAt: string;
}
const dayView = (r: Row): DayView => ({
  employeeId: r["employee_id"], workDate: r["work_s"], status: r["status"], dayType: r["day_type"], restDay: r["rest_day"], shiftId: r["shift_id"],
  scheduledMinutes: r["scheduled_minutes"], workedMinutes: r["worked_minutes"], lateMinutes: r["late_minutes"], undertimeMinutes: r["undertime_minutes"],
  otMinutesAvailable: r["ot_minutes_available"], otMinutesApproved: r["ot_minutes_approved"], ndMinutes: r["nd_minutes"], settingsVersion: r["settings_version"],
  locked: r["locked_at"] !== null, computedAt: (r["computed_at"] as Date).toISOString(),
});
const DAY_SQL = `SELECT d.*, to_char(d.work_date,'YYYY-MM-DD') AS work_s FROM attendance_day d`;

export interface OvertimeView {
  id: string;
  employeeId: string;
  workDate: string;
  minutes: number;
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
const otView = (r: Row): OvertimeView => ({ id: r["id"], employeeId: r["employee_id"], workDate: r["work_s"], minutes: r["minutes"], reason: r["reason"], status: r["status"], workflowInstanceId: r["workflow_instance_id"] });
const corrView = (r: Row): CorrectionView => ({
  id: r["id"], employeeId: r["employee_id"], workDate: r["work_s"], direction: r["direction"], correctedAt: (r["corrected_at"] as Date).toISOString(), reason: r["reason"],
  status: r["status"], workflowInstanceId: r["workflow_instance_id"],
});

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
};
const OUTCOME_TOPICS = ["workflow.approved", "workflow.rejected", "workflow.cancelled", "workflow.expired"] as const;
const ENTITIES = ["overtime_request", "attendance_correction"];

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
      if (!isDate(v.effectiveFrom) || (v.effectiveTo !== undefined && !isDate(v.effectiveTo))) throw fail(400, "validation_error", "Invalid request: dates must be real dates like 2025-01-01.");
      if (v.effectiveTo !== undefined && v.effectiveTo < v.effectiveFrom) throw fail(400, "validation_error", "Invalid request: effectiveTo is before effectiveFrom.");
      if (!isUuid(v.shiftId)) throw notFound("Shift");
      const [shift] = await tx.query(`SELECT id FROM shift WHERE id = $1 AND deleted_at IS NULL`, [v.shiftId]);
      if (!shift) throw notFound("Shift");
      const overlapping = await tx.query(
        `SELECT id, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM shift_assignment
          WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
        [employeeId, v.effectiveFrom, v.effectiveTo ?? null],
      );
      const toClose: string[] = [];
      for (const o of overlapping) {
        const startsBefore = o["from_s"] < v.effectiveFrom;
        const endsWithin = v.effectiveTo === undefined || (o["to_s"] !== null && o["to_s"] <= v.effectiveTo);
        if (startsBefore && endsWithin) toClose.push(o["id"]);
        else throw fail(409, "overlapping_assignment", "That overlaps another shift assignment of this person.");
      }
      for (const id of toClose) await tx.query(`UPDATE shift_assignment SET effective_to = $2::date, updated_by = $3 WHERE id = $1`, [id, addDaysTo(v.effectiveFrom, -1), principal.userId]);
      const id = newId();
      await tx.query(`INSERT INTO shift_assignment (id, tenant_id, employee_id, shift_id, effective_from, effective_to, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)`, [id, tenantId, employeeId, v.shiftId, v.effectiveFrom, v.effectiveTo ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "shift_assignment.create", entity: "shift_assignment", entityId: id, actorUserId: principal.userId, after: { employeeId, shiftId: v.shiftId, effectiveFrom: v.effectiveFrom }, occurredAt: this.d.clock.now() });
      return { id };
    });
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

  private async queueRecompute(tx: Tx, tenantId: string, employeeId: string, fromDate: string, reason: string, actor: string | null): Promise<void> {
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
      const v = parseWith(punchInput, input);
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 41))`, [`punch:${emp["id"]}`]);
      const now = new Date(Math.floor(this.d.clock.now().getTime() / 1000) * 1000);
      const [last] = await tx.query(`SELECT id, direction, source, punched_at FROM time_log WHERE employee_id = $1 ORDER BY punched_at DESC, created_at DESC LIMIT 1`, [emp["id"]]);
      if (last && last["source"] === "web" && Math.abs(now.getTime() - (last["punched_at"] as Date).getTime()) < DUPLICATE_CLICK_SECONDS * 1000) {
        return { id: last["id"], direction: last["direction"], punchedAt: (last["punched_at"] as Date).toISOString(), duplicate: true };
      }
      const direction = v.direction ?? (last && last["direction"] === "in" ? "out" : "in");
      const hash = sha(`${emp["id"]}|${Math.floor(now.getTime() / 1000)}|${direction}|web|`);
      const id = newId();
      const rows = await tx.query(
        `INSERT INTO time_log (id, tenant_id, employee_id, punched_at, direction, source, device_id, source_hash, created_by) VALUES ($1,$2,$3,$4,$5,'web',$6,$7,$8)
         ON CONFLICT (tenant_id, employee_id, source_hash) DO NOTHING RETURNING id`,
        [id, tenantId, emp["id"], now, direction, v.deviceId ?? null, hash, principal.userId],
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
      const rows = await tx.query(`SELECT id, direction, source, device_id, punched_at FROM time_log WHERE employee_id = $1 AND punched_at >= $2 AND punched_at < $3 ORDER BY punched_at, created_at`, [
        employeeId, fromAbs(absMinute(from, 0)), fromAbs(absMinute(addDaysTo(to, 1), 0)),
      ]);
      return { punches: rows.map((r) => ({ id: r["id"], direction: r["direction"], source: r["source"], deviceId: r["device_id"], punchedAt: (r["punched_at"] as Date).toISOString() })) };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Computing days
  // ---------------------------------------------------------------------------------------------------------------

  /** Recomputes an employee's days from `from` to `to` (inclusive), writing a record for each day that has something to show. */
  private async computeRange(tx: Tx, tenantId: string, emp: Row, from: string, to: string, today: string): Promise<RecomputeResult> {
    const lo = addDaysTo(from, -3);
    const hi = addDaysTo(to, 3);
    const settings = await this.settingsIn(tx);
    const shifts = new Map((await tx.query(`SELECT * FROM shift WHERE deleted_at IS NULL`)).map((s) => [s["id"] as string, s]));
    const assignments = await tx.query(
      `SELECT shift_id, to_char(effective_from,'YYYY-MM-DD') AS from_s, to_char(effective_to,'YYYY-MM-DD') AS to_s FROM shift_assignment
        WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [emp["id"], lo, hi],
    );
    const roster = new Map(
      (await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, shift_id FROM roster_entry WHERE employee_id = $1 AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date`, [emp["id"], lo, hi])).map((r) => [r["d"] as string, r["shift_id"] as string | null]),
    );
    const [setting] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL`);
    const tenantRest = new Set<number>((setting?.["rest_days"] as number[] | undefined) ?? [0, 6]);
    const holidays = new Map(
      (await tx.query(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, day_type FROM holiday WHERE deleted_at IS NULL AND holiday_date BETWEEN $1::date AND $2::date`, [from, to])).map((r) => [r["d"] as string, r["day_type"] as HolidayType]),
    );
    const otMinutes = new Map<string, number>();
    for (const r of await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, SUM(minutes)::int AS m FROM overtime_request WHERE employee_id = $1 AND status = 'approved' AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date GROUP BY work_date`, [emp["id"], from, to])) otMinutes.set(r["d"], r["m"]);
    const leaves = await tx.query(
      `SELECT to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e FROM leave_request WHERE employee_id = $1 AND status = 'approved' AND deleted_at IS NULL AND start_date <= $3::date AND end_date >= $2::date`,
      [emp["id"], from, to],
    );
    const punches = (
      await tx.query(`SELECT punched_at, direction FROM time_log WHERE employee_id = $1 AND punched_at >= $2 AND punched_at < $3`, [emp["id"], fromAbs(absMinute(lo, 0)), fromAbs(absMinute(addDaysTo(hi, 1), 0))])
    ).map((r) => ({ atAbs: toAbs(r["punched_at"] as Date), direction: r["direction"] as "in" | "out" }));
    const paired = pairPunches(punches);

    const specOf = (s: Row): ShiftSpec => ({ kind: s["kind"], startMin: s["start_min"], endMin: s["end_min"], breakMin: s["break_min"], graceMin: s["grace_min"], requiredMin: s["required_min"] ?? 0 });
    const schedules = new Map<string, { shift: Row | null; restDay: boolean }>();
    const scheduleFor = (date: string): { shift: Row | null; restDay: boolean } => {
      const hit = schedules.get(date);
      if (hit) return hit;
      let out: { shift: Row | null; restDay: boolean };
      if (roster.has(date)) {
        const id = roster.get(date)!;
        out = id === null ? { shift: null, restDay: true } : { shift: shifts.get(id) ?? null, restDay: false };
      } else {
        const a = assignments.find((x) => x["from_s"] <= date && (x["to_s"] === null || x["to_s"] >= date));
        const s = a ? shifts.get(a["shift_id"]) ?? null : null;
        const rest = s ? new Set<number>((s["rest_days"] as number[] | null) ?? [...tenantRest]).has(weekday(date)) : tenantRest.has(weekday(date));
        out = rest ? { shift: null, restDay: true } : { shift: s, restDay: false };
      }
      schedules.set(date, out);
      return out;
    };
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
        orphanOuts: b.orphanOuts, approvedOtMin: otMinutes.get(date) ?? 0, onLeave: leaves.some((l) => l["s"] <= date && l["e"] >= date), isPast: date < today,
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
                                     ot_minutes_approved, nd_minutes, day_type, rest_day, status, settings_version, inputs_hash, computed_at)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, scheduled_minutes = EXCLUDED.scheduled_minutes, worked_minutes = EXCLUDED.worked_minutes,
           late_minutes = EXCLUDED.late_minutes, undertime_minutes = EXCLUDED.undertime_minutes, ot_minutes_available = EXCLUDED.ot_minutes_available,
           ot_minutes_approved = EXCLUDED.ot_minutes_approved, nd_minutes = EXCLUDED.nd_minutes, day_type = EXCLUDED.day_type, rest_day = EXCLUDED.rest_day, status = EXCLUDED.status,
           settings_version = EXCLUDED.settings_version, inputs_hash = EXCLUDED.inputs_hash, computed_at = EXCLUDED.computed_at`,
        [newId(), tenantId, emp["id"], date, sched.shift?.["id"] ?? null, r.scheduledMinutes, r.workedMinutes, r.lateMinutes, r.undertimeMinutes, r.otAvailableMinutes, r.otApprovedMinutes,
         r.ndMinutes, r.dayType, r.restDay, r.status, settings.version, hash, now],
      );
      result.changed++;
    }
    return result;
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
             OR EXISTS (SELECT 1 FROM time_log t WHERE t.employee_id = e.id AND t.punched_at >= $3 AND t.punched_at < $4))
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
      const id = newId();
      await tx.query(`INSERT INTO overtime_request (id, tenant_id, employee_id, work_date, minutes, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7)`, [id, tenantId, emp["id"], v.workDate, v.minutes, v.reason ?? null, principal.userId]);
      const inst = await this.d.workflow.submit(tx, { tenantId, definitionKey: "overtime_request", entityType: "overtime_request", entityId: id, requesterUserId: principal.userId, payload: { minutes: v.minutes, workDate: v.workDate, employeeId: emp["id"] } });
      await tx.query(`UPDATE overtime_request SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, { tenantId, action: "overtime_request.create", entity: "overtime_request", entityId: id, actorUserId: principal.userId, after: { workDate: v.workDate, minutes: v.minutes }, occurredAt: this.d.clock.now() });
      return otView((await tx.query(`${OT_SQL} WHERE o.id = $1`, [id]))[0]!);
    });
  }

  async requestCorrection(tenantId: string, principal: Principal, input: unknown): Promise<CorrectionView> {
    this.anyone(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.ownEmployee(tx, principal, "attendance.request");
      const v = parseWith(corrInput, input);
      if (!isDate(v.workDate)) throw fail(400, "validation_error", "Invalid request: workDate must be a real date.");
      const at = parseInstant(v.correctedAt);
      if (!at) throw fail(400, "validation_error", "Invalid request: correctedAt must be a date and time with a zone, like 2025-03-03T17:00:00+08:00.");
      if (Math.abs(daysBetween(v.workDate, localDate(toAbs(at)))) > 1) throw fail(400, "validation_error", "Invalid request: the corrected time must be on the work date or the day either side of it.");
      if (at.getTime() > this.d.clock.now().getTime() + 60_000) throw fail(400, "validation_error", "Invalid request: the corrected time is in the future.");
      if (v.workDate < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the date is before the hire date.");
      await this.needWorkflow(tx, "attendance_correction");
      const id = newId();
      await tx.query(`INSERT INTO attendance_correction (id, tenant_id, employee_id, work_date, direction, corrected_at, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8)`, [id, tenantId, emp["id"], v.workDate, v.direction, at, v.reason, principal.userId]);
      const inst = await this.d.workflow.submit(tx, { tenantId, definitionKey: "attendance_correction", entityType: "attendance_correction", entityId: id, requesterUserId: principal.userId, payload: { workDate: v.workDate, direction: v.direction, employeeId: emp["id"] } });
      await tx.query(`UPDATE attendance_correction SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, { tenantId, action: "attendance_correction.create", entity: "attendance_correction", entityId: id, actorUserId: principal.userId, after: { workDate: v.workDate, direction: v.direction }, occurredAt: this.d.clock.now() });
      return corrView((await tx.query(`${CORR_SQL} WHERE c.id = $1`, [id]))[0]!);
    });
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
  private async cancelRequest<T>(tenantId: string, principal: Principal, id: string, table: "overtime_request" | "attendance_correction", sql: string, alias: string, view: (r: Row) => T): Promise<T> {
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

  // ---------------------------------------------------------------------------------------------------------------
  // Workflow outcomes arrive as outbox events. Idempotent: delivered twice, they act once.
  // ---------------------------------------------------------------------------------------------------------------

  register(outbox: OutboxService): void {
    for (const topic of OUTCOME_TOPICS) outbox.register(topic, (m) => this.onWorkflowOutcome(m));
  }

  async onWorkflowOutcome(m: OutboxMessage): Promise<void> {
    const p = m.payload as Row;
    if (!ENTITIES.includes(p["entityType"]) || !isUuid(p["entityId"])) return;
    const table = p["entityType"] as "overtime_request" | "attendance_correction";
    const outcome = m.topic.slice("workflow.".length);
    const decidedBy = isUuid(p["decidedBy"]) ? (p["decidedBy"] as string) : null;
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
      const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [r["employee_id"]]);
      if (emp) {
        const from = table === "attendance_correction" ? addDaysTo(r["work_s"], -1) : r["work_s"];
        const to = table === "attendance_correction" ? addDaysTo(r["work_s"], 1) : r["work_s"];
        await this.computeRange(tx, m.tenantId, emp, from, to, this.today());
      }
    });
  }
}
