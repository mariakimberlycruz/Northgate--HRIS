import { createHash } from "node:crypto";
import type { ScanAdapter, StorageAdapter } from "@northgate/platform-adapters";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { accessLevel, businessDate, CURRENT_EMPLOYMENT, loadScope, type Level } from "@northgate/platform-hr";
import { loadDocumentSettings } from "@northgate/platform-pdf";
import { PDFDocument } from "pdf-lib";
import type { Principal } from "@northgate/platform-identity";
import type { OutboxService } from "@northgate/platform-jobs";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { DownloadTokenError, DOWNLOAD_TTL_MS, signDownloadToken, verifyDownloadToken } from "./token.js";
import { DocumentTypeService } from "./types201.js";
import { buildChecklists, manages201, sweepReminders201 } from "./file201.js";
import { renderFile201, type ExportEntry } from "./export201.js";

type Row = Record<string, any>;

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

interface FileKind {
  magic: (b: Buffer) => boolean;
  ext: string;
}
/** Allowed types, and what their first bytes must look like. A file whose content does not match its declared type is refused. */
const KINDS: Record<string, FileKind> = {
  "application/pdf": { magic: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-", ext: "pdf" },
  "image/png": { magic: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), ext: "png" },
  "image/jpeg": { magic: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, ext: "jpg" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { magic: (b) => b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), ext: "docx" },
};

const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Strips paths and control characters; what is left is safe to put in a header. */
export function safeFilename(raw: string, fallbackExt: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").trim().slice(0, 100);
  return cleaned.length > 0 ? cleaned : `document.${fallbackExt}`;
}

export interface UploadInput {
  docType?: unknown;
  title?: unknown;
  contentType?: unknown;
  filename?: unknown;
  expiresOn?: unknown;
  /** Raw bytes (programmatic use) or base64 text (the API). */
  content?: unknown;
  contentBase64?: unknown;
}

export interface DocumentDeps {
  db: Db;
  clock: Clock;
  /** null on processes that only run the expiry sweep. */
  cipher: FieldCipher | null;
  outbox: OutboxService;
  /** null on processes that never touch file bytes (the worker): upload and download then refuse. */
  storage: StorageAdapter | null;
  scanner: ScanAdapter | null;
  /** The access-token signing secret; download links use a key derived from it. */
  secret: string;
}

export class DocumentService {
  constructor(private readonly d: DocumentDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }

  private cipher(): FieldCipher {
    if (!this.d.cipher) throw fail(503, "storage_unavailable", "Document encryption is not available on this service.");
    return this.d.cipher;
  }

  private async level(tx: Tx, principal: Principal, employee: Row, permission: string): Promise<Level | null> {
    const scope = await loadScope(tx, principal, this.today());
    return accessLevel(principal, permission, { tenantId: employee["tenant_id"], ...(employee["user_id"] ? { ownerUserId: employee["user_id"] } : {}), subjectId: employee["id"], companyId: employee["company_id"] }, scope);
  }

  private async employee(tx: Tx, id: string): Promise<Row> {
    if (!isUuid(id)) throw notFound("Employee");
    const [e] = await tx.query(`SELECT id, tenant_id, user_id, company_id, status FROM employee WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!e) throw notFound("Employee");
    return e;
  }

  /**
   * Which categories of this employee's 201 documents the principal may open (D269, Slice 3). The employee themself: all of their
   * own. Anyone else: they must reach the record (employee.read, full) and one of their roles must be listed for the category in
   * document_category_access. No category at all is a refusal.
   */
  private async access(tx: Tx, principal: Principal, emp: Row): Promise<{ self: boolean; can: (category: string) => boolean }> {
    if (emp["user_id"] !== null && emp["user_id"] === principal.userId) return { self: true, can: () => true };
    if ((await this.level(tx, principal, emp, "employee.read")) !== "full") throw forbidden();
    const rows = await tx.query(`SELECT DISTINCT category FROM document_category_access WHERE role_key = ANY($1)`, [principal.roles]);
    const allowed = new Set(rows.map((r) => r["category"] as string));
    if (allowed.size === 0) throw forbidden();
    return { self: false, can: (c) => allowed.has(c) };
  }

  private async categoryOf(tx: Tx, code: string): Promise<string> {
    const [t] = await tx.query(`SELECT category FROM document_type WHERE code = $1`, [code]);
    return (t?.["category"] as string | undefined) ?? "other";
  }

  /** The document and its employee, when the principal may open that document's category; otherwise refused. */
  private async openable(tx: Tx, principal: Principal, documentId: string, forUpdate = false): Promise<{ doc: Row; emp: Row; self: boolean }> {
    const { doc, emp } = await this.documentWithEmployee(tx, documentId, forUpdate);
    const a = await this.access(tx, principal, emp);
    if (!a.can(await this.categoryOf(tx, doc["doc_type"]))) throw forbidden();
    return { doc, emp, self: a.self };
  }

  private async documentWithEmployee(tx: Tx, documentId: string, forUpdate = false): Promise<{ doc: Row; emp: Row }> {
    if (!isUuid(documentId)) throw notFound("Document");
    const [doc] = await tx.query(`SELECT *, to_char(expires_on,'YYYY-MM-DD') AS exp_s FROM document WHERE id = $1 AND deleted_at IS NULL ${forUpdate ? "FOR UPDATE" : ""}`, [documentId]);
    if (!doc) throw notFound("Document");
    return { doc, emp: await this.employee(tx, doc["employee_id"]) };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Upload
  // ---------------------------------------------------------------------------------------------------------------

  /** Checks the file itself. Returns the cleaned values; throws 400, 413 or 415-style errors with stable codes. */
  private prepare(input: UploadInput, isNew: boolean): { docType?: string; title?: string; expiresOn: string | null; contentType: string; filename: string; bytes: Buffer } {
    let bytes: Buffer;
    if (input.content !== undefined) {
      if (!(input.content instanceof Uint8Array)) throw fail(400, "validation_error", "Invalid request: content must be bytes.");
      bytes = Buffer.from(input.content);
    } else {
      const b64 = input.contentBase64;
      if (typeof b64 !== "string" || b64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw fail(400, "validation_error", "Invalid request: contentBase64 must be the file as base64 text.");
      bytes = Buffer.from(b64, "base64");
    }
    if (bytes.length === 0) throw fail(400, "validation_error", "Invalid request: the file is empty.");
    if (bytes.length > MAX_DOCUMENT_BYTES) throw fail(413, "too_large", `The file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`);

    const contentType = typeof input.contentType === "string" ? input.contentType.toLowerCase().trim() : "";
    const kind = KINDS[contentType];
    if (!kind) throw fail(400, "unsupported_type", "Only PDF, PNG, JPEG and Word (.docx) files can be uploaded.");
    if (!kind.magic(bytes)) throw fail(400, "content_mismatch", "The file content does not match its declared type.");
    const filename = safeFilename(typeof input.filename === "string" ? input.filename : "", kind.ext);

    let docType: string | undefined;
    let title: string | undefined;
    let expiresOn: string | null = null;
    if (isNew) {
      // the code's shape only; that it is one of the company's active types is checked against the database (D269)
      if (typeof input.docType !== "string" || !/^[a-z0-9_]{2,40}$/.test(input.docType)) throw fail(400, "validation_error", "Invalid request: docType must be the code of one of the company's document types.");
      docType = input.docType;
      if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.trim().length > 200) throw fail(400, "validation_error", "Invalid request: title must be 1 to 200 characters.");
      title = input.title.trim();
      if (input.expiresOn !== undefined && input.expiresOn !== null) {
        if (!isDate(input.expiresOn)) throw fail(400, "validation_error", "Invalid request: expiresOn must be a date like 2027-01-31.");
        expiresOn = input.expiresOn;
      }
    }
    return { ...(docType ? { docType } : {}), ...(title ? { title } : {}), expiresOn, contentType, filename, bytes };
  }

  /** Scans outside any transaction. A scan that could not run refuses the upload; malware is audited and refused. */
  private async scan(tenantId: string, principal: Principal, employeeId: string, bytes: Buffer): Promise<"clean" | "skipped"> {
    if (!this.d.scanner) return "skipped";
    let result;
    try {
      result = await this.d.scanner.scan(bytes);
    } catch {
      throw fail(503, "scan_unavailable", "The file could not be scanned right now, so it was not accepted. Try again shortly.");
    }
    if (!result.clean) {
      await this.d.db.withTenant(tenantId, (tx) =>
        recordAudit(tx, {
          tenantId, action: "document.rejected_malware", entity: "employee", entityId: employeeId, actorUserId: principal.userId,
          after: { signature: result.signature ?? "unknown", employeeId, sizeBytes: bytes.length }, occurredAt: this.d.clock.now(),
        }),
      );
      throw fail(422, "malware_detected", "The file was rejected because it appears to contain malware.");
    }
    return result.skipped ? "skipped" : "clean";
  }

  async upload(tenantId: string, principal: Principal, employeeId: string, input: UploadInput): Promise<{ id: string; version: number; docType: string; title: string; scanStatus: string }> {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Document storage is not available on this service.");
    const emp = await this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.employee(tx, employeeId);
      if ((await this.level(tx, principal, e, "employee.manage")) !== "full") throw forbidden();
      return e;
    });
    const p = this.prepare(input, true);
    // an active type of this company, checked before the file is scanned
    await this.d.db.withTenant(tenantId, async (tx) => {
      const known = await DocumentTypeService.activeCode(tx, p.docType);
      if (!known) throw fail(400, "validation_error", "Invalid request: docType is not one of the company's active document types.");
      // filing into a category is opening it: the uploader must be allowed that category
      if (!(await this.access(tx, principal, emp)).can(await this.categoryOf(tx, known))) throw forbidden();
    });
    const scanStatus = await this.scan(tenantId, principal, emp["id"], p.bytes);

    return this.d.db.withTenant(tenantId, (tx) => this.insertDocument(tx, tenantId, principal, emp, p, scanStatus, {}));
  }

  private async insertDocument(
    tx: Tx, tenantId: string, principal: Principal, emp: Row, p: ReturnType<DocumentService["prepare"]>, scanStatus: string, extra: { requestId?: string },
  ): Promise<{ id: string; version: number; docType: string; title: string; scanStatus: string }> {
    const docId = newId();
    await tx.query(
      `INSERT INTO document (id, tenant_id, employee_id, doc_type, title, expires_on, current_version, created_by) VALUES ($1,$2,$3,$4,$5,$6::date,1,$7)`,
      [docId, tenantId, emp["id"], p.docType, p.title, p.expiresOn, principal.userId],
    );
    await this.storeVersion(tx, tenantId, principal, docId, 1, p, scanStatus);
    await recordAudit(tx, {
      tenantId, action: "document.upload", entity: "document", entityId: docId, actorUserId: principal.userId,
      after: { employeeId: emp["id"], docType: p.docType, version: 1, sizeBytes: p.bytes.length, scanStatus, expires: p.expiresOn !== null, ...(extra.requestId ? { requestId: extra.requestId, selfUpload: true } : {}) },
      occurredAt: this.d.clock.now(),
    });
    return { id: docId, version: 1, docType: p.docType!, title: p.title!, scanStatus };
  }

  /**
   * The employee's own upload, for a document HR asked them for (D269). Only the person themself, only while the request is open;
   * the upload fulfils the request and waits for HR's verification like any other document.
   */
  async uploadForRequest(tenantId: string, principal: Principal, requestId: string, input: UploadInput): Promise<{ id: string; version: number; docType: string; title: string; scanStatus: string }> {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Document storage is not available on this service.");
    if (!isUuid(requestId)) throw notFound("Request");
    const { emp, code, typeName } = await this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(
        `SELECT r.status, r.employee_id, t.code, t.name FROM document_request r JOIN document_type t ON t.id = r.document_type_id WHERE r.id = $1 AND r.deleted_at IS NULL`,
        [requestId],
      );
      if (!r) throw notFound("Request");
      const e = await this.employee(tx, r["employee_id"]);
      if (e["user_id"] === null || e["user_id"] !== principal.userId) throw forbidden();
      if (r["status"] !== "open") throw fail(409, "request_closed", "This request is no longer open.");
      return { emp: e, code: r["code"] as string, typeName: r["name"] as string };
    });
    const title = typeof input.title === "string" && input.title.trim().length > 0 ? input.title : typeName;
    const p = this.prepare({ ...input, docType: code, title }, true);
    const scanStatus = await this.scan(tenantId, principal, emp["id"], p.bytes);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT status FROM document_request WHERE id = $1 FOR UPDATE`, [requestId]);
      if (!r || r["status"] !== "open") throw fail(409, "request_closed", "This request is no longer open.");
      const out = await this.insertDocument(tx, tenantId, principal, emp, p, scanStatus, { requestId });
      await tx.query(`UPDATE document_request SET status = 'fulfilled', document_id = $2, closed_at = $3, updated_by = $4 WHERE id = $1`, [requestId, out.id, this.d.clock.now(), principal.userId]);
      return out;
    });
  }

  /**
   * HR removes a document from the file, with a reason (D269, Slice 3). The row is marked deleted and the stored versions stay: the
   * bytes go only through the existing erasure and retention purge. Nobody deletes a document in their own file.
   */
  async remove(tenantId: string, principal: Principal, documentId: string, o: { reason?: unknown }): Promise<void> {
    await this.d.db.withTenant(tenantId, async (tx) => {
      const { doc, emp } = await this.documentWithEmployee(tx, documentId, true);
      if (!(await manages201(tx, principal, emp, this.today()))) throw forbidden();
      if (emp["user_id"] !== null && emp["user_id"] === principal.userId) throw forbidden();
      if (!(await this.access(tx, principal, emp)).can(await this.categoryOf(tx, doc["doc_type"]))) throw forbidden();
      const reason = typeof o.reason === "string" ? o.reason.trim() : "";
      if (reason.length === 0 || reason.length > 500) throw fail(400, "reason_required", "A reason (up to 500 characters) is required to delete a document.");
      const now = this.d.clock.now();
      await tx.query(`UPDATE document SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [documentId, now, principal.userId]);
      await recordAudit(tx, {
        tenantId, action: "document.delete", entity: "document", entityId: documentId, actorUserId: principal.userId, reason,
        after: { employeeId: emp["id"], docType: doc["doc_type"], versions: Number(doc["current_version"]) }, occurredAt: now,
      });
    });
  }

  /**
   * The printable 201 file (D269, Slice 5): one PDF for those who manage the person's 201 file, with a reason. Only categories the
   * exporter may open are included, and sensitive types can be left out. Every included document is logged as read; the export is
   * audited with counts. Government numbers are only said to be on file or not; bank details are never printed.
   */
  async export201(tenantId: string, principal: Principal, employeeId: string, o: { reason?: unknown; excludeSensitive?: unknown }): Promise<{ bytes: Uint8Array; filename: string }> {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Document storage is not available on this service.");
    const now = this.d.clock.now();
    const input = await this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.employee(tx, employeeId);
      if (!(await manages201(tx, principal, emp, this.today()))) throw forbidden();
      const reason = typeof o.reason === "string" ? o.reason.trim() : "";
      if (reason.length === 0 || reason.length > 500) throw fail(400, "reason_required", "A reason (up to 500 characters) is required to export a 201 file.");
      if (o.excludeSensitive !== undefined && typeof o.excludeSensitive !== "boolean") throw fail(400, "validation_error", "Invalid request: excludeSensitive must be true or false.");
      const excludeSensitive = o.excludeSensitive === true;
      const a = await this.access(tx, principal, emp);
      const today = this.today();
      const checklist = (await buildChecklists(tx, [emp], today)).get(emp["id"])!;
      const [person] = await tx.query(
        `SELECT e.employee_no, e.first_name, e.last_name, to_char(e.date_hired,'YYYY-MM-DD') AS hired,
                e.sss_no_enc IS NOT NULL AS sss, e.philhealth_no_enc IS NOT NULL AS ph, e.pagibig_no_enc IS NOT NULL AS hdmf, e.tin_enc IS NOT NULL AS tin, p.title AS position
           FROM employee e LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")} LEFT JOIN position p ON p.id = m.position_id
          WHERE e.id = $1 LIMIT 1`,
        [emp["id"], today],
      );
      const [me] = await tx.query(`SELECT display_name FROM app_user WHERE id = $1`, [principal.userId]);
      const types = new Map((await tx.query(`SELECT id, category, sensitive FROM document_type`)).map((t) => [t["id"] as string, t]));
      const entries = new Map<string, ExportEntry>();
      const included: string[] = [];
      for (const it of checklist.items) {
        if (!it.documentId) continue;
        const t = types.get(it.documentTypeId)!;
        if (!a.can(t["category"])) {
          entries.set(it.documentTypeId, { documentTypeId: it.documentTypeId, leftOut: "no_access", file: null });
          continue;
        }
        if (excludeSensitive && t["sensitive"]) {
          entries.set(it.documentTypeId, { documentTypeId: it.documentTypeId, leftOut: "sensitive", file: null });
          continue;
        }
        const [v] = await tx.query(`SELECT storage_key, sha256, content_type FROM document_version WHERE document_id = $1 AND version = $2`, [it.documentId, it.currentVersion]);
        const sealed = await this.d.storage!.get(v!["storage_key"]);
        const bytes = new Uint8Array(await this.cipher().decrypt(tenantId, sealed, `document.${it.documentId}.v${it.currentVersion}`, tx));
        if (createHash("sha256").update(bytes).digest("hex") !== v!["sha256"]) throw fail(500, "integrity_failure", "A stored file failed its integrity check.");
        entries.set(it.documentTypeId, { documentTypeId: it.documentTypeId, leftOut: null, file: { bytes, contentType: v!["content_type"] } });
        included.push(it.documentId);
        await tx.query(
          `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, request_id, occurred_at) VALUES ($1,$2,$3,$4,'document',$5,$6,$7,NULL,$8)`,
          [newId(), tenantId, principal.userId, principal.roles.join(","), it.documentId, ["document"], `201 file export: ${reason}`, now],
        );
      }
      const settings = await loadDocumentSettings(tx, tenantId);
      return {
        reason, excludeSensitive, included, settings, checklist, entries, employeeNo: person!["employee_no"] as string,
        employee: {
          employeeNo: person!["employee_no"], name: `${person!["first_name"]} ${person!["last_name"]}`, dateHired: person!["hired"], position: person!["position"] ?? null,
          govOnFile: [["SSS number", person!["sss"]], ["PhilHealth number", person!["ph"]], ["Pag-IBIG number", person!["hdmf"]], ["TIN", person!["tin"]]] as Array<[string, boolean]>,
        },
        exporter: String(me?.["display_name"] ?? "unknown user"),
      };
    });

    const r = await renderFile201({ settings: input.settings, checklist: input.checklist, entries: input.entries, employee: input.employee, exporter: input.exporter, at: now });
    const pages = (await PDFDocument.load(r.bytes)).getPageCount();
    await this.d.db.withTenant(tenantId, (tx) =>
      recordAudit(tx, {
        tenantId, action: "file201.export", entity: "employee", entityId: employeeId, actorUserId: principal.userId, reason: input.reason,
        after: { employeeId, documents: input.included.length, merged: r.merged, notMerged: r.notMerged, excludeSensitive: input.excludeSensitive, pages },
        occurredAt: now,
      }),
    );
    return { bytes: r.bytes, filename: `201-file-${safeFilename(input.employeeNo, "pdf")}.pdf` };
  }

  /** HR checks a document (its current version). Recorded with who and when; nobody verifies a document in their own file. */
  async verify(tenantId: string, principal: Principal, documentId: string): Promise<{ id: string; verifiedVersion: number; verifiedAt: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { doc, emp } = await this.documentWithEmployee(tx, documentId, true);
      if (!(await manages201(tx, principal, emp, this.today()))) throw forbidden();
      if (emp["user_id"] !== null && emp["user_id"] === principal.userId) throw forbidden();
      if (!(await this.access(tx, principal, emp)).can(await this.categoryOf(tx, doc["doc_type"]))) throw forbidden();
      const now = this.d.clock.now();
      const version = Number(doc["current_version"]);
      await tx.query(`UPDATE document SET verified_version = $2, verified_at = $3, verified_by = $4, updated_by = $4 WHERE id = $1`, [documentId, version, now, principal.userId]);
      await recordAudit(tx, {
        tenantId, action: "document.verify", entity: "document", entityId: documentId, actorUserId: principal.userId,
        after: { employeeId: emp["id"], docType: doc["doc_type"], version }, occurredAt: now,
      });
      return { id: documentId, verifiedVersion: version, verifiedAt: now.toISOString() };
    });
  }

  async addVersion(tenantId: string, principal: Principal, documentId: string, input: UploadInput): Promise<{ id: string; version: number; scanStatus: string }> {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Document storage is not available on this service.");
    const emp = await this.d.db.withTenant(tenantId, async (tx) => {
      const { emp: e } = await this.openable(tx, principal, documentId);
      if ((await this.level(tx, principal, e, "employee.manage")) !== "full") throw forbidden();
      return e;
    });
    const p = this.prepare(input, false);
    const scanStatus = await this.scan(tenantId, principal, emp["id"], p.bytes);

    return this.d.db.withTenant(tenantId, async (tx) => {
      const { doc } = await this.documentWithEmployee(tx, documentId, true);
      const version = Number(doc["current_version"]) + 1;
      await this.storeVersion(tx, tenantId, principal, documentId, version, p, scanStatus);
      await tx.query(`UPDATE document SET current_version = $2, updated_by = $3 WHERE id = $1`, [documentId, version, principal.userId]);
      await recordAudit(tx, {
        tenantId, action: "document.version", entity: "document", entityId: documentId, actorUserId: principal.userId,
        after: { employeeId: emp["id"], version, sizeBytes: p.bytes.length, scanStatus }, occurredAt: this.d.clock.now(),
      });
      return { id: documentId, version, scanStatus };
    });
  }

  /** Encrypts with the tenant's key (bound to this document and version), stores the ciphertext, records the version. */
  private async storeVersion(tx: Tx, tenantId: string, principal: Principal, docId: string, version: number, p: { bytes: Buffer; contentType: string; filename: string }, scanStatus: string): Promise<void> {
    const sealed = await this.cipher().encrypt(tenantId, p.bytes, `document.${docId}.v${version}`, tx);
    const key = `tenants/${tenantId}/documents/${docId}/v${version}`;
    await this.d.storage!.put(key, sealed, "application/octet-stream");
    await tx.query(
      `INSERT INTO document_version (id, tenant_id, document_id, version, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [newId(), tenantId, docId, version, key, p.bytes.length, createHash("sha256").update(p.bytes).digest("hex"), p.contentType, p.filename, scanStatus, principal.userId],
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Read
  // ---------------------------------------------------------------------------------------------------------------

  async list(tenantId: string, principal: Principal, employeeId: string): Promise<Array<Record<string, unknown>>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.employee(tx, employeeId);
      const a = await this.access(tx, principal, e);
      const all = await tx.query(
        `SELECT d.id, d.doc_type, d.title, d.current_version, d.status, to_char(d.expires_on,'YYYY-MM-DD') AS exp_s, d.created_at, d.verified_version, d.verified_at,
                COALESCE(t.category, 'other') AS category
           FROM document d LEFT JOIN document_type t ON t.code = d.doc_type
          WHERE d.employee_id = $1 AND d.deleted_at IS NULL ORDER BY d.created_at, d.id`,
        [employeeId],
      );
      // categories the principal may not open are left out, not shown as locked
      const rows = all.filter((r) => a.can(r["category"]));
      await recordAudit(tx, { tenantId, action: "document.list", entity: "employee", entityId: e["id"], actorUserId: principal.userId, after: { employeeId: e["id"], count: rows.length, self: a.self }, occurredAt: this.d.clock.now() });
      return rows.map((r) => ({
        id: r["id"], docType: r["doc_type"], category: r["category"], title: r["title"], currentVersion: r["current_version"], status: r["status"], expiresOn: r["exp_s"], createdAt: r["created_at"].toISOString(),
        verified: r["verified_version"] !== null && r["verified_version"] === r["current_version"], verifiedAt: r["verified_at"] ? (r["verified_at"] as Date).toISOString() : null,
      }));
    });
  }

  async get(tenantId: string, principal: Principal, documentId: string): Promise<Record<string, unknown>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { doc, emp } = await this.openable(tx, principal, documentId);
      await recordAudit(tx, { tenantId, action: "document.view", entity: "document", entityId: documentId, actorUserId: principal.userId, after: { employeeId: emp["id"], docType: doc["doc_type"] }, occurredAt: this.d.clock.now() });
      const versions = await tx.query(`SELECT version, size_bytes, content_type, original_name, scan_status, created_at FROM document_version WHERE document_id = $1 ORDER BY version`, [documentId]);
      return {
        id: doc["id"], employeeId: doc["employee_id"], docType: doc["doc_type"], title: doc["title"], currentVersion: doc["current_version"], status: doc["status"], expiresOn: doc["exp_s"],
        versions: versions.map((v) => ({ version: v["version"], sizeBytes: v["size_bytes"], contentType: v["content_type"], originalName: v["original_name"], scanStatus: v["scan_status"], createdAt: v["created_at"].toISOString() })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Download: a short-lived signed link, every use of which is logged
  // ---------------------------------------------------------------------------------------------------------------

  async createDownloadLink(tenantId: string, principal: Principal, documentId: string, o: { reason?: unknown; version?: unknown }): Promise<{ url: string; expiresAt: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { doc, emp } = await this.openable(tx, principal, documentId);
      const reason = typeof o.reason === "string" ? o.reason.trim() : "";
      if (reason.length === 0 || reason.length > 500) throw fail(400, "reason_required", "A reason (up to 500 characters) is required to download a document.");
      await recordAudit(tx, { tenantId, action: "document.download_link", entity: "document", entityId: documentId, actorUserId: principal.userId, reason, after: { employeeId: emp["id"], docType: doc["doc_type"] }, occurredAt: this.d.clock.now() });
      const version = o.version === undefined ? Number(doc["current_version"]) : o.version;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) throw fail(400, "validation_error", "Invalid request: version must be a whole number.");
      if ((await tx.query(`SELECT 1 FROM document_version WHERE document_id = $1 AND version = $2`, [documentId, version])).length === 0) throw notFound("Document version");
      const now = this.d.clock.now();
      const token = signDownloadToken(this.d.secret, { tenantId, documentId, version, userId: principal.userId, roles: principal.roles.join(","), reason }, now);
      return { url: `/v1/documents/download?token=${token}`, expiresAt: new Date(now.getTime() + DOWNLOAD_TTL_MS).toISOString() };
    });
  }

  /** Opens a link. Checks the signature and expiry, that the person is still active, decrypts, and logs the read. */
  async openDownload(token: string): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
    if (!this.d.storage) throw fail(503, "storage_unavailable", "Document storage is not available on this service.");
    let claims;
    try {
      claims = verifyDownloadToken(this.d.secret, token, this.d.clock.now());
    } catch (e) {
      if (e instanceof DownloadTokenError) throw fail(401, e.code === "expired" ? "link_expired" : "invalid_link", e.message);
      throw e;
    }
    return this.d.db.withTenant(claims.tenantId, async (tx) => {
      const [u] = await tx.query(`SELECT status FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [claims.userId]);
      if (!u || u["status"] !== "active") throw fail(401, "invalid_link", "The link is not valid.");
      const [v] = await tx.query(
        `SELECT v.*, d.employee_id FROM document_version v JOIN document d ON d.id = v.document_id AND d.deleted_at IS NULL WHERE v.document_id = $1 AND v.version = $2`,
        [claims.documentId, claims.version],
      );
      if (!v) throw notFound("Document");
      const sealed = await this.d.storage!.get(v["storage_key"]);
      const bytes = Buffer.from(await this.cipher().decrypt(claims.tenantId, sealed, `document.${claims.documentId}.v${claims.version}`, tx));
      if (createHash("sha256").update(bytes).digest("hex") !== v["sha256"]) throw fail(500, "integrity_failure", "The stored file failed its integrity check.");
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, request_id, occurred_at) VALUES ($1,$2,$3,$4,'document',$5,$6,$7,NULL,$8)`,
        [newId(), claims.tenantId, claims.userId, claims.roles, claims.documentId, ["document"], claims.reason ?? "document download", this.d.clock.now()],
      );
      return { bytes, contentType: v["content_type"], filename: v["original_name"] };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Expiry alerts: 30 days, 7 days, and the day itself; once each
  // ---------------------------------------------------------------------------------------------------------------

  async sweepExpiry(tenantId: string): Promise<number> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const today = this.today();
      const docs = await tx.query(
        `SELECT d.id, d.employee_id, d.doc_type, t.name AS type_name, to_char(d.expires_on,'YYYY-MM-DD') AS exp_s, (d.expires_on - $1::date) AS days_left
           FROM document d LEFT JOIN document_type t ON t.code = d.doc_type
          WHERE d.deleted_at IS NULL AND d.status = 'active' AND d.expires_on IS NOT NULL AND (d.expires_on - $1::date) <= 30 ORDER BY d.expires_on, d.id`,
        [today],
      );
      let raised = 0;
      for (const d of docs) {
        const daysLeft = Number(d["days_left"]);
        const threshold = daysLeft <= 0 ? 0 : daysLeft <= 7 ? 7 : 30; // the smallest threshold reached
        const dedupeKey = `expiring:${d["id"]}:${d["exp_s"]}:${threshold}`;
        if ((await tx.query(`SELECT 1 FROM outbox WHERE dedupe_key = $1`, [dedupeKey])).length > 0) continue;
        await this.d.outbox.enqueue(tx, {
          tenantId, topic: "document.expiring", dedupeKey,
          // the type's name, so the notice reads "NBI clearance" rather than a code (D269)
          payload: { documentId: d["id"], employeeId: d["employee_id"], docType: d["doc_type"], ...(d["type_name"] ? { docTypeName: d["type_name"] } : {}), expiresOn: d["exp_s"], daysLeft, threshold },
        });
        raised++;
      }
      // the 201 file's missing-document reminders ride on the same daily job (D269, Slice 4)
      raised += await sweepReminders201(tx, tenantId, today, async (e) => {
        await this.d.outbox.enqueue(tx, e);
      });
      return raised;
    });
  }

  async sweepAll(): Promise<{ tenants: number; raised: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let raised = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        raised += await this.sweepExpiry(t["id"]);
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`document expiry sweep failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, raised };
  }
}
