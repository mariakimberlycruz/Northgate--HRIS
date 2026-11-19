import { Decimal } from "decimal.js";
import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { accessLevel, businessDate, loadScope, type HrScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import type { RuleService } from "@northgate/platform-rules";
import type { WorkflowService } from "@northgate/platform-workflow";
import { DomainError, forbidden, notFound } from "@northgate/validation";

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);

// ---------------------------------------------------------------------------------------------------------------------
// Dates. Everything is a plain calendar date (YYYY-MM-DD); arithmetic is done in UTC so time zones never move a day.
// ---------------------------------------------------------------------------------------------------------------------

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !ISO.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};
const ms = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const fmt = (t: number): string => new Date(t).toISOString().slice(0, 10);
const addDays = (d: string, n: number): string => fmt(ms(d) + n * 86_400_000);
const daysBetween = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / 86_400_000);
const parts = (d: string): [number, number, number] => [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))];
const lastDay = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
const mk = (y: number, m: number, d: number): string => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(Math.min(d, lastDay(y, m))).padStart(2, "0")}`;
/** d plus n calendar months; a day that does not exist in the target month (31 Jan + 1 month) becomes that month's last day. */
const addMonths = (d: string, n: number): string => {
  const [y, m, day] = parts(d);
  const total = y * 12 + (m - 1) + n;
  return mk(Math.floor(total / 12), (total % 12) + 1, day);
};
/** Whole months from `from` to `to` (0 if `to` is earlier). */
const monthsBetween = (from: string, to: string): number => {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  const n = (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
  return Math.max(0, n);
};
const weekday = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();
const maxDate = (...ds: string[]): string => ds.reduce((a, b) => (a >= b ? a : b));

const dec2 = (v: Decimal.Value): string => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const DAYS_RE = /^-?\d{1,4}(\.\d{1,2})?$/;

// ---------------------------------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------------------------------

const zfail = (e: z.ZodError) => fail(400, "validation_error", `Invalid request: ${e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
const parseWith = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const r = schema.safeParse(input);
  if (!r.success) throw zfail(r.error);
  return r.data;
};

const positiveDays = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/, "a number of days with at most 2 decimals");
const typeInput = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/, "capital letters, digits and underscore, starting with a letter"),
    name: z.string().trim().min(1).max(100),
    dayCount: z.enum(["working", "calendar"]),
    allowHalfDay: z.boolean().optional(),
    requiresDocument: z.boolean().optional(),
  })
  .strict();

const policyInput = z
  .object({
    leaveTypeId: z.string(),
    name: z.string().trim().min(1).max(100),
    priority: z.number().int().min(-1000).max(1000).optional(),
    minTenureMonths: z.number().int().min(0).max(600).optional(),
    employmentTypes: z.array(z.enum(["regular", "probationary", "project", "casual", "contractual"])).min(1).optional(),
    sexes: z.array(z.enum(["M", "F"])).min(1).optional(),
    schedule: z.enum(["monthly", "anniversary", "front_loaded"]),
    daysPerPeriod: positiveDays.optional(),
    daysRuleKey: z.string().max(80).optional(),
    accrueFrom: z.string(),
    carryOverMaxDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
    carryOverExpiryMonths: z.number().int().min(1).max(24).optional(),
    maxNegativeDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
  })
  .strict();

const requestInput = z
  .object({
    leaveTypeId: z.string(),
    startDate: z.string(),
    endDate: z.string(),
    dayPart: z.enum(["full", "am", "pm"]).optional(),
    reason: z.string().trim().max(500).optional(),
    documentId: z.string().optional(),
  })
  .strict();

const holidayInput = z
  .object({ date: z.string(), name: z.string().trim().min(1).max(100), dayType: z.enum(["regular_holiday", "special_nonworking", "special_working"]), source: z.string().trim().max(300).optional() })
  .strict();

// ---------------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------------

export interface RequestView {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  dayPart: "full" | "am" | "pm";
  days: string;
  reason: string | null;
  documentId: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  workflowInstanceId: string;
  createdAt: string;
}
export interface BalanceLine {
  leaveTypeId: string;
  code: string;
  name: string;
  /** Sum of the ledger up to the date asked. */
  balance: string;
  /** Days in requests still waiting for a decision. */
  pending: string;
  /** What can still be requested: the whole ledger (future-dated use included) less what is pending. */
  available: string;
}
export interface LedgerEntryView {
  id: string;
  leaveTypeId: string;
  entryType: string;
  days: string;
  refType: string;
  refId: string;
  effectiveDate: string;
  periodKey: string | null;
  reason: string | null;
  ruleVersionId: string | null;
  formulaRef: string | null;
  createdAt: string;
}
export interface RunResult {
  accrued: number;
  expired: number;
  carriedExpired: number;
  /** Entitlements that could not be worked out (for example a rule that has gone missing); the job reports them as a failure. */
  errors: string[];
}

const requestSql = `SELECT r.*, to_char(r.start_date,'YYYY-MM-DD') AS start_s, to_char(r.end_date,'YYYY-MM-DD') AS end_s, t.code AS type_code,
                           e.user_id AS emp_user_id, e.company_id AS emp_company_id
                      FROM leave_request r JOIN leave_type t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
                      JOIN employee e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id`;
const requestView = (r: Row): RequestView => ({
  id: r["id"], employeeId: r["employee_id"], leaveTypeId: r["leave_type_id"], leaveType: r["type_code"], startDate: r["start_s"], endDate: r["end_s"],
  dayPart: r["day_part"], days: dec2(r["days"]), reason: r["reason"], documentId: r["document_id"], status: r["status"],
  workflowInstanceId: r["workflow_instance_id"], createdAt: (r["created_at"] as Date).toISOString(),
});

const DEFAULT_WORKFLOW = {
  key: "leave_request",
  steps: [
    { id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" },
    { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" },
  ],
  on_approve: "post_leave_ledger",
  on_reject: "notify_requester",
};

const OUTCOME_TOPICS = ["workflow.approved", "workflow.rejected", "workflow.cancelled", "workflow.expired"] as const;
const SPAN_LIMIT_DAYS = 366;

export interface LeaveDeps {
  db: Db;
  clock: Clock;
  workflow: WorkflowService;
  rules: RuleService;
}

/**
 * Leave (BRS C8). The balance is derived from an append-only ledger, never stored. Requests are approved by the workflow engine
 * and posted to the ledger when its outcome event arrives. Entitlements are tenant policy data, or the result of a published
 * rule; no statutory entitlement is built in.
 */
export class LeaveService {
  constructor(private readonly d: LeaveDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private anyone(p: Principal, tenantId: string): void {
    if (p.tenantId !== tenantId) throw forbidden();
  }
  private manager(p: Principal, tenantId: string): void {
    if (!authorize(p, "leave.manage", { tenantId }).allowed) throw forbidden();
  }
  private resource(e: Row) {
    return { tenantId: e["tenant_id"] as string, ...(e["user_id"] ? { ownerUserId: e["user_id"] as string } : {}), subjectId: e["id"] as string, companyId: e["company_id"] as string };
  }
  private can(p: Principal, permission: string, e: Row, scope: HrScope): boolean {
    return accessLevel(p, permission, this.resource(e), scope) !== null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Setup: types, policies, the approval workflow, holidays and rest days
  // ---------------------------------------------------------------------------------------------------------------

  async createType(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; code: string; name: string }> {
    this.manager(principal, tenantId);
    const v = parseWith(typeInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM leave_type WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A leave type with that code already exists.");
      const id = newId();
      await tx.query(
        `INSERT INTO leave_type (id, tenant_id, code, name, day_count, allow_half_day, requires_document, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, tenantId, v.code, v.name, v.dayCount, v.allowHalfDay ?? false, v.requiresDocument ?? false, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "leave_type.create", entity: "leave_type", entityId: id, actorUserId: principal.userId, after: { code: v.code }, occurredAt: this.d.clock.now() });
      return { id, code: v.code, name: v.name };
    });
  }

  async listTypes(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.anyone(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM leave_type WHERE deleted_at IS NULL ORDER BY code`));
    return {
      items: rows.map((r) => ({ id: r["id"], code: r["code"], name: r["name"], dayCount: r["day_count"], allowHalfDay: r["allow_half_day"], requiresDocument: r["requires_document"], active: r["active"] })),
    };
  }

  async createPolicy(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.manager(principal, tenantId);
    const v = parseWith(policyInput, input);
    if (!isUuid(v.leaveTypeId)) throw notFound("Leave type");
    if (!isDate(v.accrueFrom)) throw fail(400, "validation_error", "Invalid request: accrueFrom must be a real date like 2030-01-01.");
    if ((v.daysPerPeriod === undefined) === (v.daysRuleKey === undefined)) {
      throw fail(400, "validation_error", "Invalid request: give either daysPerPeriod or daysRuleKey, not both and not neither.");
    }
    if (v.carryOverExpiryMonths !== undefined && v.carryOverMaxDays === undefined) throw fail(400, "validation_error", "Invalid request: carryOverExpiryMonths needs carryOverMaxDays.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [type] = await tx.query(`SELECT id FROM leave_type WHERE id = $1 AND deleted_at IS NULL`, [v.leaveTypeId]);
      if (!type) throw notFound("Leave type");
      if (v.daysRuleKey !== undefined) {
        const [set] = await tx.query(`SELECT id FROM rule_set WHERE key = $1 AND deleted_at IS NULL`, [v.daysRuleKey]);
        if (!set) throw fail(400, "invalid_rule_key", `There is no rule "${v.daysRuleKey}" to take the entitlement from.`);
      }
      const id = newId();
      await tx.query(
        `INSERT INTO leave_policy (id, tenant_id, leave_type_id, name, priority, min_tenure_months, employment_types, sexes, schedule, days_per_period, days_rule_key,
                                   accrue_from, carry_over_max_days, carry_over_expiry_months, max_negative_days, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13,$14,$15,$16)`,
        [id, tenantId, v.leaveTypeId, v.name, v.priority ?? 0, v.minTenureMonths ?? 0, v.employmentTypes ?? null, v.sexes ?? null, v.schedule, v.daysPerPeriod ?? null, v.daysRuleKey ?? null,
         v.accrueFrom, v.carryOverMaxDays ?? null, v.carryOverExpiryMonths ?? null, v.maxNegativeDays ?? "0", principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "leave_policy.create", entity: "leave_policy", entityId: id, actorUserId: principal.userId, after: { name: v.name, schedule: v.schedule }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listPolicies(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.manager(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT *, to_char(accrue_from,'YYYY-MM-DD') AS from_s FROM leave_policy WHERE deleted_at IS NULL ORDER BY created_at`));
    return {
      items: rows.map((r) => ({
        id: r["id"], leaveTypeId: r["leave_type_id"], name: r["name"], priority: r["priority"], minTenureMonths: r["min_tenure_months"], employmentTypes: r["employment_types"],
        sexes: r["sexes"], schedule: r["schedule"], daysPerPeriod: r["days_per_period"], daysRuleKey: r["days_rule_key"], accrueFrom: r["from_s"],
        carryOverMaxDays: r["carry_over_max_days"], carryOverExpiryMonths: r["carry_over_expiry_months"], maxNegativeDays: r["max_negative_days"],
      })),
    };
  }

  /** Creates and publishes the default leave approval (manager, then HR for more than five days) unless a tenant already has one. */
  async setupWorkflow(tenantId: string, principal: Principal): Promise<{ created: boolean }> {
    this.manager(principal, tenantId);
    const existing = await this.d.workflow.listDefinitions(tenantId, "leave_request");
    if (existing.some((x) => x.status === "published")) return { created: false };
    const draft = await this.d.workflow.createDefinition(tenantId, principal.userId, DEFAULT_WORKFLOW);
    await this.d.workflow.publish(tenantId, principal.userId, draft.id);
    return { created: true };
  }

  async addHoliday(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.manager(principal, tenantId);
    const v = parseWith(holidayInput, input);
    if (!isDate(v.date)) throw fail(400, "validation_error", "Invalid request: date must be a real date like 2030-12-25.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM holiday WHERE holiday_date = $1::date AND deleted_at IS NULL`, [v.date])).length > 0) throw fail(409, "duplicate_holiday", "There is already a holiday on that date.");
      const id = newId();
      await tx.query(`INSERT INTO holiday (id, tenant_id, holiday_date, name, day_type, source, created_by) VALUES ($1,$2,$3::date,$4,$5,$6,$7)`, [id, tenantId, v.date, v.name, v.dayType, v.source ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "holiday.create", entity: "holiday", entityId: id, actorUserId: principal.userId, after: { date: v.date, dayType: v.dayType }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listHolidays(tenantId: string, principal: Principal, year?: number): Promise<{ items: Array<Record<string, unknown>> }> {
    this.anyone(principal, tenantId);
    if (year !== undefined && (!Number.isInteger(year) || year < 2000 || year > 2100)) throw fail(400, "validation_error", "year must be between 2000 and 2100.");
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT id, to_char(holiday_date,'YYYY-MM-DD') AS d, name, day_type, source FROM holiday WHERE deleted_at IS NULL
          AND ($1::int IS NULL OR extract(year FROM holiday_date) = $1) ORDER BY holiday_date`,
        [year ?? null],
      ),
    );
    return { items: rows.map((r) => ({ id: r["id"], date: r["d"], name: r["name"], dayType: r["day_type"], source: r["source"] })) };
  }

  async removeHoliday(tenantId: string, principal: Principal, id: string): Promise<void> {
    if (!isUuid(id)) throw notFound("Holiday");
    await this.d.db.withTenant(tenantId, async (tx) => {
      const [h] = await tx.query(`SELECT id FROM holiday WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!h) throw notFound("Holiday");
      this.manager(principal, tenantId);
      await tx.query(`UPDATE holiday SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [id, this.d.clock.now(), principal.userId]);
      await recordAudit(tx, { tenantId, action: "holiday.remove", entity: "holiday", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
    });
  }

  /** The company's weekly rest days (0 = Sunday), and whether they are still the default (Saturday and Sunday) because none were ever saved. */
  async getRestDays(tenantId: string, principal: Principal): Promise<{ restDays: number[]; isDefault: boolean }> {
    // the weekly rest days are company-wide and not sensitive: anyone who may read leave at all (their own, their team, everyone) may know them
    if (principal.tenantId !== tenantId || !principal.grants.some((g) => g.permission === "leave.read")) throw forbidden();
    const [row] = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT rest_days FROM leave_setting`));
    const saved = row?.["rest_days"] as number[] | undefined;
    return saved ? { restDays: [...saved].sort((a, b) => a - b), isDefault: false } : { restDays: [0, 6], isDefault: true };
  }

  async setRestDays(tenantId: string, principal: Principal, days: unknown): Promise<{ restDays: number[] }> {
    this.manager(principal, tenantId);
    const v = parseWith(z.array(z.number().int().min(0).max(6)).min(0).max(6), days);
    if (new Set(v).size !== v.length) throw fail(400, "validation_error", "Invalid request: a weekday appears twice.");
    const sorted = [...v].sort();
    await this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO leave_setting (id, tenant_id, rest_days, created_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id) DO UPDATE SET rest_days = EXCLUDED.rest_days, updated_by = EXCLUDED.created_by`,
        [newId(), tenantId, sorted, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "leave_setting.rest_days", entity: "leave_setting", entityId: tenantId, actorUserId: principal.userId, after: { restDays: sorted }, occurredAt: this.d.clock.now() });
    });
    return { restDays: sorted };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Counting days
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Working days follow the person's own schedule, in the same order attendance uses: a roster day (a null shift is a day off), else the
   * assigned shift's rest days (a night shift resting Mon/Tue works Sat/Sun), else the company's rest days. A shift that crosses midnight
   * belongs to the date it starts on (BRS 9.3), so a night is one leave day. Holidays other than special working days never count.
   */
  private async countDays(tx: Tx, employeeId: string, type: Row, start: string, end: string, dayPart: string): Promise<Decimal> {
    if (type["day_count"] === "calendar") return dayPart === "full" ? new Decimal(daysBetween(start, end) + 1) : new Decimal("0.5");
    const [setting] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL`);
    const tenantRest = (setting?.["rest_days"] as number[] | undefined) ?? [0, 6];
    const hol = await tx.query(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, day_type FROM holiday WHERE deleted_at IS NULL AND holiday_date BETWEEN $1::date AND $2::date`, [start, end]);
    const off = new Set(hol.filter((h) => h["day_type"] !== "special_working").map((h) => h["d"] as string));
    const roster = new Map(
      (await tx.query(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, shift_id FROM roster_entry WHERE employee_id = $1 AND deleted_at IS NULL AND work_date BETWEEN $2::date AND $3::date`, [employeeId, start, end])).map(
        (r) => [r["d"] as string, r["shift_id"] as string | null],
      ),
    );
    const assignments = await tx.query(
      `SELECT to_char(a.effective_from,'YYYY-MM-DD') AS from_s, to_char(a.effective_to,'YYYY-MM-DD') AS to_s, s.rest_days
         FROM shift_assignment a JOIN shift s ON s.id = a.shift_id AND s.deleted_at IS NULL
        WHERE a.employee_id = $1 AND a.deleted_at IS NULL AND daterange(a.effective_from, a.effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [employeeId, start, end],
    );
    const works = (d: string): boolean => {
      if (roster.has(d)) return roster.get(d) !== null;
      const a = assignments.find((x) => x["from_s"] <= d && (x["to_s"] === null || x["to_s"] >= d));
      const rest = (a?.["rest_days"] as number[] | null | undefined) ?? tenantRest;
      return !rest.includes(weekday(d));
    };
    let n = 0;
    for (let d = start; d <= end; d = addDays(d, 1)) if (works(d) && !off.has(d)) n++;
    return dayPart === "full" ? new Decimal(n) : n > 0 ? new Decimal("0.5") : new Decimal(0);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Policies that fit a person
  // ---------------------------------------------------------------------------------------------------------------

  private fits(p: Row, emp: Row, employmentType: string | null, date: string): boolean {
    if (date < p["from_s"]) return false;
    if (monthsBetween(emp["hired_s"], date) < p["min_tenure_months"]) return false;
    if (p["employment_types"] && (!employmentType || !(p["employment_types"] as string[]).includes(employmentType))) return false;
    if (p["sexes"] && !(p["sexes"] as string[]).includes(emp["sex"])) return false;
    return true;
  }
  /** The policy that applies to a person for a leave type on a date: among those that fit, the highest priority, then the oldest. */
  private winner(policies: Row[], emp: Row, employmentType: string | null, date: string): Row | null {
    const fitting = policies.filter((p) => p["leave_type_id"] === emp["__typeId"] && this.fits(p, emp, employmentType, date));
    fitting.sort((a, b) => b["priority"] - a["priority"] || (a["created_at"] as Date).getTime() - (b["created_at"] as Date).getTime() || (a["id"] < b["id"] ? -1 : 1));
    return fitting[0] ?? null;
  }
  private async employmentTypeOn(tx: Tx, employeeId: string, date: string): Promise<string | null> {
    const [m] = await tx.query(
      `SELECT employment_type FROM employment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date) LIMIT 1`,
      [employeeId, date],
    );
    return m?.["employment_type"] ?? null;
  }
  private policyRows(tx: Tx): Promise<Row[]> {
    return tx.query(`SELECT *, to_char(accrue_from,'YYYY-MM-DD') AS from_s FROM leave_policy WHERE deleted_at IS NULL`);
  }
  private employeeRows(tx: Tx, where = ""): Promise<Row[]> {
    return tx.query(
      `SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE deleted_at IS NULL AND status <> 'pre_hire' ${where} ORDER BY id`,
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Requests
  // ---------------------------------------------------------------------------------------------------------------

  async request(tenantId: string, principal: Principal, input: unknown): Promise<RequestView> {
    this.anyone(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      if (!emp) throw forbidden("Only an employee can request leave.");
      const scope = await loadScope(tx, principal, this.today());
      if (!authorize(principal, "leave.request", this.resource(emp), scope).allowed) throw forbidden();

      const v = parseWith(requestInput, input);
      if (!isDate(v.startDate) || !isDate(v.endDate)) throw fail(400, "validation_error", "Invalid request: startDate and endDate must be real dates like 2030-03-04.");
      if (v.endDate < v.startDate) throw fail(400, "validation_error", "Invalid request: the end date is before the start date.");
      if (daysBetween(v.startDate, v.endDate) + 1 > SPAN_LIMIT_DAYS) throw fail(400, "validation_error", "Invalid request: a request can span at most one year.");
      const dayPart = v.dayPart ?? "full";
      if (!isUuid(v.leaveTypeId)) throw notFound("Leave type");

      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 31))`, [`leave:${emp["id"]}`]);
      if (!["active", "on_leave"].includes(emp["status"])) throw fail(409, "not_employed", "Leave can only be requested by someone who is currently employed.");
      const [type] = await tx.query(`SELECT * FROM leave_type WHERE id = $1 AND deleted_at IS NULL`, [v.leaveTypeId]);
      if (!type) throw notFound("Leave type");
      if (!type["active"]) throw fail(409, "type_inactive", "That leave type is not in use.");
      if (dayPart !== "full" && (v.startDate !== v.endDate || !type["allow_half_day"])) {
        throw fail(400, "validation_error", "Invalid request: a half day is one day only, and only for leave types that allow it.");
      }
      if (v.startDate < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the leave starts before the hire date.");

      const days = await this.countDays(tx, emp["id"], type, v.startDate, v.endDate, dayPart);
      if (days.lte(0)) throw fail(400, "no_working_days", "That period has no working days to take leave on.");

      const policies = (await this.policyRows(tx)).filter((p) => p["leave_type_id"] === type["id"]);
      const policy = this.winner(policies, { ...emp, __typeId: type["id"] }, await this.employmentTypeOn(tx, emp["id"], v.startDate), v.startDate);
      if (!policy) throw fail(422, "no_leave_policy", "No leave policy covers this person for that leave type.");

      if (type["requires_document"]) {
        const ok = v.documentId && isUuid(v.documentId) ? await tx.query(`SELECT 1 FROM document WHERE id = $1 AND employee_id = $2 AND deleted_at IS NULL`, [v.documentId, emp["id"]]) : [];
        if (ok.length === 0) throw fail(422, "document_required", "This kind of leave needs a supporting document of your own.");
      }

      const clash = await tx.query(
        `SELECT day_part FROM leave_request WHERE employee_id = $1 AND status IN ('pending','approved') AND deleted_at IS NULL AND start_date <= $3::date AND end_date >= $2::date`,
        [emp["id"], v.startDate, v.endDate],
      );
      if (clash.some((c) => !(dayPart !== "full" && c["day_part"] !== "full" && c["day_part"] !== dayPart))) {
        throw fail(409, "overlapping_leave", "You already have leave waiting or approved on some of those days.");
      }

      const [pub] = await tx.query(`SELECT 1 FROM workflow_definition WHERE key = 'leave_request' AND status = 'published'`);
      if (!pub) throw fail(409, "leave_workflow_missing", "Leave approval has not been set up for this company yet.");

      const [ledger] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`, [emp["id"], type["id"]]);
      const [pend] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_request WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'pending' AND deleted_at IS NULL`, [emp["id"], type["id"]]);
      const after = new Decimal(ledger!["s"]).minus(pend!["s"]).minus(days);
      if (after.lt(new Decimal(policy["max_negative_days"]).neg())) {
        throw fail(422, "insufficient_balance", `Not enough leave: ${dec2(new Decimal(ledger!["s"]).minus(pend!["s"]))} days available, ${dec2(days)} requested.`);
      }

      const id = newId();
      await tx.query(
        `INSERT INTO leave_request (id, tenant_id, employee_id, leave_type_id, start_date, end_date, day_part, days, reason, document_id, status, created_by)
         VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,'pending',$11)`,
        [id, tenantId, emp["id"], type["id"], v.startDate, v.endDate, dayPart, days.toFixed(2), v.reason ?? null, v.documentId ?? null, principal.userId],
      );
      const inst = await this.d.workflow.submit(tx, {
        tenantId, definitionKey: "leave_request", entityType: "leave_request", entityId: id, requesterUserId: principal.userId,
        payload: { days: days.toNumber(), leaveType: type["code"], employeeId: emp["id"], startDate: v.startDate, endDate: v.endDate },
      });
      await tx.query(`UPDATE leave_request SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await recordAudit(tx, {
        tenantId, action: "leave_request.create", entity: "leave_request", entityId: id, actorUserId: principal.userId,
        after: { leaveType: type["code"], startDate: v.startDate, endDate: v.endDate, days: days.toFixed(2) }, occurredAt: this.d.clock.now(),
      });
      return requestView((await tx.query(`${requestSql} WHERE r.id = $1`, [id]))[0]!);
    });
  }

  private async loadRequest(tx: Tx, id: string, lock = false): Promise<Row> {
    if (!isUuid(id)) throw notFound("Leave request");
    const [r] = await tx.query(`${requestSql} WHERE r.id = $1 AND r.deleted_at IS NULL ${lock ? "FOR UPDATE OF r" : ""}`, [id]);
    if (!r) throw notFound("Leave request");
    return r;
  }
  private employeeOf(r: Row): Row {
    return { tenant_id: r["tenant_id"], user_id: r["emp_user_id"], id: r["employee_id"], company_id: r["emp_company_id"] };
  }

  async getRequest(tenantId: string, principal: Principal, id: string): Promise<RequestView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRequest(tx, id);
      const scope = await loadScope(tx, principal, this.today());
      if (!this.can(principal, "leave.read", this.employeeOf(r), scope)) throw forbidden();
      return requestView(r);
    });
  }

  async listRequests(tenantId: string, principal: Principal, o: { status?: string | undefined; employeeId?: string | undefined }): Promise<{ items: RequestView[] }> {
    if (o.status !== undefined && !["pending", "approved", "rejected", "cancelled", "expired"].includes(o.status)) throw fail(400, "validation_error", "Unknown status.");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      const rows = await tx.query(
        `${requestSql} WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR r.status = $1) AND ($2::uuid IS NULL OR r.employee_id = $2) ORDER BY r.start_date DESC, r.id LIMIT 500`,
        [o.status ?? null, o.employeeId ?? null],
      );
      return { items: rows.filter((r) => this.can(principal, "leave.read", this.employeeOf(r), scope)).map(requestView).slice(0, 200) };
    });
  }

  /**
   * Cancelling. The person who filed it may cancel until the leave starts; HR may cancel at any time. A request still waiting also
   * cancels its approval; an approved one is reversed in the ledger (never deleted from it).
   */
  async cancel(tenantId: string, principal: Principal, id: string, reason?: string): Promise<RequestView> {
    if (reason !== undefined && (typeof reason !== "string" || reason.length > 500)) throw fail(400, "validation_error", "Invalid request: reason is text of at most 500 characters.");
    const today = this.today();
    const pending = await this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRequest(tx, id);
      const scope = await loadScope(tx, principal, today);
      const own = r["emp_user_id"] === principal.userId;
      const hr = accessLevel(principal, "leave.manage", this.resource(this.employeeOf(r)), scope) === "full";
      if (!(hr || (own && r["start_s"] > today))) throw forbidden(own ? "Leave that has already started can only be cancelled by HR." : undefined);
      if (!["pending", "approved"].includes(r["status"])) throw fail(409, "not_cancellable", `A ${r["status"]} request cannot be cancelled.`);
      return r["status"] === "pending" ? { instanceId: r["workflow_instance_id"] as string } : null;
    });

    if (pending) {
      const canManage = authorize(principal, "workflow.manage", { tenantId }).allowed;
      await this.d.workflow.cancel(tenantId, { userId: principal.userId, canManage }, pending.instanceId, reason);
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRequest(tx, id, true);
      if (r["status"] === "cancelled") return requestView(r);
      if (!["pending", "approved"].includes(r["status"])) throw fail(409, "not_cancellable", `A ${r["status"]} request cannot be cancelled.`);
      if (r["status"] === "approved") {
        // dated the day it takes effect: today, or the first day of the leave if that is still ahead (past balances are never rewritten)
        await tx.query(
          `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
           VALUES ($1,$2,$3,$4,'reversal',$5,'leave_request',$6,$7::date,$8,$9) ON CONFLICT DO NOTHING`,
          [newId(), tenantId, r["employee_id"], r["leave_type_id"], new Decimal(r["days"]).toFixed(2), r["id"], maxDate(today, r["start_s"]), reason?.trim() || null, principal.userId],
        );
      }
      await tx.query(`UPDATE leave_request SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancel_reason = $4, updated_by = $2 WHERE id = $1`, [id, principal.userId, this.d.clock.now(), reason?.trim() || null]);
      await recordAudit(tx, { tenantId, action: "leave_request.cancel", entity: "leave_request", entityId: id, actorUserId: principal.userId, reason: reason?.trim() || null, occurredAt: this.d.clock.now() });
      return requestView(await this.loadRequest(tx, id));
    });
  }

  /**
   * The approver changes their own decision while the leave is still ahead (D223). Approved to declined gives the days back (a reversal);
   * declined to approved checks the balance and overlapping leave as a new request would, and takes the days. The ledger holds one use and
   * one reversal per request, so each direction happens once at most. The decision change and its effect commit together.
   */
  async changeDecision(tenantId: string, principal: Principal, id: string, input: unknown): Promise<RequestView> {
    const b = (input ?? {}) as { to?: unknown; reason?: unknown };
    if (b.to !== "approved" && b.to !== "rejected") throw fail(400, "validation_error", "Invalid request: to must be approved or rejected.");
    if (typeof b.reason !== "string" || b.reason.trim().length === 0 || b.reason.length > 500) throw fail(400, "reason_required", "Give a reason for changing the decision (up to 500 characters).");
    const to = b.to;
    const reason = b.reason.trim();
    const today = this.today();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRequest(tx, id, true);
      if (!["approved", "rejected"].includes(r["status"])) throw fail(409, "not_decided", `A ${r["status"]} request cannot be changed.`);
      if (!(r["start_s"] > today)) throw fail(409, "day_passed", "This leave has started or passed, so the decision can no longer be changed here. HR can still cancel approved leave.");
      if (!r["workflow_instance_id"]) throw fail(409, "not_decided", "This request has no approval to change.");
      const entries = new Set((await tx.query(`SELECT entry_type FROM leave_ledger WHERE ref_type = 'leave_request' AND ref_id = $1`, [id])).map((x) => x["entry_type"] as string));
      if (to === "rejected" && entries.has("reversal")) throw fail(409, "already_changed", "The days of this leave were already given back once. Ask the employee to file it again if needed.");
      if (to === "approved" && entries.has("use")) throw fail(409, "already_changed", "This leave was already approved once and then declined. Ask the employee to file it again.");
      if (to === "approved") {
        const clash = await tx.query(
          `SELECT day_part FROM leave_request WHERE employee_id = $1 AND id <> $2 AND status IN ('pending','approved') AND deleted_at IS NULL AND start_date <= $4::date AND end_date >= $3::date`,
          [r["employee_id"], id, r["start_s"], r["end_s"]]);
        if (clash.some((c) => !(r["day_part"] !== "full" && c["day_part"] !== "full" && c["day_part"] !== r["day_part"]))) {
          throw fail(409, "overlapping_leave", "The employee now has other leave waiting or approved on some of those days.");
        }
        const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s FROM employee WHERE id = $1`, [r["employee_id"]]);
        const policies = (await this.policyRows(tx)).filter((p) => p["leave_type_id"] === r["leave_type_id"]);
        const policy = this.winner(policies, { ...emp, __typeId: r["leave_type_id"] }, await this.employmentTypeOn(tx, r["employee_id"], r["start_s"]), r["start_s"]);
        const [ledger] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`, [r["employee_id"], r["leave_type_id"]]);
        const [pend] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_request WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'pending' AND deleted_at IS NULL`, [r["employee_id"], r["leave_type_id"]]);
        const after = new Decimal(ledger!["s"]).minus(pend!["s"]).minus(r["days"]);
        if (after.lt(new Decimal(policy?.["max_negative_days"] ?? 0).neg())) {
          throw fail(422, "insufficient_balance", `Not enough leave: ${dec2(new Decimal(ledger!["s"]).minus(pend!["s"]))} days available, ${dec2(r["days"])} needed.`);
        }
      }

      await this.d.workflow.changeDecisionIn(tx, tenantId, principal.userId, r["workflow_instance_id"], to, reason);
      const now = this.d.clock.now();
      if (to === "rejected") {
        if (entries.has("use")) {
          await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
             VALUES ($1,$2,$3,$4,'reversal',$5,'leave_request',$6,$7::date,$8,$9)`,
            [newId(), tenantId, r["employee_id"], r["leave_type_id"], new Decimal(r["days"]).toFixed(2), id, maxDate(today, r["start_s"]), reason, principal.userId]);
        }
      } else {
        await tx.query(
          `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, created_by)
           VALUES ($1,$2,$3,$4,'use',$5,'leave_request',$6,$7::date,$8) ON CONFLICT DO NOTHING`,
          [newId(), tenantId, r["employee_id"], r["leave_type_id"], new Decimal(r["days"]).neg().toFixed(2), id, r["start_s"], principal.userId]);
      }
      await tx.query(`UPDATE leave_request SET status = $2, decided_at = $3, updated_by = $4 WHERE id = $1`, [id, to, now, principal.userId]);
      await recordAudit(tx, {
        tenantId, action: "leave_request.change_decision", entity: "leave_request", entityId: id, actorUserId: principal.userId, reason,
        before: { status: r["status"] }, after: { status: to }, occurredAt: now,
      });
      return requestView(await this.loadRequest(tx, id));
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The workflow outcome arrives as an outbox event; this is what posts the ledger. Idempotent: delivered twice, it posts once.
  // ---------------------------------------------------------------------------------------------------------------

  register(outbox: OutboxService): void {
    for (const topic of OUTCOME_TOPICS) outbox.register(topic, (m) => this.onWorkflowOutcome(m));
  }

  async onWorkflowOutcome(m: OutboxMessage): Promise<void> {
    const p = m.payload as Row;
    if (p["entityType"] !== "leave_request" || !isUuid(p["entityId"])) return;
    const outcome = m.topic.slice("workflow.".length);
    const decidedBy = isUuid(p["decidedBy"]) ? (p["decidedBy"] as string) : null;
    await this.d.db.withTenant(m.tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT *, to_char(start_date,'YYYY-MM-DD') AS start_s FROM leave_request WHERE id = $1 FOR UPDATE`, [p["entityId"]]);
      if (!r) return;
      if (outcome === "approved") {
        if (r["status"] === "pending") {
          await tx.query(`UPDATE leave_request SET status = 'approved', decided_at = $2, updated_by = $3 WHERE id = $1`, [r["id"], this.d.clock.now(), decidedBy]);
          await recordAudit(tx, { tenantId: m.tenantId, action: "leave_request.approve", entity: "leave_request", entityId: r["id"], actorUserId: decidedBy, occurredAt: this.d.clock.now() });
        }
        if (r["status"] === "pending" || r["status"] === "approved") {
          await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, created_by)
             VALUES ($1,$2,$3,$4,'use',$5,'leave_request',$6,$7::date,$8) ON CONFLICT DO NOTHING`,
            [newId(), m.tenantId, r["employee_id"], r["leave_type_id"], new Decimal(r["days"]).neg().toFixed(2), r["id"], r["start_s"], decidedBy],
          );
        }
        return;
      }
      if (r["status"] !== "pending") return;
      await tx.query(`UPDATE leave_request SET status = $2, decided_at = $3, updated_by = $4 WHERE id = $1`, [r["id"], outcome, this.d.clock.now(), decidedBy]);
      await recordAudit(tx, { tenantId: m.tenantId, action: `leave_request.${outcome}`, entity: "leave_request", entityId: r["id"], actorUserId: decidedBy, occurredAt: this.d.clock.now() });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Balances, the ledger, adjustments, the calendar
  // ---------------------------------------------------------------------------------------------------------------

  private async employeeFor(tx: Tx, employeeId: string, principal: Principal, permission: string): Promise<{ emp: Row; scope: HrScope }> {
    if (!isUuid(employeeId)) throw notFound("Employee");
    const [emp] = await tx.query(`SELECT * FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!emp) throw notFound("Employee");
    const scope = await loadScope(tx, principal, this.today());
    if (!this.can(principal, permission, emp, scope)) throw forbidden();
    return { emp, scope };
  }

  async balance(tenantId: string, principal: Principal, employeeId: string, asOf?: string): Promise<{ employeeId: string; asOf: string; balances: BalanceLine[] }> {
    const date = asOf ?? this.today();
    if (!isDate(date)) throw fail(400, "validation_error", "asOf must be a real date like 2030-03-04.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "leave.read");
      const rows = await tx.query(
        `SELECT t.id, t.code, t.name,
                COALESCE((SELECT SUM(l.days) FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id AND l.effective_date <= $2::date), 0) AS bal,
                COALESCE((SELECT SUM(l.days) FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id), 0) AS total,
                COALESCE((SELECT SUM(r.days) FROM leave_request r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL), 0) AS pend
           FROM leave_type t WHERE t.deleted_at IS NULL
            AND (EXISTS (SELECT 1 FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id)
              OR EXISTS (SELECT 1 FROM leave_request r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL))
          ORDER BY t.code`,
        [employeeId, date],
      );
      return {
        employeeId, asOf: date,
        balances: rows.map((r) => ({ leaveTypeId: r["id"], code: r["code"], name: r["name"], balance: dec2(r["bal"]), pending: dec2(r["pend"]), available: dec2(new Decimal(r["total"]).minus(r["pend"])) })),
      };
    });
  }

  async ledger(tenantId: string, principal: Principal, employeeId: string, o: { leaveTypeId?: string | undefined }): Promise<{ entries: LedgerEntryView[] }> {
    if (o.leaveTypeId !== undefined && !isUuid(o.leaveTypeId)) throw fail(400, "validation_error", "leaveTypeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.employeeFor(tx, employeeId, principal, "leave.read");
      const rows = await tx.query(
        `SELECT *, to_char(effective_date,'YYYY-MM-DD') AS eff FROM leave_ledger WHERE employee_id = $1 AND ($2::uuid IS NULL OR leave_type_id = $2)
          ORDER BY effective_date DESC, created_at DESC, id LIMIT 1000`,
        [employeeId, o.leaveTypeId ?? null],
      );
      return {
        entries: rows.map((r) => ({
          id: r["id"], leaveTypeId: r["leave_type_id"], entryType: r["entry_type"], days: dec2(r["days"]), refType: r["ref_type"], refId: r["ref_id"], effectiveDate: r["eff"],
          periodKey: r["period_key"], reason: r["reason"], ruleVersionId: r["rule_version_id"], formulaRef: r["formula_ref"], createdAt: (r["created_at"] as Date).toISOString(),
        })),
      };
    });
  }

  /** A manual correction. It is an entry like any other, with a reason and a reference to itself; it never edits history. */
  async adjust(tenantId: string, principal: Principal, employeeId: string, input: { leaveTypeId?: unknown; days?: unknown; reason?: unknown; effectiveDate?: unknown }): Promise<LedgerEntryView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { emp, scope } = await this.employeeFor(tx, employeeId, principal, "leave.manage");
      if (accessLevel(principal, "leave.manage", this.resource(emp), scope) !== "full") throw forbidden();
      const v = parseWith(z.object({ leaveTypeId: z.string(), days: z.string().regex(DAYS_RE), reason: z.string().trim().min(1).max(500), effectiveDate: z.string().optional() }).strict(), input);
      const days = new Decimal(v.days);
      if (days.isZero() || days.abs().gt(365)) throw fail(400, "validation_error", "Invalid request: days must be a non-zero number up to 365.");
      const eff = v.effectiveDate ?? this.today();
      if (!isDate(eff)) throw fail(400, "validation_error", "Invalid request: effectiveDate must be a real date.");
      if (!isUuid(v.leaveTypeId)) throw notFound("Leave type");
      const [type] = await tx.query(`SELECT id FROM leave_type WHERE id = $1 AND deleted_at IS NULL`, [v.leaveTypeId]);
      if (!type) throw notFound("Leave type");
      const id = newId();
      await tx.query(
        `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
         VALUES ($1,$2,$3,$4,'adjustment',$5,'adjustment',$1,$6::date,$7,$8)`,
        [id, tenantId, employeeId, v.leaveTypeId, days.toFixed(2), eff, v.reason, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "leave_ledger.adjust", entity: "leave_ledger", entityId: id, actorUserId: principal.userId, reason: v.reason, after: { employeeId, days: days.toFixed(2) }, occurredAt: this.d.clock.now() });
      return {
        id, leaveTypeId: v.leaveTypeId, entryType: "adjustment", days: days.toFixed(2), refType: "adjustment", refId: id, effectiveDate: eff, periodKey: null, reason: v.reason,
        ruleVersionId: null, formulaRef: null, createdAt: this.d.clock.now().toISOString(),
      };
    });
  }

  /** Approved and waiting leave of the people the viewer may see (own, team, department or company, by their grants). */
  async calendar(tenantId: string, principal: Principal, o: { from?: string | undefined; to?: string | undefined }): Promise<{ entries: Array<Record<string, unknown>> }> {
    if (!isDate(o.from) || !isDate(o.to)) throw fail(400, "validation_error", "from and to must be real dates like 2030-03-04.");
    if (o.to < o.from) throw fail(400, "validation_error", "to is before from.");
    if (daysBetween(o.from, o.to) + 1 > SPAN_LIMIT_DAYS) throw fail(400, "validation_error", "The calendar can cover at most one year.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      const rows = await tx.query(
        `${requestSql} WHERE r.deleted_at IS NULL AND r.status IN ('pending','approved') AND r.start_date <= $2::date AND r.end_date >= $1::date ORDER BY r.start_date, r.id LIMIT 2000`,
        [o.from, o.to],
      );
      return {
        entries: rows.filter((r) => this.can(principal, "leave.read", this.employeeOf(r), scope)).map((r) => ({
          requestId: r["id"], employeeId: r["employee_id"], leaveTypeId: r["leave_type_id"], leaveType: r["type_code"], startDate: r["start_s"], endDate: r["end_s"],
          dayPart: r["day_part"], days: dec2(r["days"]), status: r["status"],
        })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The daily job: accrual, year-end expiry, expiry of carried days. All idempotent (a period key per entry).
  // ---------------------------------------------------------------------------------------------------------------

  /** Every active customer tenant; per-tenant failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<RunResult & { tenants: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: tenants.length, accrued: 0, expired: 0, carriedExpired: 0, errors: [] as string[] };
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.runDaily(t["id"]);
        total.accrued += r.accrued;
        total.expired += r.expired;
        total.carriedExpired += r.carriedExpired;
        failures.push(...r.errors.map((e) => `${t["id"]}: ${e}`));
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`leave daily job had ${failures.length} problem(s): ${failures.slice(0, 5).join("; ")}`);
    return total;
  }

  async runDaily(tenantId: string, asOf?: string): Promise<RunResult> {
    const day = asOf ?? this.today();
    if (!isDate(day)) throw fail(400, "validation_error", "asOf must be a real date.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const policies = await this.policyRows(tx);
      const result: RunResult = { accrued: 0, expired: 0, carriedExpired: 0, errors: [] };
      if (policies.length === 0) return result;
      const employees = await this.employeeRows(tx);
      result.accrued = await this.accrue(tx, tenantId, day, policies, employees, result.errors);
      result.expired = await this.yearEnd(tx, tenantId, day, policies, employees);
      result.carriedExpired = await this.carryExpiry(tx, tenantId, day, policies, employees);
      return result;
    });
  }

  private dueDates(p: Row, emp: Row, day: string): Array<{ date: string; key: string }> {
    const eligible = addMonths(emp["hired_s"], p["min_tenure_months"]);
    const last = emp["sep_s"] && emp["sep_s"] < day ? (emp["sep_s"] as string) : day;
    const from = maxDate(p["from_s"], eligible);
    const out: Array<{ date: string; key: string }> = [];
    if (p["schedule"] === "monthly") {
      const [fy, fm, fd] = parts(from);
      let s = fd === 1 ? mk(fy, fm, 1) : addMonths(mk(fy, fm, 1), 1);
      for (; s <= last; s = addMonths(s, 1)) out.push({ date: s, key: s.slice(0, 7) });
    } else if (p["schedule"] === "anniversary") {
      const [hy, hm, hd] = parts(emp["hired_s"]);
      for (let y = hy + 1; y <= parts(last)[0]; y++) {
        const a = mk(y, hm, hd);
        if (a >= from && a <= last) out.push({ date: a, key: `a${y}` });
      }
    } else {
      for (let y = parts(from)[0]; y <= parts(last)[0]; y++) {
        const d = maxDate(`${y}-01-01`, from);
        if (d <= `${y}-12-31` && d <= last) out.push({ date: d, key: `y${y}` });
      }
    }
    return out;
  }

  private async entitlement(tenantId: string, p: Row, emp: Row, date: string): Promise<{ days: Decimal; ruleVersionId: string | null; formulaRef: string | null }> {
    if (p["days_per_period"] !== null) return { days: new Decimal(p["days_per_period"]), ruleVersionId: null, formulaRef: null };
    const key = p["days_rule_key"] as string;
    const version = await this.d.rules.resolve(tenantId, key, date);
    const months = monthsBetween(emp["hired_s"], date);
    const known: Record<string, number> = { tenure_months: months, tenure_years: Math.floor(months / 12) };
    const vars: Record<string, number> = {};
    for (const v of version.body.variables) {
      if (!(v.name in known)) throw new Error(`rule "${key}" asks for "${v.name}", which leave cannot supply (only tenure_months and tenure_years)`);
      vars[v.name] = known[v.name]!;
    }
    const ev = await this.d.rules.evaluate(tenantId, key, date, vars);
    if (typeof ev.value !== "string") throw new Error(`rule "${key}" did not give a number`);
    return { days: new Decimal(ev.value), ruleVersionId: ev.ruleVersionId, formulaRef: ev.formulaRef };
  }

  private async accrue(tx: Tx, tenantId: string, day: string, policies: Row[], employees: Row[], errors: string[]): Promise<number> {
    let n = 0;
    for (const emp of employees) {
      if (emp["hired_s"] > day) continue;
      for (const p of policies) {
        for (const due of this.dueDates(p, emp, day)) {
          const picked = this.winner(policies, { ...emp, __typeId: p["leave_type_id"] }, await this.employmentTypeOn(tx, emp["id"], due.date), due.date);
          if (!picked || picked["id"] !== p["id"]) continue;
          const exists = await tx.query(`SELECT 1 FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 AND entry_type = 'accrual' AND period_key = $3`, [emp["id"], p["leave_type_id"], due.key]);
          if (exists.length > 0) continue;
          let ent;
          try {
            ent = await this.entitlement(tenantId, p, emp, due.date);
          } catch (e) {
            errors.push(`${emp["employee_no"]} ${due.key}: ${e instanceof Error ? e.message : String(e)}`);
            continue;
          }
          const days = new Decimal(dec2(ent.days));
          if (days.lte(0)) continue;
          const rows = await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, period_key, rule_version_id, formula_ref)
             VALUES ($1,$2,$3,$4,'accrual',$5,'leave_policy',$6,$7::date,$8,$9,$10)
             ON CONFLICT (tenant_id, employee_id, leave_type_id, entry_type, period_key) WHERE period_key IS NOT NULL DO NOTHING RETURNING id`,
            [newId(), tenantId, emp["id"], p["leave_type_id"], days.toFixed(2), p["id"], due.date, due.key, ent.ruleVersionId, ent.formulaRef],
          );
          n += rows.length;
        }
      }
    }
    return n;
  }

  private async balanceAt(tx: Tx, employeeId: string, typeId: string, before: string): Promise<Decimal> {
    const [r] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 AND effective_date < $3::date`, [employeeId, typeId, before]);
    return new Decimal(r!["s"]);
  }

  /** Year end: whatever is above the policy's carry-over cap expires on 1 January. Policies without a cap never expire anything. */
  private async yearEnd(tx: Tx, tenantId: string, day: string, policies: Row[], employees: Row[]): Promise<number> {
    let n = 0;
    for (const p of policies) {
      if (p["carry_over_max_days"] === null) continue;
      const cap = new Decimal(p["carry_over_max_days"]);
      for (let y = parts(p["from_s"])[0]; `${y + 1}-01-01` <= day; y++) {
        const jan1 = `${y + 1}-01-01`;
        if (jan1 <= p["from_s"]) continue;
        for (const emp of employees) {
          if (emp["hired_s"] > `${y}-12-31` || (emp["sep_s"] && emp["sep_s"] < jan1)) continue;
          const picked = this.winner(policies, { ...emp, __typeId: p["leave_type_id"] }, await this.employmentTypeOn(tx, emp["id"], `${y}-12-31`), `${y}-12-31`);
          if (!picked || picked["id"] !== p["id"]) continue;
          const bal = await this.balanceAt(tx, emp["id"], p["leave_type_id"], jan1);
          const excess = bal.minus(cap);
          if (excess.lte(0)) continue;
          const rows = await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, period_key)
             VALUES ($1,$2,$3,$4,'expiry',$5,'leave_policy',$6,$7::date,$8)
             ON CONFLICT (tenant_id, employee_id, leave_type_id, entry_type, period_key) WHERE period_key IS NOT NULL DO NOTHING RETURNING id`,
            [newId(), tenantId, emp["id"], p["leave_type_id"], excess.neg().toFixed(2), p["id"], jan1, `ye:${y}`],
          );
          n += rows.length;
        }
      }
    }
    return n;
  }

  /** Carried days that are still unused when the carry period ends expire (days used in the new year are taken from them first). */
  private async carryExpiry(tx: Tx, tenantId: string, day: string, policies: Row[], employees: Row[]): Promise<number> {
    let n = 0;
    for (const p of policies) {
      if (p["carry_over_max_days"] === null || p["carry_over_expiry_months"] === null) continue;
      const cap = new Decimal(p["carry_over_max_days"]);
      for (let y = parts(p["from_s"])[0]; ; y++) {
        const jan1 = `${y + 1}-01-01`;
        const end = addMonths(jan1, p["carry_over_expiry_months"]);
        if (end > day) break;
        if (jan1 <= p["from_s"]) continue;
        for (const emp of employees) {
          if (emp["hired_s"] > `${y}-12-31` || (emp["sep_s"] && emp["sep_s"] < end)) continue;
          const picked = this.winner(policies, { ...emp, __typeId: p["leave_type_id"] }, await this.employmentTypeOn(tx, emp["id"], `${y}-12-31`), `${y}-12-31`);
          if (!picked || picked["id"] !== p["id"]) continue;
          const atYearEnd = await this.balanceAt(tx, emp["id"], p["leave_type_id"], jan1);
          const carried = Decimal.min(atYearEnd, cap);
          if (carried.lte(0)) continue;
          const [u] = await tx.query(
            `SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 AND entry_type IN ('use','reversal') AND effective_date >= $3::date AND effective_date < $4::date`,
            [emp["id"], p["leave_type_id"], jan1, end],
          );
          const remaining = carried.minus(new Decimal(u!["s"]).neg());
          const amount = Decimal.min(remaining, await this.balanceAt(tx, emp["id"], p["leave_type_id"], end));
          if (amount.lte(0)) continue;
          const rows = await tx.query(
            `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, period_key)
             VALUES ($1,$2,$3,$4,'expiry',$5,'leave_policy',$6,$7::date,$8)
             ON CONFLICT (tenant_id, employee_id, leave_type_id, entry_type, period_key) WHERE period_key IS NOT NULL DO NOTHING RETURNING id`,
            [newId(), tenantId, emp["id"], p["leave_type_id"], amount.neg().toFixed(2), p["id"], end, `ce:${y}`],
          );
          n += rows.length;
        }
      }
    }
    return n;
  }
}
