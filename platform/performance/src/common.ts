import { z } from "zod";
import type { ScanAdapter, StorageAdapter } from "@northgate/platform-adapters";
import { type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxService } from "@northgate/platform-jobs";
import type { FieldCipher } from "@northgate/platform-tenant";
import type { WorkflowService } from "@northgate/platform-workflow";
import { DomainError, forbidden } from "@northgate/validation";

export type Row = Record<string, any>;

export interface PerformanceDeps {
  db: Db;
  clock: Clock;
  workflow: WorkflowService;
  outbox: OutboxService;
  /** For KPI files; without them, attaching and opening files is refused. */
  cipher?: FieldCipher | null;
  storage?: StorageAdapter | null;
  scanner?: ScanAdapter | null;
}

export const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const zfail = (e: z.ZodError) => fail(400, "validation_error", `Invalid request: ${e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
export const parseWith = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const r = schema.safeParse(input);
  if (!r.success) throw zfail(r.error);
  return r.data;
};

/** A decimal as text: up to 14 digits before the point and 4 after, optionally negative. */
export const decimal = z.string().trim().regex(/^-?\d{1,14}(\.\d{1,4})?$/, "a number like 12.5 (at most 4 decimals)");
export const weight = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/, "a percentage like 25 or 12.5 (at most 2 decimals)");
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date like 2030-01-31");
export const MEASURE_TYPES = ["higher_better", "lower_better", "percent", "binary", "scale", "system"] as const;
export const SYSTEM_SOURCES = ["attendance.late_days", "attendance.late_minutes", "attendance.absent_days", "attendance.undertime_minutes"] as const;

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
export const dec = (v: unknown, places: number): string | null => (v === null || v === undefined ? null : Number.isNaN(Number(v)) ? null : fixed(String(v), places));
const fixed = (s: string, places: number) => {
  // numeric values arrive from pg as exact strings; pad or keep them without passing through floating point
  const neg = s.startsWith("-");
  const [a, b = ""] = (neg ? s.slice(1) : s).split(".");
  const frac = (b + "0".repeat(places)).slice(0, places);
  return `${neg ? "-" : ""}${a}${places > 0 ? `.${frac}` : ""}`;
};

export const today = (clock: Clock): string => businessDate(clock.now());

/** May set up and run KPI cycles (performance.manage). */
export const isHr = (p: Principal, tenantId: string): boolean => authorize(p, "performance.manage", { tenantId }).allowed;
/** May read every scorecard (performance.view_all; HR and the owner by default, an auditor when granted). */
export const viewsAll = (p: Principal, tenantId: string): boolean => isHr(p, tenantId) || authorize(p, "performance.view_all", { tenantId }).allowed;
export const hasPerm = (p: Principal, tenantId: string, perm: string): boolean => p.tenantId === tenantId && p.grants.some((g) => g.permission === perm);

export function needHr(p: Principal, tenantId: string): void {
  if (!isHr(p, tenantId)) throw forbidden();
}
/** Anyone in the company with some KPI permission (to read the library and scales when picking KPIs). */
export function needAnyPerf(p: Principal, tenantId: string): void {
  if (p.tenantId !== tenantId) throw forbidden();
  if (!["performance.manage", "performance.view_all", "performance.review", "performance.self"].some((perm) => hasPerm(p, tenantId, perm))) throw forbidden();
}

export async function myEmployee(tx: Tx, p: Principal): Promise<Row | null> {
  const [e] = await tx.query(`SELECT id, company_id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [p.userId]);
  return e ?? null;
}
