import { recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { need, type PrivacyDeps } from "./common.js";

// Removal of the stored (encrypted) files of an erased person. The document_version rows are immutable by design, so the removal is
// recorded beside them (stored_file_removal): queued in the same transaction as the erasure or purge, worked off after it commits,
// retried by the worker until storage accepts it. The log holds counts only.

export interface FileCounts {
  removed: number;
  failed: number;
  pending: number;
}

/** The one thing this package needs of the object store (structural, so it does not depend on the adapters package). */
export interface StoredFiles {
  delete(key: string): Promise<{ removed: boolean }>;
}

/** What the ledger needs of the object store as well: write, read and list (structural: the adapters package is not a dependency of this one). */
export interface ObjectStore extends StoredFiles {
  put(key: string, body: Uint8Array, contentType: string): Promise<unknown>;
  get(key: string): Promise<Uint8Array>;
  list(prefix: string): Promise<string[]>;
}

export interface FileDeps extends PrivacyDeps {
  storage: StoredFiles | null;
}

/**
 * Queues the removal of every stored file of a person: each version of their documents, their payslip files, the files on their certificate
 * requests, and the report exports run from
 * their account. Part of the erasure transaction. Other payroll outputs (register, bank file, journal, remittance, BIR data) are not
 * per-person files and are payroll records under the payroll hold: they are never queued.
 */
export async function queueFileRemovals(tx: Tx, runId: string, employeeId: string, userId: string | null, now: Date): Promise<number> {
  const docs = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, document_id, document_version_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), d.tenant_id, d.employee_id, 'document', v.id, d.id, v.id, v.storage_key, $2, $3
       FROM document d JOIN document_version v ON v.document_id = d.id AND v.tenant_id = d.tenant_id
      WHERE d.employee_id = $1
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [employeeId, runId, now],
  );
  const slips = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), o.tenant_id, o.employee_id, 'payslip', o.id, o.storage_key, $2, $3 FROM payroll_output o WHERE o.employee_id = $1 AND o.kind = 'payslip'
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [employeeId, runId, now],
  );
  // documents attached to certificate requests, and certificates HR issued as a file (D284)
  const certs = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), a.tenant_id, c.employee_id, 'certificate_file', a.id, a.storage_key, $2, $3
       FROM certificate_attachment a JOIN coe_request c ON c.id = a.request_id AND c.tenant_id = a.tenant_id
      WHERE c.employee_id = $1
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [employeeId, runId, now],
  );
  // files attached to the person's leave requests (D322): medical certificates and the like
  const leave = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), f.tenant_id, r.employee_id, 'leave_file', f.id, f.storage_key, $2, $3
       FROM leave_request_file f JOIN leave_request r ON r.id = f.request_id AND r.tenant_id = f.tenant_id
      WHERE r.employee_id = $1
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [employeeId, runId, now],
  );
  // files on the person's KPIs (D304-D312)
  const kpi = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), f.tenant_id, s.employee_id, 'kpi_file', f.id, f.storage_key, $2, $3
       FROM perf_item_file f JOIN perf_item i ON i.id = f.item_id AND i.tenant_id = f.tenant_id JOIN perf_scorecard s ON s.id = i.scorecard_id AND s.tenant_id = i.tenant_id
      WHERE s.employee_id = $1
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [employeeId, runId, now],
  );
  const exports = userId
    ? await tx.query(
        `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
         SELECT gen_random_uuid(), x.tenant_id, $1, 'report_export', x.id, x.storage_key, $3, $4 FROM report_export x WHERE x.owner_user_id = $2
         ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
         RETURNING id`,
        [employeeId, userId, runId, now],
      )
    : [];
  return docs.length + slips.length + certs.length + leave.length + kpi.length + exports.length;
}

/** Queues the removal of the stored files of report exports (a retention purge, or a replay of one). */
export async function queueExportRemovals(tx: Tx, runId: string, exportIds: string[], now: Date): Promise<number> {
  const rows = await tx.query(
    `INSERT INTO stored_file_removal (id, tenant_id, employee_id, file_kind, source_id, storage_key, purge_run_id, requested_at)
     SELECT gen_random_uuid(), x.tenant_id, NULL, 'report_export', x.id, x.storage_key, $2, $3 FROM report_export x WHERE x.id = ANY($1::uuid[])
     ON CONFLICT (tenant_id, file_kind, source_id) DO NOTHING
     RETURNING id`,
    [exportIds, runId, now],
  );
  return rows.length;
}

const BATCH = 200;

export class FileRemovalService {
  constructor(private readonly d: FileDeps) {}

  /**
   * Works off the pending removals of one company (of one purge run when `runId` is given): deletes each file, records the outcome, marks a
   * document once all of its files are gone, and writes one audit entry with counts. A delete that fails stays pending with its error, and
   * is tried again by the next sweep.
   */
  async process(tenantId: string, o: { runId?: string; requestId?: string; actorUserId?: string | null } = {}): Promise<FileCounts> {
    const storage = this.d.storage;
    const scope = o.runId ? "AND purge_run_id = $1" : "";
    const args = o.runId ? [o.runId] : [];
    const pendingNow = async (tx: Tx): Promise<number> => Number((await tx.query(`SELECT count(*)::int AS n FROM stored_file_removal WHERE status = 'pending' ${scope}`, args))[0]!["n"]);
    if (!storage) return { removed: 0, failed: 0, pending: await this.d.db.withTenant(tenantId, pendingNow) };

    const todo = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT id, document_id, storage_key FROM stored_file_removal WHERE status = 'pending' ${scope} ORDER BY requested_at, id LIMIT ${BATCH}`, args),
    );
    let removed = 0;
    let failed = 0;
    const touched = new Set<string>();
    for (const r of todo) {
      const key = r["storage_key"] as string;
      let error: string | null = null;
      try {
        await storage.delete(key);
      } catch (e) {
        error = (e instanceof Error ? e.message : String(e)).split(key).join("[file]").slice(0, 300) || "delete failed";
      }
      const now = this.d.clock.now();
      await this.d.db.withTenant(tenantId, (tx) =>
        error === null
          ? tx.query(`UPDATE stored_file_removal SET status = 'removed', removed_at = $2, last_attempt_at = $2, last_error = NULL, attempts = attempts + 1 WHERE id = $1`, [r["id"], now])
          : tx.query(`UPDATE stored_file_removal SET last_attempt_at = $2, last_error = $3, attempts = attempts + 1 WHERE id = $1`, [r["id"], now, error]),
      );
      if (error === null) {
        removed++;
        if (r["document_id"]) touched.add(r["document_id"]);
      } else failed++;
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (touched.size > 0) {
        await tx.query(
          `UPDATE document d SET files_removed_at = $2
            WHERE d.id = ANY($1::uuid[]) AND d.files_removed_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM stored_file_removal x WHERE x.document_id = d.id AND x.status = 'pending')`,
          [[...touched], this.d.clock.now()],
        );
      }
      const counts = { removed, failed, pending: await pendingNow(tx) };
      if (todo.length > 0) {
        await recordAudit(tx, {
          tenantId, action: "privacy.files_removed", entity: "purge_run", entityId: o.runId ?? null, actorUserId: o.actorUserId ?? null,
          after: { ...counts, ...(o.runId ? { purgeRunId: o.runId } : {}), ...(o.requestId ? { requestId: o.requestId } : {}) }, occurredAt: this.d.clock.now(),
        });
      }
      return counts;
    });
  }

  /** What is waiting: pending removals, how many of those have already failed at least once, and how many are done. */
  async summary(tenantId: string, principal: Principal): Promise<{ pending: number; failed: number; removed: number }> {
    need(principal, "privacy.read", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(
        `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'pending' AND last_error IS NOT NULL)::int AS failed, count(*) FILTER (WHERE status = 'removed')::int AS removed FROM stored_file_removal`,
      );
      return { pending: r!["pending"], failed: r!["failed"], removed: r!["removed"] };
    });
  }
}
