import { FileRemovalService, type ObjectStore } from "./files.js";
import { ErasureLedger } from "./ledger.js";
import { RetentionService } from "./retention.js";
import type { PrivacyDeps } from "./common.js";

const WEEK_LESS_A_DAY_MS = 6 * 86400_000;

/**
 * What the worker runs for privacy, with no person signed in:
 *  - the weekly retention check: a DRY RUN of every class for each active customer company, shown to the data protection officer. It never
 *    purges anything; a purge is always started by a person, reviewed by one and approved by another;
 *  - the retry of stored-file removals that failed.
 * It needs no key material and no employee service, so the worker builds it from the database, the clock and the object store alone.
 */
export class PrivacySweeper {
  private readonly files: FileRemovalService;
  private readonly retention: RetentionService;
  private readonly ledger: ErasureLedger;

  constructor(private readonly d: PrivacyDeps & { storage: ObjectStore | null }) {
    this.files = new FileRemovalService(d);
    this.ledger = new ErasureLedger({ ...d, store: d.storage, files: this.files });
    this.retention = new RetentionService({ ...d, files: this.files, ledger: this.ledger });
  }

  /** Every active customer company (or, when a list is given, those of the list that are active customers). */
  private async activeCompanies(only?: string[]): Promise<string[]> {
    const rows = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const all = rows.map((r) => r["id"] as string);
    return only ? all.filter((id) => only.includes(id)) : all;
  }

  /** One company: runs the weekly check unless one ran within the last six days (so a restart or a re-run adds nothing). */
  async weeklyDryRun(tenantId: string): Promise<{ created: number }> {
    const last = await this.d.db.withTenant(tenantId, async (tx) => (await tx.query(`SELECT max(run_at) AS at FROM purge_run WHERE scheduled`))[0]?.["at"] as Date | null | undefined);
    if (last && this.d.clock.now().getTime() - last.getTime() < WEEK_LESS_A_DAY_MS) return { created: 0 };
    return { created: (await this.retention.scheduledDryRun(tenantId)).length };
  }

  async weeklyDryRunAll(o: { tenantIds?: string[] } = {}): Promise<{ tenants: number; created: number }> {
    const tenants = await this.activeCompanies(o.tenantIds);
    let created = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        created += (await this.weeklyDryRun(t)).created;
      } catch (e) {
        failures.push(`${t}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`weekly retention check failed for ${failures.length} company(ies): ${failures.join("; ")}`);
    return { tenants: tenants.length, created };
  }

  retryFileRemovals(tenantId: string): Promise<{ removed: number; failed: number; pending: number }> {
    return this.files.process(tenantId);
  }

  async retryFileRemovalsAll(o: { tenantIds?: string[] } = {}): Promise<{ tenants: number; removed: number; failed: number }> {
    const tenants = await this.activeCompanies(o.tenantIds);
    let removed = 0;
    let failed = 0;
    const errors: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.files.process(t);
        removed += r.removed;
        failed += r.failed;
      } catch (e) {
        errors.push(`${t}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (errors.length > 0) throw new Error(`file removal retry failed for ${errors.length} company(ies): ${errors.join("; ")}`);
    return { tenants: tenants.length, removed, failed };
  }

  /** Writes the erasure ledger entries still waiting for object storage, for one company. */
  flushLedger(tenantId: string): Promise<{ written: number; failed: number; pending: number }> {
    return this.ledger.flush(tenantId);
  }

  async flushLedgerAll(o: { tenantIds?: string[] } = {}): Promise<{ tenants: number; written: number; failed: number }> {
    const tenants = await this.activeCompanies(o.tenantIds);
    let written = 0;
    let failed = 0;
    const errors: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.ledger.flush(t);
        written += r.written;
        failed += r.failed;
      } catch (e) {
        errors.push(`${t}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (errors.length > 0) throw new Error(`ledger flush failed for ${errors.length} company(ies): ${errors.join("; ")}`);
    return { tenants: tenants.length, written, failed };
  }
}
