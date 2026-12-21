import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { z } from "zod";
import type { ScanAdapter, StorageAdapter } from "@northgate/platform-adapters";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { checkUploadedFile } from "@northgate/platform-documents";
import { accessLevel, businessDate, hrPolicyIn, loadScope, type HrScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import type { RuleService } from "@northgate/platform-rules";
import type { FieldCipher } from "@northgate/platform-tenant";
import type { WorkflowService } from "@northgate/platform-workflow";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { PH_HOLIDAY_NAMES } from "./ph-holiday-names.js";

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

const positiveDays = z.string().regex(/^\d{1,4}(\.\d{1,2})?$/, "a number with at most 2 decimals");
const ATTACHMENT_MODES = ["off", "optional", "required"] as const;
type AttachmentMode = (typeof ATTACHMENT_MODES)[number];
const MAX_ATTACHMENTS = 3;
/** 3 files of 3 MB come to about 12 MB of base64 text, inside the 16 MB the filing route accepts. */
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
/** The mode a request to create or change a type asks for; `attachment` wins over the older `requiresDocument` switch. */
const modeAsked = (v: { attachment?: AttachmentMode | undefined; requiresDocument?: boolean | undefined }, current: AttachmentMode): AttachmentMode | undefined =>
  v.attachment ?? (v.requiresDocument === undefined ? undefined : v.requiresDocument ? "required" : current === "required" ? "off" : current);
const typeInput = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/, "capital letters, digits and underscore, starting with a letter"),
    name: z.string().trim().min(1).max(100),
    dayCount: z.enum(["working", "calendar"]),
    /** What balances and requests of this type are counted in (D270). */
    unit: z.enum(["days", "hours"]).optional(),
    allowHalfDay: z.boolean().optional(),
    /** Older clients: true means `attachment: "required"`. */
    requiresDocument: z.boolean().optional(),
    /** Whether people can attach a file when filing this type: off, optional or required (D322). */
    attachment: z.enum(ATTACHMENT_MODES).optional(),
    /** With "required": only for requests longer than this, in the type's unit. Empty: every request (D323). */
    attachmentAfter: positiveDays.refine((v) => Number(v) > 0, "more than 0").nullable().optional(),
    /** The company's offset type: approved overtime taken as offset is credited to it. One per company. */
    earnedFromOvertime: z.boolean().optional(),
    /** D336: the unused balance is paid out in final pay when the person separates. */
    convertOnSeparation: z.boolean().optional(),
    /** D344: whether leave paid out in cash counts as taxable income (default yes; the payroll specialist sets it). */
    convertTaxable: z.boolean().optional(),
    /** D338: filed more than this many days after the leave began counts as late (empty: the company default); past the limit it is refused. */
    lateAfterDays: z.number().int().min(0).max(365).nullable().optional(),
    lateMaxDays: z.number().int().min(0).max(365).nullable().optional(),
  })
  .strict();
const typeUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    allowHalfDay: z.boolean().optional(),
    requiresDocument: z.boolean().optional(),
    attachment: z.enum(ATTACHMENT_MODES).optional(),
    attachmentAfter: positiveDays.refine((v) => Number(v) > 0, "more than 0").nullable().optional(),
    active: z.boolean().optional(),
    earnedFromOvertime: z.boolean().optional(),
    convertOnSeparation: z.boolean().optional(),
    convertTaxable: z.boolean().optional(),
    lateAfterDays: z.number().int().min(0).max(365).nullable().optional(),
    lateMaxDays: z.number().int().min(0).max(365).nullable().optional(),
  })
  .strict();
const unitChangeInput = z
  .object({
    unit: z.enum(["days", "hours"]),
    /** How many hours one day is worth for this conversion (the company's working day). */
    hoursPerDay: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, "hours with at most 2 decimals"),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toHHMM = (m: number): string => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

const policyInput = z
  .object({
    leaveTypeId: z.string(),
    name: z.string().trim().min(1).max(100),
    priority: z.number().int().min(-1000).max(1000).optional(),
    minTenureMonths: z.number().int().min(0).max(600).optional(),
    employmentTypes: z.array(z.enum(["regular", "probationary", "project", "casual", "contractual", "ojt"])).min(1).optional(),
    sexes: z.array(z.enum(["M", "F"])).min(1).optional(),
    schedule: z.enum(["monthly", "anniversary", "front_loaded"]),
    daysPerPeriod: positiveDays.optional(),
    daysRuleKey: z.string().max(80).optional(),
    accrueFrom: z.string(),
    carryOverMaxDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
    carryOverExpiryMonths: z.number().int().min(1).max(24).optional(),
    maxNegativeDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
    // D340: days of the year's grant that must be used (and what happens to the unused part at year end), and unused days paid out in cash
    minUseDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
    minUseAction: z.enum(["remind", "forfeit"]).optional(),
    convertMaxDays: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).optional(),
    convertMode: z.enum(["automatic", "on_request"]).optional(),
  })
  .strict();
const decStr = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/);
/** Editing a policy (D342): any setting except the leave type; a null clears an optional one. */
const policyUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    priority: z.number().int().min(-1000).max(1000),
    minTenureMonths: z.number().int().min(0).max(600),
    employmentTypes: z.array(z.enum(["regular", "probationary", "project", "casual", "contractual", "ojt"])).min(1).nullable(),
    sexes: z.array(z.enum(["M", "F"])).min(1).nullable(),
    schedule: z.enum(["monthly", "anniversary", "front_loaded"]),
    daysPerPeriod: positiveDays.nullable(),
    daysRuleKey: z.string().max(80).nullable(),
    accrueFrom: z.string(),
    carryOverMaxDays: decStr.nullable(),
    carryOverExpiryMonths: z.number().int().min(1).max(24).nullable(),
    maxNegativeDays: decStr,
    minUseDays: decStr.nullable(),
    minUseAction: z.enum(["remind", "forfeit"]),
    convertMaxDays: decStr.nullable(),
    convertMode: z.enum(["automatic", "on_request"]),
  })
  .partial()
  .strict();
const POLICY_COLS: Record<string, string> = {
  name: "name", priority: "priority", minTenureMonths: "min_tenure_months", employmentTypes: "employment_types", sexes: "sexes", schedule: "schedule",
  daysPerPeriod: "days_per_period", daysRuleKey: "days_rule_key", accrueFrom: "accrue_from", carryOverMaxDays: "carry_over_max_days",
  carryOverExpiryMonths: "carry_over_expiry_months", maxNegativeDays: "max_negative_days", minUseDays: "min_use_days", minUseAction: "min_use_action",
  convertMaxDays: "convert_max_days", convertMode: "convert_mode",
};
const electionInput = z.object({ employeeId: z.string(), leaveTypeId: z.string(), year: z.number().int().min(2000).max(2200), days: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/) }).strict();

const requestInput = z
  .object({
    leaveTypeId: z.string(),
    startDate: z.string(),
    endDate: z.string(),
    dayPart: z.enum(["full", "am", "pm"]).optional(),
    /** Hours types only: part of one day, "HH:MM" to "HH:MM" (an end at or before the start runs past midnight). */
    startTime: z.string().regex(HHMM, "a time like 08:00").optional(),
    endTime: z.string().regex(HHMM, "a time like 12:00").optional(),
    reason: z.string().trim().max(500).optional(),
    documentId: z.string().optional(),
    /** Files for the approver, as base64 text; only where the leave type takes attachments (D322). */
    attachments: z.array(z.object({ filename: z.string().max(200), contentType: z.string().max(100), contentBase64: z.string() }).strict()).max(MAX_ATTACHMENTS).optional(),
  })
  .strict();

const holidayInput = z
  .object({ date: z.string(), name: z.string().trim().min(1).max(100), dayType: z.enum(["regular_holiday", "special_nonworking", "special_working"]), source: z.string().trim().max(300).optional() })
  .strict();
const holidayUpdateInput = z
  .object({ date: z.string(), name: z.string().trim().min(1).max(100), dayType: z.enum(["regular_holiday", "special_nonworking", "special_working"]), source: z.string().trim().max(300).nullable() })
  .partial()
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
  /** The amount taken, in the type's unit (days or hours; the name is kept for older clients). */
  days: string;
  unit: "days" | "hours";
  /** Part of a day, for hours types filed with a time window. */
  startTime: string | null;
  endTime: string | null;
  reason: string | null;
  documentId: string | null;
  /** Files attached when it was filed (D322). */
  attachments: AttachmentView[];
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  workflowInstanceId: string;
  createdAt: string;
  /** D338: filed after the leave began, past the type's threshold; with how many days after. */
  filedLate: boolean;
  lateDays: number | null;
}
export interface AttachmentView {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}
export interface BalanceLine {
  leaveTypeId: string;
  code: string;
  name: string;
  unit: "days" | "hours";
  /** The company's offset type, earned from overtime. */
  earnedFromOvertime: boolean;
  /** Whether this type takes a file when filed (D322). */
  attachment: AttachmentMode;
  /** With "required": the file is needed only above this amount (the type's unit); null: always (D323). */
  attachmentAfter: string | null;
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

const requestSql = `SELECT r.*, to_char(r.start_date,'YYYY-MM-DD') AS start_s, to_char(r.end_date,'YYYY-MM-DD') AS end_s, t.code AS type_code, t.unit AS type_unit,
                           e.user_id AS emp_user_id, e.company_id AS emp_company_id
                      FROM leave_request r JOIN leave_type t ON t.id = r.leave_type_id AND t.tenant_id = r.tenant_id
                      JOIN employee e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id`;
const requestView = (r: Row): RequestView => ({
  id: r["id"], employeeId: r["employee_id"], leaveTypeId: r["leave_type_id"], leaveType: r["type_code"], startDate: r["start_s"], endDate: r["end_s"],
  dayPart: r["day_part"], days: dec2(r["days"]), unit: r["type_unit"], startTime: r["start_min"] === null ? null : toHHMM(r["start_min"]),
  endTime: r["end_min"] === null ? null : toHHMM(r["end_min"]), reason: r["reason"], documentId: r["document_id"], attachments: [], status: r["status"],
  workflowInstanceId: r["workflow_instance_id"], createdAt: (r["created_at"] as Date).toISOString(), filedLate: r["filed_late"] === true, lateDays: r["late_days"] ?? null,
});
const unitWord = (unit: string): string => (unit === "hours" ? "hours" : "days");

/** One day of a person's schedule, as leave sees it. */
interface LeaveDay {
  works: boolean;
  holiday: boolean;
  /** The fixed shift's start and end that day, in minutes from the day's midnight (end may pass 1440). */
  shift: { kind: string; startMin: number; endMin: number } | null;
  /** Paid minutes of the day: the shift less its unpaid break, a flexible shift's required minutes, else the pay group's day length. */
  lengthMin: number | null;
}
/** A request's place in one day, for telling whether two requests on the same day overlap. Null: the whole day. */
const windowOf = (r: { day_part: string; start_min: number | null; end_min: number | null }, day: LeaveDay | undefined): [number, number] | null => {
  if (r.start_min !== null && r.end_min !== null) return [r.start_min, r.end_min];
  if (r.day_part === "full") return null;
  const s = day?.shift;
  if (!s) return r.day_part === "am" ? [0, 720] : [720, 1440];
  const mid = s.startMin + Math.floor((s.endMin - s.startMin) / 2);
  return r.day_part === "am" ? [s.startMin, mid] : [mid, s.endMin];
};
const clashes = (a: [number, number] | null, b: [number, number] | null): boolean => a === null || b === null || (a[0] < b[1] && b[0] < a[1]);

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
  /** Files on requests (D322). Without them, a type that takes attachments cannot be filed. */
  cipher?: FieldCipher | null;
  storage?: StorageAdapter | null;
  scanner?: ScanAdapter | null;
  /** The daily job raises the "mandatory leave" reminder (D340) through it; without it the reminder is skipped. */
  outbox?: OutboxService | null;
}

/** What a payroll run needs to turn unused leave into cash when it closes the year (D340): days in the type's own unit. */
export interface YearEndConversion {
  leaveTypeId: string;
  name: string;
  unit: "days" | "hours";
  days: string;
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
      if (v.earnedFromOvertime) await this.noOtherOffsetType(tx, null);
      const id = newId();
      const unit = v.unit ?? "days";
      const attachment = modeAsked(v, "off") ?? "off";
      if (v.attachmentAfter != null && attachment !== "required") throw fail(400, "validation_error", "Invalid request: attachmentAfter only goes with a required attachment.");
      await tx.query(
        `INSERT INTO leave_type (id, tenant_id, code, name, day_count, allow_half_day, requires_document, attachment, attachment_after, unit, earned_from_overtime, convert_on_separation, late_after_days, late_max_days, created_by, convert_taxable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, tenantId, v.code, v.name, v.dayCount, v.allowHalfDay ?? false, attachment === "required", attachment, v.attachmentAfter ?? null, unit, v.earnedFromOvertime ?? false, v.convertOnSeparation ?? false, v.lateAfterDays ?? null, v.lateMaxDays ?? null, principal.userId, v.convertTaxable ?? true],
      );
      await recordAudit(tx, { tenantId, action: "leave_type.create", entity: "leave_type", entityId: id, actorUserId: principal.userId, after: { code: v.code, unit, attachment, attachmentAfter: v.attachmentAfter ?? null, earnedFromOvertime: v.earnedFromOvertime ?? false, convertOnSeparation: v.convertOnSeparation ?? false }, occurredAt: this.d.clock.now() });
      return { id, code: v.code, name: v.name };
    });
  }

  private async noOtherOffsetType(tx: Tx, exceptId: string | null): Promise<void> {
    const [other] = await tx.query(`SELECT code FROM leave_type WHERE earned_from_overtime AND deleted_at IS NULL AND ($1::uuid IS NULL OR id <> $1)`, [exceptId]);
    if (other) throw fail(409, "offset_type_exists", `${other["code"]} is already the leave type that overtime is credited to. Only one type can be.`);
  }

  async listTypes(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.anyone(principal, tenantId);
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM leave_type WHERE deleted_at IS NULL ORDER BY code`));
    return {
      items: rows.map((r) => ({
        id: r["id"], code: r["code"], name: r["name"], dayCount: r["day_count"], unit: r["unit"], allowHalfDay: r["allow_half_day"], requiresDocument: r["requires_document"], attachment: r["attachment"], attachmentAfter: r["attachment_after"] === null ? null : dec2(r["attachment_after"]),
        earnedFromOvertime: r["earned_from_overtime"], convertOnSeparation: r["convert_on_separation"], convertTaxable: r["convert_taxable"], lateAfterDays: r["late_after_days"] ?? null, lateMaxDays: r["late_max_days"] ?? null, active: r["active"],
      })),
    };
  }

  /** Changes a type's name and switches (D270). The unit is changed with changeUnit, which converts the balances. */
  async updateType(tenantId: string, principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    if (!isUuid(id)) throw notFound("Leave type");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [type] = await tx.query(`SELECT * FROM leave_type WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!type) throw notFound("Leave type");
      this.manager(principal, tenantId);
      const v = parseWith(typeUpdateInput, input);
      if (Object.keys(v).length === 0) throw fail(400, "validation_error", "Invalid request: nothing to change.");
      if (v.earnedFromOvertime) await this.noOtherOffsetType(tx, id);
      // the attachment mode and the older requires-document switch are one setting; it is stored in both so each reads right (D322)
      const asked = modeAsked(v, type["attachment"]);
      const changes: Record<string, unknown> = { ...v };
      delete changes["requiresDocument"];
      delete changes["attachment"];
      if (asked !== undefined) Object.assign(changes, { attachment: asked, requiresDocument: asked === "required" });
      // the threshold belongs to "required" only: leaving that mode clears it, and setting it on another mode is refused
      const mode: AttachmentMode = asked ?? type["attachment"];
      if (mode !== "required") {
        if (v.attachmentAfter != null) throw fail(400, "validation_error", "Invalid request: attachmentAfter only goes with a required attachment.");
        if (type["attachment_after"] !== null) changes["attachmentAfter"] = null;
      }
      const cols: Record<string, string> = { name: "name", allowHalfDay: "allow_half_day", requiresDocument: "requires_document", attachment: "attachment", attachmentAfter: "attachment_after", active: "active", earnedFromOvertime: "earned_from_overtime", convertOnSeparation: "convert_on_separation", convertTaxable: "convert_taxable", lateAfterDays: "late_after_days", lateMaxDays: "late_max_days" };
      const vals: unknown[] = [id, principal.userId];
      const sets = Object.entries(changes).map(([k, val]) => (vals.push(val), `${cols[k]} = $${vals.length}`));
      await tx.query(`UPDATE leave_type SET ${sets.join(", ")}, updated_by = $2 WHERE id = $1`, vals);
      const before = Object.fromEntries(Object.keys(changes).map((k) => [k, type[cols[k]!]]));
      await recordAudit(tx, { tenantId, action: "leave_type.update", entity: "leave_type", entityId: id, actorUserId: principal.userId, before, after: changes, occurredAt: this.d.clock.now() });
      const [r] = await tx.query(`SELECT * FROM leave_type WHERE id = $1`, [id]); // in this transaction, so the reply shows the change
      return {
        id: r!["id"], code: r!["code"], name: r!["name"], dayCount: r!["day_count"], unit: r!["unit"], allowHalfDay: r!["allow_half_day"], requiresDocument: r!["requires_document"], attachment: r!["attachment"], attachmentAfter: r!["attachment_after"] === null ? null : dec2(r!["attachment_after"]),
        earnedFromOvertime: r!["earned_from_overtime"], convertOnSeparation: r!["convert_on_separation"], convertTaxable: r!["convert_taxable"], lateAfterDays: r!["late_after_days"] ?? null, lateMaxDays: r!["late_max_days"] ?? null, active: r!["active"],
      };
    });
  }

  /**
   * Switches a type between days and hours (D270). Every person's balance is converted by 'unit_change' ledger entries (one dated today,
   * one on each date leave is booked ahead; the history before stays as it was), and the type's policies and requests, waiting ones
   * included, are restated in the new unit, all in one transaction. Refused when a policy takes its amount from a rule (the rule gives
   * days; change the rule first).
   */
  async changeUnit(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ unit: string; converted: number }> {
    if (!isUuid(id)) throw notFound("Leave type");
    const today = this.today();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [type] = await tx.query(`SELECT * FROM leave_type WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!type) throw notFound("Leave type");
      this.manager(principal, tenantId);
      const v = parseWith(unitChangeInput, input);
      const hpd = new Decimal(v.hoursPerDay);
      if (hpd.lte(0) || hpd.gt(24)) throw fail(400, "validation_error", "Invalid request: hoursPerDay must be more than 0 and at most 24.");
      if (type["unit"] === v.unit) throw fail(409, "same_unit", `This leave type is already counted in ${v.unit}.`);
      if ((await tx.query(`SELECT 1 FROM leave_policy WHERE leave_type_id = $1 AND days_rule_key IS NOT NULL AND deleted_at IS NULL LIMIT 1`, [id])).length > 0) {
        throw fail(409, "rule_policy", "A policy of this type takes its amount from a rule, which gives days. Change that policy first.");
      }
      const factor = v.unit === "hours" ? hpd : new Decimal(1).div(hpd);
      const conv = (x: Decimal.Value | null): string | null => (x === null ? null : new Decimal(x).times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
      const changeId = newId();
      // what is on the ledger up to today is converted by one entry dated today; leave booked after today (approved future leave, overtime
      // credited ahead) by one entry on each of its own dates, so a balance asked for any date from today on is right in the new unit
      const buckets = await tx.query(
        `SELECT employee_id, GREATEST(effective_date, $2::date) AS d, to_char(GREATEST(effective_date, $2::date),'YYYY-MM-DD') AS d_s, SUM(days) AS s
           FROM leave_ledger WHERE leave_type_id = $1 GROUP BY employee_id, GREATEST(effective_date, $2::date) HAVING SUM(days) <> 0 ORDER BY 1, 2`,
        [id, today],
      );
      for (const b of buckets) {
        const delta = new Decimal(conv(b["s"])!).minus(b["s"]);
        if (delta.isZero()) continue;
        await tx.query(
          `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, reason, created_by)
           VALUES ($1,$2,$3,$4,'unit_change',$5,'leave_type',$6,$7::date,$8,$9)`,
          [newId(), tenantId, b["employee_id"], id, delta.toFixed(2), changeId, b["d_s"], `${v.reason} (${type["unit"]} to ${v.unit}, ${hpd.toFixed(2)} hours a day)`, principal.userId],
        );
      }
      const balances = [...new Set(buckets.map((b) => b["employee_id"] as string))];
      // waiting requests are restated with the rest below, so they are decided in the new unit
      for (const p of await tx.query(`SELECT * FROM leave_policy WHERE leave_type_id = $1 AND deleted_at IS NULL`, [id])) {
        await tx.query(`UPDATE leave_policy SET days_per_period = $2, carry_over_max_days = $3, max_negative_days = $4, min_use_days = $6, convert_max_days = $7, updated_by = $5 WHERE id = $1`, [
          p["id"], conv(p["days_per_period"]), conv(p["carry_over_max_days"]), conv(p["max_negative_days"]), principal.userId, conv(p["min_use_days"]), conv(p["convert_max_days"])]);
      }
      await tx.query(`UPDATE leave_request SET days = GREATEST(round(days * $2::numeric, 2), 0.01), updated_by = $3 WHERE leave_type_id = $1`, [id, factor.toString(), principal.userId]);
      await tx.query(`UPDATE leave_type SET unit = $2, attachment_after = CASE WHEN attachment_after IS NULL THEN NULL ELSE GREATEST(round(attachment_after * $4::numeric, 2), 0.01) END, updated_by = $3 WHERE id = $1`, [id, v.unit, principal.userId, factor.toString()]);
      await recordAudit(tx, {
        tenantId, action: "leave_type.change_unit", entity: "leave_type", entityId: id, actorUserId: principal.userId, reason: v.reason,
        before: { unit: type["unit"] }, after: { unit: v.unit, hoursPerDay: hpd.toFixed(2), people: balances.length }, occurredAt: this.d.clock.now(),
      });
      return { unit: v.unit, converted: balances.length };
    });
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
    if (v.minUseAction === "forfeit" && v.minUseDays === undefined) throw fail(400, "validation_error", "Invalid request: minUseAction forfeit needs minUseDays.");
    if (v.convertMode === "on_request" && v.convertMaxDays === undefined) throw fail(400, "validation_error", "Invalid request: convertMode on_request needs convertMaxDays.");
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
                                   accrue_from, carry_over_max_days, carry_over_expiry_months, max_negative_days, created_by,
                                   min_use_days, min_use_action, convert_max_days, convert_mode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [id, tenantId, v.leaveTypeId, v.name, v.priority ?? 0, v.minTenureMonths ?? 0, v.employmentTypes ?? null, v.sexes ?? null, v.schedule, v.daysPerPeriod ?? null, v.daysRuleKey ?? null,
         v.accrueFrom, v.carryOverMaxDays ?? null, v.carryOverExpiryMonths ?? null, v.maxNegativeDays ?? "0", principal.userId,
         v.minUseDays ?? null, v.minUseAction ?? "remind", v.convertMaxDays ?? null, v.convertMode ?? "automatic"],
      );
      await recordAudit(tx, { tenantId, action: "leave_policy.create", entity: "leave_policy", entityId: id, actorUserId: principal.userId, after: { name: v.name, schedule: v.schedule, minUseDays: v.minUseDays ?? null, minUseAction: v.minUseAction ?? "remind", convertMaxDays: v.convertMaxDays ?? null, convertMode: v.convertMode ?? "automatic" }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  /**
   * Edits a policy (D342). The rules are the same as when it is created, judged on the policy as it will be after the change.
   * Accruals already posted stay as they are (one per person and period); the new amounts and dates apply to the periods not yet posted.
   */
  async updatePolicy(tenantId: string, principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    if (!isUuid(id)) throw notFound("Leave policy");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.query(`SELECT *, to_char(accrue_from,'YYYY-MM-DD') AS from_s FROM leave_policy WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!cur) throw notFound("Leave policy");
      this.manager(principal, tenantId);
      const v = parseWith(policyUpdateInput, input);
      if (Object.keys(v).length === 0) throw fail(400, "validation_error", "Invalid request: nothing to change.");
      if (v.accrueFrom !== undefined && !isDate(v.accrueFrom)) throw fail(400, "validation_error", "Invalid request: accrueFrom must be a real date like 2030-01-01.");
      // giving the amount one way clears the other, so switching between a fixed amount and a rule is one edit
      const changes: Record<string, unknown> = { ...v };
      if (v.daysPerPeriod != null && v.daysRuleKey === undefined) changes["daysRuleKey"] = null;
      if (v.daysRuleKey != null && v.daysPerPeriod === undefined) changes["daysPerPeriod"] = null;
      const after = (k: string, col: string): unknown => (k in changes ? changes[k] : cur[col]);
      if ((after("daysPerPeriod", "days_per_period") === null) === (after("daysRuleKey", "days_rule_key") === null)) {
        throw fail(400, "validation_error", "Invalid request: give either daysPerPeriod or daysRuleKey, not both and not neither.");
      }
      if (after("carryOverExpiryMonths", "carry_over_expiry_months") !== null && after("carryOverMaxDays", "carry_over_max_days") === null) throw fail(400, "validation_error", "Invalid request: carryOverExpiryMonths needs carryOverMaxDays.");
      if (after("minUseAction", "min_use_action") === "forfeit" && after("minUseDays", "min_use_days") === null) throw fail(400, "validation_error", "Invalid request: minUseAction forfeit needs minUseDays.");
      if (after("convertMode", "convert_mode") === "on_request" && after("convertMaxDays", "convert_max_days") === null) throw fail(400, "validation_error", "Invalid request: convertMode on_request needs convertMaxDays.");
      if (typeof changes["daysRuleKey"] === "string") {
        const [set] = await tx.query(`SELECT id FROM rule_set WHERE key = $1 AND deleted_at IS NULL`, [changes["daysRuleKey"]]);
        if (!set) throw fail(400, "invalid_rule_key", `There is no rule "${changes["daysRuleKey"]}" to take the entitlement from.`);
      }
      const vals: unknown[] = [id, principal.userId];
      const sets = Object.entries(changes).map(([k, val]) => (vals.push(val), `${POLICY_COLS[k]} = $${vals.length}${k === "accrueFrom" ? "::date" : ""}`));
      await tx.query(`UPDATE leave_policy SET ${sets.join(", ")}, updated_by = $2 WHERE id = $1`, vals);
      const before = Object.fromEntries(Object.keys(changes).map((k) => [k, k === "accrueFrom" ? cur["from_s"] : cur[POLICY_COLS[k]!]]));
      await recordAudit(tx, { tenantId, action: "leave_policy.update", entity: "leave_policy", entityId: id, actorUserId: principal.userId, before, after: changes, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  /** Retires a policy (D342): people it covered stop earning under it; their ledger and past accruals stay. */
  async removePolicy(tenantId: string, principal: Principal, id: string): Promise<{ id: string }> {
    if (!isUuid(id)) throw notFound("Leave policy");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.query(`SELECT name FROM leave_policy WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!cur) throw notFound("Leave policy");
      this.manager(principal, tenantId);
      await tx.query(`UPDATE leave_policy SET deleted_at = now(), updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "leave_policy.remove", entity: "leave_policy", entityId: id, actorUserId: principal.userId, before: { name: cur["name"] }, occurredAt: this.d.clock.now() });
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
        minUseDays: r["min_use_days"], minUseAction: r["min_use_action"], convertMaxDays: r["convert_max_days"], convertMode: r["convert_mode"],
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

  /** Changes a holiday's date, name, kind or source (D344). A date already taken by another holiday is refused. */
  async updateHoliday(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ id: string }> {
    if (!isUuid(id)) throw notFound("Holiday");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [h] = await tx.query(`SELECT *, to_char(holiday_date,'YYYY-MM-DD') AS date_s FROM holiday WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!h) throw notFound("Holiday");
      this.manager(principal, tenantId);
      const v = parseWith(holidayUpdateInput, input);
      if (Object.keys(v).length === 0) throw fail(400, "validation_error", "Invalid request: nothing to change.");
      if (v.date !== undefined) {
        if (!isDate(v.date)) throw fail(400, "validation_error", "Invalid request: date must be a real date like 2030-12-25.");
        if ((await tx.query(`SELECT 1 FROM holiday WHERE holiday_date = $1::date AND id <> $2 AND deleted_at IS NULL`, [v.date, id])).length > 0) throw fail(409, "duplicate_holiday", "There is already a holiday on that date.");
      }
      const cols: Record<string, string> = { date: "holiday_date", name: "name", dayType: "day_type", source: "source" };
      const vals: unknown[] = [id, principal.userId];
      const sets = Object.entries(v).map(([k, val]) => (vals.push(val), `${cols[k]} = $${vals.length}${k === "date" ? "::date" : ""}`));
      await tx.query(`UPDATE holiday SET ${sets.join(", ")}, updated_by = $2 WHERE id = $1`, vals);
      const before = Object.fromEntries(Object.keys(v).map((k) => [k, k === "date" ? h["date_s"] : h[cols[k]!]]));
      await recordAudit(tx, { tenantId, action: "holiday.update", entity: "holiday", entityId: id, actorUserId: principal.userId, before, after: v, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  /**
   * "Get latest holidays": adds the Philippine national holidays of a year from the Country Pack calendar (rule ph.holiday_type), which is
   * built from the official proclamations in inputs/holidays. It never overwrites: a date that already has a holiday is left alone, and so is
   * a date HR removed on purpose. It does not reach out to the internet; a newer proclamation (for example Eid'l Fitr 2027) arrives with a
   * newer Country Pack version, and this button then picks it up.
   */
  async syncNationalHolidays(tenantId: string, principal: Principal, input: unknown): Promise<{ year: number; added: number; alreadyThere: number; keptRemoved: number; source: string }> {
    this.manager(principal, tenantId);
    const { year } = parseWith(z.object({ year: z.number().int().min(2000).max(2100) }).strict(), input);
    const version = await this.d.rules.resolve(tenantId, "ph.holiday_type", `${year}-01-01`).catch((e: unknown) => {
      if (e instanceof DomainError && (e.code === "rule_not_found" || e.code === "no_effective_version")) {
        throw fail(404, "no_calendar", `No official holiday calendar for ${year} is loaded yet. Add the holidays by hand, or ask for a newer Country Pack once the proclamation is out.`);
      }
      throw e;
    });
    const rows = ((version.body.tables?.["calendar"] as { rows?: Array<{ key?: string; values: Record<string, string> }> } | undefined)?.rows ?? []).filter((r) => typeof r.key === "string" && r.key.startsWith(`${year}-`));
    if (version.effectiveFrom.slice(0, 4) !== String(year) || rows.length === 0) {
      throw fail(404, "no_calendar", `No official holiday calendar for ${year} is loaded yet. Add the holidays by hand, or ask for a newer Country Pack once the proclamation is out.`);
    }
    const kinds: Record<string, "regular_holiday" | "special_nonworking" | "special_working"> = { "1": "regular_holiday", "2": "special_nonworking", "3": "special_working" };
    const source = (`Country Pack (unverified): ` + (version.sourceRef ?? "").split(";;").map((s) => s.split("|")[1]?.trim()).filter(Boolean).join("; ")).slice(0, 300);
    return this.d.db.withTenant(tenantId, async (tx) => {
      let added = 0;
      let alreadyThere = 0;
      let keptRemoved = 0;
      for (const r of rows) {
        const date = r.key as string;
        const kind = kinds[r.values["type"] ?? ""];
        if (!kind || !isDate(date)) continue;
        const [existing] = await tx.query(`SELECT deleted_at FROM holiday WHERE holiday_date = $1::date ORDER BY (deleted_at IS NULL) DESC LIMIT 1`, [date]);
        if (existing) {
          if (existing["deleted_at"] === null) alreadyThere += 1;
          else keptRemoved += 1;
          continue;
        }
        const id = newId();
        await tx.query(`INSERT INTO holiday (id, tenant_id, holiday_date, name, day_type, source, created_by) VALUES ($1,$2,$3::date,$4,$5,$6,$7)`, [id, tenantId, date, PH_HOLIDAY_NAMES[date] ?? "National holiday (see the proclamation)", kind, source, principal.userId]);
        await recordAudit(tx, { tenantId, action: "holiday.create", entity: "holiday", entityId: id, actorUserId: principal.userId, after: { date, dayType: kind, via: "national_calendar" }, occurredAt: this.d.clock.now() });
        added += 1;
      }
      return { year, added, alreadyThere, keptRemoved, source };
    });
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
  private async scheduleDays(tx: Tx, employeeId: string, start: string, end: string): Promise<Map<string, LeaveDay>> {
    const [setting] = await tx.query(`SELECT rest_days FROM leave_setting WHERE deleted_at IS NULL`);
    const tenantRest = (setting?.["rest_days"] as number[] | undefined) ?? [0, 6];
    const hol = await tx.query(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, day_type FROM holiday WHERE deleted_at IS NULL AND holiday_date BETWEEN $1::date AND $2::date`, [start, end]);
    const off = new Set(hol.filter((h) => h["day_type"] !== "special_working").map((h) => h["d"] as string));
    const shiftCols = `s.id, s.kind, s.start_min, s.end_min, s.break_min, s.required_min, s.rest_days`;
    const roster = new Map(
      (await tx.query(
        `SELECT to_char(r.work_date,'YYYY-MM-DD') AS d, r.shift_id, ${shiftCols} FROM roster_entry r LEFT JOIN shift s ON s.id = r.shift_id AND s.tenant_id = r.tenant_id
          WHERE r.employee_id = $1 AND r.deleted_at IS NULL AND r.work_date BETWEEN $2::date AND $3::date`, [employeeId, start, end])).map((r) => [r["d"] as string, r]),
    );
    const assignments = await tx.query(
      `SELECT to_char(a.effective_from,'YYYY-MM-DD') AS from_s, to_char(a.effective_to,'YYYY-MM-DD') AS to_s, ${shiftCols}
         FROM shift_assignment a JOIN shift s ON s.id = a.shift_id AND s.deleted_at IS NULL
        WHERE a.employee_id = $1 AND a.deleted_at IS NULL AND daterange(a.effective_from, a.effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [employeeId, start, end],
    );
    const groups = await tx.query(
      `SELECT to_char(m.effective_from,'YYYY-MM-DD') AS from_s, to_char(m.effective_to,'YYYY-MM-DD') AS to_s, g.hours_per_day
         FROM pay_group_member m JOIN pay_group g ON g.id = m.pay_group_id AND g.tenant_id = m.tenant_id
        WHERE m.employee_id = $1 AND m.deleted_at IS NULL AND daterange(m.effective_from, m.effective_to, '[]') && daterange($2::date, $3::date, '[]')`,
      [employeeId, start, end],
    );
    const within = (x: Row, d: string) => x["from_s"] <= d && (x["to_s"] === null || x["to_s"] >= d);
    const out = new Map<string, LeaveDay>();
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const rost = roster.get(d);
      const a = assignments.find((x) => within(x, d));
      const s: Row | undefined = rost ? (rost["shift_id"] ? rost : undefined) : a;
      const works = rost ? rost["shift_id"] !== null : !(((a?.["rest_days"] as number[] | null | undefined) ?? tenantRest).includes(weekday(d)));
      const g = groups.find((x) => within(x, d));
      const lengthMin = s
        ? s["kind"] === "flexible" ? (s["required_min"] as number) : (s["end_min"] as number) - (s["start_min"] as number) - (s["break_min"] as number)
        : g ? new Decimal(g["hours_per_day"]).times(60).round().toNumber() : null;
      out.set(d, { works, holiday: off.has(d), shift: s ? { kind: s["kind"], startMin: s["start_min"], endMin: s["end_min"] } : null, lengthMin });
    }
    return out;
  }

  /**
   * What a request takes, in the type's unit (D270), and what it is worth in days for the approval conditions ("more than N days").
   * Days types count days as before. Hours types: a time window on one day counts the window's minutes (inside the fixed shift, at most
   * the day's paid minutes); whole or half days count each counted day's paid minutes. The length of a day comes from the person's shift,
   * else their pay group; with neither, an hours request for whole days is refused (no default day length exists in the code).
   */
  private async amountOf(tx: Tx, employeeId: string, type: Row, start: string, end: string, dayPart: string, times: { start: string; end: string } | null):
    Promise<{ amount: Decimal; dayEquivalent: Decimal | null; window: [number, number] | null; days: Map<string, LeaveDay> }> {
    const days = await this.scheduleDays(tx, employeeId, start, end);
    const counted = (d: string): boolean => type["day_count"] === "calendar" || (days.get(d)!.works && !days.get(d)!.holiday);
    const dates: string[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) if (counted(d)) dates.push(d);
    const half = dayPart !== "full";
    if (type["unit"] !== "hours") {
      const n = type["day_count"] === "calendar" && !half ? daysBetween(start, end) + 1 : half ? (dates.length > 0 ? 0.5 : 0) : dates.length;
      const amount = new Decimal(n);
      return { amount, dayEquivalent: amount, window: null, days };
    }
    if (times) {
      const day = days.get(start)!;
      if (!counted(start)) return { amount: new Decimal(0), dayEquivalent: new Decimal(0), window: null, days };
      let s = toMin(times.start);
      let e = toMin(times.end);
      const sh = day.shift?.kind === "fixed" ? day.shift : null;
      if (sh && sh.endMin > 1440 && s < sh.startMin) s += 1440; // a night shift: a time before its start is the next morning
      if (e <= s) e += 1440;
      if (e - s > 1440) throw fail(400, "validation_error", "Invalid request: the time window is longer than a day.");
      if (sh && (s < sh.startMin || e > sh.endMin)) {
        throw fail(400, "outside_shift", `Pick a time inside the shift that day (${toHHMM(sh.startMin)} to ${toHHMM(sh.endMin)}).`);
      }
      const minutes = day.lengthMin !== null ? Math.min(e - s, day.lengthMin) : e - s;
      return {
        amount: new Decimal(minutes).div(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        dayEquivalent: day.lengthMin ? new Decimal(minutes).div(day.lengthMin).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : null,
        window: [s, e], days,
      };
    }
    let minutes = 0;
    for (const d of dates) {
      const len = days.get(d)!.lengthMin;
      if (len === null) throw fail(422, "day_length_unknown", `There is no shift or pay group for ${d} to tell how many hours the day is. Pick a time window instead, or ask HR to assign a shift.`);
      minutes += half ? len / 2 : len;
    }
    if (half && dates.length === 0) minutes = 0;
    return {
      amount: new Decimal(minutes).div(60).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      dayEquivalent: new Decimal(half ? (dates.length > 0 ? 0.5 : 0) : dates.length), window: null, days,
    };
  }

  /** Whether a person already has leave waiting or approved that overlaps the dates (and, on one day, the part of the day) asked. */
  private async overlapping(tx: Tx, employeeId: string, exceptId: string | null, start: string, end: string, mine: { day_part: string; start_min: number | null; end_min: number | null }, days: Map<string, LeaveDay>): Promise<boolean> {
    const others = await tx.query(
      `SELECT day_part, start_min, end_min, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e FROM leave_request
        WHERE employee_id = $1 AND ($4::uuid IS NULL OR id <> $4) AND status IN ('pending','approved') AND deleted_at IS NULL AND start_date <= $3::date AND end_date >= $2::date`,
      [employeeId, start, end, exceptId],
    );
    const single = start === end;
    return others.some((o) => !(single && o["s"] === o["e"]) || clashes(windowOf(mine, days.get(start)), windowOf(o as never, days.get(start))));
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

  /**
   * Checks and virus-scans the files sent with a request before anything is written (D322): at most three, 3 MB each, PDF, PNG, JPEG or
   * .docx, content matching its type. Scanning happens outside the transaction, like every other upload.
   */
  private async prepareFiles(tenantId: string, principal: Principal, input: unknown): Promise<Array<ReturnType<typeof checkUploadedFile> & { scan: "clean" | "skipped" }>> {
    const raw = (input as { attachments?: unknown } | null | undefined)?.attachments;
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw fail(400, "validation_error", "Invalid request: attachments must be a list of files.");
    if (raw.length === 0) return [];
    if (raw.length > MAX_ATTACHMENTS) throw fail(422, "too_many_files", `A request can have at most ${MAX_ATTACHMENTS} files.`);
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now, so files cannot be attached.");
    const out: Array<ReturnType<typeof checkUploadedFile> & { scan: "clean" | "skipped" }> = [];
    for (const a of raw) {
      const file = checkUploadedFile((a ?? {}) as Row, MAX_ATTACHMENT_BYTES);
      let scan: "clean" | "skipped" = "skipped";
      if (this.d.scanner) {
        let result;
        try {
          result = await this.d.scanner.scan(file.bytes);
        } catch {
          throw fail(503, "scan_unavailable", "The file could not be scanned right now, so it was not accepted. Try again shortly.");
        }
        if (!result.clean) {
          await this.d.db.withTenant(tenantId, (tx) =>
            recordAudit(tx, { tenantId, action: "leave_request_file.rejected_malware", entity: "leave_request", entityId: tenantId, actorUserId: principal.userId, after: { signature: result.signature ?? "unknown" }, occurredAt: this.d.clock.now() }),
          );
          throw fail(422, "malware_detected", "The file was rejected because it appears to contain malware.");
        }
        scan = result.skipped ? "skipped" : "clean";
      }
      out.push({ ...file, scan });
    }
    return out;
  }

  /** Encrypts and stores the files of a request, inside the filing transaction, so a request and its files exist together or not at all. */
  private async storeFiles(tx: Tx, tenantId: string, principal: Principal, requestId: string, files: Array<ReturnType<typeof checkUploadedFile> & { scan: "clean" | "skipped" }>): Promise<void> {
    for (const f of files) {
      const fid = newId();
      const sealed = await this.d.cipher!.encrypt(tenantId, f.bytes, `leave_request_file.${fid}`, tx);
      const key = `tenants/${tenantId}/leave/${requestId}/${fid}`;
      await this.d.storage!.put(key, sealed, "application/octet-stream");
      await tx.query(
        `INSERT INTO leave_request_file (id, tenant_id, request_id, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [fid, tenantId, requestId, key, f.bytes.length, createHash("sha256").update(f.bytes).digest("hex"), f.contentType, f.filename, f.scan, principal.userId],
      );
    }
  }

  /** Adds each request's file list (names only, never the bytes) to its view. */
  private async withFiles(tx: Tx, views: RequestView[]): Promise<RequestView[]> {
    if (views.length === 0) return views;
    const rows = await tx.query(
      `SELECT id, request_id, original_name, content_type, size_bytes FROM leave_request_file WHERE request_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY created_at, id`,
      [views.map((v) => v.id)],
    );
    for (const v of views) {
      v.attachments = rows.filter((f) => f["request_id"] === v.id).map((f) => ({ id: f["id"], fileName: f["original_name"], contentType: f["content_type"], sizeBytes: Number(f["size_bytes"]) }));
    }
    return views;
  }

  /** Opens one attached file for whoever may read the request. Anyone but the person who filed it is logged. */
  async downloadFile(tenantId: string, principal: Principal, fileId: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now.");
    if (!isUuid(fileId)) throw notFound("File");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [f] = await tx.query(`SELECT * FROM leave_request_file WHERE id = $1 AND deleted_at IS NULL`, [fileId]);
      if (!f) throw notFound("File");
      const r = await this.loadRequest(tx, f["request_id"]).catch(() => null);
      if (!r) throw notFound("File");
      const scope = await loadScope(tx, principal, this.today());
      if (!this.can(principal, "leave.read", this.employeeOf(r), scope)) throw notFound("File");
      const sealed = await this.d.storage!.get(f["storage_key"]);
      const bytes = Buffer.from(await this.d.cipher!.decrypt(tenantId, sealed, `leave_request_file.${f["id"]}`, tx));
      if (createHash("sha256").update(bytes).digest("hex") !== f["sha256"]) throw fail(500, "integrity_failure", "The stored file failed its integrity check.");
      if (r["emp_user_id"] !== principal.userId) {
        await tx.query(
          `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,'leave_request_file',$5,$6,$7,$8)`,
          [newId(), tenantId, principal.userId, principal.roles.join(","), fileId, ["document"], "Leave attachment opened", this.d.clock.now()],
        );
      }
      return { bytes, fileName: f["original_name"], contentType: f["content_type"] };
    });
  }

  async request(tenantId: string, principal: Principal, input: unknown): Promise<RequestView> {
    this.anyone(principal, tenantId);
    const files = await this.prepareFiles(tenantId, principal, input);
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
      if ((v.startTime === undefined) !== (v.endTime === undefined)) throw fail(400, "validation_error", "Invalid request: give both startTime and endTime, or neither.");
      const times = v.startTime !== undefined && v.endTime !== undefined ? { start: v.startTime, end: v.endTime } : null;
      if (times && type["unit"] !== "hours") throw fail(400, "validation_error", "Invalid request: a time window is only for leave counted in hours.");
      if (times && (v.startDate !== v.endDate || dayPart !== "full")) throw fail(400, "validation_error", "Invalid request: a time window is on one day, without a half day.");
      if (v.startDate < emp["hired_s"]) throw fail(400, "validation_error", "Invalid request: the leave starts before the hire date.");

      const unit = type["unit"] as string;
      const { amount, dayEquivalent, window, days: sched } = await this.amountOf(tx, emp["id"], type, v.startDate, v.endDate, dayPart, times);
      if (amount.lte(0)) throw fail(400, "no_working_days", times ? "That time is not on a working day." : "That period has no working days to take leave on.");

      // the offset type is earned from overtime, so it needs no policy: what was earned is what can be taken, never more (D270)
      const offsetType = type["earned_from_overtime"] === true;
      const policies = (await this.policyRows(tx)).filter((p) => p["leave_type_id"] === type["id"]);
      const policy = this.winner(policies, { ...emp, __typeId: type["id"] }, await this.employmentTypeOn(tx, emp["id"], v.startDate), v.startDate);
      if (!policy && !offsetType) throw fail(422, "no_leave_policy", "No leave policy covers this person for that leave type.");

      // what the company decided for this type (D322): no file, a file if the person wants, or a file always
      const mode = type["attachment"] as AttachmentMode;
      if (files.length > 0 && mode === "off") throw fail(422, "attachment_not_allowed", `${type["name"]} does not take attachments.`);
      // "required" can be limited to longer requests (D323); the amount is in the type's own unit
      const needed = mode === "required" && (type["attachment_after"] === null || amount.gt(type["attachment_after"]));
      if (needed && files.length === 0) {
        const ok = v.documentId && isUuid(v.documentId) ? await tx.query(`SELECT 1 FROM document WHERE id = $1 AND employee_id = $2 AND deleted_at IS NULL`, [v.documentId, emp["id"]]) : [];
        if (ok.length === 0) throw fail(422, "document_required", type["attachment_after"] === null ? `${type["name"]} needs a supporting file. Attach one to your request.` : `${type["name"]} over ${dec2(type["attachment_after"])} ${unitWord(unit)} needs a supporting file. Attach one to your request.`);
      }

      // D338: filed after the leave began counts as filed late past the type's threshold (or the company default); the approver sees it,
      // and past the type's limit, if it has one, late filing is refused
      const lateDays = Math.max(0, Math.round((Date.parse(this.today()) - Date.parse(v.startDate)) / 86_400_000));
      const lateAfter: number = type["late_after_days"] ?? (await hrPolicyIn(tx)).leaveLateAfterDays;
      if (type["late_max_days"] !== null && lateDays > type["late_max_days"]) {
        throw fail(422, "filed_too_late", `${type["name"]} can be filed at most ${type["late_max_days"]} day${type["late_max_days"] === 1 ? "" : "s"} after it began; this is ${lateDays} days. Ask HR.`);
      }
      const filedLate = lateDays > lateAfter;

      const mine = { day_part: dayPart, start_min: window?.[0] ?? null, end_min: window?.[1] ?? null };
      if (await this.overlapping(tx, emp["id"], null, v.startDate, v.endDate, mine, sched)) {
        throw fail(409, "overlapping_leave", "You already have leave waiting or approved on some of those days.");
      }

      const [pub] = await tx.query(`SELECT 1 FROM workflow_definition WHERE key = 'leave_request' AND status = 'published'`);
      if (!pub) throw fail(409, "leave_workflow_missing", "Leave approval has not been set up for this company yet.");

      const [ledger] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`, [emp["id"], type["id"]]);
      const [pend] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_request WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'pending' AND deleted_at IS NULL`, [emp["id"], type["id"]]);
      const after = new Decimal(ledger!["s"]).minus(pend!["s"]).minus(amount);
      const maxNegative = offsetType || !policy ? new Decimal(0) : new Decimal(policy["max_negative_days"]);
      if (after.lt(maxNegative.neg())) {
        throw fail(422, "insufficient_balance", `Not enough leave: ${dec2(new Decimal(ledger!["s"]).minus(pend!["s"]))} ${unitWord(unit)} available, ${dec2(amount)} requested.`);
      }

      const id = newId();
      await tx.query(
        `INSERT INTO leave_request (id, tenant_id, employee_id, leave_type_id, start_date, end_date, day_part, days, start_min, end_min, reason, document_id, status, created_by, filed_late, late_days)
         VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11,$12,'pending',$13,$14,$15)`,
        [id, tenantId, emp["id"], type["id"], v.startDate, v.endDate, dayPart, amount.toFixed(2), mine.start_min, mine.end_min, v.reason ?? null, v.documentId ?? null, principal.userId, filedLate, lateDays > 0 ? lateDays : null],
      );
      // the approval conditions speak in days ("more than 5 days"), so an hours request carries what it is worth in days; when that is
      // unknown (no shift and no pay group) it is left out and a condition on it makes its step required (fail closed, D31)
      const inst = await this.d.workflow.submit(tx, {
        tenantId, definitionKey: "leave_request", entityType: "leave_request", entityId: id, requesterUserId: principal.userId,
        payload: {
          ...(dayEquivalent !== null ? { days: dayEquivalent.toNumber() } : {}), ...(unit === "hours" ? { hours: amount.toNumber() } : {}),
          unit, leaveType: type["code"], employeeId: emp["id"], startDate: v.startDate, endDate: v.endDate, ...(filedLate ? { filedLate: true, lateDays } : {}),
          ...(times ? { startTime: toHHMM(mine.start_min!), endTime: toHHMM(mine.end_min!) } : {}),
        },
      });
      await tx.query(`UPDATE leave_request SET workflow_instance_id = $2 WHERE id = $1`, [id, inst.id]);
      await this.storeFiles(tx, tenantId, principal, id, files);
      await recordAudit(tx, {
        tenantId, action: "leave_request.create", entity: "leave_request", entityId: id, actorUserId: principal.userId,
        after: { leaveType: type["code"], startDate: v.startDate, endDate: v.endDate, days: amount.toFixed(2), unit, ...(filedLate ? { filedLate: true, lateDays } : {}), ...(files.length ? { files: files.length } : {}), ...(times ? { startTime: times.start, endTime: times.end } : {}) }, occurredAt: this.d.clock.now(),
      });
      return (await this.withFiles(tx, [requestView((await tx.query(`${requestSql} WHERE r.id = $1`, [id]))[0]!)]))[0]!;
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
      return (await this.withFiles(tx, [requestView(r)]))[0]!;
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
      return { items: await this.withFiles(tx, rows.filter((r) => this.can(principal, "leave.read", this.employeeOf(r), scope)).map(requestView).slice(0, 200)) };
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
    const today = this.today();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadRequest(tx, id, true); // first, so another tenant's id is a 404 whatever the body says (AC-01)
      if (b.to !== "approved" && b.to !== "rejected") throw fail(400, "validation_error", "Invalid request: to must be approved or rejected.");
      if (typeof b.reason !== "string" || b.reason.trim().length === 0 || b.reason.length > 500) throw fail(400, "reason_required", "Give a reason for changing the decision (up to 500 characters).");
      const to = b.to;
      const reason = b.reason.trim();
      if (!["approved", "rejected"].includes(r["status"])) throw fail(409, "not_decided", `A ${r["status"]} request cannot be changed.`);
      if (!(r["start_s"] > today)) throw fail(409, "day_passed", "This leave has started or passed, so the decision can no longer be changed here. HR can still cancel approved leave.");
      if (!r["workflow_instance_id"]) throw fail(409, "not_decided", "This request has no approval to change.");
      const entries = new Set((await tx.query(`SELECT entry_type FROM leave_ledger WHERE ref_type = 'leave_request' AND ref_id = $1`, [id])).map((x) => x["entry_type"] as string));
      if (to === "rejected" && entries.has("reversal")) throw fail(409, "already_changed", "The days of this leave were already given back once. Ask the employee to file it again if needed.");
      if (to === "approved" && entries.has("use")) throw fail(409, "already_changed", "This leave was already approved once and then declined. Ask the employee to file it again.");
      if (to === "approved") {
        const sched = await this.scheduleDays(tx, r["employee_id"], r["start_s"], r["start_s"]);
        if (await this.overlapping(tx, r["employee_id"], id, r["start_s"], r["end_s"], r as never, sched)) {
          throw fail(409, "overlapping_leave", "The employee now has other leave waiting or approved on some of those days.");
        }
        const [type] = await tx.query(`SELECT earned_from_overtime FROM leave_type WHERE id = $1`, [r["leave_type_id"]]);
        const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s FROM employee WHERE id = $1`, [r["employee_id"]]);
        const policies = (await this.policyRows(tx)).filter((p) => p["leave_type_id"] === r["leave_type_id"]);
        const policy = this.winner(policies, { ...emp, __typeId: r["leave_type_id"] }, await this.employmentTypeOn(tx, r["employee_id"], r["start_s"]), r["start_s"]);
        const [ledger] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`, [r["employee_id"], r["leave_type_id"]]);
        const [pend] = await tx.query(`SELECT COALESCE(SUM(days), 0) AS s FROM leave_request WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'pending' AND deleted_at IS NULL`, [r["employee_id"], r["leave_type_id"]]);
        const after = new Decimal(ledger!["s"]).minus(pend!["s"]).minus(r["days"]);
        const maxNegative = type?.["earned_from_overtime"] ? 0 : policy?.["max_negative_days"] ?? 0;
        if (after.lt(new Decimal(maxNegative).neg())) {
          throw fail(422, "insufficient_balance", `Not enough leave: ${dec2(new Decimal(ledger!["s"]).minus(pend!["s"]))} ${unitWord(r["type_unit"])} available, ${dec2(r["days"])} needed.`);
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
        `SELECT t.id, t.code, t.name, t.unit, t.earned_from_overtime, t.attachment, t.attachment_after,
                COALESCE((SELECT SUM(l.days) FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id AND l.effective_date <= $2::date), 0) AS bal,
                COALESCE((SELECT SUM(l.days) FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id), 0) AS total,
                COALESCE((SELECT SUM(r.days) FROM leave_request r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL), 0) AS pend
           FROM leave_type t WHERE t.deleted_at IS NULL
            AND (EXISTS (SELECT 1 FROM leave_ledger l WHERE l.employee_id = $1 AND l.leave_type_id = t.id)
              OR EXISTS (SELECT 1 FROM leave_request r WHERE r.employee_id = $1 AND r.leave_type_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL)
              -- someone whose overtime can become offset sees the offset type even before they have earned any (D270)
              OR (t.earned_from_overtime AND t.active AND EXISTS (SELECT 1 FROM employee e WHERE e.id = $1 AND e.overtime_handling <> 'paid')))
          ORDER BY t.code`,
        [employeeId, date],
      );
      return {
        employeeId, asOf: date,
        balances: rows.map((r) => ({
          leaveTypeId: r["id"], code: r["code"], name: r["name"], unit: r["unit"], earnedFromOvertime: r["earned_from_overtime"], attachment: r["attachment"], attachmentAfter: r["attachment_after"] === null ? null : dec2(r["attachment_after"]),
          balance: dec2(r["bal"]), pending: dec2(r["pend"]), available: dec2(new Decimal(r["total"]).minus(r["pend"])),
        })),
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
      const eff = v.effectiveDate ?? this.today();
      if (!isDate(eff)) throw fail(400, "validation_error", "Invalid request: effectiveDate must be a real date.");
      if (!isUuid(v.leaveTypeId)) throw notFound("Leave type");
      const [type] = await tx.query(`SELECT id, unit FROM leave_type WHERE id = $1 AND deleted_at IS NULL`, [v.leaveTypeId]);
      if (!type) throw notFound("Leave type");
      // the amount is in the type's unit (D270): up to a year of days, or a year of hours
      const cap = type["unit"] === "hours" ? 365 * 24 : 365;
      if (days.isZero() || days.abs().gt(cap)) throw fail(400, "validation_error", `Invalid request: days must be a non-zero number up to ${cap} (${unitWord(type["unit"])}).`);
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
          dayPart: r["day_part"], days: dec2(r["days"]), unit: r["type_unit"], startTime: r["start_min"] === null ? null : toHHMM(r["start_min"]),
          endTime: r["end_min"] === null ? null : toHHMM(r["end_min"]), status: r["status"],
        })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The daily job: accrual, year-end expiry, expiry of carried days. All idempotent (a period key per entry).
  // ---------------------------------------------------------------------------------------------------------------

  /** Every active customer tenant; per-tenant failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<RunResult & { tenants: number; reminders: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: tenants.length, accrued: 0, expired: 0, carriedExpired: 0, reminders: 0, errors: [] as string[] };
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.runDaily(t["id"]);
        total.accrued += r.accrued;
        total.expired += r.expired;
        total.carriedExpired += r.carriedExpired;
        total.reminders += await this.sweepMinUse(t["id"]);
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

  /** Days of a type used in a calendar year: approved use less reversals, by the date of the leave (D340). */
  private async usedInYear(tx: Tx, employeeId: string, typeId: string, year: number): Promise<Decimal> {
    const [r] = await tx.query(
      `SELECT COALESCE(SUM(days), 0) AS s FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 AND entry_type IN ('use','reversal') AND effective_date >= $3::date AND effective_date <= $4::date`,
      [employeeId, typeId, `${year}-01-01`, `${year}-12-31`],
    );
    return new Decimal(r!["s"]).neg();
  }

  /** The days still to be used to meet a policy's requirement, never more than the balance (nobody must use days they do not have). */
  private shortfall(required: Decimal.Value, used: Decimal, balance: Decimal): Decimal {
    return Decimal.max(0, Decimal.min(new Decimal(required).minus(used), balance));
  }

  /**
   * Year end, on 1 January (D340): first the unused part of the days a policy requires to be used is forfeited (policies set to forfeit, never
   * more than the balance), then whatever is above the carry-over cap expires. A policy with neither never expires anything. A policy that
   * pays unused days in cash waits for the payroll run that closes the year to be locked (or the company's wait, 45 days unless changed in HR
   * policy, D344) so the cash conversion is not pre-empted.
   */
  private async yearEnd(tx: Tx, tenantId: string, day: string, policies: Row[], employees: Row[]): Promise<number> {
    let n = 0;
    const wait = (await hrPolicyIn(tx)).leaveCashWaitDays;
    for (const p of policies) {
      const forfeit = p["min_use_action"] === "forfeit" && p["min_use_days"] !== null;
      if (p["carry_over_max_days"] === null && !forfeit) continue;
      const cap = p["carry_over_max_days"] === null ? null : new Decimal(p["carry_over_max_days"]);
      for (let y = parts(p["from_s"])[0]; `${y + 1}-01-01` <= day; y++) {
        const jan1 = `${y + 1}-01-01`;
        if (jan1 <= p["from_s"]) continue;
        if (p["convert_max_days"] !== null && day < addDays(jan1, wait)) {
          const [closed] = await tx.query(
            `SELECT 1 FROM payroll_run WHERE status IN ('locked', 'paid', 'posted') AND deleted_at IS NULL AND period_end >= $1::date AND period_end < $2::date LIMIT 1`,
            [`${y}-12-31`, addDays(jan1, Math.max(wait, 31))],
          );
          if (!closed) continue;
        }
        for (const emp of employees) {
          if (emp["hired_s"] > `${y}-12-31` || (emp["sep_s"] && emp["sep_s"] < jan1)) continue;
          const picked = this.winner(policies, { ...emp, __typeId: p["leave_type_id"] }, await this.employmentTypeOn(tx, emp["id"], `${y}-12-31`), `${y}-12-31`);
          if (!picked || picked["id"] !== p["id"]) continue;
          let bal = await this.balanceAt(tx, emp["id"], p["leave_type_id"], jan1);
          const post = async (amount: Decimal, key: string): Promise<number> =>
            (
              await tx.query(
                `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date, period_key)
                 VALUES ($1,$2,$3,$4,'expiry',$5,'leave_policy',$6,$7::date,$8)
                 ON CONFLICT (tenant_id, employee_id, leave_type_id, entry_type, period_key) WHERE period_key IS NOT NULL DO NOTHING RETURNING id`,
                [newId(), tenantId, emp["id"], p["leave_type_id"], amount.neg().toFixed(2), p["id"], jan1, key],
              )
            ).length;
          if (forfeit && bal.gt(0)) {
            const short = this.shortfall(p["min_use_days"], await this.usedInYear(tx, emp["id"], p["leave_type_id"], y), bal);
            if (short.gt(0)) {
              n += await post(short, `mu:${y}`);
              bal = bal.minus(short);
            }
          }
          if (cap !== null) {
            const excess = bal.minus(cap);
            if (excess.gt(0)) n += await post(excess, `ye:${y}`);
          }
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

  // ---------------------------------------------------------------------------------------------------------------
  // Mandatory use of leave and cash conversion at year end (D340)
  // ---------------------------------------------------------------------------------------------------------------

  /** Everyone a policy with a required number of days applies to, with what they were granted, used and still have to use in the year. */
  private async minUseRows(tx: Tx, year: number, asOf: string): Promise<MinUseRow[]> {
    const policies = await this.policyRows(tx);
    const withRule = policies.filter((p) => p["min_use_days"] !== null);
    if (withRule.length === 0) return [];
    const employees = await this.employeeRows(tx, "AND status IN ('active', 'on_leave')");
    const types = new Map<string, Row>((await tx.query(`SELECT id, name, unit FROM leave_type WHERE deleted_at IS NULL`)).map((t) => [t["id"] as string, t]));
    const yearEnd = `${year}-12-31`;
    const upTo = asOf < yearEnd ? asOf : yearEnd;
    const out: MinUseRow[] = [];
    for (const p of withRule) {
      const type = types.get(p["leave_type_id"]);
      if (!type) continue;
      for (const emp of employees) {
        if (emp["hired_s"] > yearEnd || (emp["sep_s"] && emp["sep_s"] < `${year}-01-01`)) continue;
        const picked = this.winner(policies, { ...emp, __typeId: p["leave_type_id"] }, await this.employmentTypeOn(tx, emp["id"], yearEnd), yearEnd);
        if (!picked || picked["id"] !== p["id"]) continue;
        const [g] = await tx.query(
          `SELECT COALESCE(SUM(days) FILTER (WHERE entry_type = 'accrual' AND effective_date >= $3::date AND effective_date <= $4::date), 0) AS granted,
                  COALESCE(SUM(days) FILTER (WHERE effective_date <= $5::date), 0) AS bal FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`,
          [emp["id"], p["leave_type_id"], `${year}-01-01`, yearEnd, upTo],
        );
        const used = await this.usedInYear(tx, emp["id"], p["leave_type_id"], year);
        const balance = new Decimal(g!["bal"]);
        out.push({
          employeeId: emp["id"], employeeNo: emp["employee_no"], name: `${emp["first_name"]} ${emp["last_name"]}`, userId: emp["user_id"] ?? null,
          leaveTypeId: p["leave_type_id"], leaveType: type["name"], unit: type["unit"], policyId: p["id"], policyName: p["name"], action: p["min_use_action"],
          granted: dec2(g!["granted"]), used: dec2(used), required: dec2(p["min_use_days"]), balance: dec2(balance), shortfall: dec2(this.shortfall(p["min_use_days"], used, balance)), deadline: yearEnd,
        });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.leaveType.localeCompare(b.leaveType));
  }

  /** The same list inside a caller's transaction (the report reads it this way). */
  minUseRowsIn(tx: Tx, year: number, asOf: string): Promise<MinUseRow[]> {
    return this.minUseRows(tx, year, asOf);
  }

  /** Who still has to use leave this year to meet their policy's requirement (HR). */
  async minUseStatus(tenantId: string, principal: Principal, o: { year?: unknown; onlyShort?: unknown; asOf?: unknown } = {}): Promise<{ year: number; deadline: string; items: MinUseRow[] }> {
    this.manager(principal, tenantId);
    const today = this.today();
    const year = o.year === undefined || o.year === "" ? Number(today.slice(0, 4)) : Number(o.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) throw fail(400, "validation_error", "year must be a year like 2030.");
    const asOf = o.asOf === undefined || o.asOf === "" ? today : o.asOf;
    if (!isDate(asOf)) throw fail(400, "validation_error", "asOf must be a real date like 2030-03-04.");
    const items = await this.d.db.withTenant(tenantId, (tx) => this.minUseRows(tx, year, asOf));
    const onlyShort = o.onlyShort === true || o.onlyShort === "true";
    return { year, deadline: `${year}-12-31`, items: onlyShort ? items.filter((i) => new Decimal(i.shortfall).gt(0)) : items };
  }

  /**
   * Raises "leave to be used" for each person with days still to use, once a year, when the company's number of days before 31 December is
   * reached (setting, 0 = off). To the person and HR. Idempotent: one message per person, type and year.
   */
  async sweepMinUse(tenantId: string): Promise<number> {
    const outbox = this.d.outbox;
    if (!outbox) return 0;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const lead = (await hrPolicyIn(tx)).leaveMinUseReminderDays;
      if (lead === 0) return 0;
      const today = this.today();
      const year = Number(today.slice(0, 4));
      const daysLeft = Math.round((Date.parse(`${year}-12-31`) - Date.parse(today)) / 86_400_000);
      if (daysLeft > lead) return 0;
      let raised = 0;
      for (const r of await this.minUseRows(tx, year, today)) {
        if (new Decimal(r.shortfall).lte(0)) continue;
        const dedupeKey = `minuse:${r.employeeId}:${r.leaveTypeId}:${year}`;
        if ((await tx.query(`SELECT 1 FROM outbox WHERE dedupe_key = $1`, [dedupeKey])).length > 0) continue;
        await outbox.enqueue(tx, {
          tenantId, topic: "leave.min_use_reminder", dedupeKey,
          payload: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, year, required: r.required, used: r.used, shortfall: r.shortfall, deadline: r.deadline, daysLeft, unit: r.unit },
        });
        raised++;
      }
      return raised;
    });
  }

  /** Whoever may record a cash-conversion request for this person: leave managers, or the person for themself. */
  private async electionActor(tx: Tx, principal: Principal, tenantId: string, employeeId: string): Promise<Row> {
    if (!isUuid(employeeId)) throw notFound("Employee");
    const [emp] = await tx.query(`SELECT * FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!emp) throw notFound("Employee");
    const isManager = authorize(principal, "leave.manage", { tenantId }).allowed;
    if (!isManager && !(emp["user_id"] && emp["user_id"] === principal.userId)) throw forbidden();
    return emp;
  }

  /** The cash-conversion requests of a year (convert mode on request): all of them for HR, only their own for anyone else. */
  async listConversionElections(tenantId: string, principal: Principal, o: { year?: unknown; employeeId?: unknown } = {}): Promise<{ items: Array<Record<string, unknown>> }> {
    const year = o.year === undefined || o.year === "" ? null : Number(o.year);
    if (year !== null && (!Number.isInteger(year) || year < 2000 || year > 2200)) throw fail(400, "validation_error", "year must be a year like 2030.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      let employeeId: string | null = null;
      if (o.employeeId !== undefined && o.employeeId !== "") {
        employeeId = String(o.employeeId);
        await this.electionActor(tx, principal, tenantId, employeeId);
      } else this.manager(principal, tenantId);
      const rows = await tx.query(
        `SELECT e.*, t.name AS type_name, t.unit AS type_unit, x.employee_no, x.first_name, x.last_name FROM leave_conversion_election e
           JOIN leave_type t ON t.id = e.leave_type_id JOIN employee x ON x.id = e.employee_id
          WHERE e.deleted_at IS NULL AND ($1::int IS NULL OR e.year = $1) AND ($2::uuid IS NULL OR e.employee_id = $2) ORDER BY e.year DESC, x.last_name, x.first_name, t.name`,
        [year, employeeId],
      );
      return {
        items: rows.map((r) => ({
          id: r["id"], employeeId: r["employee_id"], employeeNo: r["employee_no"], name: `${r["first_name"]} ${r["last_name"]}`, leaveTypeId: r["leave_type_id"], leaveType: r["type_name"],
          unit: r["type_unit"], year: r["year"], days: dec2(r["days"]),
        })),
      };
    });
  }

  /** Records (or replaces) how many unused days a person wants paid in cash for a year; 0 withdraws the request. */
  async saveConversionElection(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string | null; days: string }> {
    const v = parseWith(electionInput, input);
    if (!isUuid(v.leaveTypeId)) throw notFound("Leave type");
    const days = new Decimal(v.days);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.electionActor(tx, principal, tenantId, v.employeeId);
      const [type] = await tx.query(`SELECT id FROM leave_type WHERE id = $1 AND deleted_at IS NULL`, [v.leaveTypeId]);
      if (!type) throw notFound("Leave type");
      if (days.gt(0)) {
        const [pol] = await tx.query(`SELECT 1 FROM leave_policy WHERE leave_type_id = $1 AND deleted_at IS NULL AND convert_max_days IS NOT NULL AND convert_mode = 'on_request' LIMIT 1`, [v.leaveTypeId]);
        if (!pol) throw fail(409, "no_conversion_policy", "No policy of this leave type pays unused days in cash on request.");
      }
      const [cur] = await tx.query(
        `SELECT id FROM leave_conversion_election WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3 AND deleted_at IS NULL FOR UPDATE`, [v.employeeId, v.leaveTypeId, v.year]);
      let id: string | null = cur ? (cur["id"] as string) : null;
      if (days.isZero()) {
        if (cur) await tx.query(`UPDATE leave_conversion_election SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [cur["id"], this.d.clock.now(), principal.userId]);
        id = null;
      } else if (cur) await tx.query(`UPDATE leave_conversion_election SET days = $2, updated_by = $3 WHERE id = $1`, [cur["id"], days.toFixed(2), principal.userId]);
      else {
        id = newId();
        await tx.query(`INSERT INTO leave_conversion_election (id, tenant_id, employee_id, leave_type_id, year, days, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, tenantId, v.employeeId, v.leaveTypeId, v.year, days.toFixed(2), principal.userId]);
      }
      await recordAudit(tx, {
        tenantId, action: "leave_conversion_election.save", entity: "leave_conversion_election", entityId: id ?? (cur ? (cur["id"] as string) : v.employeeId), actorUserId: principal.userId,
        after: { employeeId: v.employeeId, leaveTypeId: v.leaveTypeId, year: v.year, days: days.toFixed(2) }, occurredAt: this.d.clock.now(),
      });
      return { id, days: days.toFixed(2) };
    });
  }

  /**
   * The unused days of each leave type a payroll run that closes the year should pay in cash for this person (D340): per the policy that applies
   * to them on `asOf` (the period end), the balance that day less the days they must still use, up to the policy's limit (and, on request,
   * up to what was asked for that year), never more than the whole ledger balance. The run's own earlier conversion is left out so a recompute
   * of a locked run gives the same answer.
   */
  async yearEndConversions(tx: Tx, _tenantId: string, employeeId: string, asOf: string, runId: string): Promise<YearEndConversion[]> {
    const policies = await this.policyRows(tx);
    const typeIds = [...new Set(policies.filter((p) => p["convert_max_days"] !== null).map((p) => p["leave_type_id"] as string))];
    if (typeIds.length === 0) return [];
    const [emp] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!emp) return [];
    const etype = await this.employmentTypeOn(tx, employeeId, asOf);
    const year = Number(asOf.slice(0, 4));
    const out: YearEndConversion[] = [];
    for (const typeId of typeIds) {
      const p = this.winner(policies, { ...emp, __typeId: typeId }, etype, asOf);
      if (!p || p["convert_max_days"] === null) continue;
      const [b] = await tx.query(
        `SELECT COALESCE(SUM(days) FILTER (WHERE effective_date <= $3::date AND NOT (ref_type = 'payroll_run' AND ref_id = $4::uuid)), 0) AS bal_on,
                COALESCE(SUM(days) FILTER (WHERE NOT (ref_type = 'payroll_run' AND ref_id = $4::uuid)), 0) AS bal_all
           FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2`,
        [employeeId, typeId, asOf, runId],
      );
      let days = Decimal.min(new Decimal(b!["bal_on"]), new Decimal(b!["bal_all"]), new Decimal(p["convert_max_days"]));
      if (p["min_use_days"] !== null) {
        const used = await this.usedInYear(tx, employeeId, typeId, year);
        days = days.minus(this.shortfall(p["min_use_days"], used, new Decimal(b!["bal_on"])));
      }
      if (p["convert_mode"] === "on_request") {
        const [el] = await tx.query(`SELECT days FROM leave_conversion_election WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3 AND deleted_at IS NULL`, [employeeId, typeId, year]);
        days = Decimal.min(days, el ? new Decimal(el["days"]) : new Decimal(0));
      }
      if (days.lte(0)) continue;
      const [t] = await tx.query(`SELECT name, unit FROM leave_type WHERE id = $1`, [typeId]);
      out.push({ leaveTypeId: typeId, name: t!["name"], unit: t!["unit"], days: days.toDecimalPlaces(2, Decimal.ROUND_DOWN).toFixed(2) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || (a.leaveTypeId < b.leaveTypeId ? -1 : 1));
  }
}

export interface MinUseRow {
  employeeId: string;
  employeeNo: string;
  name: string;
  userId: string | null;
  leaveTypeId: string;
  leaveType: string;
  unit: string;
  policyId: string;
  policyName: string;
  action: string;
  granted: string;
  used: string;
  required: string;
  balance: string;
  shortfall: string;
  deadline: string;
}
