import { createHash } from "node:crypto";
import type { ScanAdapter, StorageAdapter } from "@northgate/platform-adapters";
import { isUuid, newId, recordAudit, type Clock, type Db } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { checkUploadedFile, MAX_DOCUMENT_BYTES } from "./service.js";

/**
 * The official documents behind statutory rules, uploaded in the system (D337). A Country Pack rule version cites each source as
 * "inputs/<path> | <where> | effective <date>"; the company's payroll head uploads the document for a cited path, and every rule citing that
 * path shows it. The system never reads figures from the file: it is the evidence a person checks the rule against before signing it off.
 */

const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const CITED = /^inputs\/([A-Za-z0-9._/-]{3,200}) \|/;

/** The document paths a rule version's source reference cites (the part after inputs/), in order, without repeats. */
export function citedPaths(sourceRef: string): string[] {
  const out: string[] = [];
  for (const part of String(sourceRef ?? "").split(" ;; ")) {
    const m = CITED.exec(part.trim());
    if (m && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

export interface RuleSourceDeps {
  db: Db;
  clock: Clock;
  cipher: FieldCipher | null;
  storage: StorageAdapter | null;
  scanner: ScanAdapter | null;
}

export interface RuleSourceView {
  id: string;
  citedPath: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  uploadedAt: string;
}

const view = (r: Record<string, any>): RuleSourceView => ({
  id: r["id"], citedPath: r["cited_path"], fileName: r["original_name"], contentType: r["content_type"], sizeBytes: Number(r["size_bytes"]), sha256: r["sha256"],
  uploadedBy: r["uploaded_by"], uploadedAt: (r["created_at"] as Date).toISOString(),
});

export class RuleSourceService {
  constructor(private readonly d: RuleSourceDeps) {}

  private may(p: Principal, tenantId: string, ...perms: string[]): boolean {
    return p.tenantId === tenantId && perms.some((x) => authorize(p, x, { tenantId }).allowed);
  }

  /**
   * Uploads the document for one cited path: { path, filename, contentType, contentBase64 }. The path must be one that a published
   * statutory rule of this company cites. PDF, PNG, JPEG or Word, up to 10 MB, virus-scanned first. Replaces an earlier upload for the path.
   */
  async upload(tenantId: string, principal: Principal, input: unknown): Promise<RuleSourceView> {
    if (!this.may(principal, tenantId, "rules.signoff", "rules.manage")) throw forbidden();
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now, so the document cannot be uploaded.");
    const body = (input ?? {}) as Record<string, unknown>;
    const path = typeof body["path"] === "string" ? body["path"].trim().replace(/^inputs\//, "") : "";
    if (!/^[A-Za-z0-9._/-]{3,200}$/.test(path)) throw fail(400, "validation_error", "Invalid request: path is the document a rule cites, like pagibig/Circular-460.pdf.");
    const file = checkUploadedFile(body as { contentType?: unknown; filename?: unknown; contentBase64?: unknown }, MAX_DOCUMENT_BYTES);
    const cited = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT v.source_ref FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id
          WHERE s.origin = 'platform_pack' AND s.deleted_at IS NULL AND v.deleted_at IS NULL AND v.status = 'published'`,
      ),
    );
    if (!cited.some((r) => citedPaths(r["source_ref"]).includes(path))) throw fail(404, "source_not_cited", `No statutory rule of this company cites inputs/${path}.`);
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
          recordAudit(tx, { tenantId, action: "rule_source_document.rejected_malware", entity: "rule_source_document", entityId: tenantId, actorUserId: principal.userId, after: { path, signature: result.signature ?? "unknown" }, occurredAt: this.d.clock.now() }),
        );
        throw fail(422, "malware_detected", "The file was rejected because it appears to contain malware.");
      }
      scan = result.skipped ? "skipped" : "clean";
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      const sha = createHash("sha256").update(file.bytes).digest("hex");
      const sealed = await this.d.cipher!.encrypt(tenantId, file.bytes, `rule_source_document.${id}`, tx);
      const key = `tenants/${tenantId}/rule-sources/${id}`;
      await this.d.storage!.put(key, sealed, "application/octet-stream");
      const [old] = await tx.query(`SELECT id, sha256 FROM rule_source_document WHERE cited_path = $1 AND replaced_at IS NULL FOR UPDATE`, [path]);
      if (old) await tx.query(`UPDATE rule_source_document SET replaced_at = $2 WHERE id = $1`, [old["id"], this.d.clock.now()]);
      await tx.query(
        `INSERT INTO rule_source_document (id, tenant_id, cited_path, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, tenantId, path, key, file.bytes.length, sha, file.contentType, file.filename, scan, principal.userId, this.d.clock.now()],
      );
      await recordAudit(tx, {
        tenantId, action: "rule_source_document.upload", entity: "rule_source_document", entityId: id, actorUserId: principal.userId,
        after: { path, sha256: sha, sizeBytes: file.bytes.length, replaced: old ? old["id"] : null }, occurredAt: this.d.clock.now(),
      });
      const [row] = await tx.query(`SELECT * FROM rule_source_document WHERE id = $1`, [id]);
      return view(row!);
    });
  }

  /** The current upload for every cited path that has one. */
  async list(tenantId: string, principal: Principal): Promise<{ items: RuleSourceView[] }> {
    if (!this.may(principal, tenantId, "rules.signoff", "rules.read")) throw forbidden();
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM rule_source_document WHERE replaced_at IS NULL ORDER BY cited_path`));
    return { items: rows.map(view) };
  }

  /** Opens an uploaded document (current or replaced), checking it still matches what was uploaded. */
  async download(tenantId: string, principal: Principal, id: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    if (!this.may(principal, tenantId, "rules.signoff", "rules.read")) throw forbidden();
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now.");
    if (!isUuid(id)) throw notFound("Document");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [f] = await tx.query(`SELECT * FROM rule_source_document WHERE id = $1`, [id]);
      if (!f) throw notFound("Document");
      const sealed = await this.d.storage!.get(f["storage_key"]);
      const bytes = Buffer.from(await this.d.cipher!.decrypt(tenantId, sealed, `rule_source_document.${f["id"]}`, tx));
      if (createHash("sha256").update(bytes).digest("hex") !== f["sha256"]) throw fail(500, "integrity_failure", "The stored file failed its integrity check.");
      return { bytes, fileName: f["original_name"], contentType: f["content_type"] };
    });
  }
}
