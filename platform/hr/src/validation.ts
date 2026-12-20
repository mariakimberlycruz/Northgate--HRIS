import { z } from "zod";
import { DomainError } from "@northgate/validation";
import { addDays, isIsoDate } from "./effective.js";

const invalid = (message: string) => new DomainError(400, "validation_error", `Invalid request: ${message}`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID, "not a UUID");

export const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual", "ojt"] as const;
export const EVENT_TYPES = ["promotion", "transfer", "regularization", "separation", "correction"] as const;
export const PAY_BASES = ["monthly", "daily", "hourly"] as const;
export const DOC_TYPES = ["contract", "id_copy", "certificate", "medical", "other"] as const;

export type GovKey = "sssNo" | "philhealthNo" | "pagibigNo" | "tin";
export const GOV_KEYS: readonly GovKey[] = ["sssNo", "philhealthNo", "pagibigNo", "tin"];
/** Column prefix and the field key the sensitive-read rules use. */
export const GOV_FIELDS: Record<GovKey, { column: string; field: string }> = {
  sssNo: { column: "sss_no", field: "sss_no" },
  philhealthNo: { column: "philhealth_no", field: "philhealth_no" },
  pagibigNo: { column: "pagibig_no", field: "pagibig_no" },
  tin: { column: "tin", field: "tin" },
};

/**
 * Format check only: digit counts. The agencies' current formats and check rules are Country Pack data, loaded and
 * verified in Block 11, and are deliberately not coded here.
 */
export function normalizeGovId(kind: GovKey, raw: string): string {
  if (!/^[0-9 -]+$/.test(raw)) throw new Error("may contain digits, spaces and hyphens only");
  const digits = raw.replace(/[^0-9]/g, "");
  const ok = kind === "sssNo" ? [10] : kind === "tin" ? [9, 12] : [12];
  if (!ok.includes(digits.length)) throw new Error(`must have ${ok.join(" or ")} digits`);
  return digits;
}

/** NUMERIC(18,4) as a decimal string: at most 14 integer digits and 4 decimals, never a float. */
export function parseMoney(value: unknown, opts: { positive?: boolean } = {}): string {
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,14}(\.\d{1,4})?$/.test(text)) throw new Error("must be an amount with at most 4 decimals, such as 30000.50");
  if (opts.positive && !/[1-9]/.test(text)) throw new Error("must be greater than zero");
  return text;
}

const yearsBefore = (iso: string, years: number): string => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y + years, m - 1, d)).toISOString().slice(0, 10);
};

const isoDate = (what: string) => z.string().refine(isIsoDate, `${what} must be a real date like 2025-06-01`);
const name = (max = 100) => z.string().trim().min(1, "is required").max(max);
const optionalRef = uuid.optional();

const employeeSchema = z
  .object({
    employeeNo: z.string().regex(/^[A-Za-z0-9-]{1,32}$/, "letters, digits and hyphens only, up to 32").optional(),
    firstName: name(),
    middleName: z.string().trim().max(100).optional(),
    lastName: name(),
    birthDate: isoDate("birthDate"),
    sex: z.enum(["M", "F"]),
    civilStatus: z.enum(["single", "married", "widowed", "separated"]).optional(),
    emailWork: z.string().trim().toLowerCase().max(254).pipe(z.email()),
    mobile: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, "not a phone number").optional(),
    dateHired: isoDate("dateHired"),
    employmentType: z.enum(EMPLOYMENT_TYPES),
    sssNo: z.string().optional(),
    philhealthNo: z.string().optional(),
    pagibigNo: z.string().optional(),
    tin: z.string().optional(),
    companyId: optionalRef,
    userId: optionalRef,
    positionId: optionalRef,
    departmentId: optionalRef,
    branchId: optionalRef,
    costCenterId: optionalRef,
    jobGradeId: optionalRef,
    managerEmployeeId: optionalRef,
    compensation: z.unknown().optional(),
    allowDuplicate: z.boolean().optional(),
    clocksInOut: z.boolean().optional(),
  })
  .strict();

export interface EmployeeInput {
  employeeNo?: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  birthDate: string;
  sex: "M" | "F";
  civilStatus?: string;
  emailWork: string;
  mobile?: string;
  dateHired: string;
  employmentType: (typeof EMPLOYMENT_TYPES)[number];
  status: "pre_hire" | "active";
  govIds: Partial<Record<GovKey, string>>;
  companyId?: string;
  userId?: string;
  positionId?: string;
  departmentId?: string;
  branchId?: string;
  costCenterId?: string;
  jobGradeId?: string;
  managerEmployeeId?: string;
  compensation?: unknown;
  allowDuplicate: boolean;
  /** Whether the person clocks in and out (D194); on unless said otherwise. */
  clocksInOut: boolean;
}

const issues = (e: z.ZodError): string => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

/** Validates a new employee. `today` is the business date; `minAge` is the configurable minimum age at hire (BRS 8.4). */
export function validateEmployee(input: unknown, today: string, opts: { minAge?: number } = {}): EmployeeInput {
  const r = employeeSchema.safeParse(input ?? {});
  if (!r.success) throw invalid(issues(r.error));
  const d = r.data;
  const problems: string[] = [];

  if (d.birthDate > today) problems.push("birthDate: cannot be in the future");
  const minAge = opts.minAge ?? 15;
  if (isIsoDate(d.birthDate) && isIsoDate(d.dateHired) && yearsBefore(d.birthDate, minAge) > d.dateHired) {
    problems.push(`birthDate: must be at least ${minAge} years before the hire date`);
  }

  const govIds: Partial<Record<GovKey, string>> = {};
  for (const k of GOV_KEYS) {
    const raw = d[k];
    if (raw === undefined || raw.trim() === "") continue;
    try {
      govIds[k] = normalizeGovId(k, raw.trim());
    } catch (e) {
      problems.push(`${k}: ${(e as Error).message}`);
    }
  }
  if (problems.length > 0) throw invalid(problems.join("; "));

  return {
    ...(d.employeeNo ? { employeeNo: d.employeeNo } : {}),
    firstName: d.firstName,
    ...(d.middleName ? { middleName: d.middleName } : {}),
    lastName: d.lastName,
    birthDate: d.birthDate,
    sex: d.sex,
    ...(d.civilStatus ? { civilStatus: d.civilStatus } : {}),
    emailWork: d.emailWork,
    ...(d.mobile ? { mobile: d.mobile } : {}),
    dateHired: d.dateHired,
    employmentType: d.employmentType,
    status: d.dateHired > today ? "pre_hire" : "active",
    govIds,
    ...(d.companyId ? { companyId: d.companyId } : {}),
    ...(d.userId ? { userId: d.userId } : {}),
    ...(d.positionId ? { positionId: d.positionId } : {}),
    ...(d.departmentId ? { departmentId: d.departmentId } : {}),
    ...(d.branchId ? { branchId: d.branchId } : {}),
    ...(d.costCenterId ? { costCenterId: d.costCenterId } : {}),
    ...(d.jobGradeId ? { jobGradeId: d.jobGradeId } : {}),
    ...(d.managerEmployeeId ? { managerEmployeeId: d.managerEmployeeId } : {}),
    ...(d.compensation !== undefined ? { compensation: d.compensation } : {}),
    allowDuplicate: d.allowDuplicate === true,
    clocksInOut: d.clocksInOut !== false,
  };
}

// --- updates to personal details ---------------------------------------------------------------------------------------

const updateSchema = z
  .object({
    firstName: name().optional(),
    middleName: z.string().trim().max(100).nullable().optional(),
    lastName: name().optional(),
    birthDate: isoDate("birthDate").optional(),
    sex: z.enum(["M", "F"]).optional(),
    civilStatus: z.enum(["single", "married", "widowed", "separated"]).nullable().optional(),
    emailWork: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
    mobile: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, "not a phone number").nullable().optional(),
    sssNo: z.string().nullable().optional(),
    philhealthNo: z.string().nullable().optional(),
    pagibigNo: z.string().nullable().optional(),
    tin: z.string().nullable().optional(),
    clocksInOut: z.boolean().optional(),
    overtimeHandling: z.enum(["paid", "offset", "choice"]).optional(),
  })
  .strict();

export interface EmployeeUpdate {
  fields: Record<string, string | null>;
  govIds: Partial<Record<GovKey, string | null>>;
  /** Set when the patch turns clocking in and out on or off (D194). */
  clocksInOut?: boolean;
  /** Overtime paid, taken as offset hours, or the person's choice per request (D270). */
  overtimeHandling?: "paid" | "offset" | "choice";
}

export function validateUpdate(input: unknown, today: string): EmployeeUpdate {
  const r = updateSchema.safeParse(input ?? {});
  if (!r.success) throw invalid(issues(r.error));
  const fields: Record<string, string | null> = {};
  const govIds: Partial<Record<GovKey, string | null>> = {};
  const problems: string[] = [];
  for (const [k, v] of Object.entries(r.data)) {
    if (v === undefined || k === "clocksInOut" || k === "overtimeHandling") continue;
    if ((GOV_KEYS as readonly string[]).includes(k)) {
      if (v === null || (v as string).trim() === "") govIds[k as GovKey] = null;
      else {
        try {
          govIds[k as GovKey] = normalizeGovId(k as GovKey, (v as string).trim());
        } catch (e) {
          problems.push(`${k}: ${(e as Error).message}`);
        }
      }
    } else fields[k] = v as string | null;
  }
  if (typeof fields["birthDate"] === "string" && fields["birthDate"] > today) problems.push("birthDate: cannot be in the future");
  if (problems.length > 0) throw invalid(problems.join("; "));
  const clocksInOut = r.data.clocksInOut;
  const overtimeHandling = r.data.overtimeHandling;
  if (Object.keys(fields).length + Object.keys(govIds).length === 0 && clocksInOut === undefined && overtimeHandling === undefined) throw invalid("nothing to change");
  return { fields, govIds, ...(clocksInOut !== undefined ? { clocksInOut } : {}), ...(overtimeHandling !== undefined ? { overtimeHandling } : {}) };
}

// --- employment events -------------------------------------------------------------------------------------------------

const REF_KEYS = ["positionId", "departmentId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId"] as const;
export type RefKey = (typeof REF_KEYS)[number];

const eventSchema = z
  .object({
    eventType: z.enum(EVENT_TYPES),
    effectiveFrom: isoDate("effectiveFrom"),
    reason: z.string().trim().min(1, "is required").max(500),
    positionId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    branchId: uuid.nullable().optional(),
    costCenterId: uuid.nullable().optional(),
    jobGradeId: uuid.nullable().optional(),
    managerEmployeeId: uuid.nullable().optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  })
  .strict();

export interface EmploymentEventInput {
  eventType: (typeof EVENT_TYPES)[number];
  effectiveFrom: string;
  reason: string;
  /** Only the fields that were sent; null clears a reference, an absent field carries forward. */
  changes: Partial<Record<RefKey, string | null>>;
  employmentType?: (typeof EMPLOYMENT_TYPES)[number];
}

export function validateEvent(input: unknown): EmploymentEventInput {
  const r = eventSchema.safeParse(input ?? {});
  if (!r.success) throw invalid(issues(r.error));
  const d = r.data;
  const changes: Partial<Record<RefKey, string | null>> = {};
  for (const k of REF_KEYS) if (d[k] !== undefined) changes[k] = d[k] as string | null;
  if (d.eventType === "separation" && (Object.keys(changes).length > 0 || d.employmentType !== undefined)) {
    throw invalid("a separation cannot change position, department or employment type");
  }
  if (d.eventType === "regularization" && d.employmentType !== undefined && d.employmentType !== "regular") {
    throw invalid("a regularization makes the employee regular");
  }
  return {
    eventType: d.eventType,
    effectiveFrom: d.effectiveFrom,
    reason: d.reason,
    changes,
    ...(d.eventType === "regularization" ? { employmentType: "regular" as const } : d.employmentType ? { employmentType: d.employmentType } : {}),
  };
}

// --- compensation ------------------------------------------------------------------------------------------------------

const compensationSchema = z
  .object({
    effectiveFrom: isoDate("effectiveFrom"),
    payBasis: z.enum(PAY_BASES),
    basicRate: z.union([z.string(), z.number()]),
    dailyRateFactor: z.number().int().min(1).max(400),
    isMinimumWageEarner: z.boolean(),
    taxStatusFlags: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
    bankAccount: z.string().optional(),
    allowances: z.array(z.object({ component: z.string().regex(/^[A-Z0-9_]{1,32}$/, "uppercase code like RICE"), amount: z.union([z.string(), z.number()]) }).strict()).max(20).optional(),
    reason: z.string().trim().min(1, "is required").max(500),
  })
  .strict();

export interface CompensationInput {
  effectiveFrom: string;
  payBasis: (typeof PAY_BASES)[number];
  basicRate: string;
  dailyRateFactor: number;
  isMinimumWageEarner: boolean;
  taxStatusFlags?: Record<string, string | number | boolean | null>;
  bankAccount?: string;
  allowances?: Array<{ component: string; amount: string }>;
  reason: string;
}

export function validateCompensation(input: unknown): CompensationInput {
  const r = compensationSchema.safeParse(input ?? {});
  if (!r.success) throw invalid(issues(r.error));
  const d = r.data;
  const problems: string[] = [];
  let basicRate = "";
  try {
    basicRate = parseMoney(d.basicRate, { positive: true });
  } catch (e) {
    problems.push(`basicRate: ${(e as Error).message}`);
  }
  let bankAccount: string | undefined;
  if (d.bankAccount !== undefined && d.bankAccount.trim() !== "") {
    const b = d.bankAccount.replace(/[\s-]/g, "");
    if (/^[A-Za-z0-9]{6,34}$/.test(b)) bankAccount = b;
    else problems.push("bankAccount: must be 6 to 34 letters or digits");
  }
  const allowances: Array<{ component: string; amount: string }> = [];
  for (const [i, a] of (d.allowances ?? []).entries()) {
    try {
      allowances.push({ component: a.component, amount: parseMoney(a.amount) });
    } catch (e) {
      problems.push(`allowances.${i}.amount: ${(e as Error).message}`);
    }
  }
  if (problems.length > 0) throw invalid(problems.join("; "));
  return {
    effectiveFrom: d.effectiveFrom,
    payBasis: d.payBasis,
    basicRate,
    dailyRateFactor: d.dailyRateFactor,
    isMinimumWageEarner: d.isMinimumWageEarner,
    ...(d.taxStatusFlags ? { taxStatusFlags: d.taxStatusFlags } : {}),
    ...(bankAccount ? { bankAccount } : {}),
    ...(allowances.length > 0 ? { allowances } : {}),
    reason: d.reason,
  };
}

export const REF_COLUMNS: Record<RefKey, string> = {
  positionId: "position_id",
  departmentId: "department_id",
  branchId: "branch_id",
  costCenterId: "cost_center_id",
  jobGradeId: "job_grade_id",
  managerEmployeeId: "manager_employee_id",
};
export { REF_KEYS, addDays };
