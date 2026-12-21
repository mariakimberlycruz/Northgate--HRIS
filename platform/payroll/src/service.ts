import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { z } from "zod";
import type { AttendanceService } from "@northgate/platform-attendance";
import type { SensitiveReader } from "@northgate/platform-audit";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import { ExpressionError, runRule, type RuleBody, type RuleService } from "@northgate/platform-rules";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { parseOpeningYtdCsv } from "./opening-csv.js";
import { periodEndingOn, cutoffProblem, defaultCutoffs, periodsForMonth, monthWindow, type CalendarConfig, type WeekendRule } from "./calendar.js";
import { addDays, addMonths, buildLoanSchedule, deferToKeepNetPositive, employedFraction, periodDays, periodsPerMonth, round2, workPay, type Deduction } from "./calc.js";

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
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const money = (v: Decimal.Value): string => new Decimal(v).toFixed(2);
const MAX_PERIOD_DAYS = 31;
const DEFAULT_BATCH = 50;

const zfail = (e: z.ZodError) => fail(400, "validation_error", `Invalid request: ${e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
const parseWith = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw zfail(r.error);
  return r.data;
};

/** The variables a pay component's rule may ask for. Everything else is refused when the component is created. */
const NUMBER_VARIABLES = [
  "basic_period", "daily_rate", "hourly_rate", "minute_rate", "hours_per_day", "period_days",
  "days_present", "days_absent", "days_leave", "unworked_regular_holidays", "unworked_special_nonworking_days",
  "late_minutes", "undertime_minutes", "worked_minutes", "regular_minutes", "nd_minutes",
  "ot_minutes_ordinary", "ot_minutes_rest_day", "ot_minutes_regular_holiday", "ot_minutes_special_nonworking",
  "worked_minutes_rest_day", "worked_minutes_regular_holiday", "worked_minutes_special_nonworking",
  "gross", "taxable_income", "pre_tax_deductions",
  // Block 12 (D92): what the statutory rules need. The monthly figures are the person's full monthly pay (not pro-rated, not
  // reduced by absences); the year-to-date figures come from this person's locked, paid or posted runs earlier in the same year.
  "monthly_compensation", "monthly_basic_salary", "periods_per_month", "ytd_taxable_income", "tax_withheld_ytd", "annual_taxable_income",
  // D336: 13th month pay. Basic salary earned in the calendar year (locked runs, the opening figures and this period's basic lines) and,
  // for the exemption ceiling, the 13th month pay of the year including what this period pays.
  "basic_salary_earned_in_year", "benefits_total",
] as const;
const BOOLEAN_VARIABLES = ["is_minimum_wage_earner"] as const;
const KNOWN = new Set<string>([...NUMBER_VARIABLES, ...BOOLEAN_VARIABLES]);
/** Not yet known when earnings are worked out. */
const TOTALS = new Set(["gross", "taxable_income", "pre_tax_deductions", "annual_taxable_income"]);
const RESERVED_CODES = new Set(["BASIC", "ABSENCE", "LATE", "UNDERTIME", "LOAN", "ADJ", "LEAVECONV"]);
/** The lines that make up basic salary earned (PD 851): basic pay less absences, late and undertime. Leave with pay is inside BASIC. */
const BASIC_CODES = ["BASIC", "ABSENCE", "LATE", "UNDERTIME"];
type Special = "thirteenth_month" | "thirteenth_month_taxable";
/** What the engine reads from earlier runs and the opening figures for one person and year (D92, D119, D336). */
interface YearToDate {
  taxable: string;
  tax: string;
  basic: string;
  thirteenth: string;
  thirteenthTaxed: string;
}
/** Unused leave of a type converted to cash at separation (D336): the balance in the type's own unit on the last day employed. */
interface LeaveConversion {
  leaveTypeId: string;
  name: string;
  unit: "days" | "hours";
  balance: string;
  /** D344: whether the cash is taxable income (a setting of the leave type). */
  taxable: boolean;
}

/** The days deductions are taken from, and whether they are taken in this run at all (D339). */
interface DeductionBasis {
  apply: boolean;
  days: Array<Record<string, any>>;
}

const MONEY_RE = /^-?\d{1,14}(\.\d{1,4})?$/;
// D339: the pay calendar of a group: cut-off days, what to do when one falls on a non-working day, the pay date offset, and when attendance deductions are taken
const calendarFields = {
  cutoffDays: z.array(z.number().int().min(1).max(31)).min(1).max(2).nullable().optional(),
  cutoffWeekendRule: z.enum(["none", "previous_workday", "next_workday"]).optional(),
  cutoffSkipHolidays: z.boolean().optional(),
  payDayOffset: z.number().int().min(0).max(31).optional(),
  deductionTiming: z.enum(["each_period", "last_period_of_month"]).optional(),
};
const groupInput = z
  .object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/), name: z.string().trim().min(1).max(100), frequency: z.enum(["monthly", "semi_monthly"]), hoursPerDay: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
    ...calendarFields })
  .strict();
const groupPatch = z.object({ name: z.string().trim().min(1).max(100).optional(), hoursPerDay: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).optional(), active: z.boolean().optional(), ...calendarFields }).strict();
const memberInput = z.object({ employeeId: z.string(), effectiveFrom: z.string(), effectiveTo: z.string().optional() }).strict();
const componentInput = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/), name: z.string().trim().min(1).max(100), kind: z.enum(["earning", "deduction", "employer_contribution", "tax"]),
    // rule: worked out by a statutory/company rule; allowance: a monthly amount on the compensation record; item: a pay type the company
    // defines (D181), given per person as a recurring pay item or once as a named one-off payment
    source: z.enum(["rule", "allowance", "item"]), ruleKey: z.string().max(80).optional(), taxable: z.boolean().optional(), preTax: z.boolean().optional(), sortOrder: z.number().int().min(0).max(10000).optional(),
    // when the component applies (a year-end adjustment replaces the ordinary withholding in the last period of the year or at separation)
    applyWhen: z.enum(["always", "year_end", "not_year_end"]).optional(),
    // a monthly figure (a contribution) in a semi-monthly group: all of it, split equally over the periods, or all in the last period of the month
    monthlyBasis: z.enum(["whole", "split", "last_period"]).optional(),
    // which agency a deduction, employer contribution or tax is remitted to, and what part of it this is (for the remittance files)
    remitAgency: z.enum(["sss", "philhealth", "pagibig", "bir"]).optional(),
    remitPart: z.enum(["employee", "employer", "ec", "tax"]).optional(),
    // D336: a part the engine times and splits itself (13th month pay, and its taxable part over the exemption ceiling)
    special: z.enum(["thirteenth_month", "thirteenth_month_taxable"]).optional(),
    // D338: only for these employment types (empty: everyone), e.g. no government deductions for OJT trainees
    employmentTypes: z.array(z.enum(["regular", "probationary", "project", "casual", "contractual", "ojt"])).min(1).max(6).nullable().optional(),
  })
  .strict();
const groupView = (r: Row): Record<string, unknown> => ({
  id: r["id"], code: r["code"], name: r["name"], frequency: r["frequency"], hoursPerDay: r["hours_per_day"], active: r["active"],
  cutoffDays: r["cutoff_days"] ?? defaultCutoffs(r["frequency"]), cutoffDaysCustom: r["cutoff_days"] !== null, cutoffWeekendRule: r["cutoff_weekend_rule"], cutoffSkipHolidays: r["cutoff_skip_holidays"],
  payDayOffset: r["pay_day_offset"], deductionTiming: r["deduction_timing"],
});
const runInput = z.object({ payGroupId: z.string(), periodStart: z.string(), periodEnd: z.string(), payDate: z.string() }).strict();
const adjustmentInput = z
  .object({
    employeeId: z.string(), description: z.string().trim().min(1).max(200).optional(), amount: z.string().regex(MONEY_RE), taxable: z.boolean().optional(), effectiveDate: z.string().optional(),
    reason: z.string().trim().min(1).max(500), correctsRunId: z.string().optional(),
    // a named one-off payment or deduction (D181): the pay item it is; the amount is then positive and the item decides earning or deduction
    componentId: z.string().optional(),
  })
  .strict();
const payItemInput = z
  .object({
    employeeId: z.string(), componentId: z.string(), amount: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), startDate: z.string(), endDate: z.string().optional(), note: z.string().trim().max(200).optional(),
  })
  .strict();
const stopPayItemInput = z.object({ stopFrom: z.string() }).strict();
const loanInput = z
  .object({
    employeeId: z.string(), description: z.string().trim().min(1).max(200), principal: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), periodicRate: z.string().regex(/^0(\.\d{1,8})?$/).optional(),
    installments: z.number().int().min(1).max(360), firstDue: z.string(), priority: z.number().int().min(0).max(10000).optional(),
  })
  .strict();
const reasonInput = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

// ---------------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------------

export interface RunView {
  id: string;
  payGroupId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: string;
  preparedBy: string;
  computedBy: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  postedAt: string | null;
  voidReason: string | null;
  reviewComment: string | null;
  countryPackVersion: string | null;
  ruleSnapshot: Record<string, any> | null;
  inputHash: string | null;
  counts: { employees: number; computed: number; errors: number; excluded: number; flagged: number };
}
export interface RunEmployeeView {
  id: string;
  employeeId: string;
  status: string;
  gross: string;
  totalDeductions: string;
  net: string;
  employerCost: string;
  error: string | null;
  exclusionReason: string | null;
  reviewFlags: Array<Record<string, any>>;
}
export interface LineView {
  id: string;
  seq: number;
  componentCode: string;
  description: string;
  kind: string;
  amount: string;
  quantity: string | null;
  rate: string | null;
  taxable: boolean;
  preTax: boolean;
  formulaRef: string | null;
  ruleVersionId: string | null;
  refType: string | null;
  refId: string | null;
}
export interface AdjustmentView {
  id: string;
  employeeId: string;
  description: string;
  amount: string;
  taxable: boolean;
  effectiveDate: string;
  reason: string;
  correctsRunId: string | null;
  status: string;
  appliedRunId: string | null;
  componentId: string | null;
}
export interface InstallmentView {
  id: string;
  seq: number;
  dueDate: string;
  principalPart: string;
  interestPart: string;
  amount: string;
  status: string;
  runId: string | null;
}
export interface LoanView {
  id: string;
  employeeId: string;
  description: string;
  principal: string;
  periodicRate: string;
  installments: number;
  firstDue: string;
  priority: number;
  status: string;
  schedule: InstallmentView[];
}

const RUN_SQL = `SELECT r.*, to_char(r.period_start,'YYYY-MM-DD') AS ps, to_char(r.period_end,'YYYY-MM-DD') AS pe, to_char(r.pay_date,'YYYY-MM-DD') AS pd, to_char(r.month_start,'YYYY-MM-DD') AS ms,
                        (SELECT count(*)::int FROM payroll_run_employee e WHERE e.run_id = r.id) AS n_all,
                        (SELECT count(*)::int FROM payroll_run_employee e WHERE e.run_id = r.id AND e.status = 'computed') AS n_computed,
                        (SELECT count(*)::int FROM payroll_run_employee e WHERE e.run_id = r.id AND e.status = 'error') AS n_error,
                        (SELECT count(*)::int FROM payroll_run_employee e WHERE e.run_id = r.id AND e.status = 'excluded') AS n_excluded,
                        (SELECT count(*)::int FROM payroll_run_employee e WHERE e.run_id = r.id AND e.status <> 'excluded' AND jsonb_array_length(e.review_flags) > 0) AS n_flagged
                   FROM payroll_run r`;
const iso = (d: unknown): string | null => (d ? (d as Date).toISOString() : null);
const runView = (r: Row): RunView => ({
  id: r["id"], payGroupId: r["pay_group_id"], periodStart: r["ps"], periodEnd: r["pe"], payDate: r["pd"], status: r["status"], preparedBy: r["prepared_by"], computedBy: r["computed_by"],
  reviewedBy: r["reviewed_by"], approvedBy: r["approved_by"], lockedBy: r["locked_by"], lockedAt: iso(r["locked_at"]), paidAt: iso(r["paid_at"]), paymentReference: r["payment_reference"],
  postedAt: iso(r["posted_at"]), voidReason: r["void_reason"], reviewComment: r["review_comment"], countryPackVersion: r["country_pack_version"], ruleSnapshot: r["rule_snapshot"],
  inputHash: r["input_hash"], counts: { employees: r["n_all"], computed: r["n_computed"], errors: r["n_error"], excluded: r["n_excluded"], flagged: r["n_flagged"] },
});
const runEmployeeView = (r: Row): RunEmployeeView => ({
  id: r["id"], employeeId: r["employee_id"], status: r["status"], gross: money(r["gross"]), totalDeductions: money(r["total_deductions"]), net: money(r["net"]), employerCost: money(r["employer_cost"]),
  error: r["error"], exclusionReason: r["exclusion_reason"], reviewFlags: r["review_flags"],
});
const lineView = (r: Row): LineView => ({
  id: r["id"], seq: r["seq"], componentCode: r["component_code"], description: r["description"], kind: r["kind"], amount: money(r["amount"]), quantity: r["quantity"], rate: r["rate"],
  taxable: r["taxable"], preTax: r["pre_tax"], formulaRef: r["formula_ref"], ruleVersionId: r["rule_version_id"], refType: r["ref_type"], refId: r["ref_id"],
});
const adjustmentView = (r: Row): AdjustmentView => ({
  id: r["id"], employeeId: r["employee_id"], description: r["description"], amount: money(r["amount"]), taxable: r["taxable"], effectiveDate: r["eff_s"], reason: r["reason"],
  correctsRunId: r["corrects_run_id"], status: r["status"], appliedRunId: r["applied_run_id"], componentId: r["component_id"] ?? null,
});
export interface PayItemView {
  id: string;
  employeeId: string;
  componentId: string;
  componentCode: string;
  componentName: string;
  kind: "earning" | "deduction";
  amount: string;
  startDate: string;
  endDate: string | null;
  note: string | null;
  stoppedFrom: string | null;
  createdAt: string;
}
const payItemView = (r: Row): PayItemView => ({
  id: r["id"], employeeId: r["employee_id"], componentId: r["component_id"], componentCode: r["code"], componentName: r["name"], kind: r["kind"], amount: money(r["amount"]),
  startDate: r["start_s"], endDate: r["end_s"] ?? null, note: r["note"] ?? null, stoppedFrom: r["stop_s"] ?? null, createdAt: (r["created_at"] as Date).toISOString(),
});
const PAY_ITEM_SELECT = `SELECT i.*, c.code, c.name, c.kind, c.taxable, c.pre_tax, c.sort_order, to_char(i.start_date,'YYYY-MM-DD') AS start_s, to_char(i.end_date,'YYYY-MM-DD') AS end_s,
  to_char(i.stopped_from,'YYYY-MM-DD') AS stop_s FROM employee_pay_item i JOIN pay_component c ON c.id = i.component_id`;
const installmentView = (r: Row): InstallmentView => ({
  id: r["id"], seq: r["seq"], dueDate: r["due_s"], principalPart: money(r["principal_part"]), interestPart: money(r["interest_part"]), amount: money(r["amount"]), status: r["status"], runId: r["run_id"],
});

interface AllowanceComp {
  code: string;
  name: string;
  taxable: boolean;
  sortOrder: number;
  employmentTypes?: string[] | null;
}

/** Whether a person's last day employed falls in the period (separated_on is the first day no longer employed). */
const separatesIn = (emp: Row, periodStart: string, periodEnd: string): boolean => emp["sep_s"] != null && emp["sep_s"] > periodStart && emp["sep_s"] <= addDays(periodEnd, 1);

/** A problem with one employee's pay: it is recorded against them, and the run goes on. */
class EmployeeProblem extends Error {}

/** The opening year-to-date import: strict at the top (an unknown field is a 400); each row is checked on its own so every bad row can be named. */
const openingYtdInput = z
  .object({
    source: z.string().trim().min(3).max(200),
    dryRun: z.boolean().optional(),
    rows: z
      .array(z.object({
        employeeNo: z.string().trim().min(1).max(50), taxYear: z.number(), throughDate: z.string().max(10), taxableIncome: z.string().max(40), taxWithheld: z.string().max(40),
        // D336, optional: for 13th month pay of a company that starts mid-year
        basicEarned: z.string().max(40).optional(), thirteenthPaid: z.string().max(40).optional(),
      }).strict())
      .min(1)
      .max(5000),
  })
  .strict();
const AMOUNT = /^\d{1,14}(\.\d{1,4})?$/;

export interface RunResult {
  computed: number;
  skipped: number;
  errors: number;
}

/** What payroll asks of leave (D340): the unused days to pay in cash in the run that closes the year. LeaveService satisfies it. */
export interface YearEndLeave {
  yearEndConversions(tx: Tx, tenantId: string, employeeId: string, asOf: string, runId: string): Promise<Array<{ leaveTypeId: string; name: string; unit: "days" | "hours"; days: string }>>;
}

export interface PayrollDeps {
  db: Db;
  clock: Clock;
  sensitive: SensitiveReader;
  rules: RuleService;
  attendance: AttendanceService;
  /** Year-end cash conversion of unused leave (D340); without it only the conversion at separation exists. */
  leave?: YearEndLeave;
  /** For tests: called inside an employee's transaction, after the employee was worked out and before it commits. */
  hooks?: { afterEmployee?: (employeeId: string) => void };
  /**
   * Called once a run is locked and committed (D318): makes the payslips, so the release e-mails (D285, D317) have something to attach without
   * anyone pressing "Generate payslips". A failure never undoes the lock; it is written to the audit trail and the button still works.
   */
  afterLock?: (tenantId: string, principal: Principal, runId: string) => Promise<unknown>;
}

interface ComponentRule {
  code: string;
  name: string;
  kind: string;
  ruleKey: string;
  versionId: string;
  version: number;
  packVersion: string | null;
  body: RuleBody;
  taxable: boolean;
  preTax: boolean;
  sortOrder: number;
  applyWhen: "always" | "year_end" | "not_year_end";
  monthlyBasis: "whole" | "split" | "last_period";
  special: Special | null;
  /** D338: the employment types the component applies to; null for everyone. */
  employmentTypes: string[] | null;
}

/**
 * The payroll engine core (BRS C10): pay groups and components, runs through draft, computed, reviewed, approved, locked, paid and
 * posted (or voided), the per-employee pipeline, adjustments and loans. Statutory and policy figures are never in this code:
 * pay components point at published rules, and each payroll line records the rule version and formula that produced it.
 */
export class PayrollService {
  constructor(private readonly d: PayrollDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private need(p: Principal, tenantId: string, ...permissions: string[]): void {
    if (p.tenantId !== tenantId || !permissions.some((x) => authorize(p, x, { tenantId }).allowed)) throw forbidden();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Setup: pay groups, members, components
  // ---------------------------------------------------------------------------------------------------------------

  async createGroup(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parseWith(groupInput, input);
    if (new Decimal(v.hoursPerDay).lte(0) || new Decimal(v.hoursPerDay).gt(24)) throw fail(400, "validation_error", "Invalid request: hoursPerDay must be more than 0 and at most 24.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM pay_group WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A pay group with that code already exists.");
      const id = newId();
      const problem = v.cutoffDays ? cutoffProblem(v.frequency, v.cutoffDays) : null;
      if (problem) throw fail(400, "validation_error", `Invalid request: ${problem}`);
      await tx.query(
        `INSERT INTO pay_group (id, tenant_id, code, name, frequency, hours_per_day, cutoff_days, cutoff_weekend_rule, cutoff_skip_holidays, pay_day_offset, deduction_timing, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, tenantId, v.code, v.name, v.frequency, v.hoursPerDay, v.cutoffDays ?? null, v.cutoffWeekendRule ?? "none", v.cutoffSkipHolidays ?? false, v.payDayOffset ?? 0, v.deductionTiming ?? "each_period", principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "pay_group.create", entity: "pay_group", entityId: id, actorUserId: principal.userId, after: { code: v.code, frequency: v.frequency, cutoffDays: v.cutoffDays ?? null, cutoffWeekendRule: v.cutoffWeekendRule ?? "none", deductionTiming: v.deductionTiming ?? "each_period" }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listGroups(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM pay_group WHERE deleted_at IS NULL ORDER BY code`));
    return { items: rows.map((r) => groupView(r)) };
  }

  /** Changes a pay group's name, hours per day, active flag or pay calendar. Runs already made keep what they were computed with until they are computed again. */
  async updateGroup(tenantId: string, principal: Principal, groupId: string, input: unknown): Promise<Record<string, unknown>> {
    this.need(principal, tenantId, "payroll.manage");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const g = await this.groupRow(tx, groupId);
      const v = parseWith(groupPatch, input);
      if (v.hoursPerDay !== undefined && (new Decimal(v.hoursPerDay).lte(0) || new Decimal(v.hoursPerDay).gt(24))) throw fail(400, "validation_error", "Invalid request: hoursPerDay must be more than 0 and at most 24.");
      const days = v.cutoffDays === undefined ? g["cutoff_days"] : v.cutoffDays;
      const problem = days ? cutoffProblem(g["frequency"], days) : null;
      if (problem) throw fail(400, "validation_error", `Invalid request: ${problem}`);
      const next = {
        name: v.name ?? g["name"], hours: v.hoursPerDay ?? g["hours_per_day"], active: v.active ?? g["active"], days: days ?? null,
        rule: v.cutoffWeekendRule ?? g["cutoff_weekend_rule"], holidays: v.cutoffSkipHolidays ?? g["cutoff_skip_holidays"], offset: v.payDayOffset ?? g["pay_day_offset"], timing: v.deductionTiming ?? g["deduction_timing"],
      };
      await tx.query(
        `UPDATE pay_group SET name = $2, hours_per_day = $3, active = $4, cutoff_days = $5, cutoff_weekend_rule = $6, cutoff_skip_holidays = $7, pay_day_offset = $8, deduction_timing = $9, updated_by = $10 WHERE id = $1`,
        [groupId, next.name, next.hours, next.active, next.days, next.rule, next.holidays, next.offset, next.timing, principal.userId],
      );
      await recordAudit(tx, {
        tenantId, action: "pay_group.update", entity: "pay_group", entityId: groupId, actorUserId: principal.userId,
        before: { cutoffDays: g["cutoff_days"], cutoffWeekendRule: g["cutoff_weekend_rule"], payDayOffset: g["pay_day_offset"], deductionTiming: g["deduction_timing"], active: g["active"] },
        after: { cutoffDays: next.days, cutoffWeekendRule: next.rule, payDayOffset: next.offset, deductionTiming: next.timing, active: next.active }, occurredAt: this.d.clock.now(),
      });
      return groupView(await this.groupRow(tx, groupId));
    });
  }

  /** The days a group's pay calendar treats as non-working: the company's weekly rest days, and its holidays when the group asks for that. */
  private async offDays(tx: Tx, around: string, skipHolidays: boolean): Promise<(d: string) => boolean> {
    const [ls] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL LIMIT 1`);
    const rest = new Set<number>((ls?.["rest_days"] as number[] | undefined) ?? [0, 6]);
    const hol = new Set<string>();
    if (skipHolidays) {
      const rows = await tx.query(
        `SELECT to_char(holiday_date,'YYYY-MM-DD') AS d FROM holiday WHERE deleted_at IS NULL AND day_type <> 'special_working' AND holiday_date BETWEEN $1::date AND $2::date`,
        [addDays(around, -90), addDays(around, 90)],
      );
      for (const r of rows) hol.add(r["d"] as string);
    }
    return (d) => rest.has(new Date(`${d}T00:00:00Z`).getUTCDay()) || hol.has(d);
  }

  private calendarConfig(g: Row): CalendarConfig {
    return { frequency: g["frequency"], cutoffDays: (g["cutoff_days"] as number[] | null) ?? null, rule: g["cutoff_weekend_rule"] as WeekendRule, payDayOffset: g["pay_day_offset"] };
  }

  /**
   * What the group's calendar says about a period: the month its cut-off belongs to, whether it is that month's last period, and where
   * the month's first period starts. A period typed by hand that matches no calendar period is judged by its dates alone (the last
   * period of a month ends on the month's last day), exactly as before the calendar existed.
   */
  private async calendarOf(tx: Tx, group: Row, periodStart: string, periodEnd: string): Promise<{ periodMonth: string; monthLast: boolean; monthStart: string }> {
    const isOff = await this.offDays(tx, periodEnd, group["cutoff_skip_holidays"] === true);
    const hit = periodEndingOn(this.calendarConfig(group), periodEnd, isOff);
    if (hit && hit.start === periodStart) return { periodMonth: hit.month, monthLast: hit.isLastOfMonth, monthStart: hit.monthStart };
    const first = periodEnd.slice(0, 7) + "-01";
    return { periodMonth: periodEnd.slice(0, 7), monthLast: addDays(addMonths(first, 1), -1) === periodEnd, monthStart: first };
  }

  /** The pay periods of a group for the next few months, with moved cut-offs marked and any run already made for them. */
  async groupPeriods(tenantId: string, principal: Principal, groupId: string, o: { from?: string | undefined; count?: number | undefined }): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.prepare", "payroll.manage");
    const from = o.from ?? businessDate(this.d.clock.now()).slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from)) throw fail(400, "validation_error", "from must be a month like 2025-03.");
    const count = o.count ?? 3;
    if (!Number.isInteger(count) || count < 1 || count > 12) throw fail(400, "validation_error", "count must be from 1 to 12.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const g = await this.groupRow(tx, groupId);
      const isOff = await this.offDays(tx, `${from}-15`, g["cutoff_skip_holidays"] === true);
      const cfg = this.calendarConfig(g);
      const items: Array<Record<string, unknown>> = [];
      for (let i = 0; i < count; i++) {
        const month = addMonths(`${from}-01`, i).slice(0, 7);
        for (const p of periodsForMonth(cfg, month, isOff)) {
          const [run] = await tx.query(`SELECT id, status FROM payroll_run WHERE pay_group_id = $1 AND status <> 'voided' AND deleted_at IS NULL AND period_start = $2::date AND period_end = $3::date`, [groupId, p.start, p.end]);
          items.push({ month: p.month, index: p.index, of: p.count, periodStart: p.start, periodEnd: p.end, payDate: p.payDate, nominalEnd: p.nominalEnd, moved: p.moved, lastOfMonth: p.isLastOfMonth, runId: run?.["id"] ?? null, runStatus: run?.["status"] ?? null });
        }
      }
      return { items };
    });
  }

  private async groupRow(tx: Tx, id: string): Promise<Row> {
    if (!isUuid(id)) throw notFound("Pay group");
    const [g] = await tx.query(`SELECT * FROM pay_group WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!g) throw notFound("Pay group");
    return g;
  }

  async addMember(tenantId: string, principal: Principal, groupId: string, input: unknown): Promise<{ id: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.groupRow(tx, groupId);
      this.need(principal, tenantId, "payroll.manage");
      const v = parseWith(memberInput, input);
      if (!isDate(v.effectiveFrom) || (v.effectiveTo !== undefined && !isDate(v.effectiveTo)) || (v.effectiveTo !== undefined && v.effectiveTo < v.effectiveFrom)) {
        throw fail(400, "validation_error", "Invalid request: dates must be real dates, and effectiveTo not before effectiveFrom.");
      }
      if (!isUuid(v.employeeId)) throw notFound("Employee");
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId])).length === 0) throw notFound("Employee");
      const clash = await tx.query(`SELECT 1 FROM pay_group_member WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]')`, [v.employeeId, v.effectiveFrom, v.effectiveTo ?? null]);
      if (clash.length > 0) throw fail(409, "overlapping_membership", "That person is already in a pay group for some of those dates.");
      const id = newId();
      await tx.query(`INSERT INTO pay_group_member (id, tenant_id, pay_group_id, employee_id, effective_from, effective_to, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)`, [id, tenantId, groupId, v.employeeId, v.effectiveFrom, v.effectiveTo ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "pay_group_member.add", entity: "pay_group", entityId: groupId, actorUserId: principal.userId, after: { employeeId: v.employeeId, effectiveFrom: v.effectiveFrom }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listMembers(tenantId: string, principal: Principal, groupId: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.groupRow(tx, groupId);
      this.need(principal, tenantId, "payroll.read", "payroll.manage");
      const rows = await tx.query(`SELECT id, employee_id, to_char(effective_from,'YYYY-MM-DD') AS f, to_char(effective_to,'YYYY-MM-DD') AS t FROM pay_group_member WHERE pay_group_id = $1 AND deleted_at IS NULL ORDER BY effective_from, id`, [groupId]);
      return { items: rows.map((r) => ({ id: r["id"], employeeId: r["employee_id"], effectiveFrom: r["f"], effectiveTo: r["t"] })) };
    });
  }

  async createComponent(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parseWith(componentInput, input);
    if (RESERVED_CODES.has(v.code)) throw fail(400, "reserved_code", `${v.code} is used by the payroll engine itself.`);
    if (v.source === "allowance" && v.kind !== "earning") throw fail(400, "validation_error", "Invalid request: an allowance is an earning.");
    if (v.source === "item" && v.kind !== "earning" && v.kind !== "deduction") throw fail(400, "validation_error", "Invalid request: a pay item is an earning or a deduction.");
    if (v.source === "item" && (v.remitAgency !== undefined || v.applyWhen !== undefined || v.monthlyBasis !== undefined)) throw fail(400, "validation_error", "Invalid request: a pay item has no remittance agency, timing or monthly basis.");
    if ((v.source === "rule") !== (v.ruleKey !== undefined)) throw fail(400, "validation_error", "Invalid request: a rule component needs ruleKey, an allowance or pay item does not take one.");
    if (v.preTax && v.kind !== "deduction") throw fail(400, "validation_error", "Invalid request: only a deduction can be pre-tax.");
    if ((v.remitAgency === undefined) !== (v.remitPart === undefined)) throw fail(400, "validation_error", "Invalid request: remitAgency and remitPart go together.");
    if (v.special !== undefined && (v.source !== "rule" || v.kind !== "earning" || (v.monthlyBasis ?? "whole") !== "whole" || (v.applyWhen ?? "always") !== "always" || v.remitAgency !== undefined)) {
      throw fail(400, "validation_error", "Invalid request: a 13th month component is an earning worked out by a rule, paid whole, with no timing or remittance agency of its own (the engine times it).");
    }
    if (v.remitPart !== undefined && !((v.remitPart === "employee" && v.kind === "deduction") || ((v.remitPart === "employer" || v.remitPart === "ec") && v.kind === "employer_contribution") || (v.remitPart === "tax" && v.kind === "tax"))) {
      throw fail(400, "validation_error", "Invalid request: an employee part is a deduction, an employer or EC part an employer contribution, a tax part a tax.");
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM pay_component WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A pay component with that code already exists.");
      if (v.special !== undefined && (await tx.query(`SELECT 1 FROM pay_component WHERE special = $1 AND active AND deleted_at IS NULL`, [v.special])).length > 0) {
        throw fail(409, "duplicate_special", "There is already an active component for that part of 13th month pay; switch it off first.");
      }
      if (v.ruleKey !== undefined) {
        const [set] = await tx.query(`SELECT id FROM rule_set WHERE key = $1 AND deleted_at IS NULL`, [v.ruleKey]);
        if (!set) throw fail(400, "invalid_rule_key", `There is no rule "${v.ruleKey}".`);
        const [latest] = await tx.query(`SELECT body FROM rule_version WHERE rule_set_id = $1 AND deleted_at IS NULL ORDER BY version DESC LIMIT 1`, [set["id"]]);
        if (latest) this.checkVariables(v.ruleKey, latest["body"] as RuleBody, v.kind);
      }
      const id = newId();
      await tx.query(
        `INSERT INTO pay_component (id, tenant_id, code, name, kind, source, rule_key, taxable, pre_tax, sort_order, apply_when, monthly_basis, remit_agency, remit_part, special, employment_types, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        // a 13th month line's taxability is decided by the engine (the exempt part and the part over the ceiling), so the flag is stored as false
        [id, tenantId, v.code, v.name, v.kind, v.source, v.ruleKey ?? null, v.special !== undefined ? false : v.kind === "earning" ? v.taxable ?? true : false, v.preTax ?? false, v.sortOrder ?? 100, v.applyWhen ?? "always", v.monthlyBasis ?? "whole", v.remitAgency ?? null, v.remitPart ?? null, v.special ?? null, v.employmentTypes ? [...new Set(v.employmentTypes)] : null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "pay_component.create", entity: "pay_component", entityId: id, actorUserId: principal.userId, after: { code: v.code, kind: v.kind, ruleKey: v.ruleKey ?? null, special: v.special ?? null }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  /** A rule may only ask for variables payroll can supply, and an earning cannot ask for totals that do not exist yet. */
  private checkVariables(key: string, body: RuleBody, kind: string): void {
    for (const variable of body.variables) {
      if (!KNOWN.has(variable.name)) throw fail(400, "unknown_variable", `Rule "${key}" asks for "${variable.name}", which payroll cannot supply.`);
      if (kind === "earning" && TOTALS.has(variable.name)) throw fail(400, "unknown_variable", `Rule "${key}" asks for "${variable.name}", which is not known yet when earnings are worked out.`);
    }
  }

  async listComponents(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM pay_component WHERE deleted_at IS NULL ORDER BY kind, sort_order, code`));
    return {
      items: rows.map((r) => ({ id: r["id"], code: r["code"], name: r["name"], kind: r["kind"], source: r["source"], ruleKey: r["rule_key"], taxable: r["taxable"], preTax: r["pre_tax"], sortOrder: r["sort_order"], active: r["active"], applyWhen: r["apply_when"], monthlyBasis: r["monthly_basis"], remitAgency: r["remit_agency"], remitPart: r["remit_part"], special: r["special"] ?? null, employmentTypes: r["employment_types"] ?? null })),
    };
  }

  async setComponentActive(tenantId: string, principal: Principal, id: string, active: unknown): Promise<{ id: string; active: boolean }> {
    if (!isUuid(id)) throw notFound("Pay component");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [c] = await tx.query(`SELECT id, special FROM pay_component WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!c) throw notFound("Pay component");
      this.need(principal, tenantId, "payroll.manage");
      if (typeof active !== "boolean") throw fail(400, "validation_error", "Invalid request: active is true or false.");
      if (active && c["special"] && (await tx.query(`SELECT 1 FROM pay_component WHERE special = $1 AND active AND deleted_at IS NULL AND id <> $2`, [c["special"], id])).length > 0) {
        throw fail(409, "duplicate_special", "There is already an active component for that part of 13th month pay; switch it off first.");
      }
      await tx.query(`UPDATE pay_component SET active = $2, updated_by = $3 WHERE id = $1`, [id, active, principal.userId]);
      await recordAudit(tx, { tenantId, action: "pay_component.active", entity: "pay_component", entityId: id, actorUserId: principal.userId, after: { active }, occurredAt: this.d.clock.now() });
      return { id, active };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Runs: creating, reading
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Looks up the rule version of every active rule component in force on the last day of the period. A rule with nothing in force
   * (or not yet verified, in production) blocks the run before it starts, naming the rule (BRS 13.3).
   */
  private async preflight(tenantId: string, tx: Tx, periodEnd: string): Promise<ComponentRule[]> {
    const comps = await tx.query(`SELECT * FROM pay_component WHERE active AND source = 'rule' AND deleted_at IS NULL ORDER BY sort_order, code`);
    const out: ComponentRule[] = [];
    for (const c of comps) {
      let v;
      try {
        v = await this.d.rules.resolve(tenantId, c["rule_key"], periodEnd);
      } catch (e) {
        if (e instanceof DomainError && e.code === "no_effective_version") {
          throw fail(422, "rule_missing", `Rule "${c["rule_key"]}" (pay component ${c["code"]}) has no published version in force on ${periodEnd}. Publish it before starting this run.`, { ruleKey: c["rule_key"], component: c["code"] });
        }
        throw e;
      }
      this.checkVariables(c["rule_key"], v.body, c["kind"]);
      out.push({ code: c["code"], name: c["name"], kind: c["kind"], ruleKey: c["rule_key"], versionId: v.id, version: v.version, packVersion: v.packVersion, body: v.body, taxable: c["taxable"], preTax: c["pre_tax"], sortOrder: c["sort_order"], applyWhen: c["apply_when"], monthlyBasis: c["monthly_basis"], special: c["special"] ?? null, employmentTypes: c["employment_types"] ?? null });
    }
    return out;
  }

  async createRun(tenantId: string, principal: Principal, input: unknown): Promise<RunView> {
    this.need(principal, tenantId, "payroll.prepare");
    const v = parseWith(runInput, input);
    if (!isDate(v.periodStart) || !isDate(v.periodEnd) || !isDate(v.payDate)) throw fail(400, "validation_error", "Invalid request: dates must be real dates like 2025-03-01.");
    if (v.periodEnd < v.periodStart) throw fail(400, "validation_error", "Invalid request: the period ends before it starts.");
    if (periodDays(v.periodStart, v.periodEnd) > MAX_PERIOD_DAYS) throw fail(400, "validation_error", `Invalid request: a pay period is at most ${MAX_PERIOD_DAYS} days.`);
    if (!isUuid(v.payGroupId)) throw notFound("Pay group");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.groupRow(tx, v.payGroupId);
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 51))`, [`payrun:${v.payGroupId}`]);
      const clash = await tx.query(
        `SELECT 1 FROM payroll_run WHERE pay_group_id = $1 AND status <> 'voided' AND deleted_at IS NULL AND daterange(period_start, period_end, '[]') && daterange($2::date, $3::date, '[]')`,
        [v.payGroupId, v.periodStart, v.periodEnd],
      );
      if (clash.length > 0) throw fail(409, "overlapping_run", "This pay group already has a run that overlaps that period.");
      await this.preflight(tenantId, tx, v.periodEnd);
      const id = newId();
      await tx.query(`INSERT INTO payroll_run (id, tenant_id, pay_group_id, period_start, period_end, pay_date, prepared_by, created_by) VALUES ($1,$2,$3,$4::date,$5::date,$6::date,$7,$7)`, [id, tenantId, v.payGroupId, v.periodStart, v.periodEnd, v.payDate, principal.userId]);
      await recordAudit(tx, { tenantId, action: "payroll_run.create", entity: "payroll_run", entityId: id, actorUserId: principal.userId, after: { payGroupId: v.payGroupId, periodStart: v.periodStart, periodEnd: v.periodEnd, status: "draft" }, occurredAt: this.d.clock.now() });
      return runView((await tx.query(`${RUN_SQL} WHERE r.id = $1`, [id]))[0]!);
    });
  }

  private async loadRun(tx: Tx, id: string, lock = false): Promise<Row> {
    if (!isUuid(id)) throw notFound("Payroll run");
    const [r] = await tx.query(`${RUN_SQL} WHERE r.id = $1 AND r.deleted_at IS NULL ${lock ? "FOR UPDATE OF r" : ""}`, [id]);
    if (!r) throw notFound("Payroll run");
    return r;
  }

  async getRun(tenantId: string, principal: Principal, id: string): Promise<RunView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRun(tx, id);
      this.need(principal, tenantId, "payroll.read");
      return runView(r);
    });
  }

  async listRuns(tenantId: string, principal: Principal, o: { status?: unknown }): Promise<{ items: RunView[] }> {
    this.need(principal, tenantId, "payroll.read");
    if (o.status !== undefined && !["draft", "computed", "reviewed", "approved", "locked", "paid", "posted", "voided"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`${RUN_SQL} WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR r.status = $1) ORDER BY r.period_start DESC, r.id LIMIT 200`, [o.status ?? null]));
    return { items: rows.map(runView) };
  }

  async listRunEmployees(tenantId: string, principal: Principal, runId: string): Promise<{ items: RunEmployeeView[] }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.loadRun(tx, runId);
      this.need(principal, tenantId, "payroll.read");
      const rows = await tx.query(`SELECT e.*, emp.employee_no FROM payroll_run_employee e JOIN employee emp ON emp.id = e.employee_id AND emp.tenant_id = e.tenant_id WHERE e.run_id = $1 ORDER BY emp.employee_no`, [runId]);
      return { items: rows.map(runEmployeeView) };
    });
  }

  async listLines(tenantId: string, principal: Principal, runId: string, o: { employeeId?: unknown }): Promise<{ lines: LineView[] }> {
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.loadRun(tx, runId);
      this.need(principal, tenantId, "payroll.read");
      const rows = await tx.query(`SELECT * FROM payroll_line WHERE run_id = $1 AND ($2::uuid IS NULL OR employee_id = $2) ORDER BY employee_id, seq`, [runId, o.employeeId ?? null]);
      return { lines: rows.map(lineView) };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // State changes. A locked run never changes; an attempt is refused and put on the record.
  // ---------------------------------------------------------------------------------------------------------------

  private async rejectLocked(tenantId: string, principal: Principal, run: Row, attempted: string): Promise<never> {
    await this.d.db.withTenant(tenantId, (own) =>
      recordAudit(own, { tenantId, action: "payroll_run.edit_rejected", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, after: { attempted, status: run["status"] }, reason: "run is locked", occurredAt: this.d.clock.now() }),
    );
    throw fail(409, "run_locked", `This run is ${run["status"]} and can no longer be changed. Correct it with an adjustment in a later run.`);
  }
  private isFrozen(run: Row): boolean {
    return ["locked", "paid", "posted"].includes(run["status"]);
  }
  private async sodDenied(tenantId: string, principal: Principal, run: Row, action: string): Promise<never> {
    await this.d.db.withTenant(tenantId, (own) =>
      recordAudit(own, { tenantId, action: "payroll_run.denied", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, after: { attempted: action, status: run["status"] }, reason: "separation_of_duties", occurredAt: this.d.clock.now() }),
    );
    throw fail(403, "separation_of_duties", "Whoever prepared or computed a run cannot approve or lock it.");
  }
  private isPreparer(run: Row, principal: Principal): boolean {
    return run["prepared_by"] === principal.userId || run["computed_by"] === principal.userId;
  }

  private async transition(
    tenantId: string,
    principal: Principal,
    runId: string,
    action: string,
    permissions: string[],
    body: (tx: Tx, run: Row) => Promise<void>,
    opts: { from: string[] },
  ): Promise<RunView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, ...permissions);
      if (this.isFrozen(run) && !opts.from.includes(run["status"])) return this.rejectLocked(tenantId, principal, run, action);
      if (!opts.from.includes(run["status"])) throw fail(409, run["status"] === "voided" ? "run_voided" : "invalid_state", `A run that is ${run["status"]} cannot be ${action}.`);
      await body(tx, run);
      return runView(await this.loadRun(tx, runId));
    });
  }

  async review(tenantId: string, principal: Principal, runId: string, input: { comment?: unknown }): Promise<RunView> {
    return this.transition(tenantId, principal, runId, "reviewed", ["payroll.prepare"], async (tx, run) => {
      const comment = typeof input?.comment === "string" ? input.comment.trim() : "";
      if (input?.comment !== undefined && (typeof input.comment !== "string" || comment.length > 500)) throw fail(400, "validation_error", "Invalid request: comment is text of at most 500 characters.");
      if (Number(run["n_flagged"]) > 0 && comment.length === 0) throw fail(400, "review_comment_required", "Some people have flags that need a comment before review (a deferred deduction, for example).");
      await tx.query(`UPDATE payroll_run SET status = 'reviewed', reviewed_by = $2, reviewed_at = $3, review_comment = $4, updated_by = $2 WHERE id = $1`, [run["id"], principal.userId, this.d.clock.now(), comment || null]);
      await recordAudit(tx, { tenantId, action: "payroll_run.review", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, before: { status: "computed" }, after: { status: "reviewed" }, reason: comment || null, occurredAt: this.d.clock.now() });
    }, { from: ["computed"] });
  }

  async approve(tenantId: string, principal: Principal, runId: string): Promise<RunView> {
    return this.transition(tenantId, principal, runId, "approved", ["payroll.approve"], async (tx, run) => {
      if (this.isPreparer(run, principal)) await this.sodDenied(tenantId, principal, run, "approve");
      if (Number(run["n_error"]) > 0) throw fail(409, "unresolved_errors", `${run["n_error"]} employee(s) have an unresolved error. Fix and recompute, or exclude them with a reason.`);
      await tx.query(`UPDATE payroll_run SET status = 'approved', approved_by = $2, approved_at = $3, updated_by = $2 WHERE id = $1`, [run["id"], principal.userId, this.d.clock.now()]);
      await recordAudit(tx, { tenantId, action: "payroll_run.approve", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, before: { status: "reviewed" }, after: { status: "approved" }, occurredAt: this.d.clock.now() });
    }, { from: ["reviewed"] });
  }

  /** Locks the run: from here it never changes. Adjustments and loan installments it used are marked applied, and the attendance days locked. */
  async lock(tenantId: string, principal: Principal, runId: string): Promise<RunView> {
    const locked = await this.lockRun(tenantId, principal, runId);
    if (this.d.afterLock) {
      try {
        await this.d.afterLock(tenantId, principal, runId);
      } catch (err) {
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
        await this.d.db.withTenant(tenantId, (tx) =>
          recordAudit(tx, { tenantId, action: "payroll_run.payslips_failed", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, after: { error: message }, occurredAt: this.d.clock.now() }),
        );
      }
    }
    return locked;
  }

  private async lockRun(tenantId: string, principal: Principal, runId: string): Promise<RunView> {
    return this.transition(tenantId, principal, runId, "locked", ["payroll.approve"], async (tx, run) => {
      if (this.isPreparer(run, principal)) await this.sodDenied(tenantId, principal, run, "lock");
      const now = this.d.clock.now();
      const used = await tx.query(`SELECT employee_id FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed'`, [run["id"]]);
      const adj = await tx.query(`SELECT DISTINCT l.ref_id FROM payroll_line l JOIN payroll_run_employee e ON e.id = l.run_employee_id WHERE l.run_id = $1 AND l.ref_type = 'payroll_adjustment' AND e.status = 'computed'`, [run["id"]]);
      if (adj.length > 0) await tx.query(`UPDATE payroll_adjustment SET status = 'applied', applied_run_id = $2, updated_by = $3 WHERE id = ANY($1::uuid[]) AND status = 'pending'`, [adj.map((a) => a["ref_id"]), run["id"], principal.userId]);
      const inst = await tx.query(`SELECT DISTINCT l.ref_id FROM payroll_line l JOIN payroll_run_employee e ON e.id = l.run_employee_id WHERE l.run_id = $1 AND l.ref_type = 'loan_installment' AND e.status = 'computed'`, [run["id"]]);
      if (inst.length > 0) {
        await tx.query(`UPDATE loan_installment SET status = 'deducted', run_id = $2, deducted_at = $3, updated_by = $4 WHERE id = ANY($1::uuid[]) AND status = 'scheduled'`, [inst.map((a) => a["ref_id"]), run["id"], now, principal.userId]);
        await tx.query(
          `UPDATE loan SET status = 'completed', updated_by = $2 WHERE status = 'active' AND id IN (SELECT loan_id FROM loan_installment WHERE id = ANY($1::uuid[]))
              AND NOT EXISTS (SELECT 1 FROM loan_installment i WHERE i.loan_id = loan.id AND i.status = 'scheduled')`,
          [inst.map((a) => a["ref_id"]), principal.userId],
        );
      }
      // final pay (D336): the converted leave leaves the ledger when the run locks, pointing at the run
      const conv = await tx.query(
        `SELECT l.employee_id, l.ref_id AS leave_type_id, l.quantity,
                to_char(CASE WHEN emp.separated_on IS NOT NULL AND emp.separated_on > r.period_start AND emp.separated_on <= r.period_end + 1 THEN emp.separated_on - 1 ELSE r.period_end END,'YYYY-MM-DD') AS last_day,
                (emp.separated_on IS NOT NULL AND emp.separated_on > r.period_start AND emp.separated_on <= r.period_end + 1) AS final FROM payroll_line l
           JOIN payroll_run_employee e ON e.id = l.run_employee_id JOIN employee emp ON emp.id = l.employee_id JOIN payroll_run r ON r.id = l.run_id
          WHERE l.run_id = $1 AND l.component_code = 'LEAVECONV' AND l.ref_type = 'leave_type' AND e.status = 'computed'`,
        [run["id"]],
      );
      for (const c of conv) {
        await tx.query(
          `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
           VALUES ($1,$2,$3,$4,'conversion',$5,'payroll_run',$6,$7::date,$8,$9) ON CONFLICT DO NOTHING`,
          [newId(), tenantId, c["employee_id"], c["leave_type_id"], new Decimal(c["quantity"]).neg().toFixed(2), run["id"], c["last_day"], c["final"] ? "Converted to cash in final pay" : "Converted to cash at year end", principal.userId],
        );
      }
      const days = await this.d.attendance.lockDays(tx, used.map((u) => u["employee_id"]), run["ps"], run["pe"]);
      await tx.query(`UPDATE payroll_run SET status = 'locked', locked_by = $2, locked_at = $3, updated_by = $2 WHERE id = $1`, [run["id"], principal.userId, now]);
      await recordAudit(tx, {
        tenantId, action: "payroll_run.lock", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, before: { status: "approved" }, after: { status: "locked", employees: used.length, adjustments: adj.length, installments: inst.length, attendanceDays: days, leaveConversions: conv.length },
        occurredAt: now,
      });
    }, { from: ["approved"] });
  }

  async markPaid(tenantId: string, principal: Principal, runId: string, input: { paymentReference?: unknown }): Promise<RunView> {
    const ref = typeof input?.paymentReference === "string" ? input.paymentReference.trim() : "";
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, "payroll.approve");
      if (ref.length === 0 || ref.length > 100) throw fail(400, "validation_error", "Invalid request: a payment reference of at most 100 characters is required.");
      if (run["status"] !== "locked") throw fail(409, "invalid_state", `A run that is ${run["status"]} cannot be marked paid.`);
      await tx.query(`UPDATE payroll_run SET status = 'paid', paid_at = $2, paid_by = $3, payment_reference = $4, updated_by = $3 WHERE id = $1`, [runId, this.d.clock.now(), principal.userId, ref]);
      await recordAudit(tx, { tenantId, action: "payroll_run.paid", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, before: { status: "locked" }, after: { status: "paid", paymentReference: ref }, occurredAt: this.d.clock.now() });
      return runView(await this.loadRun(tx, runId));
    });
  }

  async post(tenantId: string, principal: Principal, runId: string): Promise<RunView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, "payroll.approve");
      if (run["status"] !== "paid") throw fail(409, "invalid_state", `A run that is ${run["status"]} cannot be posted.`);
      await tx.query(`UPDATE payroll_run SET status = 'posted', posted_at = $2, posted_by = $3, updated_by = $3 WHERE id = $1`, [runId, this.d.clock.now(), principal.userId]);
      await recordAudit(tx, { tenantId, action: "payroll_run.post", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, before: { status: "paid" }, after: { status: "posted" }, occurredAt: this.d.clock.now() });
      return runView(await this.loadRun(tx, runId));
    });
  }

  async voidRun(tenantId: string, principal: Principal, runId: string, input: unknown): Promise<RunView> {
    return this.transition(tenantId, principal, runId, "voided", ["payroll.prepare", "payroll.approve"], async (tx, run) => {
      const v = parseWith(reasonInput, input);
      await tx.query(`UPDATE payroll_run SET status = 'voided', voided_by = $2, voided_at = $3, void_reason = $4, updated_by = $2 WHERE id = $1`, [run["id"], principal.userId, this.d.clock.now(), v.reason]);
      await recordAudit(tx, { tenantId, action: "payroll_run.void", entity: "payroll_run", entityId: run["id"], actorUserId: principal.userId, before: { status: run["status"] }, after: { status: "voided" }, reason: v.reason, occurredAt: this.d.clock.now() });
    }, { from: ["draft", "computed", "reviewed", "approved"] });
  }

  async excludeEmployee(tenantId: string, principal: Principal, runId: string, input: unknown): Promise<RunEmployeeView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, "payroll.prepare");
      if (this.isFrozen(run)) return this.rejectLocked(tenantId, principal, run, "exclude");
      const body = parseWith(z.object({ employeeId: z.string(), reason: z.string().trim().min(1).max(500) }).strict(), input);
      if (!["draft", "computed", "reviewed"].includes(run["status"])) throw fail(409, run["status"] === "voided" ? "run_voided" : "invalid_state", `A run that is ${run["status"]} cannot change who is in it.`);
      if (!isUuid(body.employeeId)) throw notFound("Employee in this run");
      const [e] = await tx.query(`SELECT id FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2`, [runId, body.employeeId]);
      if (!e) throw notFound("Employee in this run");
      await tx.query(`DELETE FROM payroll_line WHERE run_employee_id = $1`, [e["id"]]);
      await tx.query(`UPDATE payroll_run_employee SET status = 'excluded', exclusion_reason = $2, gross = 0, total_deductions = 0, net = 0, employer_cost = 0, error = NULL, review_flags = '[]', input_hash = NULL, updated_by = $3 WHERE id = $1`, [e["id"], body.reason, principal.userId]);
      await recordAudit(tx, { tenantId, action: "payroll_run.exclude", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, after: { employeeId: body.employeeId }, reason: body.reason, occurredAt: this.d.clock.now() });
      return runEmployeeView((await tx.query(`SELECT * FROM payroll_run_employee WHERE id = $1`, [e["id"]]))[0]!);
    });
  }

  async includeEmployee(tenantId: string, principal: Principal, runId: string, input: unknown): Promise<RunView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, "payroll.prepare");
      if (this.isFrozen(run)) return this.rejectLocked(tenantId, principal, run, "include");
      const body = parseWith(z.object({ employeeId: z.string() }).strict(), input);
      if (!["draft", "computed", "reviewed"].includes(run["status"])) throw fail(409, run["status"] === "voided" ? "run_voided" : "invalid_state", `A run that is ${run["status"]} cannot change who is in it.`);
      if (!isUuid(body.employeeId)) throw notFound("Employee in this run");
      const [e] = await tx.query(`SELECT id, status FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2`, [runId, body.employeeId]);
      if (!e || e["status"] !== "excluded") throw notFound("Excluded employee in this run");
      await tx.query(`UPDATE payroll_run_employee SET status = 'pending', exclusion_reason = NULL, updated_by = $2 WHERE id = $1`, [e["id"], principal.userId]);
      await tx.query(`UPDATE payroll_run SET status = 'draft', reviewed_by = NULL, reviewed_at = NULL, review_comment = NULL, updated_by = $2 WHERE id = $1`, [runId, principal.userId]);
      await recordAudit(tx, { tenantId, action: "payroll_run.include", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, after: { employeeId: body.employeeId }, occurredAt: this.d.clock.now() });
      return runView(await this.loadRun(tx, runId));
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Computing
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Works out every person's pay for the run. People are done in batches, each its own transaction, and a person whose inputs are
   * unchanged since they were last worked out is skipped: so a crash resumes where it stopped and a repeat does nothing. The run
   * becomes `computed` only when everyone has been done.
   */
  async compute(tenantId: string, principal: Principal, runId: string, o: { batchSize?: number }): Promise<RunResult> {
    const batchSize = o?.batchSize ?? DEFAULT_BATCH;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw fail(400, "validation_error", "batchSize must be between 1 and 500.");

    // setup: who is in the run, and which rule versions it uses
    const setup = await this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      this.need(principal, tenantId, "payroll.prepare");
      if (this.isFrozen(run)) return this.rejectLocked(tenantId, principal, run, "compute");
      if (!["draft", "computed", "reviewed"].includes(run["status"])) throw fail(409, run["status"] === "voided" ? "run_voided" : "invalid_state", `A run that is ${run["status"]} cannot be computed.`);
      const rules = await this.preflight(tenantId, tx, run["pe"]);
      const snapshot: Record<string, unknown> = {};
      for (const r of rules) snapshot[r.code] = { ruleKey: r.ruleKey, ruleVersionId: r.versionId, version: r.version, packVersion: r.packVersion, formulaRef: `${r.ruleKey}@v${r.version}` };
      const packs = [...new Set(rules.map((r) => r.packVersion).filter((x): x is string => x !== null))].sort();
      const members = await tx.query(
        `SELECT DISTINCT m.employee_id FROM pay_group_member m JOIN employee e ON e.id = m.employee_id AND e.tenant_id = m.tenant_id
          WHERE m.pay_group_id = $1 AND m.deleted_at IS NULL AND e.deleted_at IS NULL AND e.status <> 'pre_hire'
            AND daterange(m.effective_from, m.effective_to, '[]') && daterange($2::date, $3::date, '[]')
            AND e.date_hired <= $3::date AND (e.separated_on IS NULL OR e.separated_on > $2::date)`,
        [run["pay_group_id"], run["ps"], run["pe"]],
      );
      for (const m of members) {
        await tx.query(`INSERT INTO payroll_run_employee (id, tenant_id, run_id, employee_id, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, run_id, employee_id) DO NOTHING`, [newId(), tenantId, runId, m["employee_id"], principal.userId]);
      }
      // D339: what the group's pay calendar says about this period, kept on the run so a later change to the group cannot change how it is checked
      const cal = await this.calendarOf(tx, await this.groupRow(tx, run["pay_group_id"]), run["ps"], run["pe"]);
      await tx.query(
        `UPDATE payroll_run SET rule_snapshot = $2, country_pack_version = $3, computed_by = $4, updated_by = $4, period_month = $5, month_last = $6, month_start = $7::date,
                deduction_timing = (SELECT deduction_timing FROM pay_group WHERE id = payroll_run.pay_group_id),
                conv_taxable = (SELECT COALESCE(jsonb_object_agg(id::text, false), '{}'::jsonb) FROM leave_type WHERE NOT convert_taxable AND deleted_at IS NULL) WHERE id = $1`,
        [runId, JSON.stringify(snapshot), packs.length > 0 ? packs.join(",") : null, principal.userId, cal.periodMonth, cal.monthLast, cal.monthStart],
      );
      const allowanceComps = (await tx.query(`SELECT code, name, taxable, sort_order, employment_types FROM pay_component WHERE active AND source = 'allowance' AND deleted_at IS NULL ORDER BY sort_order, code`)).map(
        (a): AllowanceComp => ({ code: a["code"], name: a["name"], taxable: a["taxable"], sortOrder: a["sort_order"], employmentTypes: a["employment_types"] ?? null }),
      );
      return { run, rules, snapshot, allowanceComps };
    });

    const todo = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT employee_id FROM payroll_run_employee WHERE run_id = $1 AND status <> 'excluded' ORDER BY employee_id`, [runId]));
    const result: RunResult = { computed: 0, skipped: 0, errors: 0 };
    for (let i = 0; i < todo.length; i += batchSize) {
      const batch = todo.slice(i, i + batchSize).map((r) => r["employee_id"] as string);
      await this.d.db.withTenant(tenantId, async (tx) => {
        const run = await this.loadRun(tx, runId, true);
        if (this.isFrozen(run) || !["draft", "computed", "reviewed"].includes(run["status"])) throw fail(409, "run_locked", "The run changed while it was being computed.");
        const group = await this.groupRow(tx, run["pay_group_id"]);
        for (const employeeId of batch) {
          const r = await this.computeEmployee(tx, tenantId, principal, run, group, setup.rules, setup.allowanceComps, employeeId);
          result[r]++;
          this.d.hooks?.afterEmployee?.(employeeId);
        }
      });
    }

    await this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId, true);
      if (this.isFrozen(run) || !["draft", "computed", "reviewed"].includes(run["status"])) throw fail(409, "run_locked", "The run changed while it was being computed.");
      const rows = await tx.query(`SELECT status, input_hash FROM payroll_run_employee WHERE run_id = $1 ORDER BY employee_id`, [runId]);
      const pending = rows.filter((r) => r["status"] === "pending").length;
      if (pending === 0) {
        const hash = sha(JSON.stringify({ ps: run["ps"], pe: run["pe"], people: rows.map((r) => [r["status"], r["input_hash"]]), rules: setup.snapshot }));
        await tx.query(
          `UPDATE payroll_run SET status = 'computed', computed_at = $2, input_hash = $3, reviewed_by = NULL, reviewed_at = NULL, review_comment = NULL, updated_by = $4 WHERE id = $1`,
          [runId, this.d.clock.now(), hash, principal.userId],
        );
      }
      await recordAudit(tx, { tenantId, action: "payroll_run.compute", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, after: { ...result, pending }, occurredAt: this.d.clock.now() });
    });
    return result;
  }

  /** One person's pay. Returns what happened; a problem with this person is recorded on them and does not stop anyone else. */
  /**
   * Works a locked run out again from the data it used and compares every line and total with what was stored (BRS AC-32's "recompute
   * check"). It writes nothing. Rules come from the run's own snapshot (the versions it used), adjustments and loan installments from
   * what it applied, attendance from the days it locked. Use it after a restore, or whenever the stored result is in doubt. A person's
   * salary is read through the sensitive reader, so it needs the salary field right and is logged.
   */
  async verifyLocked(tenantId: string, principal: Principal, runId: string): Promise<{ runId: string; status: string; employees: number; matched: number; mismatches: Array<{ employeeId: string; field: string; stored: string; recomputed: string }> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.loadRun(tx, runId);
      this.need(principal, tenantId, "payroll.read");
      if (!this.isFrozen(run)) throw fail(409, "run_not_locked", `Only a locked run can be verified; this one is ${run["status"]}.`);
      const group = await this.groupRow(tx, run["pay_group_id"]);

      const snap = (run["rule_snapshot"] ?? {}) as Record<string, { ruleVersionId: string; version: number; packVersion: string | null; ruleKey: string }>;
      const rules: ComponentRule[] = [];
      for (const [code, s] of Object.entries(snap)) {
        const [c] = await tx.query(`SELECT * FROM pay_component WHERE code = $1 AND deleted_at IS NULL`, [code]);
        const [v] = await tx.query(`SELECT body FROM rule_version WHERE id = $1`, [s.ruleVersionId]);
        if (!c || !v) throw fail(409, "snapshot_unreadable", `The rule or component for ${code} is no longer there, so the run cannot be checked.`);
        rules.push({ code, name: c["name"], kind: c["kind"], ruleKey: s.ruleKey, versionId: s.ruleVersionId, version: s.version, packVersion: s.packVersion, body: v["body"] as RuleBody, taxable: c["taxable"], preTax: c["pre_tax"], sortOrder: c["sort_order"], applyWhen: c["apply_when"], monthlyBasis: c["monthly_basis"], special: c["special"] ?? null, employmentTypes: c["employment_types"] ?? null });
      }
      rules.sort((a, b) => a.sortOrder - b.sortOrder || (a.code < b.code ? -1 : 1));
      const allowanceComps = (await tx.query(`SELECT code, name, taxable, sort_order, employment_types FROM pay_component WHERE source = 'allowance' AND deleted_at IS NULL AND created_at <= $1 ORDER BY sort_order, code`, [run["computed_at"] ?? this.d.clock.now()])).map(
        (a): AllowanceComp => ({ code: a["code"], name: a["name"], taxable: a["taxable"], sortOrder: a["sort_order"], employmentTypes: a["employment_types"] ?? null }),
      );

      const people = await tx.query(`SELECT * FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed' ORDER BY employee_id`, [runId]);
      const out = { runId, status: run["status"] as string, employees: people.length, matched: 0, mismatches: [] as Array<{ employeeId: string; field: string; stored: string; recomputed: string }> };
      const diff = (employeeId: string, field: string, stored: unknown, recomputed: unknown) => out.mismatches.push({ employeeId, field, stored: String(stored), recomputed: String(recomputed) });

      for (const re of people) {
        const employeeId: string = re["employee_id"];
        const before = out.mismatches.length;
        const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [employeeId]);
        if (!emp) {
          diff(employeeId, "employee", "present", "missing");
          continue;
        }
        const from: string = emp["hired_s"] > run["ps"] ? emp["hired_s"] : run["ps"];
        const lastEmployed: string = emp["sep_s"] ? addDays(emp["sep_s"], -1) : run["pe"];
        const to: string = lastEmployed < run["pe"] ? lastEmployed : run["pe"];
        const days = await this.d.attendance.daysInPeriod(tx, employeeId, from, to);
        const comps = await tx.query(
          `SELECT * FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]') ORDER BY effective_from`,
          [employeeId, run["ps"], run["pe"]],
        );
        if (comps.length !== 1) {
          diff(employeeId, "compensation", "one record covers the period", `${comps.length} records`);
          continue;
        }
        const comp = comps[0]!;
        const adjustments = await tx.query(
          `SELECT a.*, to_char(a.effective_date,'YYYY-MM-DD') AS eff_s, c.code AS component_code, c.pre_tax AS component_pre_tax
             FROM payroll_adjustment a LEFT JOIN pay_component c ON c.id = a.component_id WHERE a.employee_id = $1 AND a.applied_run_id = $2 ORDER BY a.effective_date, a.created_at, a.id`,
          [employeeId, runId],
        );
        const payItems = await this.payItemsFor(tx, employeeId, run["ps"], run["pe"], re["computed_at"] as Date);
        const installments = await tx.query(
          `SELECT i.*, l.description AS loan_description, l.priority, l.installments AS n_total, to_char(i.due_date,'YYYY-MM-DD') AS due_s FROM loan_installment i JOIN loan l ON l.id = i.loan_id WHERE l.employee_id = $1 AND i.run_id = $2 ORDER BY i.due_date, i.seq`,
          [employeeId, runId],
        );
        let ytd: YearToDate;
        const conversions = await this.allConversions(tx, tenantId, run, emp, employeeId, to, runId);
        emp["__employment_type"] = await this.employmentTypeOn(tx, employeeId, to);
        try {
          ytd = await this.yearToDate(tx, employeeId, run["ps"], runId);
        } catch (e) {
          if (!(e instanceof EmployeeProblem)) throw e;
          diff(employeeId, "recompute", "computed", e.message);
          continue;
        }
        const secret = await this.d.sensitive.read(tx, { principal, reason: `verify payroll run ${runId}` }, { entity: "employee", entityId: employeeId }, [
          { key: "salary", blob: comp["basic_rate_enc"], aad: `employee_compensation.basic_rate_enc.${comp["id"]}` },
        ]);
        let r2;
        try {
          const ded = await this.deductionBasis(tx, tenantId, employeeId, emp, run, to, days);
          r2 = this.work(run, group, rules, allowanceComps, emp, comp, days, adjustments, installments, payItems, secret["salary"]!, ytd, conversions, ded);
        } catch (e) {
          if (!(e instanceof EmployeeProblem)) throw e;
          diff(employeeId, "recompute", "computed", e.message);
          continue;
        }
        const stored = await tx.query(`SELECT component_code, kind, amount FROM payroll_line WHERE run_employee_id = $1 ORDER BY seq`, [re["id"]]);
        if (stored.length !== r2.lines.length) diff(employeeId, "line_count", stored.length, r2.lines.length);
        for (let i = 0; i < Math.min(stored.length, r2.lines.length); i++) {
          const s = stored[i]!;
          const l = r2.lines[i]!;
          if (s["component_code"] !== l.code || s["kind"] !== l.kind || !new Decimal(s["amount"]).eq(l.amount)) diff(employeeId, `line ${i + 1} ${s["component_code"]}`, `${s["kind"]} ${new Decimal(s["amount"]).toFixed(2)}`, `${l.kind} ${l.amount.toFixed(2)}`);
        }
        for (const [field, a, b] of [["gross", re["gross"], r2.gross], ["total_deductions", re["total_deductions"], r2.deductions], ["net", re["net"], r2.net], ["employer_cost", re["employer_cost"], r2.employer]] as const) {
          if (!new Decimal(a).eq(b)) diff(employeeId, field, new Decimal(a).toFixed(2), new Decimal(b).toFixed(2));
        }
        if (out.mismatches.length === before) out.matched++;
      }
      await recordAudit(tx, { tenantId, action: "payroll_run.verify", entity: "payroll_run", entityId: runId, actorUserId: principal.userId, after: { employees: out.employees, matched: out.matched, mismatches: out.mismatches.length }, occurredAt: this.d.clock.now() });
      return out;
    });
  }

  private async computeEmployee(tx: Tx, tenantId: string, principal: Principal, run: Row, group: Row, rules: ComponentRule[], allowanceComps: AllowanceComp[], employeeId: string): Promise<"computed" | "skipped" | "errors"> {
    const [rowRes] = await tx.query(`SELECT * FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2 FOR UPDATE`, [run["id"], employeeId]);
    if (!rowRes || rowRes["status"] === "excluded") return "skipped";
    const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [employeeId]);
    if (!emp) return "skipped";

    const from: string = emp["hired_s"] > run["ps"] ? emp["hired_s"] : run["ps"];
    const lastEmployed: string = emp["sep_s"] ? addDays(emp["sep_s"], -1) : run["pe"];
    const to: string = lastEmployed < run["pe"] ? lastEmployed : run["pe"];

    try {
      if (to < from) throw new EmployeeProblem("Not employed during this period.");
      await this.d.attendance.ensureDays(tx, tenantId, employeeId, from, to);
      const days = await this.d.attendance.daysInPeriod(tx, employeeId, from, to);
      const incomplete = days.filter((x) => x["status"] === "incomplete").map((x) => x["workDate"]);
      if (incomplete.length > 0) throw new EmployeeProblem(`Attendance is incomplete on ${incomplete.join(", ")}: a punch is missing. Correct it, then recompute.`);

      const comps = await tx.query(
        `SELECT * FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]') ORDER BY effective_from`,
        [employeeId, run["ps"], run["pe"]],
      );
      if (comps.length === 0) throw new EmployeeProblem("No compensation record covers this period.");
      if (comps.length > 1) throw new EmployeeProblem("Compensation changes within the period, which is not supported yet: apply the difference as an adjustment.");
      const comp = comps[0]!;

      const adjustments = await tx.query(
        `SELECT a.*, to_char(a.effective_date,'YYYY-MM-DD') AS eff_s, c.code AS component_code, c.pre_tax AS component_pre_tax
           FROM payroll_adjustment a LEFT JOIN pay_component c ON c.id = a.component_id
          WHERE a.employee_id = $1 AND a.status = 'pending' AND a.deleted_at IS NULL AND a.effective_date <= $2::date ORDER BY a.effective_date, a.created_at, a.id`,
        [employeeId, run["pe"]],
      );
      const payItems = await this.payItemsFor(tx, employeeId, run["ps"], run["pe"], null);
      // final pay (D336): a person whose last day employed falls in this period has every remaining installment of an active loan deducted now
      const final = separatesIn(emp, run["ps"], run["pe"]);
      const installments = await tx.query(
        `SELECT i.*, l.description AS loan_description, l.priority, l.installments AS n_total, to_char(i.due_date,'YYYY-MM-DD') AS due_s FROM loan_installment i JOIN loan l ON l.id = i.loan_id
          WHERE l.employee_id = $1 AND l.status = 'active' AND i.status = 'scheduled' AND (i.due_date <= $2::date OR $3::boolean) ORDER BY i.due_date, i.seq`,
        [employeeId, run["pe"], final],
      );

      // this person's year to date: opening figures from the previous payroll (if loaded) plus locked, paid or posted runs earlier in the same calendar year (D92, D119, D336)
      const ytd = await this.yearToDate(tx, employeeId, run["ps"], null);
      const conversions = await this.allConversions(tx, tenantId, run, emp, employeeId, to, run["id"]);
      const ded = await this.deductionBasis(tx, tenantId, employeeId, emp, run, to, days);
      emp["__employment_type"] = await this.employmentTypeOn(tx, employeeId, to);

      const hash = sha(JSON.stringify({
        ytd,
        ps: run["ps"], pe: run["pe"], pd: run["pd"], hpd: String(group["hours_per_day"]), freq: group["frequency"], hired: emp["hired_s"], sep: emp["sep_s"],
        comp: [comp["id"], comp["version"], comp["pay_basis"], comp["daily_rate_factor"], comp["is_minimum_wage_earner"], comp["allowances"]],
        days: days.map((x) => [x["workDate"], x["status"], x["dayType"], x["scheduledMinutes"], x["workedMinutes"], x["lateMinutes"], x["undertimeMinutes"], x["otMinutesApproved"], x["ndMinutes"], ...(x["leaveMinutes"] ? [x["leaveMinutes"]] : [])]),
        adj: adjustments.map((a) => [a["id"], String(a["amount"]), a["taxable"], a["component_code"] ?? null, a["component_pre_tax"] ?? null]), loans: installments.map((i) => [i["id"], String(i["amount"])]),
        rules: rules.map((r) => [r.code, r.versionId]), allowances: allowanceComps.map((a) => [a.code, a.taxable, a.sortOrder]),
        items: payItems.map((i) => [i["id"], String(i["amount"]), i["code"], i["kind"], i["taxable"], i["pre_tax"], i["sort_order"]]),
        special: rules.filter((r) => r.special).map((r) => [r.code, r.special]), conv: conversions.map((c) => [c.leaveTypeId, c.unit, c.balance]),
        ded: ded ? [ded.apply, ded.days.length, ded.days.reduce((n, x) => n + x["lateMinutes"] + x["undertimeMinutes"] + (x["status"] === "absent" ? 100000 : 0), 0)] : null,
        etype: emp["__employment_type"], etypes: [...rules.map((r) => r.employmentTypes), ...allowanceComps.map((a) => a.employmentTypes ?? null)],
      }));
      if (rowRes["status"] === "computed" && rowRes["input_hash"] === hash) return "skipped";

      // the one place salary is decrypted: through the sensitive reader, so the read is checked against field rules and logged
      const secret = await this.d.sensitive.read(tx, { principal, reason: `payroll run ${run["id"]}` }, { entity: "employee", entityId: employeeId }, [
        { key: "salary", blob: comp["basic_rate_enc"], aad: `employee_compensation.basic_rate_enc.${comp["id"]}` },
      ]);

      const out = this.work(run, group, rules, allowanceComps, emp, comp, days, adjustments, installments, payItems, secret["salary"]!, ytd, conversions, ded);
      await tx.query(`DELETE FROM payroll_line WHERE run_employee_id = $1`, [rowRes["id"]]);
      let seq = 0;
      for (const l of out.lines) {
        await tx.query(
          `INSERT INTO payroll_line (id, tenant_id, run_id, run_employee_id, employee_id, seq, component_code, description, kind, amount, quantity, rate, taxable, pre_tax, formula_ref, rule_version_id, ref_type, ref_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [newId(), tenantId, run["id"], rowRes["id"], employeeId, ++seq, l.code, l.description, l.kind, l.amount.toFixed(4), l.quantity?.toFixed(4) ?? null, l.rate?.toFixed(4) ?? null, l.taxable, l.preTax,
           l.formulaRef ?? null, l.ruleVersionId ?? null, l.refType ?? null, l.refId ?? null],
        );
      }
      await tx.query(
        `UPDATE payroll_run_employee SET status = 'computed', gross = $2, total_deductions = $3, net = $4, employer_cost = $5, error = NULL, review_flags = $6, input_hash = $7, computed_at = $8, updated_by = $9 WHERE id = $1`,
        [rowRes["id"], out.gross.toFixed(4), out.deductions.toFixed(4), out.net.toFixed(4), out.employer.toFixed(4), JSON.stringify(out.flags), hash, this.d.clock.now(), principal.userId],
      );
      return "computed";
    } catch (e) {
      if (!(e instanceof EmployeeProblem)) throw e;
      await tx.query(`DELETE FROM payroll_line WHERE run_employee_id = $1`, [rowRes["id"]]);
      await tx.query(
        `UPDATE payroll_run_employee SET status = 'error', error = $2, gross = 0, total_deductions = 0, net = 0, employer_cost = 0, review_flags = '[]', input_hash = NULL, computed_at = $3, updated_by = $4 WHERE id = $1`,
        [rowRes["id"], e.message, this.d.clock.now(), principal.userId],
      );
      return "errors";
    }
  }

  /**
   * D339: which days late, undertime and absence are taken from. Undefined: this period's own days (the group deducts every period).
   * "Last payroll of the month": nothing in the month's earlier periods; in its last period, every day of the month so far (from where
   * the month's first period starts, or the hire date). A person who leaves is settled in the period they leave, whichever it is.
   */
  private async deductionBasis(tx: Tx, tenantId: string, employeeId: string, emp: Row, run: Row, to: string, periodDays: Array<Record<string, any>>): Promise<DeductionBasis | undefined> {
    if (run["deduction_timing"] !== "last_period_of_month") return undefined;
    const closes = run["month_last"] === true || separatesIn(emp, run["ps"], run["pe"]);
    if (!closes) return { apply: false, days: [] };
    const monthStart: string = run["ms"] ?? run["ps"];
    const from = emp["hired_s"] > monthStart ? emp["hired_s"] : monthStart;
    if (from >= run["ps"] || to < from) return { apply: true, days: periodDays };
    await this.d.attendance.ensureDays(tx, tenantId, employeeId, from, to);
    const all = await this.d.attendance.daysInPeriod(tx, employeeId, from, to);
    const incomplete = all.filter((x) => x["status"] === "incomplete").map((x) => x["workDate"]);
    if (incomplete.length > 0) throw new EmployeeProblem(`Attendance is incomplete on ${incomplete.join(", ")}: a punch is missing. Correct it, then recompute.`);
    return { apply: true, days: all };
  }

  /** The pipeline for one person, in memory: attendance, basic pay, earnings, gross, contributions, tax, other deductions, net. */
  private work(run: Row, group: Row, allRules: ComponentRule[], allowanceComps: AllowanceComp[], emp: Row, comp: Row, days: Array<Record<string, any>>, adjustments: Row[], installments: Row[], payItems: Row[], salary: string, ytd: YearToDate, conversions: LeaveConversion[] = [], ded?: DeductionBasis) {
    type Line = {
      code: string; description: string; kind: string; amount: Decimal; quantity?: Decimal | undefined; rate?: Decimal | undefined; taxable: boolean; preTax: boolean;
      formulaRef?: string | undefined; ruleVersionId?: string | undefined; refType?: string | undefined; refId?: string | undefined;
    };
    const periodStart: string = run["ps"];
    const periodEnd: string = run["pe"];
    const present = days.filter((x) => x["status"] === "present" && x["scheduledMinutes"] > 0);
    const sum = (rows: Array<Record<string, any>>, f: (x: Record<string, any>) => number): number => rows.reduce((n, x) => n + f(x), 0);
    // D339: late, undertime and absence come from the period's own days, or, when the group takes them in the last payroll of the month, from the whole month so far
    const dedDays = ded ? ded.days : days;
    const lateMin = ded && !ded.apply ? 0 : sum(dedDays, (x) => x["lateMinutes"]);
    const utMin = ded && !ded.apply ? 0 : sum(dedDays, (x) => x["undertimeMinutes"]);
    const ot = (types: string[]) => sum(days.filter((x) => types.includes(x["dayType"])), (x) => x["otMinutesApproved"]);
    const worked = (type: string) => sum(days.filter((x) => x["dayType"] === type), (x) => x["workedMinutes"]);
    const daysPresent = present.length;
    const daysAbsent = days.filter((x) => x["status"] === "absent").length;
    const daysAbsentDeducted = ded && !ded.apply ? 0 : dedDays.filter((x) => x["status"] === "absent").length;
    const daysLeave = days.filter((x) => x["status"] === "leave").length;
    // part-day leave (a half day or hours, D270) is paid by the minute on an hourly basis, not as a whole day
    const partLeaveMinutes = sum(days, (x) => x["leaveMinutes"] ?? 0);
    const wholeLeaveDays = days.filter((x) => x["status"] === "leave" && !x["leaveMinutes"]).length;
    const regularMinutes = sum(present, (x) => Math.min(x["workedMinutes"], x["scheduledMinutes"]));
    const fraction = employedFraction(periodStart, periodEnd, emp["hired_s"], emp["sep_s"]);
    const payBasis = comp["pay_basis"] as "monthly" | "daily" | "hourly";
    const wp = workPay({
      payBasis, rate: salary, factor: comp["daily_rate_factor"], hoursPerDay: group["hours_per_day"], periodsPerMonth: periodsPerMonth(group["frequency"]), fraction, daysPresent, daysLeave, regularMinutes,
      ...(partLeaveMinutes > 0 ? { wholeLeaveDays, partLeaveMinutes } : {}),
    });

    const ppm = periodsPerMonth(group["frequency"]);
    const monthlyPay = payBasis === "monthly" ? new Decimal(salary) : payBasis === "daily" ? wp.dailyRate.times(comp["daily_rate_factor"]).div(12) : wp.hourlyRate.times(group["hours_per_day"]).times(comp["daily_rate_factor"]).div(12);
    // the last period of a month ends on its last day; the year ends on 31 December; a separation inside the period also closes the year for this person
    // D339: from the pay calendar when the run has been computed with it, else judged by the dates alone as before
    const lastDayOfMonth: boolean = run["month_last"] ?? addDays(addMonths(periodEnd.slice(0, 7) + "-01", 1), -1) === periodEnd;
    // (D336) "separates here" means the last day employed is in this period: separated_on is the first day no longer employed
    const separates = separatesIn(emp, periodStart, periodEnd);
    const yearEnd = (run["month_last"] !== null && run["month_last"] !== undefined && run["period_month"] ? lastDayOfMonth && String(run["period_month"]).slice(5) === "12" : periodEnd.slice(5) === "12-31") || separates;
    // 13th month components are timed and split by the engine below, not by applyWhen
    // D338: a component limited to some employment types applies only to people of those types on their last day in the period
    const etype: string | null = emp["__employment_type"] ?? null;
    const forMe = (types: string[] | null | undefined) => !types || (etype !== null && types.includes(etype));
    const mineRules = allRules.filter((r) => forMe(r.employmentTypes));
    allowanceComps = allowanceComps.filter((a) => forMe(a.employmentTypes));
    const rules = mineRules.filter((r) => !r.special && (r.applyWhen === "always" || (r.applyWhen === "year_end") === yearEnd));
    const thirteenth = mineRules.find((r) => r.special === "thirteenth_month");
    const thirteenthTaxable = mineRules.find((r) => r.special === "thirteenth_month_taxable");
    // paid in a run whose pay date is in December on or before the 24th (PD 851), in the run that closes the year, and at separation
    const payDate: string = run["pd"];
    const thirteenthDue = yearEnd || (payDate.slice(5, 7) === "12" && payDate.slice(8) <= "24");

    const vars: Record<string, string | boolean> = {
      monthly_compensation: monthlyPay.toFixed(4), monthly_basic_salary: monthlyPay.toFixed(4), periods_per_month: String(ppm), ytd_taxable_income: ytd.taxable, tax_withheld_ytd: ytd.tax, annual_taxable_income: "0",
      basic_period: wp.basic.toFixed(4), daily_rate: wp.dailyRate.toFixed(4), hourly_rate: wp.hourlyRate.toFixed(4), minute_rate: wp.minuteRate.toFixed(4), hours_per_day: String(group["hours_per_day"]),
      period_days: String(periodDays(periodStart, periodEnd)), days_present: String(daysPresent), days_absent: String(daysAbsent), days_leave: String(daysLeave),
      unworked_regular_holidays: String(days.filter((x) => x["status"] === "holiday" && x["dayType"] === "regular_holiday").length),
      unworked_special_nonworking_days: String(days.filter((x) => x["status"] === "holiday" && x["dayType"] === "special_nonworking").length),
      late_minutes: String(lateMin), undertime_minutes: String(utMin), worked_minutes: String(sum(days, (x) => x["workedMinutes"])), regular_minutes: String(regularMinutes), nd_minutes: String(sum(days, (x) => x["ndMinutes"])),
      ot_minutes_ordinary: String(ot(["ordinary", "special_working"])), ot_minutes_rest_day: String(ot(["rest_day"])), ot_minutes_regular_holiday: String(ot(["regular_holiday"])),
      ot_minutes_special_nonworking: String(ot(["special_nonworking"])), worked_minutes_rest_day: String(worked("rest_day")), worked_minutes_regular_holiday: String(worked("regular_holiday")),
      worked_minutes_special_nonworking: String(worked("special_nonworking")), gross: "0", taxable_income: "0", pre_tax_deductions: "0", is_minimum_wage_earner: Boolean(comp["is_minimum_wage_earner"]),
      basic_salary_earned_in_year: "0", benefits_total: "0",
    };

    const lines: Line[] = [];
    const earn = (l: Line) => void lines.push(l);

    // 1. basic pay and what attendance takes from it (not for hourly pay, which is already for the hours worked)
    earn({
      code: "BASIC", description: "Basic pay", kind: "earning", amount: round2(wp.basic), taxable: true, preTax: false,
      quantity: payBasis === "monthly" ? undefined : payBasis === "daily" ? new Decimal(daysPresent + daysLeave) : new Decimal(regularMinutes).div(60),
      rate: payBasis === "monthly" ? undefined : payBasis === "daily" ? wp.dailyRate : wp.hourlyRate,
    });
    if (payBasis === "monthly" && daysAbsentDeducted > 0) earn({ code: "ABSENCE", description: "Absences", kind: "earning", amount: round2(wp.dailyRate.times(daysAbsentDeducted)).neg(), quantity: new Decimal(daysAbsentDeducted), rate: wp.dailyRate, taxable: true, preTax: false });
    if (payBasis !== "hourly" && lateMin > 0) earn({ code: "LATE", description: "Late", kind: "earning", amount: round2(wp.minuteRate.times(lateMin)).neg(), quantity: new Decimal(lateMin), rate: wp.minuteRate, taxable: true, preTax: false });
    if (payBasis !== "hourly" && utMin > 0) earn({ code: "UNDERTIME", description: "Undertime", kind: "earning", amount: round2(wp.minuteRate.times(utMin)).neg(), quantity: new Decimal(utMin), rate: wp.minuteRate, taxable: true, preTax: false });

    // evaluating a rule component: the rule's own declared variables are taken from the catalogue
    const evalRule = (r: ComponentRule): Decimal => {
      const inputs: Record<string, string | boolean> = {};
      for (const v of r.body.variables) inputs[v.name] = vars[v.name]!;
      try {
        const res = runRule(r.body, inputs);
        if (typeof res.value !== "string" || !/^-?\d+(\.\d+)?$/.test(res.value)) throw new EmployeeProblem(`Rule "${r.ruleKey}" did not give a number.`);
        const value = new Decimal(res.value);
        if (r.monthlyBasis === "split") return round2(value.div(ppm));
        if (r.monthlyBasis === "last_period") return lastDayOfMonth ? value : new Decimal(0);
        return value;
      } catch (e) {
        if (e instanceof EmployeeProblem) throw e;
        if (e instanceof ExpressionError || e instanceof DomainError) throw new EmployeeProblem(`Rule "${r.ruleKey}" could not be worked out: ${e.message}`);
        throw e;
      }
    };
    const ruleLine = (r: ComponentRule, description: string, amount: Decimal): Line => ({
      code: r.code, description, kind: r.kind, amount: round2(amount), taxable: r.kind === "earning" ? r.taxable : false, preTax: r.preTax, formulaRef: `${r.ruleKey}@v${r.version}`, ruleVersionId: r.versionId,
    });
    // 2. earnings: allowances from the compensation record, rule components, then positive adjustments
    const items: Array<{ sort: number; code: string; make: () => Line | null }> = [];
    for (const r of rules.filter((x) => x.kind === "earning")) {
      items.push({
        sort: r.sortOrder, code: r.code,
        make: () => {
          const v = evalRule(r);
          if (v.isNegative()) throw new EmployeeProblem(`Rule "${r.ruleKey}" gave a negative amount for an earning.`);
          return v.isZero() ? null : ruleLine(r, r.name, v);
        },
      });
    }
    const given = (comp["allowances"] as Array<{ component: string; amount: string }> | null) ?? [];
    for (const a of allowanceComps) {
      const entry = given.find((x) => x.component === a.code);
      if (!entry) continue;
      items.push({
        sort: a.sortOrder, code: a.code,
        make: () => {
          const amount = round2(new Decimal(entry.amount).div(periodsPerMonth(group["frequency"])).times(fraction));
          return amount.isZero() ? null : { code: a.code, description: a.name, kind: "earning", amount, taxable: a.taxable, preTax: false };
        },
      });
    }
    // recurring pay items the company defined (D181): an amount every pay, as entered (not pro-rated), in the same order as the components
    const itemLine = (i: Row): Line => ({
      code: i["code"], description: i["note"] ? `${i["name"]} (${i["note"]})` : i["name"], kind: i["kind"], amount: round2(i["amount"]),
      taxable: i["kind"] === "earning" && Boolean(i["taxable"]), preTax: i["kind"] === "deduction" && Boolean(i["pre_tax"]), refType: "employee_pay_item", refId: i["id"],
    });
    for (const i of payItems.filter((x) => x["kind"] === "earning")) items.push({ sort: i["sort_order"], code: i["code"], make: () => itemLine(i) });
    items.sort((x, y) => x.sort - y.sort || (x.code < y.code ? -1 : 1));
    for (const it of items) {
      const l = it.make();
      if (l) earn(l);
    }

    // 13th month pay (D336): cumulative, so an early December payment and the top-up in the run that closes the year never pay twice.
    // Due now = the rule's amount on the basic salary earned in the year so far (this period included) less what the year already paid.
    // The part of the year's 13th month over the exemption ceiling (the second rule) is moved to a taxable line; the money is the same.
    const flags: Array<Record<string, unknown>> = [];
    if (thirteenth && thirteenthDue) {
      const periodBasic = lines.filter((l) => BASIC_CODES.includes(l.code)).reduce((n, l) => n.plus(l.amount), new Decimal(0));
      vars["basic_salary_earned_in_year"] = Decimal.max(new Decimal(ytd.basic).plus(periodBasic), 0).toFixed(4);
      const due = round2(Decimal.max(evalRule(thirteenth).minus(ytd.thirteenth), 0));
      if (due.gt(0)) {
        let taxablePart = new Decimal(0);
        if (thirteenthTaxable) {
          vars["benefits_total"] = new Decimal(ytd.thirteenth).plus(due).toFixed(4);
          taxablePart = Decimal.min(Decimal.max(evalRule(thirteenthTaxable).minus(ytd.thirteenthTaxed), 0), due);
        } else {
          flags.push({ type: "thirteenth_month_ceiling_not_set", message: "No 13th month taxable-part component is active, so all 13th month pay was treated as exempt." });
        }
        const exempt = due.minus(taxablePart);
        if (exempt.gt(0)) earn({ ...ruleLine(thirteenth, thirteenth.name, exempt), taxable: false });
        if (taxablePart.gt(0)) earn({ ...ruleLine(thirteenthTaxable!, thirteenthTaxable!.name, taxablePart), taxable: true });
      }
    }

    // final pay (D336) and year-end conversion (D340): unused leave paid in cash, at the daily rate (or the hourly rate for leave counted in hours)
    {
      for (const c of conversions) {
        const qty = new Decimal(c.balance);
        if (qty.lte(0)) continue;
        const rate = c.unit === "hours" ? wp.hourlyRate : wp.dailyRate;
        earn({
          code: "LEAVECONV", description: `Unused ${c.name} converted to cash (${qty.toFixed(2)} ${c.unit})`, kind: "earning", amount: round2(rate.times(qty)), quantity: qty, rate,
          taxable: c.taxable, preTax: false, refType: "leave_type", refId: c.leaveTypeId,
        });
      }
      if (separates) flags.push({ type: "final_pay", separatedOn: emp["sep_s"], message: "Final pay: every remaining loan installment, the 13th month balance, convertible leave and the year-end tax adjustment are in this run. Check before approving." });
    }
    // a one-off: free text (code ADJ) or a named pay item (its code); a named pre-tax deduction reduces taxable income like a recurring one
    const adjustmentLine = (a: Row): Line => ({
      code: a["component_code"] ?? "ADJ", description: a["description"], kind: "adjustment", amount: round2(a["amount"]), taxable: new Decimal(a["amount"]).gt(0) && a["taxable"],
      preTax: new Decimal(a["amount"]).lt(0) && Boolean(a["component_pre_tax"]), refType: "payroll_adjustment", refId: a["id"],
    });
    const preTaxAdjustment = (a: Row) => new Decimal(a["amount"]).lt(0) && Boolean(a["component_pre_tax"]);
    for (const a of adjustments.filter((x) => new Decimal(x["amount"]).gt(0))) earn(adjustmentLine(a));

    // gross is everything so far; taxable income is the taxable part of it
    let gross = lines.reduce((n, l) => n.plus(l.amount), new Decimal(0));
    let taxable = lines.filter((l) => l.taxable).reduce((n, l) => n.plus(l.amount), new Decimal(0));
    let preTaxTotal = new Decimal(0);
    const refresh = () => {
      vars["gross"] = gross.toFixed(4);
      // a period whose taxable part is below zero (a correction bigger than the pay) has nothing to tax; the withholding table starts at 0
      vars["taxable_income"] = Decimal.max(taxable, 0).toFixed(4);
      vars["pre_tax_deductions"] = preTaxTotal.toFixed(4);
      vars["annual_taxable_income"] = Decimal.max(new Decimal(ytd.taxable).plus(taxable), 0).toFixed(4);
    };
    refresh();
    const nonNegative = (r: ComponentRule): Decimal => {
      const v = evalRule(r);
      if (v.isNegative() && r.kind !== "tax") throw new EmployeeProblem(`Rule "${r.ruleKey}" gave a negative amount.`);
      return v;
    };

    // 3. pre-tax deductions (contributions the tax base excludes), 4. employer contributions, 5. tax, 6. other deductions
    let fixedDeductions = new Decimal(0);
    for (const r of rules.filter((x) => x.kind === "deduction" && x.preTax)) {
      const v = nonNegative(r);
      if (v.isZero()) continue;
      const l = ruleLine(r, r.name, v);
      lines.push(l);
      preTaxTotal = preTaxTotal.plus(l.amount);
      taxable = taxable.minus(l.amount);
      fixedDeductions = fixedDeductions.plus(l.amount);
      refresh();
    }
    // pre-tax pay items the company defined, recurring then one-off: they reduce taxable income before tax is worked out
    for (const l of [...payItems.filter((x) => x["kind"] === "deduction" && x["pre_tax"]).map(itemLine), ...adjustments.filter(preTaxAdjustment).map(adjustmentLine)]) {
      lines.push(l);
      const abs = l.amount.abs();
      preTaxTotal = preTaxTotal.plus(abs);
      taxable = taxable.minus(abs);
      fixedDeductions = fixedDeductions.plus(abs);
      refresh();
    }
    let employer = new Decimal(0);
    for (const r of rules.filter((x) => x.kind === "employer_contribution")) {
      const v = nonNegative(r);
      if (v.isZero()) continue;
      const l = ruleLine(r, r.name, v);
      lines.push(l);
      employer = employer.plus(l.amount);
    }
    for (const r of rules.filter((x) => x.kind === "tax")) {
      const v = nonNegative(r);
      if (v.isZero()) continue;
      const l = ruleLine(r, r.name, v);
      lines.push(l);
      fixedDeductions = fixedDeductions.plus(l.amount);
    }
    for (const r of rules.filter((x) => x.kind === "deduction" && !x.preTax)) {
      const v = nonNegative(r);
      if (v.isZero()) continue;
      const l = ruleLine(r, r.name, v);
      lines.push(l);
      fixedDeductions = fixedDeductions.plus(l.amount);
    }
    for (const i of payItems.filter((x) => x["kind"] === "deduction" && !x["pre_tax"])) {
      const l = itemLine(i);
      lines.push(l);
      fixedDeductions = fixedDeductions.plus(l.amount);
    }
    for (const a of adjustments.filter((x) => new Decimal(x["amount"]).lt(0) && !preTaxAdjustment(x))) {
      const l = adjustmentLine(a);
      lines.push(l);
      fixedDeductions = fixedDeductions.plus(l.amount.abs());
    }

    // 7. loan installments, deferred whole (highest priority number first) if pay would otherwise go below zero
    const loanLines = installments.map((i) => ({
      line: { code: "LOAN", description: `${i["loan_description"]} (installment ${i["seq"]} of ${i["n_total"]})`, kind: "deduction", amount: round2(i["amount"]), taxable: false, preTax: false, refType: "loan_installment", refId: i["id"] } as Line,
      priority: i["priority"] as number,
    }));
    const deductions: Deduction[] = [{ id: "fixed", amount: fixedDeductions, priority: 0, deferrable: false }, ...loanLines.map((x) => ({ id: x.line.refId!, amount: x.line.amount, priority: x.priority, deferrable: true }))];
    const outcome = deferToKeepNetPositive(gross, deductions);
    if (outcome.negative) throw new EmployeeProblem(`Net pay would be negative (${money(outcome.net)}) even after deferring loan deductions. Review the adjustments and deductions, then recompute.`);
    const deferredIds = new Set(outcome.deferred.map((x) => x.id));
    for (const x of loanLines) {
      if (deferredIds.has(x.line.refId!)) flags.push({ type: "deferred_deduction", refType: "loan_installment", refId: x.line.refId, description: x.line.description, amount: money(x.line.amount) });
      else lines.push(x.line);
    }
    gross = round2(gross);
    const net = round2(outcome.net);
    return { lines, gross, deductions: gross.minus(net), net, employer, flags };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Adjustments
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * A person's year to date at the start of a period: the opening figures loaded from the previous payroll (if any, for that tax year)
   * plus the locked, paid or posted runs of this system earlier in the same calendar year. Opening figures that already cover the start
   * of this period would count the same pay twice, so that is a problem with this person's pay, not something to guess at.
   */
  private async yearToDate(tx: Tx, employeeId: string, periodStart: string, excludeRunId: string | null): Promise<YearToDate> {
    const [row] = await tx.query(
      `SELECT COALESCE(SUM(CASE WHEN l.taxable THEN l.amount ELSE 0 END) - SUM(CASE WHEN l.pre_tax THEN l.amount ELSE 0 END), 0) AS taxable,
              COALESCE(SUM(CASE WHEN l.kind = 'tax' THEN l.amount ELSE 0 END), 0) AS tax,
              COALESCE(SUM(CASE WHEN l.component_code = ANY($4::text[]) THEN l.amount ELSE 0 END), 0) AS basic,
              COALESCE(SUM(CASE WHEN c.special IS NOT NULL THEN l.amount ELSE 0 END), 0) AS thirteenth,
              COALESCE(SUM(CASE WHEN c.special = 'thirteenth_month_taxable' THEN l.amount ELSE 0 END), 0) AS thirteenth_taxed
         FROM payroll_line l JOIN payroll_run r ON r.id = l.run_id
         LEFT JOIN pay_component c ON c.code = l.component_code AND c.deleted_at IS NULL
        WHERE l.employee_id = $1 AND r.status IN ('locked', 'paid', 'posted') AND r.period_end >= date_trunc('year', $2::date) AND r.period_end < $2::date
          AND ($3::uuid IS NULL OR r.id <> $3)`,
      [employeeId, periodStart, excludeRunId, BASIC_CODES],
    );
    let taxable = new Decimal(row?.["taxable"] ?? 0);
    let tax = new Decimal(row?.["tax"] ?? 0);
    let basic = new Decimal(row?.["basic"] ?? 0);
    let thirteenth = new Decimal(row?.["thirteenth"] ?? 0);
    const [open] = await tx.query(
      `SELECT taxable_income, tax_withheld, basic_earned, thirteenth_paid, to_char(through_date,'YYYY-MM-DD') AS thr FROM payroll_opening_ytd
        WHERE employee_id = $1 AND tax_year = extract(year FROM $2::date)::int AND deleted_at IS NULL`,
      [employeeId, periodStart],
    );
    if (open) {
      if (open["thr"] >= periodStart) {
        throw new EmployeeProblem(`Opening year-to-date figures run to ${open["thr"]}, which is on or after the start of this period (${periodStart}): the same pay would be counted twice. Correct the cut-over date, or the pay period.`);
      }
      taxable = taxable.plus(open["taxable_income"]);
      tax = tax.plus(open["tax_withheld"]);
      basic = basic.plus(open["basic_earned"] ?? 0);
      thirteenth = thirteenth.plus(open["thirteenth_paid"] ?? 0);
    }
    return { taxable: taxable.toFixed(4), tax: tax.toFixed(4), basic: basic.toFixed(4), thirteenth: thirteenth.toFixed(4), thirteenthTaxed: new Decimal(row?.["thirteenth_taxed"] ?? 0).toFixed(4) };
  }

  /**
   * Final pay (D336): the unused balance, on the last day employed, of each leave type marked "convert to cash at separation". A
   * conversion this run already wrote at its lock is left out, so a locked run's check recomputes the same figure.
   */
  /** The person's employment type on a date (D338), from the employment history. */
  private async employmentTypeOn(tx: Tx, employeeId: string, date: string): Promise<string | null> {
    const [m] = await tx.query(
      `SELECT employment_type FROM employment WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date) ORDER BY effective_from DESC LIMIT 1`,
      [employeeId, date],
    );
    return m?.["employment_type"] ?? null;
  }

  /** The run closes the calendar year (D340): the same test the engine uses for the year-end tax adjustment, before a separation is considered. */
  private yearClosing(run: Row): boolean {
    const pm = run["period_month"];
    const ml = run["month_last"];
    return ml !== null && ml !== undefined && pm ? ml === true && String(pm).slice(5) === "12" : String(run["pe"]).slice(5) === "12-31";
  }

  /** Leave to pay in cash in this run: types converted at separation (D336), and per policy the unused days at year end (D340); a type in both is paid once, at separation. */
  private async allConversions(tx: Tx, tenantId: string, run: Row, emp: Row, employeeId: string, to: string, runId: string): Promise<LeaveConversion[]> {
    // D344: whether the cash is taxable is a setting of the leave type, copied onto the run when it is computed (older runs: all taxable)
    const notTaxable = (run["conv_taxable"] ?? {}) as Record<string, boolean>;
    const taxable = (id: string): boolean => notTaxable[id] !== false;
    const out = separatesIn(emp, run["ps"], run["pe"]) ? (await this.leaveConversions(tx, employeeId, to, runId)).map((c) => ({ ...c, taxable: taxable(c.leaveTypeId) })) : [];
    if (this.d.leave && this.yearClosing(run)) {
      const taken = new Set(out.map((c) => c.leaveTypeId));
      for (const c of await this.d.leave.yearEndConversions(tx, tenantId, employeeId, to, runId)) {
        if (!taken.has(c.leaveTypeId)) out.push({ leaveTypeId: c.leaveTypeId, name: c.name, unit: c.unit, balance: c.days, taxable: taxable(c.leaveTypeId) });
      }
    }
    return out;
  }

  private async leaveConversions(tx: Tx, employeeId: string, lastEmployed: string, runId: string): Promise<Array<Omit<LeaveConversion, "taxable">>> {
    const rows = await tx.query(
      `SELECT t.id, t.name, t.unit, SUM(l.days) AS bal FROM leave_type t
         JOIN leave_ledger l ON l.leave_type_id = t.id AND l.employee_id = $1 AND l.effective_date <= $2::date AND NOT (l.ref_type = 'payroll_run' AND l.ref_id = $3::uuid)
        WHERE t.convert_on_separation AND t.deleted_at IS NULL
        GROUP BY t.id, t.name, t.unit HAVING SUM(l.days) > 0 ORDER BY t.name, t.id`,
      [employeeId, lastEmployed, runId],
    );
    return rows.map((r) => ({ leaveTypeId: r["id"], name: r["name"], unit: r["unit"], balance: new Decimal(r["bal"]).toFixed(2) }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Opening year-to-date figures from the previous payroll (D119)
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * Loads, for each person, the taxable income and the tax already withheld by the previous payroll up to a cut-over date, so annualised
   * withholding is right from the first run of a company that starts part-way through a year. All or nothing: every bad row is named
   * and nothing is written. A person's figures can be replaced until they have a locked run in that tax year (the old row stays as
   * history); after that the database refuses, because that run's result depends on them. Audited without the amounts.
   */
  async importOpeningYtd(tenantId: string, principal: Principal, input: unknown): Promise<{ dryRun: boolean; rows: number; created: number; replaced: number }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parseWith(openingYtdInput, input);
    const dryRun = v.dryRun === true;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const nos = [...new Set(v.rows.map((r) => r.employeeNo.toLowerCase()))];
      const emps = await tx.query(`SELECT id, lower(employee_no) AS no FROM employee WHERE deleted_at IS NULL AND lower(employee_no) = ANY($1::text[])`, [nos]);
      const idOf = new Map<string, string>(emps.map((e) => [e["no"] as string, e["id"] as string]));
      const ids = [...idOf.values()];
      const locked = new Set<string>(
        ids.length === 0
          ? []
          : (await tx.query(
              `SELECT DISTINCT e.employee_id, extract(year FROM r.period_end)::int AS y FROM payroll_run_employee e JOIN payroll_run r ON r.id = e.run_id
                WHERE e.employee_id = ANY($1::uuid[]) AND r.status IN ('locked', 'paid', 'posted')`,
              [ids],
            )).map((r) => `${r["employee_id"]}|${r["y"]}`),
      );
      const errors: Array<{ row: number; employeeNo: string; message: string }> = [];
      const seen = new Set<string>();
      const plan: Array<{ employeeId: string; taxYear: number; through: string; taxable: string; tax: string; basic: string | null; thirteenth: string | null }> = [];
      v.rows.forEach((r, i) => {
        const bad = (message: string) => void errors.push({ row: i + 1, employeeNo: r.employeeNo, message });
        const employeeId = idOf.get(r.employeeNo.toLowerCase());
        if (!employeeId) return bad("No employee has this employee number.");
        if (!Number.isInteger(r.taxYear) || r.taxYear < 2000 || r.taxYear > 2100) return bad("taxYear must be a whole year between 2000 and 2100.");
        if (!isDate(r.throughDate)) return bad("throughDate must be a real date like 2025-11-30.");
        if (Number(r.throughDate.slice(0, 4)) !== r.taxYear) return bad("throughDate must fall in the tax year.");
        if (!AMOUNT.test(r.taxableIncome) || !AMOUNT.test(r.taxWithheld)) return bad("taxableIncome and taxWithheld must be amounts of 0 or more with at most 4 decimals, written as text like 600000.00.");
        for (const [name, val] of [["basicEarned", r.basicEarned], ["thirteenthPaid", r.thirteenthPaid]] as const) {
          if (val !== undefined && val !== "" && !AMOUNT.test(val)) return bad(`${name} must be an amount of 0 or more with at most 4 decimals, or left empty.`);
        }
        const key = `${employeeId}|${r.taxYear}`;
        if (seen.has(key)) return bad("This person and tax year appear more than once in the file.");
        seen.add(key);
        if (locked.has(key)) return bad("This person already has a locked payroll run in that tax year, so opening figures can no longer be added or changed (their locked result depends on them).");
        const opt = (x: string | undefined) => (x === undefined || x === "" ? null : new Decimal(x).toFixed(4));
        plan.push({ employeeId, taxYear: r.taxYear, through: r.throughDate, taxable: new Decimal(r.taxableIncome).toFixed(4), tax: new Decimal(r.taxWithheld).toFixed(4), basic: opt(r.basicEarned), thirteenth: opt(r.thirteenthPaid) });
      });
      if (errors.length > 0) throw fail(422, "opening_ytd_invalid", `${errors.length} row(s) cannot be loaded; nothing was loaded.`, { errors });

      let created = 0;
      let replaced = 0;
      for (const p of plan) {
        const old = await tx.query(`SELECT id FROM payroll_opening_ytd WHERE employee_id = $1 AND tax_year = $2 AND deleted_at IS NULL FOR UPDATE`, [p.employeeId, p.taxYear]);
        if (old.length > 0) replaced++;
        else created++;
        if (dryRun) continue;
        if (old.length > 0) await tx.query(`UPDATE payroll_opening_ytd SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [old[0]!["id"], this.d.clock.now(), principal.userId]);
        await tx.query(
          `INSERT INTO payroll_opening_ytd (id, tenant_id, employee_id, tax_year, through_date, taxable_income, tax_withheld, basic_earned, thirteenth_paid, source, created_by) VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11)`,
          [newId(), tenantId, p.employeeId, p.taxYear, p.through, p.taxable, p.tax, p.basic, p.thirteenth, v.source, principal.userId],
        );
        await recordAudit(tx, {
          tenantId, action: "payroll_opening_ytd.load", entity: "employee", entityId: p.employeeId, actorUserId: principal.userId, reason: v.source,
          after: { taxYear: p.taxYear, throughDate: p.through, replaced: old.length > 0 }, occurredAt: this.d.clock.now(),
        });
      }
      return { dryRun, rows: plan.length, created, replaced };
    });
  }

  /**
   * The same import from a CSV file (D336): the header names the columns (employee_no, tax_year, through_date, taxable_income, tax_withheld,
   * and optionally basic_earned, thirteenth_paid), in any order; commas or semicolons; quoted fields; amounts may carry thousands commas
   * inside quotes. A row that cannot be read is named with its line number and nothing is loaded.
   */
  async importOpeningYtdCsv(tenantId: string, principal: Principal, input: unknown): Promise<{ dryRun: boolean; rows: number; created: number; replaced: number }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parseWith(z.object({ source: z.string().trim().min(3).max(200), dryRun: z.boolean().optional(), csv: z.string().min(1).max(2_000_000) }).strict(), input);
    const rows = parseOpeningYtdCsv(v.csv);
    return this.importOpeningYtd(tenantId, principal, { source: v.source, ...(v.dryRun !== undefined ? { dryRun: v.dryRun } : {}), rows });
  }

  async listOpeningYtd(tenantId: string, principal: Principal, o: { taxYear?: unknown; employeeId?: unknown }): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read");
    const year = o.taxYear === undefined || o.taxYear === "" ? null : Number(o.taxYear);
    if (year !== null && !Number.isInteger(year)) throw fail(400, "validation_error", "Invalid request: taxYear must be a whole year.");
    if (o.employeeId !== undefined && o.employeeId !== "" && !isUuid(o.employeeId)) throw fail(400, "validation_error", "Invalid request: employeeId is not valid.");
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT o.employee_id, e.employee_no, o.tax_year, to_char(o.through_date,'YYYY-MM-DD') AS thr, o.taxable_income, o.tax_withheld, o.basic_earned, o.thirteenth_paid, o.source, o.created_at
           FROM payroll_opening_ytd o JOIN employee e ON e.id = o.employee_id
          WHERE o.deleted_at IS NULL AND ($1::int IS NULL OR o.tax_year = $1) AND ($2::uuid IS NULL OR o.employee_id = $2)
          ORDER BY e.employee_no, o.tax_year`,
        [year, o.employeeId === undefined || o.employeeId === "" ? null : o.employeeId],
      ),
    );
    return {
      items: rows.map((r) => ({
        employeeId: r["employee_id"], employeeNo: r["employee_no"], taxYear: r["tax_year"], throughDate: r["thr"],
        taxableIncome: new Decimal(r["taxable_income"]).toFixed(4), taxWithheld: new Decimal(r["tax_withheld"]).toFixed(4),
        basicEarned: r["basic_earned"] === null ? null : new Decimal(r["basic_earned"]).toFixed(4), thirteenthPaid: r["thirteenth_paid"] === null ? null : new Decimal(r["thirteenth_paid"]).toFixed(4),
        source: r["source"], loadedAt: r["created_at"],
      })),
    };
  }

  /**
   * Which rules the active pay components use, and which of those have a published version that nobody has verified. One call for the
   * banner that says payroll output is for development use only while any rule in use is unverified.
   */
  async rulesStatus(tenantId: string, principal: Principal): Promise<{ inUse: number; unverified: string[] }> {
    this.need(principal, tenantId, "payroll.read");
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT s.key, COALESCE(bool_or(v.status = 'published' AND v.verification <> 'verified'), false) AS open
           FROM pay_component c JOIN rule_set s ON s.key = c.rule_key AND s.deleted_at IS NULL
           LEFT JOIN rule_version v ON v.rule_set_id = s.id AND v.deleted_at IS NULL
          WHERE c.active AND c.deleted_at IS NULL AND c.rule_key IS NOT NULL GROUP BY s.key ORDER BY s.key`,
      ),
    );
    return { inUse: rows.length, unverified: rows.filter((r) => r["open"]).map((r) => r["key"] as string) };
  }

  async createAdjustment(tenantId: string, principal: Principal, input: unknown): Promise<AdjustmentView> {
    this.need(principal, tenantId, "payroll.prepare");
    const v = parseWith(adjustmentInput, input);
    if (new Decimal(v.amount).isZero()) throw fail(400, "validation_error", "Invalid request: an adjustment cannot be zero.");
    const eff = v.effectiveDate ?? this.today();
    if (!isDate(eff)) throw fail(400, "validation_error", "Invalid request: effectiveDate must be a real date.");
    if (!isUuid(v.employeeId)) throw notFound("Employee");
    if (v.componentId === undefined && v.description === undefined) throw fail(400, "validation_error", "Invalid request: give a description, or the pay item (componentId) this payment is.");
    if (v.componentId !== undefined && new Decimal(v.amount).isNegative()) throw fail(400, "validation_error", "Invalid request: for a named pay item give a positive amount; the item decides whether it is paid or deducted.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId])).length === 0) throw notFound("Employee");
      if (v.correctsRunId !== undefined) {
        if (!isUuid(v.correctsRunId) || (await tx.query(`SELECT 1 FROM payroll_run WHERE id = $1`, [v.correctsRunId])).length === 0) throw notFound("Payroll run");
      }
      let description = v.description ?? "";
      let amount = new Decimal(v.amount);
      let taxable = v.taxable ?? true;
      if (v.componentId !== undefined) {
        const c = await this.itemComponent(tx, v.componentId);
        description = v.description ?? c["name"];
        amount = c["kind"] === "deduction" ? amount.neg() : amount;
        taxable = c["kind"] === "earning" ? Boolean(c["taxable"]) : false;
      }
      const id = newId();
      await tx.query(
        `INSERT INTO payroll_adjustment (id, tenant_id, employee_id, description, amount, taxable, effective_date, reason, corrects_run_id, component_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11)`,
        [id, tenantId, v.employeeId, description, amount.toFixed(4), taxable, eff, v.reason, v.correctsRunId ?? null, v.componentId ?? null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "payroll_adjustment.create", entity: "payroll_adjustment", entityId: id, actorUserId: principal.userId, reason: v.reason, after: { employeeId: v.employeeId, amount: money(amount), correctsRunId: v.correctsRunId ?? null, componentId: v.componentId ?? null }, occurredAt: this.d.clock.now() });
      return adjustmentView((await tx.query(`SELECT *, to_char(effective_date,'YYYY-MM-DD') AS eff_s FROM payroll_adjustment WHERE id = $1`, [id]))[0]!);
    });
  }

  /** An active pay item component (source 'item'), or a 400 naming the problem. */
  private async itemComponent(tx: Tx, componentId: string): Promise<Row> {
    if (!isUuid(componentId)) throw fail(400, "validation_error", "Invalid request: componentId must be an id.");
    const [c] = await tx.query(`SELECT * FROM pay_component WHERE id = $1 AND deleted_at IS NULL`, [componentId]);
    if (!c) throw fail(400, "unknown_component", "There is no such pay item.");
    if (c["source"] !== "item") throw fail(400, "not_a_pay_item", `${c["code"]} is not a pay item the company defined (it is a ${c["source"]} component).`);
    if (!c["active"]) throw fail(409, "component_inactive", `${c["code"]} is switched off.`);
    return c;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Recurring pay items (D181): an amount every pay, from a start date to an optional end date. Never edited in place.
  // ---------------------------------------------------------------------------------------------------------------

  async createPayItem(tenantId: string, principal: Principal, input: unknown): Promise<PayItemView> {
    this.need(principal, tenantId, "payroll.prepare");
    const v = parseWith(payItemInput, input);
    if (!isUuid(v.employeeId)) throw notFound("Employee");
    if (!isDate(v.startDate) || (v.endDate !== undefined && !isDate(v.endDate))) throw fail(400, "validation_error", "Invalid request: startDate and endDate must be real dates.");
    if (v.endDate !== undefined && v.endDate < v.startDate) throw fail(400, "validation_error", "Invalid request: endDate is before startDate.");
    if (new Decimal(v.amount).isZero()) throw fail(400, "validation_error", "Invalid request: the amount cannot be zero.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId])).length === 0) throw notFound("Employee");
      const c = await this.itemComponent(tx, v.componentId);
      const id = newId();
      await tx.query(
        // created_at from the service clock, like computed_at, so "as it was when the run was computed" compares like with like
        `INSERT INTO employee_pay_item (id, tenant_id, employee_id, component_id, amount, start_date, end_date, note, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10)`,
        [id, tenantId, v.employeeId, v.componentId, new Decimal(v.amount).toFixed(4), v.startDate, v.endDate ?? null, v.note || null, principal.userId, this.d.clock.now()],
      );
      await recordAudit(tx, { tenantId, action: "pay_item.create", entity: "employee_pay_item", entityId: id, actorUserId: principal.userId, after: { employeeId: v.employeeId, component: c["code"], amount: money(v.amount), startDate: v.startDate, endDate: v.endDate ?? null }, occurredAt: this.d.clock.now() });
      return payItemView((await tx.query(`${PAY_ITEM_SELECT} WHERE i.id = $1`, [id]))[0]!);
    });
  }

  async listPayItems(tenantId: string, principal: Principal, o: { employeeId?: unknown; includeStopped?: unknown }): Promise<{ items: PayItemView[] }> {
    this.need(principal, tenantId, "payroll.read");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    const all = o.includeStopped === "true" || o.includeStopped === true;
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(`${PAY_ITEM_SELECT} WHERE i.deleted_at IS NULL AND ($1::uuid IS NULL OR i.employee_id = $1) AND ($2 OR i.stopped_at IS NULL) ORDER BY i.employee_id, c.kind, c.sort_order, c.code, i.start_date LIMIT 2000`, [o.employeeId ?? null, all]),
    );
    return { items: rows.map(payItemView) };
  }

  /** Stops a recurring item from a date on (pays whose period starts on or after it no longer get it). Pays already computed keep it. */
  async stopPayItem(tenantId: string, principal: Principal, id: string, input: unknown): Promise<PayItemView> {
    if (!isUuid(id)) throw notFound("Pay item");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT * FROM employee_pay_item WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!row) throw notFound("Pay item");
      this.need(principal, tenantId, "payroll.prepare");
      const v = parseWith(stopPayItemInput, input);
      if (!isDate(v.stopFrom)) throw fail(400, "validation_error", "Invalid request: stopFrom must be a real date.");
      if (row["stopped_at"]) throw fail(409, "already_stopped", "This pay item is already stopped.");
      await tx.query(`UPDATE employee_pay_item SET stopped_at = $2, stopped_from = $3::date, stopped_by = $4, updated_by = $4 WHERE id = $1`, [id, this.d.clock.now(), v.stopFrom, principal.userId]);
      await recordAudit(tx, { tenantId, action: "pay_item.stop", entity: "employee_pay_item", entityId: id, actorUserId: principal.userId, after: { stopFrom: v.stopFrom }, occurredAt: this.d.clock.now() });
      return payItemView((await tx.query(`${PAY_ITEM_SELECT} WHERE i.id = $1`, [id]))[0]!);
    });
  }

  /**
   * The recurring items that apply to a pay period: started by its end, not ended before its start, and not stopped from its start or
   * earlier. `asOf` (a past computation time) reads the rows as they were then, so a locked run is recomputed from the same inputs.
   */
  private async payItemsFor(tx: Tx, employeeId: string, ps: string, pe: string, asOf: Date | null): Promise<Row[]> {
    return tx.query(
      `${PAY_ITEM_SELECT}
        WHERE i.employee_id = $1 AND i.deleted_at IS NULL AND i.start_date <= $3::date AND (i.end_date IS NULL OR i.end_date >= $2::date)
          AND ($4::timestamptz IS NULL OR i.created_at <= $4)
          AND (i.stopped_at IS NULL OR i.stopped_from > $2::date OR ($4::timestamptz IS NOT NULL AND i.stopped_at >= $4))
        ORDER BY c.sort_order, c.code, i.start_date, i.id`,
      [employeeId, ps, pe, asOf],
    );
  }

  async listAdjustments(tenantId: string, principal: Principal, o: { employeeId?: unknown; status?: unknown }): Promise<{ items: AdjustmentView[] }> {
    this.need(principal, tenantId, "payroll.read");
    if (o.status !== undefined && !["pending", "applied", "cancelled"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT *, to_char(effective_date,'YYYY-MM-DD') AS eff_s FROM payroll_adjustment WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR employee_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY effective_date, created_at LIMIT 500`, [o.employeeId ?? null, o.status ?? null]),
    );
    return { items: rows.map(adjustmentView) };
  }

  async cancelAdjustment(tenantId: string, principal: Principal, id: string): Promise<AdjustmentView> {
    if (!isUuid(id)) throw notFound("Adjustment");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [a] = await tx.query(`SELECT * FROM payroll_adjustment WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!a) throw notFound("Adjustment");
      this.need(principal, tenantId, "payroll.prepare");
      if (a["status"] !== "pending") throw fail(409, "not_cancellable", `A ${a["status"]} adjustment cannot be cancelled.`);
      await tx.query(`UPDATE payroll_adjustment SET status = 'cancelled', updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "payroll_adjustment.cancel", entity: "payroll_adjustment", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return adjustmentView((await tx.query(`SELECT *, to_char(effective_date,'YYYY-MM-DD') AS eff_s FROM payroll_adjustment WHERE id = $1`, [id]))[0]!);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loans
  // ---------------------------------------------------------------------------------------------------------------

  private async loanView(tx: Tx, loanId: string): Promise<LoanView> {
    const [l] = await tx.query(`SELECT *, to_char(first_due,'YYYY-MM-DD') AS due_s FROM loan WHERE id = $1`, [loanId]);
    const inst = await tx.query(`SELECT *, to_char(due_date,'YYYY-MM-DD') AS due_s FROM loan_installment WHERE loan_id = $1 ORDER BY seq`, [loanId]);
    return {
      id: l!["id"], employeeId: l!["employee_id"], description: l!["description"], principal: money(l!["principal"]), periodicRate: String(l!["periodic_rate"]), installments: l!["installments"], firstDue: l!["due_s"],
      priority: l!["priority"], status: l!["status"], schedule: inst.map(installmentView),
    };
  }

  async createLoan(tenantId: string, principal: Principal, input: unknown): Promise<LoanView> {
    this.need(principal, tenantId, "payroll.prepare");
    const v = parseWith(loanInput, input);
    if (new Decimal(v.principal).lte(0)) throw fail(400, "validation_error", "Invalid request: the principal must be more than zero.");
    if (!isDate(v.firstDue)) throw fail(400, "validation_error", "Invalid request: firstDue must be a real date.");
    if (!isUuid(v.employeeId)) throw notFound("Employee");
    const schedule = buildLoanSchedule({ principal: v.principal, installments: v.installments, periodicRate: v.periodicRate ?? "0", firstDue: v.firstDue });
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [v.employeeId])).length === 0) throw notFound("Employee");
      const id = newId();
      await tx.query(
        `INSERT INTO loan (id, tenant_id, employee_id, description, principal, periodic_rate, installments, first_due, priority, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10)`,
        [id, tenantId, v.employeeId, v.description, round2(v.principal).toFixed(4), v.periodicRate ?? "0", v.installments, v.firstDue, v.priority ?? 100, principal.userId],
      );
      for (const s of schedule) {
        await tx.query(
          `INSERT INTO loan_installment (id, tenant_id, loan_id, seq, due_date, principal_part, interest_part, amount, created_by) VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9)`,
          [newId(), tenantId, id, s.seq, s.dueDate, s.principalPart.toFixed(4), s.interestPart.toFixed(4), s.amount.toFixed(4), principal.userId],
        );
      }
      await recordAudit(tx, { tenantId, action: "loan.create", entity: "loan", entityId: id, actorUserId: principal.userId, after: { employeeId: v.employeeId, installments: v.installments }, occurredAt: this.d.clock.now() });
      return this.loanView(tx, id);
    });
  }

  async getLoan(tenantId: string, principal: Principal, id: string): Promise<LoanView> {
    if (!isUuid(id)) throw notFound("Loan");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM loan WHERE id = $1 AND deleted_at IS NULL`, [id])).length === 0) throw notFound("Loan");
      this.need(principal, tenantId, "payroll.read");
      return this.loanView(tx, id);
    });
  }

  async listLoans(tenantId: string, principal: Principal, o: { employeeId?: unknown }): Promise<{ items: LoanView[] }> {
    this.need(principal, tenantId, "payroll.read");
    if (o.employeeId !== undefined && !isUuid(o.employeeId)) throw fail(400, "validation_error", "employeeId must be an id.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const ids = await tx.query(`SELECT id FROM loan WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR employee_id = $1) ORDER BY created_at DESC LIMIT 200`, [o.employeeId ?? null]);
      const items: LoanView[] = [];
      for (const r of ids) items.push(await this.loanView(tx, r["id"]));
      return { items };
    });
  }

  /** Stops a loan: its remaining installments are no longer deducted. What was already deducted stays on the locked runs. */
  async cancelLoan(tenantId: string, principal: Principal, id: string): Promise<LoanView> {
    if (!isUuid(id)) throw notFound("Loan");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [l] = await tx.query(`SELECT * FROM loan WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!l) throw notFound("Loan");
      this.need(principal, tenantId, "payroll.prepare");
      if (l["status"] !== "active") throw fail(409, "not_cancellable", `A ${l["status"]} loan cannot be cancelled.`);
      await tx.query(`UPDATE loan_installment SET status = 'cancelled', updated_by = $2 WHERE loan_id = $1 AND status = 'scheduled'`, [id, principal.userId]);
      await tx.query(`UPDATE loan SET status = 'cancelled', updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "loan.cancel", entity: "loan", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return this.loanView(tx, id);
    });
  }
}
