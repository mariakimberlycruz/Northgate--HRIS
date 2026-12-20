import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { z } from "zod";
import type { StorageAdapter } from "@northgate/platform-adapters";
import type { SensitiveReader } from "@northgate/platform-audit";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { loadDocumentSettings, renderPdf } from "@northgate/platform-pdf";
import { parseCsv, renderBankFile, renderRemittance, toCsv, validateLayout, validateRemitLayout, type BankRecord, type RemitRecord } from "./files.js";
import { payslipSpec } from "./payslip.js";
import { payslipPassword, protectPdf } from "@northgate/platform-pdf";

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
const D = (v: Decimal.Value): Decimal => new Decimal(v);
const m2 = (v: Decimal.Value): string => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const MAX_IMPORT_ROWS = 20000;

export interface OutputsDeps {
  db: Db;
  clock: Clock;
  sensitive: SensitiveReader;
  cipher: FieldCipher;
  storage: StorageAdapter | null;
}

export interface OutputView {
  id: string;
  runId: string | null;
  kind: string;
  employeeId: string | null;
  label: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  params: Record<string, unknown>;
  generatedAt: string;
}
const view = (r: Row): OutputView => ({
  id: r["id"], runId: r["run_id"], kind: r["kind"], employeeId: r["employee_id"], label: r["label"], contentType: r["content_type"], sizeBytes: r["size_bytes"], sha256: r["sha256"],
  params: r["params"] ?? {}, generatedAt: (r["generated_at"] as Date).toISOString(),
});

const templateInput = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/), name: z.string().trim().min(1).max(100), layout: z.unknown() }).strict();
const mappingInput = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/), account: z.string().trim().min(1).max(50), counterAccount: z.string().trim().min(1).max(50).optional() }).strict();
const bankInput = z.object({ templateCode: z.string() }).strict();
const remitInput = z.object({ agency: z.enum(["sss", "philhealth", "pagibig"]), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), layoutCode: z.string().max(16).optional() }).strict();
const remitLayoutInput = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/), name: z.string().trim().min(1).max(100), agency: z.enum(["sss", "philhealth", "pagibig"]), layout: z.unknown() }).strict();
const birInput = z.discriminatedUnion("form", [
  z.object({ form: z.literal("1601C"), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict(),
  z.object({ form: z.literal("1604C"), year: z.string().regex(/^\d{4}$/) }).strict(),
]);
const importInput = z.object({ payGroupId: z.string(), periodStart: z.string(), periodEnd: z.string(), label: z.string().trim().min(1).max(100), csv: z.string().min(1).max(5_000_000) }).strict();
const compareInput = z.object({ runId: z.string(), tolerance: z.string().regex(/^\d{1,9}(\.\d{1,4})?$/).optional() }).strict();

const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const r = schema.safeParse(input);
  if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
  return r.data;
};
const personName = (e: Row): string => `${e["last_name"]}, ${e["first_name"]}${e["middle_name"] ? ` ${e["middle_name"]}` : ""}`;

/**
 * Payroll outputs (BRS 12): payslips, the register, bank files, the journal, remittance and BIR data, the variance report and the
 * parallel-run comparison. Everything except the last two is generated from a locked, paid or posted run, stored encrypted with its
 * hash in object storage, and regenerable: it is never the source of anything. IDs are read through the sensitive reader, so each read
 * is checked against the field rules and logged.
 *
 * NOT agency layouts: the remittance and BIR files carry the data an agency form needs in a plain CSV. The agencies' own file
 * layouts are not in inputs/ (BRS 9.1 says layouts follow each agency's current specification), so none is invented here.
 */
export class PayrollOutputsService {
  constructor(private readonly d: OutputsDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private need(p: Principal, tenantId: string, ...permissions: string[]): void {
    if (p.tenantId !== tenantId || !permissions.some((x) => authorize(p, x, { tenantId }).allowed)) throw forbidden();
  }
  /** payslip.read is an own-scope permission: it holds for the person's own payslips only, which the queries then pick out. */
  private ownPayslips(p: Principal, tenantId: string): void {
    if (p.tenantId !== tenantId || !authorize(p, "payslip.read", { tenantId, ownerUserId: p.userId }).allowed) throw forbidden();
  }
  private maker(p: Principal, tenantId: string): void {
    this.need(p, tenantId, "payroll.prepare", "payroll.approve");
  }
  private storage(): StorageAdapter {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Object storage is not available on this service.");
    return this.d.storage;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Setup: bank layouts and journal accounts
  // -------------------------------------------------------------------------------------------------------------------

  async createBankTemplate(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parse(templateInput, input);
    const layout = validateLayout(v.layout);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM bank_file_template WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A bank file layout with that code already exists.");
      const id = newId();
      await tx.query(`INSERT INTO bank_file_template (id, tenant_id, code, name, layout, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, tenantId, v.code, v.name, JSON.stringify(layout), principal.userId]);
      await recordAudit(tx, { tenantId, action: "bank_file_template.create", entity: "bank_file_template", entityId: id, actorUserId: principal.userId, after: { code: v.code, format: layout.format }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  /** D338: an agency's remittance file, described by the company (columns, separator, header and total rows, formats). Saving a code again replaces it. */
  async saveRemitLayout(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parse(remitLayoutInput, input);
    const layout = validateRemitLayout(v.layout);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [old] = await tx.query(`SELECT id FROM remittance_layout WHERE code = $1 AND deleted_at IS NULL FOR UPDATE`, [v.code]);
      if (old) await tx.query(`UPDATE remittance_layout SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [old["id"], this.d.clock.now(), principal.userId]);
      const id = newId();
      await tx.query(`INSERT INTO remittance_layout (id, tenant_id, code, name, agency, layout, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, tenantId, v.code, v.name, v.agency, JSON.stringify(layout), principal.userId]);
      await recordAudit(tx, { tenantId, action: "remittance_layout.save", entity: "remittance_layout", entityId: id, actorUserId: principal.userId, after: { code: v.code, agency: v.agency, columns: layout.columns.length, replaced: Boolean(old) }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listRemitLayouts(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, code, name, agency, layout, active FROM remittance_layout WHERE deleted_at IS NULL ORDER BY agency, code`));
    return { items: rows.map((r) => ({ id: r["id"], code: r["code"], name: r["name"], agency: r["agency"], layout: r["layout"], active: r["active"] })) };
  }

  async listBankTemplates(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, code, name, layout, active FROM bank_file_template WHERE deleted_at IS NULL ORDER BY code`));
    return { items: rows.map((r) => ({ id: r["id"], code: r["code"], name: r["name"], layout: r["layout"], active: r["active"] })) };
  }

  async setJournalMapping(tenantId: string, principal: Principal, input: unknown): Promise<{ code: string }> {
    this.need(principal, tenantId, "payroll.manage");
    const v = parse(mappingInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [existing] = await tx.query(`SELECT id FROM journal_mapping WHERE code = $1 AND deleted_at IS NULL`, [v.code]);
      if (existing) await tx.query(`UPDATE journal_mapping SET account = $2, counter_account = $3, updated_by = $4 WHERE id = $1`, [existing["id"], v.account, v.counterAccount ?? null, principal.userId]);
      else await tx.query(`INSERT INTO journal_mapping (id, tenant_id, code, account, counter_account, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), tenantId, v.code, v.account, v.counterAccount ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "journal_mapping.set", entity: "journal_mapping", entityId: existing?.["id"] ?? null, actorUserId: principal.userId, after: { code: v.code, account: v.account, counterAccount: v.counterAccount ?? null }, occurredAt: this.d.clock.now() });
      return { code: v.code };
    });
  }

  async listJournalMappings(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read", "payroll.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT code, account, counter_account FROM journal_mapping WHERE deleted_at IS NULL ORDER BY code`));
    return { items: rows.map((r) => ({ code: r["code"], account: r["account"], counterAccount: r["counter_account"] })) };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Storing and reading outputs
  // -------------------------------------------------------------------------------------------------------------------

  private async runRow(tx: Tx, runId: string, forLock = false): Promise<Row> {
    if (!isUuid(runId)) throw notFound("Payroll run");
    const [r] = await tx.query(
      `SELECT r.*, to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe, to_char(pay_date,'YYYY-MM-DD') AS pd, g.code AS group_code, g.frequency FROM payroll_run r JOIN pay_group g ON g.id = r.pay_group_id WHERE r.id = $1 AND r.deleted_at IS NULL${forLock ? " FOR SHARE OF r" : ""}`,
      [runId],
    );
    if (!r) throw notFound("Payroll run");
    return r;
  }
  private lockedRun(run: Row): void {
    if (!["locked", "paid", "posted"].includes(run["status"])) throw fail(409, "run_not_locked", `Outputs come from a locked run. This run is ${run["status"]}.`);
  }

  /** Encrypts with the tenant's key (bound to the output), stores the ciphertext, and records it with the hash of the plain content. */
  private async store(tx: Tx, tenantId: string, principal: Principal, o: { runId: string | null; kind: string; employeeId?: string; label: string; contentType: string; bytes: Uint8Array; params?: Record<string, unknown> }): Promise<OutputView> {
    const id = newId();
    const sealed = await this.d.cipher.encrypt(tenantId, o.bytes, `payroll_output.${id}`, tx);
    const key = `tenants/${tenantId}/payroll/${o.runId ?? "none"}/${id}`;
    await this.storage().put(key, sealed, "application/octet-stream");
    await tx.query(
      `INSERT INTO payroll_output (id, tenant_id, run_id, kind, employee_id, label, content_type, storage_key, size_bytes, sha256, params, generated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, tenantId, o.runId, o.kind, o.employeeId ?? null, o.label, o.contentType, key, o.bytes.length, sha(o.bytes), JSON.stringify(o.params ?? {}), principal.userId],
    );
    await recordAudit(tx, { tenantId, action: `payroll_output.${o.kind}`, entity: o.runId ? "payroll_run" : "parallel_import", entityId: o.runId, actorUserId: principal.userId, after: { outputId: id, sha256: sha(o.bytes), size: o.bytes.length, params: o.params ?? {}, employeeId: o.employeeId ?? null }, occurredAt: this.d.clock.now() });
    return view((await tx.query(`SELECT * FROM payroll_output WHERE id = $1`, [id]))[0]!);
  }

  private async logRead(tx: Tx, tenantId: string, principal: Principal, outputId: string, kind: string, reason: string): Promise<void> {
    await tx.query(
      `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newId(), tenantId, principal.userId, principal.roles.join(","), "payroll_output", outputId, [kind], reason, this.d.clock.now()],
    );
  }

  async listOutputs(tenantId: string, principal: Principal, runId: string, o: { kind?: unknown } = {}): Promise<{ items: OutputView[]; payslips: { expected: number; made: number } }> {
    this.need(principal, tenantId, "payroll.read");
    if (!isUuid(runId)) throw notFound("Payroll run");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId);
      const rows = await tx.query(`SELECT * FROM payroll_output WHERE run_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY generated_at DESC, id LIMIT 500`, [runId, typeof o.kind === "string" ? o.kind : null]);
      // how many people have a payslip (D320): the screen warns when some are missing, and says they are made on their own within minutes
      const released = ["locked", "paid", "posted"].includes(run["status"]); // a run not yet locked has no payslips to expect
      const [c] = !released ? [] : await tx.query(
        `SELECT count(*)::int AS expected,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payroll_output o WHERE o.run_id = re.run_id AND o.employee_id = re.employee_id AND o.kind = 'payslip'))::int AS made
           FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id
          WHERE re.run_id = $1 AND re.status = 'computed' AND e.deleted_at IS NULL AND e.erased_at IS NULL`,
        [runId],
      );
      return { items: rows.map(view), payslips: { expected: c?.["expected"] ?? 0, made: c?.["made"] ?? 0 } };
    });
  }

  private async readBytes(tx: Tx, tenantId: string, row: Row): Promise<Buffer> {
    // a payslip file removed after an erasure answers "removed", not a storage error
    if (row["kind"] === "payslip" && (await tx.query(`SELECT 1 FROM stored_file_removal WHERE file_kind = 'payslip' AND source_id = $1 AND status = 'removed'`, [row["id"]])).length > 0) {
      throw fail(410, "file_removed", "This payslip file was removed after an erasure.");
    }
    const sealed = await this.storage().get(row["storage_key"]);
    const bytes = Buffer.from(await this.d.cipher.decrypt(tenantId, sealed, `payroll_output.${row["id"]}`, tx));
    if (sha(bytes) !== row["sha256"]) throw fail(500, "output_corrupt", "A stored output no longer matches its hash.");
    return bytes;
  }

  /**
   * A payslip leaves the system with a password (D201): the employee number, a dash, and the birth month and day. Put on a copy at
   * download, so the stored file and its hash never change. A person with no birth date on file cannot get an unprotected copy.
   */
  private async locked(tx: Tx, row: Row, bytes: Buffer): Promise<Buffer> {
    const [e] = await tx.query(`SELECT employee_no, to_char(birth_date,'YYYY-MM-DD') AS birth FROM employee WHERE id = $1`, [row["employee_id"]]);
    if (!e?.["employee_no"] || !e["birth"]) throw fail(409, "payslip_password_missing", "This payslip cannot be downloaded: the employee's number or birth date is missing, and the payslip password is made from them.");
    return Buffer.from(await protectPdf(bytes, payslipPassword(e["employee_no"], e["birth"])));
  }

  /**
   * The payslip file for the release e-mail (D317): the password-protected copy (D201), never the stored plain one. Null when there is
   * nothing safe to attach: the run is not released, the payslip does not belong to that user, the file was removed after an erasure, or
   * the person has no employee number or birth date on file to make the password from. The e-mail is then sent without a file.
   * `userId` null is a person with no sign-in account (D319): the payslip is matched by the employee alone, which the release job picked.
   * The read is logged against the person who gets it (the employee, when there is no user); a storage fault is thrown so the outbox retries.
   */
  async payslipForEmail(tenantId: string, runId: string, employeeId: string, userId: string | null): Promise<{ filename: string; content: Uint8Array; contentType: string } | null> {
    if (!isUuid(runId) || !isUuid(employeeId) || (userId !== null && !isUuid(userId))) return null;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(
        `SELECT o.*, r.status AS run_status, r.pay_date <= $3::date AS released, to_char(r.period_start,'YYYY-MM-DD') AS ps, to_char(r.period_end,'YYYY-MM-DD') AS pe
           FROM payroll_output o JOIN payroll_run r ON r.id = o.run_id JOIN employee e ON e.id = o.employee_id AND ($4::uuid IS NULL OR e.user_id = $4)
          WHERE o.run_id = $1 AND o.employee_id = $2 AND o.kind = 'payslip' AND r.deleted_at IS NULL AND e.deleted_at IS NULL AND e.erased_at IS NULL
          ORDER BY o.generated_at DESC LIMIT 1`,
        [runId, employeeId, this.today(), userId],
      );
      if (!row || !["paid", "posted"].includes(row["run_status"]) || !row["released"]) return null;
      let bytes: Buffer;
      try {
        bytes = await this.locked(tx, row, await this.readBytes(tx, tenantId, row));
      } catch (err) {
        if (err instanceof DomainError && (err.status === 409 || err.status === 410)) return null;
        throw err;
      }
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [newId(), tenantId, userId ?? employeeId, "system", "payroll_output", row["id"], ["payslip"], "payslip e-mailed to the employee on release", this.d.clock.now()],
      );
      return { filename: `payslip-${row["ps"]}-to-${row["pe"]}.pdf`, content: bytes, contentType: "application/pdf" };
    });
  }

  /** For payroll staff: any output of the tenant. The read is logged. */
  async download(tenantId: string, principal: Principal, outputId: string): Promise<{ output: OutputView; bytes: Buffer }> {
    if (!isUuid(outputId)) throw notFound("Output");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT * FROM payroll_output WHERE id = $1`, [outputId]);
      if (!row) throw notFound("Output");
      this.need(principal, tenantId, "payroll.read");
      const stored = await this.readBytes(tx, tenantId, row);
      const bytes = row["kind"] === "payslip" ? await this.locked(tx, row, stored) : stored;
      await this.logRead(tx, tenantId, principal, outputId, row["kind"], `download of a ${row["kind"]} output`);
      return { output: view(row), bytes };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Payslips
  // -------------------------------------------------------------------------------------------------------------------

  /** One payslip per computed person of a locked run: a PDF, stored encrypted. Running it again adds nothing for an unchanged payslip. */
  async generatePayslips(tenantId: string, principal: Principal, runId: string): Promise<{ generated: number; unchanged: number }> {
    this.maker(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId, true);
      this.lockedRun(run);
      const settings = await loadDocumentSettings(tx, tenantId);
      const unverified = (await tx.query(`SELECT 1 FROM payroll_line l JOIN rule_version v ON v.id = l.rule_version_id WHERE l.run_id = $1 AND v.verification <> 'verified' LIMIT 1`, [runId])).length > 0;
      // the person's job on the pay date (the employment record covering it), for the payslip header
      const people = await tx.query(
        `SELECT re.*, e.employee_no, e.first_name, e.middle_name, e.last_name, pos.title AS position_title, dep.name AS department_name
           FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id
           LEFT JOIN LATERAL (SELECT position_id, department_id FROM employment m WHERE m.employee_id = e.id AND m.deleted_at IS NULL AND m.superseded_by IS NULL AND m.effective_from <= $2::date
                               AND (m.effective_to IS NULL OR m.effective_to >= $2::date) ORDER BY m.effective_from DESC LIMIT 1) job ON true
           LEFT JOIN position pos ON pos.id = job.position_id LEFT JOIN department dep ON dep.id = job.department_id
          WHERE re.run_id = $1 AND re.status = 'computed' ORDER BY e.employee_no`,
        [runId, run["pd"]],
      );
      let generated = 0;
      let unchanged = 0;
      for (const p of people) {
        const lines = await tx.query(`SELECT component_code, description, kind, amount, quantity, rate FROM payroll_line WHERE run_employee_id = $1 ORDER BY seq`, [p["id"]]);
        const flags = (p["review_flags"] as Array<Record<string, any>> | null) ?? [];
        // year to date: this and earlier locked, paid or posted runs with a pay date in the same calendar year
        const [ytd] = settings.payslip.showYearToDate
          ? await tx.query(
              `SELECT COALESCE(sum(re.gross),0) AS gross, COALESCE(sum(re.net),0) AS net,
                      COALESCE((SELECT sum(l.amount) FROM payroll_line l JOIN payroll_run r2 ON r2.id = l.run_id
                                 WHERE l.employee_id = $1 AND l.kind = 'tax' AND r2.status IN ('locked','paid','posted') AND r2.deleted_at IS NULL
                                   AND date_part('year', r2.pay_date) = date_part('year', $2::date) AND r2.pay_date <= $2::date), 0) AS tax
                 FROM payroll_run_employee re JOIN payroll_run r ON r.id = re.run_id
                WHERE re.employee_id = $1 AND re.status = 'computed' AND r.status IN ('locked','paid','posted') AND r.deleted_at IS NULL
                  AND date_part('year', r.pay_date) = date_part('year', $2::date) AND r.pay_date <= $2::date`,
              [p["employee_id"], run["pd"]],
            )
          : [];
        const bytes = Buffer.from(await renderPdf(payslipSpec(settings, {
          employeeName: personName(p), employeeNo: p["employee_no"], position: p["position_title"], department: p["department_name"], payGroup: run["group_code"],
          periodStart: run["ps"], periodEnd: run["pe"], payDate: run["pd"], gross: p["gross"], totalDeductions: p["total_deductions"], net: p["net"],
          lines: lines.map((l) => ({ code: l["component_code"], description: l["description"], kind: l["kind"], amount: l["amount"], quantity: l["quantity"], rate: l["rate"] })),
          deferred: flags.filter((f) => f["type"] === "deferred_deduction").map((f) => ({ description: String(f["description"]), amount: String(f["amount"]) })),
          ytd: ytd ? { gross: String(ytd["gross"]), tax: String(ytd["tax"]), net: String(ytd["net"]) } : null,
          unverified,
        })));
        const [prev] = await tx.query(`SELECT sha256 FROM payroll_output WHERE run_id = $1 AND kind = 'payslip' AND employee_id = $2 ORDER BY generated_at DESC LIMIT 1`, [runId, p["employee_id"]]);
        if (prev && prev["sha256"] === sha(bytes)) {
          unchanged++;
          continue;
        }
        await this.store(tx, tenantId, principal, { runId, kind: "payslip", employeeId: p["employee_id"], label: `Payslip ${p["employee_no"]} ${run["ps"]} to ${run["pe"]}`, contentType: "application/pdf", bytes, params: { employeeNo: p["employee_no"] } });
        generated++;
      }
      return { generated, unchanged };
    });
  }

  /** An employee's own payslips, released on the pay date once the run is paid or posted. */
  async myPayslips(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.ownPayslips(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [emp] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      if (!emp) return { items: [] };
      const rows = await tx.query(
        `SELECT DISTINCT ON (o.run_id) o.id, o.run_id, to_char(r.period_start,'YYYY-MM-DD') AS ps, to_char(r.period_end,'YYYY-MM-DD') AS pe, to_char(r.pay_date,'YYYY-MM-DD') AS pd
           FROM payroll_output o JOIN payroll_run r ON r.id = o.run_id
          WHERE o.kind = 'payslip' AND o.employee_id = $1 AND r.status IN ('paid', 'posted') AND r.pay_date <= $2::date
          ORDER BY o.run_id, o.generated_at DESC`,
        [emp["id"], this.today()],
      );
      return { items: rows.map((r) => ({ id: r["id"], runId: r["run_id"], periodStart: r["ps"], periodEnd: r["pe"], payDate: r["pd"] })).sort((a, b) => (a.payDate < b.payDate ? 1 : -1)) };
    });
  }

  async downloadMyPayslip(tenantId: string, principal: Principal, outputId: string): Promise<{ output: OutputView; bytes: Buffer }> {
    if (!isUuid(outputId)) throw notFound("Payslip");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(
        `SELECT o.*, r.status AS run_status, r.pay_date <= $2::date AS released FROM payroll_output o JOIN payroll_run r ON r.id = o.run_id WHERE o.id = $1 AND o.kind = 'payslip'`,
        [outputId, this.today()],
      );
      const [emp] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      // someone else's payslip, or none at all, looks the same
      if (!row || !emp || row["employee_id"] !== emp["id"]) throw notFound("Payslip");
      this.ownPayslips(principal, tenantId);
      if (!["paid", "posted"].includes(row["run_status"]) || !row["released"]) throw fail(403, "payslip_not_released", "This payslip is released on the pay date, once the run is paid.");
      const bytes = await this.locked(tx, row, await this.readBytes(tx, tenantId, row));
      await this.logRead(tx, tenantId, principal, outputId, "payslip", "employee viewed own payslip");
      return { output: view(row), bytes };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Register, bank file, journal
  // -------------------------------------------------------------------------------------------------------------------

  async generateRegister(tenantId: string, principal: Principal, runId: string): Promise<OutputView> {
    this.maker(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId, true);
      this.lockedRun(run);
      const people = await tx.query(`SELECT re.*, e.employee_no, e.first_name, e.middle_name, e.last_name FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed' ORDER BY e.employee_no`, [runId]);
      const lines = await tx.query(`SELECT employee_id, component_code, kind, amount FROM payroll_line WHERE run_id = $1 ORDER BY seq`, [runId]);
      const codes = [...new Set(lines.map((l) => l["component_code"] as string))].sort();
      const head = ["employee_no", "name", ...codes, "gross", "total_deductions", "net", "employer_cost"];
      const body = people.map((p) => {
        const mine = lines.filter((l) => l["employee_id"] === p["employee_id"]);
        return [p["employee_no"], personName(p), ...codes.map((c) => { const s = mine.filter((l) => l["component_code"] === c).reduce<Decimal>((n, l) => n.plus(l["amount"]), D(0)); return mine.some((l) => l["component_code"] === c) ? m2(s) : ""; }), m2(p["gross"]), m2(p["total_deductions"]), m2(p["net"]), m2(p["employer_cost"])];
      });
      const sum = (f: (p: Row) => Decimal.Value) => m2(people.reduce<Decimal>((n, p) => n.plus(f(p)), D(0)));
      const totals = ["TOTAL", "", ...codes.map((c) => m2(lines.filter((l) => l["component_code"] === c).reduce<Decimal>((n, l) => n.plus(l["amount"]), D(0)))), sum((p) => p["gross"]), sum((p) => p["total_deductions"]), sum((p) => p["net"]), sum((p) => p["employer_cost"])];
      const bytes = Buffer.from(toCsv([head, ...body, totals]), "utf8");
      return this.store(tx, tenantId, principal, { runId, kind: "register", label: `Payroll register ${run["group_code"]} ${run["ps"]} to ${run["pe"]}`, contentType: "text/csv", bytes, params: { employees: people.length } });
    });
  }

  async generateBankFile(tenantId: string, principal: Principal, runId: string, input: unknown): Promise<{ output: OutputView; included: number; total: string; skipped: Array<{ employeeNo: string; reason: string }> }> {
    this.maker(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId, true);
      const v = parse(bankInput, input); // the run is looked up before the body is judged
      this.lockedRun(run);
      const [tpl] = await tx.query(`SELECT * FROM bank_file_template WHERE code = $1 AND deleted_at IS NULL`, [v.templateCode]);
      if (!tpl) throw fail(404, "template_not_found", `There is no bank file layout "${v.templateCode}".`);
      if (!tpl["active"]) throw fail(409, "template_inactive", "That bank file layout is not active.");
      const layout = validateLayout(tpl["layout"]);
      const people = await tx.query(`SELECT re.*, e.employee_no, e.first_name, e.middle_name, e.last_name FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed' ORDER BY e.employee_no`, [runId]);
      const records: BankRecord[] = [];
      const skipped: Array<{ employeeNo: string; reason: string }> = [];
      for (const p of people) {
        if (D(p["net"]).lte(0)) {
          skipped.push({ employeeNo: p["employee_no"], reason: "net pay is zero" });
          continue;
        }
        const [comp] = await tx.query(`SELECT id, bank_account_enc FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL AND daterange(effective_from, effective_to, '[]') && daterange($2::date, $3::date, '[]') ORDER BY effective_from DESC LIMIT 1`, [p["employee_id"], run["ps"], run["pe"]]);
        if (!comp?.["bank_account_enc"]) {
          skipped.push({ employeeNo: p["employee_no"], reason: "no bank account on file" });
          continue;
        }
        const secret = await this.d.sensitive.read(tx, { principal, reason: `bank file for payroll run ${runId}` }, { entity: "employee", entityId: p["employee_id"] }, [
          { key: "bank_account", blob: comp["bank_account_enc"], aad: `employee_compensation.bank_account_enc.${comp["id"]}` },
        ]);
        records.push({ employeeNo: p["employee_no"], employeeName: personName(p), accountNumber: secret["bank_account"]!, amount: D(p["net"]), sequence: records.length + 1 });
      }
      if (records.length === 0) throw fail(409, "nothing_to_pay", "No one in this run has net pay and a bank account on file.");
      let rendered;
      try {
        rendered = renderBankFile(layout, { payDate: run["pd"], periodStart: run["ps"], periodEnd: run["pe"] }, records);
      } catch (e) {
        if (e instanceof DomainError) throw e;
        throw e;
      }
      const output = await this.store(tx, tenantId, principal, { runId, kind: "bank_file", label: `Bank file ${v.templateCode} ${run["group_code"]} ${run["ps"]} to ${run["pe"]}`, contentType: "text/plain", bytes: Buffer.from(rendered.text, "utf8"), params: { templateCode: v.templateCode, records: records.length, total: rendered.total.toFixed(2), skipped: skipped.length } });
      return { output, included: records.length, total: rendered.total.toFixed(2), skipped };
    });
  }

  async generateJournal(tenantId: string, principal: Principal, runId: string): Promise<OutputView> {
    this.maker(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId, true);
      this.lockedRun(run);
      const people = await tx.query(`SELECT employee_id, net FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed'`, [runId]);
      const ids = people.map((p) => p["employee_id"]);
      const lines = ids.length === 0 ? [] : await tx.query(`SELECT component_code, kind, amount FROM payroll_line WHERE run_id = $1 AND employee_id = ANY($2::uuid[])`, [runId, ids]);
      const maps = new Map((await tx.query(`SELECT code, account, counter_account FROM journal_mapping WHERE deleted_at IS NULL`)).map((r) => [r["code"] as string, r]));
      const codes = [...new Set(lines.map((l) => l["component_code"] as string))].sort();
      const missing = [...codes, "NET_PAY"].filter((c) => !maps.has(c));
      if (missing.length > 0) throw fail(409, "journal_mapping_missing", `No journal account is set for: ${missing.join(", ")}.`, { codes: missing });
      const noCounter = codes.filter((c) => lines.some((l) => l["component_code"] === c && l["kind"] === "employer_contribution") && !maps.get(c)!["counter_account"]);
      if (noCounter.length > 0) throw fail(409, "journal_mapping_missing", `An employer contribution needs a counter account: ${noCounter.join(", ")}.`, { codes: noCounter });
      const entries: Array<{ account: string; debit: Decimal; credit: Decimal; description: string }> = [];
      const add = (account: string, side: "debit" | "credit", amount: Decimal, description: string) => {
        if (amount.isZero()) return;
        // an amount on its unusual side (an absence deduction, a tax refund) goes to the other side of the same account
        const s = amount.isNegative() ? (side === "debit" ? "credit" : "debit") : side;
        entries.push({ account, debit: s === "debit" ? amount.abs() : D(0), credit: s === "credit" ? amount.abs() : D(0), description });
      };
      for (const c of codes) {
        const mine = lines.filter((l) => l["component_code"] === c);
        const total = mine.reduce<Decimal>((n, l) => n.plus(l["amount"]), D(0));
        const kind = mine[0]!["kind"] as string;
        const map = maps.get(c)!;
        if (kind === "earning" || kind === "adjustment") add(map["account"], "debit", total, c);
        else if (kind === "employer_contribution") {
          add(map["account"], "debit", total, `${c} employer expense`);
          add(map["counter_account"], "credit", total, `${c} employer liability`);
        } else add(map["account"], "credit", total, c);
      }
      const net = people.reduce<Decimal>((n, p) => n.plus(p["net"]), D(0));
      add(maps.get("NET_PAY")!["account"], "credit", net, "Net pay");
      const debit = entries.reduce<Decimal>((n, e) => n.plus(e.debit), D(0));
      const credit = entries.reduce<Decimal>((n, e) => n.plus(e.credit), D(0));
      if (!debit.eq(credit)) throw fail(500, "journal_unbalanced", `The journal does not balance (debit ${m2(debit)}, credit ${m2(credit)}). Check the mappings.`);
      const ref = `PR-${run["group_code"]}-${run["pe"]}`;
      const rows = [["date", "reference", "account", "debit", "credit", "description"], ...entries.map((e) => [run["pd"], ref, e.account, e.debit.isZero() ? "" : m2(e.debit), e.credit.isZero() ? "" : m2(e.credit), e.description]), ["", "", "TOTAL", m2(debit), m2(credit), ""]];
      return this.store(tx, tenantId, principal, { runId, kind: "journal", label: `Journal ${ref}`, contentType: "text/csv", bytes: Buffer.from(toCsv(rows), "utf8"), params: { lines: entries.length, total: m2(debit) } });
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Remittance and BIR data (plain CSV, not agency layouts)
  // -------------------------------------------------------------------------------------------------------------------

  private async monthLines(tx: Tx, from: string, to: string): Promise<{ runs: Row[]; lines: Row[] }> {
    const runs = await tx.query(`SELECT id, to_char(period_end,'YYYY-MM-DD') AS pe FROM payroll_run WHERE status IN ('locked', 'paid', 'posted') AND period_end >= $1::date AND period_end <= $2::date AND deleted_at IS NULL ORDER BY period_end, id`, [from, to]);
    const ids = runs.map((r) => r["id"]);
    const lines = ids.length === 0 ? [] : await tx.query(
      `SELECT l.employee_id, l.run_id, l.component_code, l.kind, l.amount, l.taxable, l.pre_tax, c.remit_agency, c.remit_part
         FROM payroll_line l JOIN payroll_run_employee re ON re.id = l.run_employee_id AND re.status = 'computed' LEFT JOIN pay_component c ON c.code = l.component_code AND c.deleted_at IS NULL
        WHERE l.run_id = ANY($1::uuid[])`,
      [ids],
    );
    return { runs, lines };
  }

  async generateRemittance(tenantId: string, principal: Principal, input: unknown): Promise<OutputView> {
    this.maker(principal, tenantId);
    const v = parse(remitInput, input);
    const idField = { sss: ["sss_no", "sss_no_enc"], philhealth: ["philhealth_no", "philhealth_no_enc"], pagibig: ["pagibig_no", "pagibig_no_enc"] }[v.agency] as [string, string];
    const [y, mo] = v.month.split("-").map(Number) as [number, number];
    const from = `${v.month}-01`;
    const to = `${v.month}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}`;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { runs, lines } = await this.monthLines(tx, from, to);
      if (runs.length === 0) throw fail(409, "no_locked_runs", `There is no locked run ending in ${v.month}.`);
      const mine = lines.filter((l) => l["remit_agency"] === v.agency);
      if (mine.length === 0) throw fail(409, "no_remittance_components", `No pay component is marked for ${v.agency} remittance, or none produced a line in ${v.month}.`);
      const byEmp = new Map<string, { employee: Decimal; employer: Decimal; ec: Decimal }>();
      for (const l of mine) {
        const e = byEmp.get(l["employee_id"]) ?? { employee: D(0), employer: D(0), ec: D(0) };
        const part = l["remit_part"] as "employee" | "employer" | "ec";
        e[part] = e[part].plus(l["amount"]);
        byEmp.set(l["employee_id"], e);
      }
      const emps = await tx.query(`SELECT id, employee_no, first_name, middle_name, last_name, to_char(birth_date,'YYYY-MM-DD') AS birth_s, ${idField[1]} AS enc FROM employee WHERE id = ANY($1::uuid[]) ORDER BY employee_no`, [[...byEmp.keys()]]);
      // D338: written in the company's layout for this agency when one is chosen
      let layoutRow: Row | undefined;
      if (v.layoutCode !== undefined) {
        [layoutRow] = await tx.query(`SELECT * FROM remittance_layout WHERE code = $1 AND deleted_at IS NULL`, [v.layoutCode]);
        if (!layoutRow) throw fail(404, "layout_not_found", `There is no remittance layout "${v.layoutCode}".`);
        if (layoutRow["agency"] !== v.agency) throw fail(409, "layout_agency_mismatch", `Layout ${v.layoutCode} is for ${String(layoutRow["agency"]).toUpperCase()}, not ${v.agency.toUpperCase()}.`);
        if (!layoutRow["active"]) throw fail(409, "layout_inactive", "That remittance layout is not active.");
      }
      const records: RemitRecord[] = [];
      const head = ["employee_no", "name", `${v.agency}_no`, "employee_share", "employer_share", ...(v.agency === "sss" ? ["ec"] : []), "total"];
      const body: string[][] = [];
      let tEe = D(0); let tEr = D(0); let tEc = D(0);
      for (const e of emps) {
        const a = byEmp.get(e["id"])!;
        const number = e["enc"] ? (await this.d.sensitive.read(tx, { principal, reason: `${v.agency} remittance data for ${v.month}` }, { entity: "employee", entityId: e["id"] }, [{ key: idField[0], blob: e["enc"], aad: `employee.${idField[1]}.${e["id"]}` }]))[idField[0]]! : "";
        body.push([e["employee_no"], personName(e), number, m2(a.employee), m2(a.employer), ...(v.agency === "sss" ? [m2(a.ec)] : []), m2(a.employee.plus(a.employer).plus(a.ec))]);
        records.push({ employee_no: e["employee_no"], last_name: e["last_name"], first_name: e["first_name"], middle_name: e["middle_name"] ?? "", birth_date: e["birth_s"] ?? "", agency_no: number, employee_share: a.employee, employer_share: a.employer, ec: a.ec });
        tEe = tEe.plus(a.employee); tEr = tEr.plus(a.employer); tEc = tEc.plus(a.ec);
      }
      const total = ["TOTAL", "", "", m2(tEe), m2(tEr), ...(v.agency === "sss" ? [m2(tEc)] : []), m2(tEe.plus(tEr).plus(tEc))];
      if (layoutRow) {
        const text = renderRemittance(validateRemitLayout(layoutRow["layout"]), v.month, records);
        return this.store(tx, tenantId, principal, { runId: null, kind: "remittance", label: `${v.agency.toUpperCase()} remittance ${v.month} (${layoutRow["code"]} layout)`, contentType: "text/csv", bytes: Buffer.from(text, "utf8"), params: { agency: v.agency, month: v.month, employees: records.length, runs: runs.length, layout: layoutRow["code"] } });
      }
      return this.store(tx, tenantId, principal, { runId: null, kind: "remittance", label: `${v.agency.toUpperCase()} remittance data ${v.month} (not the agency layout)`, contentType: "text/csv", bytes: Buffer.from(toCsv([head, ...body, total]), "utf8"), params: { agency: v.agency, month: v.month, employees: body.length, runs: runs.length } });
    });
  }

  async generateBirData(tenantId: string, principal: Principal, input: unknown): Promise<OutputView> {
    this.maker(principal, tenantId);
    const v = parse(birInput, input);
    const from = v.form === "1601C" ? `${v.month}-01` : `${v.year}-01-01`;
    const to = v.form === "1601C" ? `${v.month}-${String(new Date(Date.UTC(Number(v.month.slice(0, 4)), Number(v.month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}` : `${v.year}-12-31`;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { runs, lines } = await this.monthLines(tx, from, to);
      if (runs.length === 0) throw fail(409, "no_locked_runs", `There is no locked run ending between ${from} and ${to}.`);
      const byEmp = new Map<string, { gross: Decimal; contributions: Decimal; taxable: Decimal; tax: Decimal }>();
      for (const l of lines) {
        const e = byEmp.get(l["employee_id"]) ?? { gross: D(0), contributions: D(0), taxable: D(0), tax: D(0) };
        const amount = D(l["amount"]);
        if (l["kind"] === "earning" || (l["kind"] === "adjustment" && amount.gt(0))) e.gross = e.gross.plus(amount);
        if (l["taxable"]) e.taxable = e.taxable.plus(amount);
        if (l["pre_tax"]) { e.taxable = e.taxable.minus(amount); e.contributions = e.contributions.plus(amount); }
        if (l["kind"] === "tax") e.tax = e.tax.plus(amount);
        byEmp.set(l["employee_id"], e);
      }
      const emps = await tx.query(`SELECT id, employee_no, first_name, middle_name, last_name, tin_enc FROM employee WHERE id = ANY($1::uuid[]) ORDER BY employee_no`, [[...byEmp.keys()]]);
      const head = ["employee_no", "name", "tin", "gross_compensation", "mandatory_contributions", "taxable_compensation", "tax_withheld"];
      const body: string[][] = [];
      let tg = D(0); let tc = D(0); let tt = D(0); let tw = D(0);
      for (const e of emps) {
        const a = byEmp.get(e["id"])!;
        const tin = e["tin_enc"] ? (await this.d.sensitive.read(tx, { principal, reason: `BIR ${v.form} data` }, { entity: "employee", entityId: e["id"] }, [{ key: "tin", blob: e["tin_enc"], aad: `employee.tin_enc.${e["id"]}` }]))["tin"]! : "";
        body.push([e["employee_no"], personName(e), tin, m2(a.gross), m2(a.contributions), m2(a.taxable), m2(a.tax)]);
        tg = tg.plus(a.gross); tc = tc.plus(a.contributions); tt = tt.plus(a.taxable); tw = tw.plus(a.tax);
      }
      const period = v.form === "1601C" ? v.month : v.year;
      return this.store(tx, tenantId, principal, { runId: null, kind: "bir_data", label: `BIR ${v.form} data ${period} (not the BIR layout)`, contentType: "text/csv", bytes: Buffer.from(toCsv([head, ...body, ["TOTAL", "", "", m2(tg), m2(tc), m2(tt), m2(tw)]]), "utf8"), params: { form: v.form, period, employees: body.length, runs: runs.length } });
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Variance against the previous run
  // -------------------------------------------------------------------------------------------------------------------

  /** This run against the previous live run of the same pay group, by person and component, to review before approving. */
  async variance(tenantId: string, principal: Principal, runId: string, o: { thresholdPercent?: unknown } = {}): Promise<Record<string, unknown>> {
    this.need(principal, tenantId, "payroll.read");
    const threshold = o.thresholdPercent === undefined ? D(10) : (() => { try { const t = D(String(o.thresholdPercent)); if (t.isNegative() || t.gt(1000)) throw new Error(); return t; } catch { throw fail(400, "validation_error", "thresholdPercent must be a number from 0 to 1000."); } })();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const run = await this.runRow(tx, runId);
      const [prev] = await tx.query(`SELECT id, to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe FROM payroll_run WHERE pay_group_id = $1 AND period_end < $2::date AND status NOT IN ('voided', 'draft') AND deleted_at IS NULL ORDER BY period_end DESC LIMIT 1`, [run["pay_group_id"], run["ps"]]);
      const load = async (id: string) => {
        const people = await tx.query(`SELECT re.employee_id, re.gross, re.net, e.employee_no FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed'`, [id]);
        const lines = await tx.query(`SELECT employee_id, component_code, amount FROM payroll_line WHERE run_id = $1`, [id]);
        return { people, lines };
      };
      const cur = await load(runId);
      if (!prev) return { runId, previousRunId: null, thresholdPercent: threshold.toFixed(), people: cur.people.map((p) => ({ employeeNo: p["employee_no"], status: "new", net: m2(p["net"]) })), flagged: 0 };
      const old = await load(prev["id"]);
      const oldBy = new Map(old.people.map((p) => [p["employee_id"], p]));
      const curBy = new Map(cur.people.map((p) => [p["employee_id"], p]));
      const people: Array<Record<string, unknown>> = [];
      for (const p of cur.people) {
        const o2 = oldBy.get(p["employee_id"]);
        if (!o2) { people.push({ employeeNo: p["employee_no"], status: "new", net: m2(p["net"]), flagged: true }); continue; }
        const delta = D(p["net"]).minus(o2["net"]);
        const pct = D(o2["net"]).isZero() ? (delta.isZero() ? D(0) : D(100)) : delta.div(D(o2["net"]).abs()).times(100);
        const comps: Array<Record<string, string>> = [];
        const codes = new Set([...cur.lines.filter((l) => l["employee_id"] === p["employee_id"]), ...old.lines.filter((l) => l["employee_id"] === p["employee_id"])].map((l) => l["component_code"] as string));
        for (const c of [...codes].sort()) {
          const a = cur.lines.filter((l) => l["employee_id"] === p["employee_id"] && l["component_code"] === c).reduce<Decimal>((n, l) => n.plus(l["amount"]), D(0));
          const b = old.lines.filter((l) => l["employee_id"] === p["employee_id"] && l["component_code"] === c).reduce<Decimal>((n, l) => n.plus(l["amount"]), D(0));
          if (!a.eq(b)) comps.push({ component: c, previous: m2(b), current: m2(a), change: m2(a.minus(b)) });
        }
        people.push({ employeeNo: p["employee_no"], status: "changed", previousNet: m2(o2["net"]), net: m2(p["net"]), change: m2(delta), changePercent: pct.toDecimalPlaces(2).toFixed(2), flagged: pct.abs().gte(threshold) && !delta.isZero(), components: comps });
      }
      for (const p of old.people) if (!curBy.has(p["employee_id"])) people.push({ employeeNo: p["employee_no"], status: "not_in_this_run", previousNet: m2(p["net"]), flagged: true });
      people.sort((a, b) => String(a["employeeNo"]).localeCompare(String(b["employeeNo"])));
      return { runId, previousRunId: prev["id"], previousPeriod: `${prev["ps"]} to ${prev["pe"]}`, thresholdPercent: threshold.toFixed(), people, flagged: people.filter((x) => x["flagged"]).length };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Parallel run (AC-27)
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Imports the customer's current payroll results for a period: a CSV with a header row employee_no, component_code, amount.
   * Component codes are Northgate's (BASIC, SSS_EE, WHT and so on) or the totals GROSS and NET. The same file twice is refused.
   */
  async importParallel(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string; rows: number; people: number }> {
    this.maker(principal, tenantId);
    const v = parse(importInput, input);
    if (!isDate(v.periodStart) || !isDate(v.periodEnd) || v.periodEnd < v.periodStart) throw fail(400, "validation_error", "Invalid request: dates must be real, and the period must not end before it starts.");
    if (!isUuid(v.payGroupId)) throw notFound("Pay group");
    const table = parseCsv(v.csv);
    const head = table[0]?.map((h) => h.trim().toLowerCase());
    if (!head || head.join(",") !== "employee_no,component_code,amount") throw fail(400, "invalid_csv", "The first row must be: employee_no,component_code,amount");
    const body = table.slice(1);
    if (body.length === 0) throw fail(400, "invalid_csv", "The file has no rows.");
    if (body.length > MAX_IMPORT_ROWS) throw fail(400, "invalid_csv", `At most ${MAX_IMPORT_ROWS} rows per import.`);
    const problems: string[] = [];
    const seen = new Set<string>();
    const rows: Array<{ no: string; code: string; amount: Decimal }> = [];
    body.forEach((r, i) => {
      const line = i + 2;
      if (r.length !== 3) return void problems.push(`row ${line}: expected 3 cells`);
      const [no, code, amount] = r.map((x) => x.trim()) as [string, string, string];
      if (!/^[A-Za-z0-9-]{1,32}$/.test(no)) return void problems.push(`row ${line}: bad employee_no`);
      if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(code)) return void problems.push(`row ${line}: bad component_code`);
      if (!/^-?\d{1,14}(\.\d{1,4})?$/.test(amount)) return void problems.push(`row ${line}: bad amount`);
      const key = `${no}|${code}`;
      if (seen.has(key)) return void problems.push(`row ${line}: ${no} ${code} appears twice`);
      seen.add(key);
      rows.push({ no, code, amount: D(amount) });
    });
    if (problems.length > 0) throw fail(400, "invalid_csv", `The file has problems: ${problems.slice(0, 20).join("; ")}${problems.length > 20 ? `; and ${problems.length - 20} more` : ""}.`, { problems });
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM pay_group WHERE id = $1 AND deleted_at IS NULL`, [v.payGroupId])).length === 0) throw notFound("Pay group");
      const hash = sha(JSON.stringify(rows.map((r) => [r.no, r.code, r.amount.toFixed(4)]).sort()));
      if ((await tx.query(`SELECT 1 FROM parallel_import WHERE pay_group_id = $1 AND period_start = $2::date AND period_end = $3::date AND source_hash = $4`, [v.payGroupId, v.periodStart, v.periodEnd, hash])).length > 0) throw fail(409, "duplicate_import", "This exact file has already been imported for this period.");
      const id = newId();
      await tx.query(`INSERT INTO parallel_import (id, tenant_id, pay_group_id, period_start, period_end, label, source_hash, row_count, imported_by) VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9)`, [id, tenantId, v.payGroupId, v.periodStart, v.periodEnd, v.label, hash, rows.length, principal.userId]);
      for (const r of rows) await tx.query(`INSERT INTO parallel_import_row (id, tenant_id, import_id, employee_no, component_code, amount) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), tenantId, id, r.no, r.code, r.amount.toFixed(4)]);
      await recordAudit(tx, { tenantId, action: "parallel_import.create", entity: "parallel_import", entityId: id, actorUserId: principal.userId, after: { payGroupId: v.payGroupId, periodStart: v.periodStart, periodEnd: v.periodEnd, rows: rows.length }, occurredAt: this.d.clock.now() });
      return { id, rows: rows.length, people: new Set(rows.map((r) => r.no)).size };
    });
  }

  async listParallelImports(tenantId: string, principal: Principal, payGroupId?: unknown): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read");
    if (payGroupId !== undefined && !isUuid(payGroupId)) throw fail(400, "validation_error", "payGroupId must be an id.");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, pay_group_id, label, row_count, to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe, created_at FROM parallel_import WHERE ($1::uuid IS NULL OR pay_group_id = $1) ORDER BY period_start, created_at LIMIT 200`, [payGroupId ?? null]));
    return { items: rows.map((r) => ({ id: r["id"], payGroupId: r["pay_group_id"], label: r["label"], rows: r["row_count"], periodStart: r["ps"], periodEnd: r["pe"], importedAt: (r["created_at"] as Date).toISOString() })) };
  }

  /**
   * Compares an import with a run of the same pay group and period. Differences are listed by person and component, with a summary by
   * component. A difference within the tolerance (default 1.00 a line, BRS 8.4) counts as a match. The comparison is stored as an output.
   */
  async compareParallel(tenantId: string, principal: Principal, importId: string, input: unknown): Promise<Record<string, unknown>> {
    this.maker(principal, tenantId);
    if (!isUuid(importId)) throw notFound("Parallel import");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [imp] = await tx.query(`SELECT *, to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe FROM parallel_import WHERE id = $1`, [importId]);
      if (!imp) throw notFound("Parallel import");
      const v = parse(compareInput, input);
      const tolerance = D(v.tolerance ?? "1.00");
      const run = await this.runRow(tx, v.runId);
      if (run["pay_group_id"] !== imp["pay_group_id"] || run["ps"] !== imp["ps"] || run["pe"] !== imp["pe"]) throw fail(409, "period_mismatch", "The run is for a different pay group or period than the import.");
      if (["draft", "voided"].includes(run["status"])) throw fail(409, "run_not_computed", `A ${run["status"]} run cannot be compared.`);
      const theirs = await tx.query(`SELECT employee_no, component_code, amount FROM parallel_import_row WHERE import_id = $1`, [importId]);
      const ours = await tx.query(
        `SELECT e.employee_no, l.component_code, SUM(l.amount) AS amount FROM payroll_line l JOIN employee e ON e.id = l.employee_id JOIN payroll_run_employee re ON re.id = l.run_employee_id AND re.status = 'computed' WHERE l.run_id = $1 GROUP BY e.employee_no, l.component_code`,
        [v.runId],
      );
      const totals = await tx.query(`SELECT e.employee_no, re.gross, re.net FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed'`, [v.runId]);
      const mine = new Map<string, Decimal>();
      for (const r of ours) mine.set(`${r["employee_no"]}|${r["component_code"]}`, D(r["amount"]));
      for (const t of totals) { mine.set(`${t["employee_no"]}|GROSS`, D(t["gross"])); mine.set(`${t["employee_no"]}|NET`, D(t["net"])); }
      const customer = new Map<string, Decimal>(theirs.map((r) => [`${r["employee_no"]}|${r["component_code"]}`, D(r["amount"])]));
      const importedPeople = new Set(theirs.map((r) => r["employee_no"] as string));
      const items: Array<{ employeeNo: string; component: string; customer: string; northgate: string; difference: string; status: "match" | "mismatch" | "missing_in_northgate" | "missing_in_import" }> = [];
      for (const [k, c] of customer) {
        const [no, code] = k.split("|") as [string, string];
        const n = mine.get(k);
        if (n === undefined) items.push({ employeeNo: no, component: code, customer: m2(c), northgate: "", difference: "", status: "missing_in_northgate" });
        else { const diff = n.minus(c); items.push({ employeeNo: no, component: code, customer: m2(c), northgate: m2(n), difference: m2(diff), status: diff.abs().lte(tolerance) ? "match" : "mismatch" }); }
      }
      // what Northgate worked out for the people in the file that the file does not mention (the totals GROSS and NET are only compared when given)
      for (const [k, n] of mine) {
        const [no, code] = k.split("|") as [string, string];
        if (!importedPeople.has(no) || customer.has(k) || code === "GROSS" || code === "NET") continue;
        if (n.isZero()) continue;
        items.push({ employeeNo: no, component: code, customer: "", northgate: m2(n), difference: "", status: "missing_in_import" });
      }
      items.sort((a, b) => a.employeeNo.localeCompare(b.employeeNo) || a.component.localeCompare(b.component));
      const by = new Map<string, { compared: number; matches: number; mismatches: number; missing: number; absDiff: Decimal }>();
      for (const it of items) {
        const e = by.get(it.component) ?? { compared: 0, matches: 0, mismatches: 0, missing: 0, absDiff: D(0) };
        e.compared++;
        if (it.status === "match") e.matches++;
        else if (it.status === "mismatch") { e.mismatches++; e.absDiff = e.absDiff.plus(D(it.difference).abs()); } else e.missing++;
        by.set(it.component, e);
      }
      const byComponent = [...by].map(([component, e]) => ({ component, compared: e.compared, matches: e.matches, mismatches: e.mismatches, missing: e.missing, totalAbsoluteDifference: m2(e.absDiff) })).sort((a, b) => a.component.localeCompare(b.component));
      const count = (s: string) => items.filter((i) => i.status === s).length;
      const summary = {
        importId, runId: v.runId, tolerance: tolerance.toFixed(2), lines: items.length, matches: count("match"), mismatches: count("mismatch"), missingInNorthgate: count("missing_in_northgate"), missingInImport: count("missing_in_import"),
        matchRatePercent: items.length === 0 ? "0.00" : D(count("match")).div(items.length).times(100).toFixed(2),
        peopleInNorthgateNotInImport: totals.filter((t) => !importedPeople.has(t["employee_no"])).map((t) => t["employee_no"] as string).sort(),
      };
      const csv = toCsv([["employee_no", "component", "customer", "northgate", "difference", "status"], ...items.map((i) => [i.employeeNo, i.component, i.customer, i.northgate, i.difference, i.status])]);
      const output = await this.store(tx, tenantId, principal, { runId: v.runId, kind: "parallel_comparison", label: `Parallel-run comparison ${imp["label"]} ${imp["ps"]} to ${imp["pe"]}`, contentType: "text/csv", bytes: Buffer.from(csv, "utf8"), params: summary });
      return { ...summary, byComponent, differences: items.filter((i) => i.status !== "match"), outputId: output.id };
    });
  }

  /** The match rate of each stored comparison of a pay group, oldest first: whether the two payrolls are converging over cycles. */
  async convergence(tenantId: string, principal: Principal, payGroupId: string): Promise<{ cycles: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "payroll.read");
    if (!isUuid(payGroupId)) throw notFound("Pay group");
    const rows = await this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM pay_group WHERE id = $1 AND deleted_at IS NULL`, [payGroupId])).length === 0) throw notFound("Pay group");
      return tx.query(
        `SELECT DISTINCT ON (r.id) o.params, o.generated_at, to_char(r.period_start,'YYYY-MM-DD') AS ps, to_char(r.period_end,'YYYY-MM-DD') AS pe
           FROM payroll_output o JOIN payroll_run r ON r.id = o.run_id WHERE o.kind = 'parallel_comparison' AND r.pay_group_id = $1 ORDER BY r.id, o.generated_at DESC`,
        [payGroupId],
      );
    });
    return { cycles: rows.map((r) => ({ periodStart: r["ps"], periodEnd: r["pe"], lines: r["params"]["lines"], matches: r["params"]["matches"], mismatches: r["params"]["mismatches"], matchRatePercent: r["params"]["matchRatePercent"], comparedAt: (r["generated_at"] as Date).toISOString() })).sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1)) };
  }
}
