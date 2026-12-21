import { createHash } from "node:crypto";
import { z } from "zod";
import type { StorageAdapter } from "@northgate/platform-adapters";
import type { SensitiveReader } from "@northgate/platform-audit";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate, loadScope } from "@northgate/platform-hr";
import { fieldVisible, type Principal } from "@northgate/platform-identity";
import { toCsv } from "@northgate/platform-payroll";
import { brandingOf, loadDocumentSettings, renderPdf } from "@northgate/platform-pdf";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { addDays, addYears, METRICS, REPORTS, summarize, visiblePeople, type ColumnType, type MetricDef, type Person, type ReportContext, type ReportDef, type Row } from "./reports.js";

const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const MAX_ROWS = 5000;
const CACHE_MS = 5 * 60_000;
const MAX_CACHE = 500;

export interface ReportingDeps {
  db: Db;
  clock: Clock;
  sensitive: SensitiveReader;
  cipher: FieldCipher;
  storage: StorageAdapter | null;
  /** Loads a person's current permissions, for running a scheduled report as the person who scheduled it. */
  loadPrincipal(tenantId: string, userId: string): Promise<Principal>;
  /** Leave still to be used this year per person (D340); the leave service supplies it so reporting does not depend on leave. */
  minUse?: (tx: Tx, year: number, asOf: string) => Promise<Row[]>;
}

export interface ReportResult {
  key: string;
  title: string;
  definition: string;
  columns: Array<{ key: string; label: string; type: ColumnType; sensitive: boolean }>;
  rows: Row[];
  rowCount: number;
  /** Sensitive columns the caller may not see: their values are null. */
  masked: string[];
  params: Record<string, unknown>;
  generatedAt: string;
}
export interface ExportView {
  id: string;
  reportKey: string;
  format: "csv" | "pdf";
  rowCount: number;
  sizeBytes: number;
  sha256: string;
  scheduleId: string | null;
  generatedAt: string;
}

const runInput = z.object({ params: z.record(z.string(), z.unknown()).optional(), columns: z.array(z.string().max(60)).min(1).max(30).optional() }).strict();
const exportInput = z.object({ format: z.enum(["csv", "pdf"]), params: z.record(z.string(), z.unknown()).optional(), columns: z.array(z.string().max(60)).min(1).max(30).optional() }).strict();
const savedInput = z.object({ name: z.string().trim().min(1).max(100), reportKey: z.string(), params: z.record(z.string(), z.unknown()).optional(), shared: z.boolean().optional() }).strict();
const scheduleInput = z.object({ savedReportId: z.string(), frequency: z.enum(["daily", "weekly", "monthly"]) }).strict();
const dashInput = z
  .object({ metrics: z.array(z.string().max(60)).min(1).max(20).optional(), company: z.string().optional(), branch: z.string().optional(), department: z.string().optional(), from: z.string().optional(), to: z.string().optional() })
  .strict();
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
  return r.data;
};
/** The small label on a report's cover and above its title (D263). */
const REPORT_CATEGORY: Record<string, string> = {
  headcount: "People", employee_roster: "People", turnover: "People", attendance_summary: "Time and attendance", late_over_limit: "Time and attendance",
  leave_summary: "Leave", leave_min_use: "Leave", payroll_cost_by_department: "Payroll", statutory_summary: "Payroll", statutory_benefits: "Payroll",
};
const isoDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * Reports and dashboards over the live database (BRS C11). The BRS puts a read replica under this; there is none yet (D100), so it reads
 * the primary under the same row-level security. Row scope: everything starts from the people the caller may read. Field scope: a
 * sensitive column is filled only for someone with the field right; asking for it by name without the right is refused and audited.
 */
export class ReportingService {
  private readonly cache = new Map<string, { at: number; value: Record<string, unknown> }>();
  constructor(private readonly d: ReportingDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private has(p: Principal, tenantId: string, permission: string): boolean {
    return p.tenantId === tenantId && p.grants.some((g) => g.permission === permission);
  }
  private need(p: Principal, tenantId: string, permission: string): void {
    if (!this.has(p, tenantId, permission)) throw forbidden();
  }
  private def(key: string): ReportDef {
    const r = REPORTS.find((x) => x.key === key);
    if (!r) throw notFound("Report");
    return r;
  }

  async listReports(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "report.read");
    return {
      items: REPORTS.filter((r) => this.has(principal, tenantId, r.permission)).map((r) => ({
        key: r.key, title: r.title, description: r.description, params: r.params,
        columns: r.columns.map((c) => ({ key: c.key, label: c.label, type: c.type, sensitive: c.sensitive !== undefined, visible: c.sensitive === undefined || fieldVisible(principal, c.sensitive) })),
      })),
    };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Running
  // -------------------------------------------------------------------------------------------------------------------

  async run(tenantId: string, principal: Principal, key: string, input: unknown): Promise<ReportResult> {
    const def = this.def(key);
    this.need(principal, tenantId, "report.read");
    this.need(principal, tenantId, def.permission);
    const v = parse(runInput, input);
    return this.runDef(tenantId, principal, def, v.params ?? {}, v.columns);
  }

  private async runDef(tenantId: string, principal: Principal, def: ReportDef, params: Record<string, unknown>, requested: string[] | undefined): Promise<ReportResult> {
    const known = new Set(def.columns.map((c) => c.key));
    for (const c of requested ?? []) if (!known.has(c)) throw fail(400, "validation_error", `Unknown column "${c}" for report ${def.key}.`);
    const selected = (requested ?? def.columns.map((c) => c.key)).map((k) => def.columns.find((c) => c.key === k)!);
    // a sensitive column asked for by name without the field right is a refusal, written down even though the request fails
    const denied = requested === undefined ? [] : selected.filter((c) => c.sensitive !== undefined && !fieldVisible(principal, c.sensitive));
    if (denied.length > 0) {
      await this.d.db.withTenant(tenantId, (tx) => recordAudit(tx, { tenantId, action: "report.denied", entity: "report", entityId: null, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { report: def.key, columns: denied.map((c) => c.key) }, occurredAt: this.d.clock.now() }));
      throw forbidden("You do not have permission to view these columns.");
    }
    const masked = selected.filter((c) => c.sensitive !== undefined && !fieldVisible(principal, c.sensitive)).map((c) => c.key);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const today = this.today();
      const c = await this.context(tx, tenantId, principal, today, params, new Set(selected.filter((x) => !masked.includes(x.key)).map((x) => x.key)));
      let rows: Row[];
      try {
        rows = await def.run(c);
      } catch (e) {
        if (e instanceof Error && (e as Error & { badParam?: boolean }).badParam) throw fail(400, "validation_error", `Invalid request: ${e.message}`);
        throw e;
      }
      if (rows.length > MAX_ROWS) throw fail(413, "report_too_large", `This report has more than ${MAX_ROWS} rows. Narrow it with the parameters.`);
      const out = rows.map((r) => Object.fromEntries(selected.map((col) => [col.key, masked.includes(col.key) ? null : (r[col.key] ?? null)])));
      await recordAudit(tx, { tenantId, action: "report.run", entity: "report", entityId: null, actorUserId: principal.userId, after: { report: def.key, rows: out.length, params, masked }, occurredAt: this.d.clock.now() });
      return {
        key: def.key, title: def.title, definition: def.description, columns: selected.map((col) => ({ key: col.key, label: col.label, type: col.type, sensitive: col.sensitive !== undefined })),
        rows: out, rowCount: out.length, masked, params, generatedAt: this.d.clock.now().toISOString(),
      };
    });
  }

  private async context(tx: Tx, tenantId: string, principal: Principal, today: string, params: Record<string, unknown>, selected: Set<string>): Promise<ReportContext> {
    const scope = await loadScope(tx, principal, today);
    return { tx, principal, tenantId, today, people: await visiblePeople(tx, principal, scope, today), sensitive: this.d.sensitive, selected, params, ...(this.d.minUse ? { minUse: this.d.minUse } : {}) };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Dashboard
  // -------------------------------------------------------------------------------------------------------------------

  /** Dashboard metrics for the principal's own scope, with definitions. Results are cached for five minutes per person and filter. */
  async dashboard(tenantId: string, principal: Principal, input: unknown): Promise<Record<string, unknown>> {
    this.need(principal, tenantId, "report.read");
    const v = parse(dashInput, input);
    const today = this.today();
    const from = v.from ?? addYears(today, -1);
    const to = v.to ?? today;
    if (!isoDate(from) || !isoDate(to) || to < from) throw fail(400, "validation_error", "Invalid request: from and to must be real dates, and to must not be before from.");
    for (const f of [v.company, v.branch, v.department]) if (f !== undefined && !isUuid(f)) throw fail(400, "validation_error", "Invalid request: company, branch and department are ids.");
    const asked = v.metrics;
    for (const k of asked ?? []) if (!METRICS.some((m) => m.key === k)) throw fail(400, "validation_error", `Unknown metric "${k}".`);
    const allowed: MetricDef[] = METRICS.filter((m) => (asked === undefined || asked.includes(m.key)) && this.has(principal, tenantId, m.permission));
    if (asked !== undefined && allowed.length < asked.length) throw forbidden("You do not have permission for one of those metrics.");

    const cacheKey = JSON.stringify([tenantId, principal.userId, allowed.map((m) => m.key), v.company ?? null, v.branch ?? null, v.department ?? null, from, to]);
    const now = this.d.clock.now().getTime();
    const hit = this.cache.get(cacheKey);
    if (hit && now - hit.at < CACHE_MS) return { ...hit.value, cached: true };

    const value = await this.d.db.withTenant(tenantId, async (tx) => {
      const base = await this.context(tx, tenantId, principal, today, {}, new Set());
      const people = base.people.filter((p) => (v.company === undefined || p.companyId === v.company) && (v.branch === undefined || p.branchId === v.branch) && (v.department === undefined || p.departmentId === v.department));
      const c: ReportContext = { ...base, people };
      const metrics = [];
      for (const m of allowed) {
        const r = await m.compute(c, { from, to });
        metrics.push({ key: m.key, label: m.label, definition: m.definition, unit: m.unit, value: r.value, ...(r.breakdown ? { breakdown: r.breakdown } : {}) });
      }
      return { asOf: today, period: { from, to }, filters: { company: v.company ?? null, branch: v.branch ?? null, department: v.department ?? null }, people: people.length, metrics, generatedAt: this.d.clock.now().toISOString() } as Record<string, unknown>;
    });
    if (this.cache.size >= MAX_CACHE) for (const k of [...this.cache.keys()].slice(0, MAX_CACHE / 5)) this.cache.delete(k);
    this.cache.set(cacheKey, { at: now, value });
    return { ...value, cached: false };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Exports
  // -------------------------------------------------------------------------------------------------------------------

  private storage(): StorageAdapter {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Object storage is not available on this service.");
    return this.d.storage;
  }

  /** CSV, or a PDF on the company's letterhead laid out by its report settings (D180): orientation, paper, prepared by, generated on. */
  private async render(tx: Tx, tenantId: string, owner: string, r: ReportResult, format: "csv" | "pdf"): Promise<Buffer> {
    if (format === "csv") return Buffer.from(toCsv([r.columns.map((c) => c.label), ...r.rows.map((row) => r.columns.map((c) => row[c.key]))]), "utf8");
    const settings = await loadDocumentSettings(tx, tenantId);
    const L = settings.report;
    const [who] = L.showPreparedBy ? await tx.query(`SELECT display_name, email FROM app_user WHERE id = $1`, [owner]) : [];
    const subtitle = [
      L.showGeneratedOn ? `Generated ${new Date(r.generatedAt).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}` : null,
      who ? `Prepared by ${who["display_name"] ?? who["email"]}` : null,
      `${r.rowCount} ${r.rowCount === 1 ? "row" : "rows"}`,
    ].filter(Boolean).join(" · ");
    const num = (t: ColumnType) => t === "number" || t === "money";
    const def = REPORTS.find((x) => x.key === r.key);
    const cards = L.showSummary ? summarize(def?.summary, r.columns, r.rows, r.masked) : [];
    const longDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });
    const p = r.params;
    const period = isoDate(p["from"]) && isoDate(p["to"]) ? `${longDay(p["from"])} to ${longDay(p["to"])}` : isoDate(p["asOf"]) ? `As of ${longDay(p["asOf"])}` : null;
    const generated = new Date(r.generatedAt).toLocaleDateString("en-US", { timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric" });
    const cover = L.showCover
      ? {
          category: REPORT_CATEGORY[r.key] ?? "Report",
          title: r.title,
          subtitle: r.definition,
          meta: [
            ...(who ? [["Prepared by", String(who["display_name"] ?? who["email"])] as [string, string]] : []),
            ...(period ? [["Period", period] as [string, string]] : []),
            ...(L.showGeneratedOn ? [["Date", generated] as [string, string]] : []),
            ["Rows", r.rowCount.toLocaleString("en-US")] as [string, string],
          ],
        }
      : undefined;
    const pdf = await renderPdf({
      ...(cover ? { cover } : {}),
      branding: brandingOf(settings),
      showLogo: L.showLogo,
      paper: L.paper,
      orientation: L.orientation,
      title: r.title,
      date: new Date(r.generatedAt),
      footerNote: r.title, // the report's name in every page's footer, as in the owner's template (D262)
      blocks: [
        { type: "title", text: r.title, subtitle: [period, subtitle].filter(Boolean).join(" · "), eyebrow: REPORT_CATEGORY[r.key] ?? "Report" },
        ...(cards.length > 0 ? [{ type: "cards" as const, items: cards }] : []),
        ...(r.masked.length > 0 ? [{ type: "note" as const, text: `Masked columns: ${r.masked.join(", ")}` }] : []),
        {
          type: "table",
          columns: r.columns.map((c) => ({ label: c.label, align: num(c.type) ? ("right" as const) : ("left" as const), width: num(c.type) ? 1 : 1.4 })),
          rows: r.rows.map((row) => r.columns.map((c) => (row[c.key] === null || row[c.key] === undefined ? "" : String(row[c.key])))),
          empty: "No rows",
        },
      ],
    });
    return Buffer.from(pdf);
  }

  private async storeExport(tx: Tx, tenantId: string, owner: string, r: ReportResult, format: "csv" | "pdf", scheduleId: string | null): Promise<ExportView> {
    const bytes = await this.render(tx, tenantId, owner, r, format);
    const id = newId();
    const sealed = await this.d.cipher.encrypt(tenantId, bytes, `report_export.${id}`, tx);
    const storageKey = `tenants/${tenantId}/reports/${id}`;
    await this.storage().put(storageKey, sealed, "application/octet-stream");
    await tx.query(
      `INSERT INTO report_export (id, tenant_id, report_key, format, params, row_count, storage_key, size_bytes, sha256, owner_user_id, schedule_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, tenantId, r.key, format, JSON.stringify(r.params), r.rowCount, storageKey, bytes.length, sha(bytes), owner, scheduleId],
    );
    await recordAudit(tx, { tenantId, action: "report.export", entity: "report_export", entityId: id, actorUserId: owner, after: { report: r.key, format, rows: r.rowCount, sha256: sha(bytes), scheduleId }, occurredAt: this.d.clock.now() });
    return this.exportView((await tx.query(`SELECT * FROM report_export WHERE id = $1`, [id]))[0]!);
  }
  private exportView(r: Row): ExportView {
    return { id: r["id"], reportKey: r["report_key"], format: r["format"], rowCount: r["row_count"], sizeBytes: r["size_bytes"], sha256: r["sha256"], scheduleId: r["schedule_id"], generatedAt: (r["generated_at"] as Date).toISOString() };
  }

  /** Runs the report as the caller, and keeps the result as an encrypted export only the caller can download. */
  async exportReport(tenantId: string, principal: Principal, key: string, input: unknown): Promise<ExportView> {
    const def = this.def(key);
    this.need(principal, tenantId, "report.read");
    this.need(principal, tenantId, def.permission);
    const v = parse(exportInput, input);
    const r = await this.runDef(tenantId, principal, def, v.params ?? {}, v.columns);
    return this.d.db.withTenant(tenantId, (tx) => this.storeExport(tx, tenantId, principal.userId, r, v.format, null));
  }

  async listExports(tenantId: string, principal: Principal): Promise<{ items: ExportView[] }> {
    this.need(principal, tenantId, "report.read");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM report_export WHERE owner_user_id = $1 ORDER BY generated_at DESC, id LIMIT 200`, [principal.userId]));
    return { items: rows.map((r) => this.exportView(r)) };
  }

  async downloadExport(tenantId: string, principal: Principal, id: string): Promise<{ export: ExportView; bytes: Buffer }> {
    if (!isUuid(id)) throw notFound("Export");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT * FROM report_export WHERE id = $1`, [id]);
      // someone else's export looks the same as none
      if (!row || row["owner_user_id"] !== principal.userId) throw notFound("Export");
      this.need(principal, tenantId, "report.read");
      if ((await tx.query(`SELECT 1 FROM stored_file_removal WHERE file_kind = 'report_export' AND source_id = $1 AND status = 'removed'`, [id])).length > 0) {
        throw fail(410, "file_removed", "This export file was removed (an erasure or the retention schedule).");
      }
      const bytes = Buffer.from(await this.d.cipher.decrypt(tenantId, await this.storage().get(row["storage_key"]), `report_export.${id}`, tx));
      if (sha(bytes) !== row["sha256"]) throw fail(500, "export_corrupt", "A stored export no longer matches its hash.");
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [newId(), tenantId, principal.userId, principal.roles.join(","), "report_export", id, [row["report_key"]], "download of a report export", this.d.clock.now()],
      );
      return { export: this.exportView(row), bytes };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Saved and scheduled reports
  // -------------------------------------------------------------------------------------------------------------------

  async saveReport(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "report.read");
    const v = parse(savedInput, input);
    const def = this.def(v.reportKey);
    this.need(principal, tenantId, def.permission);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM saved_report WHERE owner_user_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`, [principal.userId, v.name])).length > 0) throw fail(409, "duplicate_name", "You already have a saved report with that name.");
      const id = newId();
      await tx.query(`INSERT INTO saved_report (id, tenant_id, owner_user_id, name, report_key, params, shared, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$3)`, [id, tenantId, principal.userId, v.name, v.reportKey, JSON.stringify(v.params ?? {}), v.shared ?? false]);
      await recordAudit(tx, { tenantId, action: "saved_report.create", entity: "saved_report", entityId: id, actorUserId: principal.userId, after: { name: v.name, report: v.reportKey, shared: v.shared ?? false }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listSaved(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "report.read");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM saved_report WHERE deleted_at IS NULL AND (owner_user_id = $1 OR shared) ORDER BY lower(name), id`, [principal.userId]));
    return { items: rows.filter((r) => { const def = REPORTS.find((x) => x.key === r["report_key"]); return def !== undefined && this.has(principal, tenantId, def.permission); }).map((r) => ({ id: r["id"], name: r["name"], reportKey: r["report_key"], params: r["params"], shared: r["shared"], mine: r["owner_user_id"] === principal.userId })) };
  }

  /** Runs a saved report (the caller's own or a shared one) with the caller's permissions. */
  async runSaved(tenantId: string, principal: Principal, id: string): Promise<ReportResult> {
    if (!isUuid(id)) throw notFound("Saved report");
    const [row] = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM saved_report WHERE id = $1 AND deleted_at IS NULL AND (owner_user_id = $2 OR shared)`, [id, principal.userId]));
    if (!row) throw notFound("Saved report");
    return this.run(tenantId, principal, row["report_key"], { params: row["params"] });
  }

  async deleteSaved(tenantId: string, principal: Principal, id: string): Promise<{ id: string }> {
    if (!isUuid(id)) throw notFound("Saved report");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT id FROM saved_report WHERE id = $1 AND deleted_at IS NULL AND owner_user_id = $2 FOR UPDATE`, [id, principal.userId]);
      if (!row) throw notFound("Saved report");
      await tx.query(`UPDATE report_schedule SET active = false, deleted_at = now(), updated_by = $2 WHERE saved_report_id = $1 AND deleted_at IS NULL`, [id, principal.userId]);
      await tx.query(`UPDATE saved_report SET deleted_at = now(), updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "saved_report.delete", entity: "saved_report", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  private firstRun(): Date {
    // the next 06:00 Manila time after today
    const day = addDays(this.today(), 1);
    return new Date(`${day}T06:00:00+08:00`);
  }
  private nextAfter(from: Date, frequency: string): Date {
    const d = new Date(from.getTime());
    if (frequency === "daily") d.setUTCDate(d.getUTCDate() + 1);
    else if (frequency === "weekly") d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d;
  }

  async schedule(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; nextRunAt: string }> {
    this.need(principal, tenantId, "report.manage");
    const v = parse(scheduleInput, input);
    if (!isUuid(v.savedReportId)) throw notFound("Saved report");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.query(`SELECT id, report_key FROM saved_report WHERE id = $1 AND deleted_at IS NULL AND owner_user_id = $2`, [v.savedReportId, principal.userId]);
      if (!s) throw notFound("Saved report");
      const id = newId();
      const next = this.firstRun();
      await tx.query(`INSERT INTO report_schedule (id, tenant_id, saved_report_id, frequency, next_run_at, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, tenantId, v.savedReportId, v.frequency, next, principal.userId]);
      await recordAudit(tx, { tenantId, action: "report_schedule.create", entity: "report_schedule", entityId: id, actorUserId: principal.userId, after: { savedReportId: v.savedReportId, frequency: v.frequency }, occurredAt: this.d.clock.now() });
      return { id, nextRunAt: next.toISOString() };
    });
  }

  async listSchedules(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "report.read");
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT s.*, r.name, r.report_key FROM report_schedule s JOIN saved_report r ON r.id = s.saved_report_id WHERE s.created_by = $1 AND s.deleted_at IS NULL ORDER BY s.next_run_at`, [principal.userId]),
    );
    return { items: rows.map((r) => ({ id: r["id"], savedReportId: r["saved_report_id"], name: r["name"], reportKey: r["report_key"], frequency: r["frequency"], active: r["active"], nextRunAt: (r["next_run_at"] as Date).toISOString(), lastRunAt: r["last_run_at"] ? (r["last_run_at"] as Date).toISOString() : null, lastError: r["last_error"] })) };
  }

  async setScheduleActive(tenantId: string, principal: Principal, id: string, active: unknown): Promise<{ id: string; active: boolean }> {
    if (!isUuid(id)) throw notFound("Schedule");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.query(`SELECT id FROM report_schedule WHERE id = $1 AND deleted_at IS NULL AND created_by = $2 FOR UPDATE`, [id, principal.userId]);
      if (!s) throw notFound("Schedule");
      this.need(principal, tenantId, "report.manage");
      if (typeof active !== "boolean") throw fail(400, "validation_error", "Invalid request: active must be true or false.");
      await tx.query(`UPDATE report_schedule SET active = $2, updated_by = $3 WHERE id = $1`, [id, active, principal.userId]);
      await recordAudit(tx, { tenantId, action: "report_schedule.active", entity: "report_schedule", entityId: id, actorUserId: principal.userId, after: { active }, occurredAt: this.d.clock.now() });
      return { id, active };
    });
  }

  /** Runs every schedule that is due, each as the person who scheduled it with their permissions today. One failing never stops the others. */
  async sweepAll(): Promise<{ tenants: number; ran: number; failed: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: tenants.length, ran: 0, failed: 0 };
    for (const t of tenants) {
      try {
        const r = await this.runDue(t["id"]);
        total.ran += r.ran;
        total.failed += r.failed;
      } catch (e) {
        total.failed++;
        console.warn(JSON.stringify({ level: "warn", event: "reports.sweep_failed", tenantId: t["id"], error: e instanceof Error ? e.message : String(e) }));
      }
    }
    return total;
  }

  async runDue(tenantId: string): Promise<{ ran: number; failed: number }> {
    const now = this.d.clock.now();
    const due = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT s.id, s.frequency, s.next_run_at, s.created_by, r.report_key, r.params FROM report_schedule s JOIN saved_report r ON r.id = s.saved_report_id AND r.deleted_at IS NULL WHERE s.active AND s.deleted_at IS NULL AND s.next_run_at <= $1 ORDER BY s.next_run_at LIMIT 50`, [now]),
    );
    let ran = 0;
    let failed = 0;
    for (const s of due) {
      let error: string | null = null;
      try {
        const principal = await this.d.loadPrincipal(tenantId, s["created_by"]);
        const def = this.def(s["report_key"]);
        this.need(principal, tenantId, "report.read");
        this.need(principal, tenantId, def.permission);
        const result = await this.runDef(tenantId, principal, def, (s["params"] as Record<string, unknown>) ?? {}, undefined);
        await this.d.db.withTenant(tenantId, (tx) => this.storeExport(tx, tenantId, s["created_by"], result, "csv", s["id"]));
        ran++;
      } catch (e) {
        failed++;
        error = e instanceof Error ? e.message : String(e);
      }
      let next = this.nextAfter(s["next_run_at"] as Date, s["frequency"]);
      while (next <= now) next = this.nextAfter(next, s["frequency"]);
      await this.d.db.withTenant(tenantId, (tx) => tx.query(`UPDATE report_schedule SET next_run_at = $2, last_run_at = $3, last_error = $4 WHERE id = $1`, [s["id"], next, now, error]));
    }
    return { ran, failed };
  }
}

export type { Person };
