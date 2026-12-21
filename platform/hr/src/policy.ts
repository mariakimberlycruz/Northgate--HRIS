import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxService } from "@northgate/platform-jobs";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { businessDate } from "./access.js";

/**
 * Company HR policy settings and what runs on them (D338): probation length and the reminder before it ends, the minimum rest between two
 * shifts (warnings), the default for late-filed leave, and OJT trainees with the hours they have rendered. Every value has a working default,
 * so nothing waits for a client's answer; the company changes it on the settings screen.
 */

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The same day n months later (clamped to the month's last day). */
export const addMonthsClamped = (d: string, n: number): string => {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, last))).toISOString().slice(0, 10);
};
const zfail = (e: z.ZodError) => fail(400, "validation_error", `Invalid request: ${e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
const parse = <T extends z.ZodType>(s: T, v: unknown): z.infer<T> => {
  const r = s.safeParse(v ?? {});
  if (!r.success) throw zfail(r.error);
  return r.data;
};

export interface HrPolicy {
  probationMonths: number;
  probationReminderDays: number;
  minRestHours: string;
  leaveLateAfterDays: number;
  /** D340: days before 31 December that people with leave still to use (and HR) are reminded; 0 = off. */
  leaveMinUseReminderDays: number;
  /** D344: days after 1 January the leave expiry waits for the payroll run that closes the year to lock; 0 = does not wait. */
  leaveCashWaitDays: number;
  /** D343: employment types whose punch corrections follow the HR approval ("attendance_correction_hr") instead of the usual one; empty = nobody. */
  correctionHrTypes: string[];
  /** D343: HR may enter punches and take wrong ones out of the hours directly. */
  hrPunchEntry: boolean;
  /** D343: how many days back HR may fix a day (payroll-locked days are always refused). */
  hrPunchMaxDaysBack: number;
}
const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual", "ojt"] as const;
export const DEFAULT_HR_POLICY: HrPolicy = { probationMonths: 6, probationReminderDays: 30, minRestHours: "8.00", leaveLateAfterDays: 0, leaveMinUseReminderDays: 60, leaveCashWaitDays: 45, correctionHrTypes: ["ojt"], hrPunchEntry: true, hrPunchMaxDaysBack: 62 };

const policyInput = z
  .object({
    probationMonths: z.number().int().min(1).max(24).optional(),
    probationReminderDays: z.number().int().min(0).max(180).optional(),
    minRestHours: z.union([z.number(), z.string()]).optional(),
    leaveLateAfterDays: z.number().int().min(0).max(365).optional(),
    leaveMinUseReminderDays: z.number().int().min(0).max(365).optional(),
    leaveCashWaitDays: z.number().int().min(0).max(365).optional(),
    correctionHrTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(6).optional(),
    hrPunchEntry: z.boolean().optional(),
    hrPunchMaxDaysBack: z.number().int().min(1).max(366).optional(),
  })
  .strict();
const ojtInput = z
  .object({
    employeeId: z.string(),
    school: z.string().trim().min(1).max(200).nullable().optional(),
    course: z.string().trim().min(1).max(200).nullable().optional(),
    requiredHours: z.union([z.number(), z.string()]),
    startDate: z.string(),
    endDate: z.string().nullable().optional(),
    supervisorEmployeeId: z.string().nullable().optional(),
    notes: z.string().max(1000).nullable().optional(),
  })
  .strict();

/** Reads the company's policy in a transaction, with the defaults where nothing is saved. */
export async function hrPolicyIn(tx: Tx): Promise<HrPolicy> {
  const [s] = await tx.query(`SELECT * FROM hr_policy_setting WHERE deleted_at IS NULL`);
  if (!s) return { ...DEFAULT_HR_POLICY };
  return { probationMonths: s["probation_months"], probationReminderDays: s["probation_reminder_days"], minRestHours: Number(s["min_rest_hours"]).toFixed(2), leaveLateAfterDays: s["leave_late_after_days"], leaveMinUseReminderDays: s["leave_min_use_reminder_days"], leaveCashWaitDays: s["leave_cash_wait_days"], correctionHrTypes: s["correction_hr_types"], hrPunchEntry: s["hr_punch_entry"], hrPunchMaxDaysBack: s["hr_punch_max_days_back"] };
}

export interface RestWarning {
  employeeId: string;
  employeeNo: string;
  name: string;
  firstDate: string;
  firstShift: string;
  secondDate: string;
  secondShift: string;
  /** Minutes between the end of the first shift and the start of the next; below zero, they overlap. */
  restMinutes: number;
  kind: "overlap" | "short_rest";
}

export class HrPolicyService {
  constructor(private readonly d: { db: Db; clock: Clock; outbox?: OutboxService | null }) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private need(p: Principal, tenantId: string, ...perms: string[]): void {
    if (p.tenantId !== tenantId || !perms.some((x) => authorize(p, x, { tenantId }).allowed)) throw forbidden();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------------------------------------------

  async getPolicy(tenantId: string, principal: Principal): Promise<HrPolicy> {
    this.need(principal, tenantId, "employee.read", "attendance.read", "leave.read");
    return this.d.db.withTenant(tenantId, (tx) => hrPolicyIn(tx));
  }

  async updatePolicy(tenantId: string, principal: Principal, input: unknown): Promise<HrPolicy> {
    this.need(principal, tenantId, "employee.manage");
    const v = parse(policyInput, input);
    if (Object.keys(v).length === 0) throw fail(400, "validation_error", "Invalid request: nothing to change.");
    let rest: string | undefined;
    if (v.minRestHours !== undefined) {
      const n = Number(v.minRestHours);
      if (!Number.isFinite(n) || n < 0 || n > 24 || !/^\d{1,2}(\.\d{1,2})?$/.test(String(v.minRestHours))) throw fail(400, "validation_error", "Invalid request: minRestHours is hours from 0 to 24, at most 2 decimals.");
      rest = n.toFixed(2);
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      const before = await hrPolicyIn(tx);
      const next: HrPolicy = {
        probationMonths: v.probationMonths ?? before.probationMonths, probationReminderDays: v.probationReminderDays ?? before.probationReminderDays,
        minRestHours: rest ?? before.minRestHours, leaveLateAfterDays: v.leaveLateAfterDays ?? before.leaveLateAfterDays,
        leaveMinUseReminderDays: v.leaveMinUseReminderDays ?? before.leaveMinUseReminderDays, leaveCashWaitDays: v.leaveCashWaitDays ?? before.leaveCashWaitDays,
        correctionHrTypes: v.correctionHrTypes ? [...new Set(v.correctionHrTypes)] : before.correctionHrTypes,
        hrPunchEntry: v.hrPunchEntry ?? before.hrPunchEntry, hrPunchMaxDaysBack: v.hrPunchMaxDaysBack ?? before.hrPunchMaxDaysBack,
      };
      await tx.query(
        `INSERT INTO hr_policy_setting (id, tenant_id, probation_months, probation_reminder_days, min_rest_hours, leave_late_after_days, leave_min_use_reminder_days, correction_hr_types, hr_punch_entry, hr_punch_max_days_back, leave_cash_wait_days, created_by) VALUES ($1,$2,$3,$4,$5,$6,$8,$9,$10,$11,$12,$7)
         ON CONFLICT (tenant_id) DO UPDATE SET probation_months = EXCLUDED.probation_months, probation_reminder_days = EXCLUDED.probation_reminder_days,
           min_rest_hours = EXCLUDED.min_rest_hours, leave_late_after_days = EXCLUDED.leave_late_after_days,
           leave_min_use_reminder_days = EXCLUDED.leave_min_use_reminder_days, correction_hr_types = EXCLUDED.correction_hr_types,
           hr_punch_entry = EXCLUDED.hr_punch_entry, hr_punch_max_days_back = EXCLUDED.hr_punch_max_days_back, leave_cash_wait_days = EXCLUDED.leave_cash_wait_days, updated_by = $7`,
        [newId(), tenantId, next.probationMonths, next.probationReminderDays, next.minRestHours, next.leaveLateAfterDays, principal.userId, next.leaveMinUseReminderDays, next.correctionHrTypes, next.hrPunchEntry, next.hrPunchMaxDaysBack, next.leaveCashWaitDays],
      );
      await recordAudit(tx, { tenantId, action: "hr_policy.update", entity: "hr_policy_setting", entityId: tenantId, actorUserId: principal.userId, before: { ...before }, after: { ...next }, occurredAt: this.d.clock.now() });
      return next;
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Probation: who is on probation, when it ends, and the reminder before it ends
  // -------------------------------------------------------------------------------------------------------------

  /** People whose current employment type is probationary, with the end of probation from their hire date and the company's length. */
  async probationList(tenantId: string, principal: Principal): Promise<{ policy: HrPolicy; items: Array<{ employeeId: string; employeeNo: string; name: string; hired: string; endsOn: string; daysLeft: number }> }> {
    this.need(principal, tenantId, "employee.read");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const policy = await hrPolicyIn(tx);
      const rows = await this.probationers(tx, this.today());
      const today = this.today();
      const items = rows.map((r) => {
        const endsOn = addMonthsClamped(r["hired_s"], policy.probationMonths);
        return { employeeId: r["id"], employeeNo: r["employee_no"], name: `${r["last_name"]}, ${r["first_name"]}`, hired: r["hired_s"], endsOn, daysLeft: Math.round((Date.parse(endsOn) - Date.parse(today)) / 86_400_000) };
      });
      items.sort((a, b) => (a.endsOn < b.endsOn ? -1 : a.endsOn > b.endsOn ? 1 : a.employeeNo < b.employeeNo ? -1 : 1));
      return { policy, items };
    });
  }

  private probationers(tx: Tx, today: string): Promise<Row[]> {
    return tx.query(
      `SELECT e.id, e.employee_no, e.first_name, e.last_name, to_char(e.date_hired,'YYYY-MM-DD') AS hired_s, m.manager_employee_id
         FROM employee e JOIN employment m ON m.employee_id = e.id AND m.deleted_at IS NULL AND m.effective_from <= $1::date AND (m.effective_to IS NULL OR m.effective_to >= $1::date)
        WHERE e.deleted_at IS NULL AND e.status IN ('active', 'on_leave') AND m.employment_type = 'probationary' ORDER BY e.id`,
      [today],
    );
  }

  /**
   * Raises "probation ending" for each probationer once when the reminder window opens (the company's days ahead) and once on the last day,
   * to HR and the person's manager. Reminder days 0 switches it off. Idempotent: one message per person, end date and threshold.
   */
  async sweepProbation(tenantId: string): Promise<number> {
    const outbox = this.d.outbox;
    if (!outbox) return 0;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const policy = await hrPolicyIn(tx);
      if (policy.probationReminderDays === 0) return 0;
      const today = this.today();
      let raised = 0;
      for (const r of await this.probationers(tx, today)) {
        const endsOn = addMonthsClamped(r["hired_s"], policy.probationMonths);
        const daysLeft = Math.round((Date.parse(endsOn) - Date.parse(today)) / 86_400_000);
        if (daysLeft > policy.probationReminderDays) continue;
        const threshold = daysLeft <= 0 ? 0 : policy.probationReminderDays;
        const dedupeKey = `probation:${r["id"]}:${endsOn}:${threshold}`;
        if ((await tx.query(`SELECT 1 FROM outbox WHERE dedupe_key = $1`, [dedupeKey])).length > 0) continue;
        await outbox.enqueue(tx, { tenantId, topic: "employee.probation_ending", dedupeKey, payload: { employeeId: r["id"], managerEmployeeId: r["manager_employee_id"] ?? null, endsOn, daysLeft } });
        raised++;
      }
      return raised;
    });
  }

  async sweepAll(): Promise<{ tenants: number; raised: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let raised = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        raised += await this.sweepProbation(t["id"]);
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`Probation reminders failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, raised };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rest between shifts: overlaps and short rest, from the schedule (assigned shifts and roster changes)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Pairs of consecutive scheduled shifts of one person where the next starts before the company's minimum rest after the previous ended
   * (or before it ended: an overlap). Fixed shifts only; rest days and days off in the roster are skipped. Up to 62 days.
   */
  async restWarnings(tenantId: string, principal: Principal, o: { from?: unknown; to?: unknown }): Promise<{ minRestHours: string; items: RestWarning[] }> {
    this.need(principal, tenantId, "attendance.read");
    const from = o.from === undefined || o.from === "" ? this.today() : o.from;
    const to = o.to === undefined || o.to === "" ? addDays(String(from), 13) : o.to;
    if (!isDate(from) || !isDate(to) || to < from) throw fail(400, "validation_error", "Invalid request: from and to are dates like 2027-01-31, to on or after from.");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) throw fail(400, "validation_error", "Invalid request: at most 62 days at a time.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const policy = await hrPolicyIn(tx);
      const minRest = Math.round(Number(policy.minRestHours) * 60);
      const [ls] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL`);
      const companyRest: number[] = ls?.["rest_days"] ?? [0, 6];
      const shifts = new Map<string, Row>((await tx.query(`SELECT id, code, kind, start_min, end_min, rest_days FROM shift WHERE deleted_at IS NULL`)).map((s) => [s["id"], s]));
      // one day earlier than asked, so the first day's shift is compared with the night before
      const start = addDays(from, -1);
      const assigns = await tx.query(
        `SELECT a.employee_id, a.shift_id, to_char(a.effective_from,'YYYY-MM-DD') AS f, to_char(a.effective_to,'YYYY-MM-DD') AS t FROM shift_assignment a
           JOIN employee e ON e.id = a.employee_id AND e.deleted_at IS NULL AND e.status IN ('active', 'on_leave')
          WHERE a.deleted_at IS NULL AND a.effective_from <= $2::date AND (a.effective_to IS NULL OR a.effective_to >= $1::date)`,
        [start, to],
      );
      const roster = await tx.query(`SELECT employee_id, to_char(work_date,'YYYY-MM-DD') AS d, shift_id FROM roster_entry WHERE deleted_at IS NULL AND work_date BETWEEN $1::date AND $2::date`, [start, to]);
      const rosterOf = new Map<string, string | null>(roster.map((r) => [`${r["employee_id"]}|${r["d"]}`, r["shift_id"] ?? null]));
      const people = [...new Set([...assigns.map((a) => a["employee_id"] as string), ...roster.map((r) => r["employee_id"] as string)])];
      if (people.length === 0) return { minRestHours: policy.minRestHours, items: [] };
      const emps = new Map<string, Row>((await tx.query(`SELECT id, employee_no, first_name, last_name FROM employee WHERE id = ANY($1::uuid[])`, [people])).map((e) => [e["id"], e]));
      const items: RestWarning[] = [];
      for (const emp of people) {
        // the scheduled interval of each day, in minutes from `start`
        const days: Array<{ date: string; code: string; s: number; e: number }> = [];
        for (let i = 0, d = start; d <= to; i++, d = addDays(d, 1)) {
          const key = `${emp}|${d}`;
          let shiftId: string | null;
          if (rosterOf.has(key)) shiftId = rosterOf.get(key)!;
          else {
            const a = assigns.find((x) => x["employee_id"] === emp && x["f"] <= d && (x["t"] === null || x["t"] >= d));
            shiftId = a ? a["shift_id"] : null;
            const sh = shiftId ? shifts.get(shiftId) : undefined;
            const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
            if (sh && ((sh["rest_days"] as number[] | null) ?? companyRest).includes(weekday)) shiftId = null;
          }
          const sh = shiftId ? shifts.get(shiftId) : undefined;
          if (!sh || sh["kind"] !== "fixed") continue;
          const s = i * 1440 + Number(sh["start_min"]);
          const endMin = Number(sh["end_min"]);
          const e = i * 1440 + (endMin <= Number(sh["start_min"]) ? endMin + 1440 : endMin);
          days.push({ date: d, code: sh["code"], s, e });
        }
        for (let k = 1; k < days.length; k++) {
          const a = days[k - 1]!;
          const b = days[k]!;
          if (b.date < from) continue;
          const rest = b.s - a.e;
          if (rest < minRest) {
            const e = emps.get(emp)!;
            items.push({ employeeId: emp, employeeNo: e["employee_no"], name: `${e["last_name"]}, ${e["first_name"]}`, firstDate: a.date, firstShift: a.code, secondDate: b.date, secondShift: b.code, restMinutes: rest, kind: rest < 0 ? "overlap" : "short_rest" });
          }
        }
      }
      items.sort((x, y) => (x.secondDate < y.secondDate ? -1 : x.secondDate > y.secondDate ? 1 : x.employeeNo < y.employeeNo ? -1 : 1));
      return { minRestHours: policy.minRestHours, items };
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // OJT trainees
  // -------------------------------------------------------------------------------------------------------------

  /** Saves a trainee's OJT details (one per person; saving again replaces them). The person's employment type should be OJT. */
  async saveOjt(tenantId: string, principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.need(principal, tenantId, "employee.manage");
    const v = parse(ojtInput, input);
    if (!isUuid(v.employeeId)) throw notFound("Employee");
    const hours = Number(v.requiredHours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 5000 || !/^\d{1,4}(\.\d{1,2})?$/.test(String(v.requiredHours))) throw fail(400, "validation_error", "Invalid request: requiredHours is more than 0 and at most 5000, 2 decimals.");
    if (!isDate(v.startDate) || (v.endDate != null && (!isDate(v.endDate) || v.endDate < v.startDate))) throw fail(400, "validation_error", "Invalid request: startDate and endDate are dates like 2027-01-31, the end on or after the start.");
    if (v.supervisorEmployeeId != null && !isUuid(v.supervisorEmployeeId)) throw fail(400, "validation_error", "Invalid request: supervisorEmployeeId is not valid.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [emp] = await tx.query(`SELECT id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId]);
      if (!emp) throw notFound("Employee");
      if (v.supervisorEmployeeId && (await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.supervisorEmployeeId])).length === 0) throw notFound("Supervisor");
      const [old] = await tx.query(`SELECT id FROM ojt_profile WHERE employee_id = $1 AND deleted_at IS NULL FOR UPDATE`, [v.employeeId]);
      if (old) await tx.query(`UPDATE ojt_profile SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [old["id"], this.d.clock.now(), principal.userId]);
      const id = newId();
      await tx.query(
        `INSERT INTO ojt_profile (id, tenant_id, employee_id, school, course, required_hours, start_date, end_date, supervisor_employee_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10,$11)`,
        [id, tenantId, v.employeeId, v.school ?? null, v.course ?? null, hours.toFixed(2), v.startDate, v.endDate ?? null, v.supervisorEmployeeId ?? null, v.notes ?? null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "ojt_profile.save", entity: "employee", entityId: v.employeeId, actorUserId: principal.userId, after: { requiredHours: hours.toFixed(2), startDate: v.startDate, endDate: v.endDate ?? null, replaced: Boolean(old) }, occurredAt: this.d.clock.now() });
      return { id, employeeId: v.employeeId };
    });
  }

  /**
   * Every OJT trainee with the hours rendered so far: worked time on the attendance days from the start date to today (or the end date),
   * the hours still to go, and the share done. Their time card is the Time entries check on the Attendance screen.
   */
  async listOjt(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "employee.read");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const today = this.today();
      const rows = await tx.query(
        `SELECT o.*, to_char(o.start_date,'YYYY-MM-DD') AS start_s, to_char(o.end_date,'YYYY-MM-DD') AS end_s, e.employee_no, e.first_name, e.last_name, e.status,
                s.first_name AS sup_first, s.last_name AS sup_last,
                (SELECT COALESCE(SUM(d.worked_minutes), 0) FROM attendance_day d WHERE d.employee_id = o.employee_id AND d.work_date >= o.start_date
                    AND d.work_date <= LEAST(COALESCE(o.end_date, $1::date), $1::date)) AS minutes,
                (SELECT count(*) FROM attendance_day d WHERE d.employee_id = o.employee_id AND d.work_date >= o.start_date
                    AND d.work_date <= LEAST(COALESCE(o.end_date, $1::date), $1::date) AND d.worked_minutes > 0) AS days
           FROM ojt_profile o JOIN employee e ON e.id = o.employee_id LEFT JOIN employee s ON s.id = o.supervisor_employee_id
          WHERE o.deleted_at IS NULL AND e.deleted_at IS NULL ORDER BY e.last_name, e.first_name, e.id`,
        [today],
      );
      return {
        items: rows.map((r) => {
          const rendered = Number(r["minutes"]) / 60;
          const required = Number(r["required_hours"]);
          return {
            id: r["id"], employeeId: r["employee_id"], employeeNo: r["employee_no"], name: `${r["last_name"]}, ${r["first_name"]}`, status: r["status"],
            school: r["school"], course: r["course"], startDate: r["start_s"], endDate: r["end_s"], notes: r["notes"],
            supervisor: r["sup_last"] ? `${r["sup_last"]}, ${r["sup_first"]}` : null, supervisorEmployeeId: r["supervisor_employee_id"],
            requiredHours: required.toFixed(2), renderedHours: rendered.toFixed(2), remainingHours: Math.max(required - rendered, 0).toFixed(2),
            percent: Math.min(100, Math.floor((rendered / required) * 100)), daysWorked: Number(r["days"]), complete: rendered >= required,
          };
        }),
      };
    });
  }
}
