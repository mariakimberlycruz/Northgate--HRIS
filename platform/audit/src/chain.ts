import { newId, type Clock, type Db } from "@northgate/platform-db";

export interface ChainBreak {
  tenantId: string;
  /** First day of the chain's month, YYYY-MM-DD (UTC). */
  month: string;
  firstBadSeq: number | null;
  problem: string;
}

export interface ChainReport {
  checked: number;
  broken: ChainBreak[];
}

/**
 * Nightly audit verification (BRS C3, AC-28). For every tenant-month chain it recomputes the hashes in the database,
 * and checks that the entry the previous successful run ended on is still there (that is what catches a deleted tail
 * or a deleted month). Results and checkpoints are stored in audit_chain_check. Runs as the worker role.
 */
export class AuditChainVerifier {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async verifyAll(): Promise<ChainReport> {
    const now = this.clock.now();
    return this.db.withWorker(async (tx) => {
      // dates are read as text: node-postgres would otherwise turn them into local-time Dates and shift the month
      const chains = await tx.query<{ tenant_id: string; chain_month: string }>(
        `SELECT tenant_id, chain_month::text AS chain_month FROM audit_log GROUP BY tenant_id, chain_month
         UNION
         SELECT tenant_id, chain_month::text FROM audit_chain_check WHERE last_seq IS NOT NULL`,
      );
      const broken: ChainBreak[] = [];

      for (const c of chains) {
        const tenantId = c.tenant_id;
        const month = c.chain_month;
        const [res] = await tx.query(`SELECT * FROM audit_chain_verify($1, $2::date)`, [tenantId, month]);
        const [prev] = await tx.query(
          `SELECT status, last_seq, last_hash FROM audit_chain_check WHERE tenant_id = $1 AND chain_month = $2::date`,
          [tenantId, month],
        );

        let problem: string | null = res!["ok"] ? null : (res!["problem"] as string);
        let firstBadSeq: number | null = res!["ok"] ? null : (res!["first_bad_seq"] as number);

        // Checkpoint: the last verified entry must still exist with the same hash.
        if (!problem && prev && prev["last_seq"] !== null) {
          const lastSeq = prev["last_seq"] as number;
          const [at] = await tx.query(
            `SELECT hash FROM audit_log WHERE tenant_id = $1 AND chain_month = $2::date AND seq = $3`,
            [tenantId, month, lastSeq],
          );
          if (!at) {
            problem = `checkpoint entry #${lastSeq} is missing: the chain was truncated or removed`;
            firstBadSeq = lastSeq;
          } else if (at["hash"] !== prev["last_hash"]) {
            problem = `checkpoint entry #${lastSeq} no longer matches the last verified hash`;
            firstBadSeq = lastSeq;
          }
        }

        if (problem) {
          broken.push({ tenantId, month, firstBadSeq, problem });
          // keep the last good checkpoint untouched so the next run still compares against it
          await tx.query(
            `INSERT INTO audit_chain_check (id, tenant_id, chain_month, status, row_count, first_bad_seq, problem, checked_at)
             VALUES ($1,$2,$3::date,'broken',$4,$5,$6,$7)
             ON CONFLICT (tenant_id, chain_month) DO UPDATE
               SET status='broken', first_bad_seq=EXCLUDED.first_bad_seq, problem=EXCLUDED.problem, checked_at=EXCLUDED.checked_at`,
            [newId(), tenantId, month, res!["row_count"] ?? 0, firstBadSeq, problem, now],
          );
        } else {
          await tx.query(
            `INSERT INTO audit_chain_check (id, tenant_id, chain_month, status, row_count, last_seq, last_hash, checked_at)
             VALUES ($1,$2,$3::date,'ok',$4,$5,$6,$7)
             ON CONFLICT (tenant_id, chain_month) DO UPDATE
               SET status='ok', row_count=EXCLUDED.row_count, last_seq=EXCLUDED.last_seq, last_hash=EXCLUDED.last_hash,
                   first_bad_seq=NULL, problem=NULL, checked_at=EXCLUDED.checked_at`,
            [newId(), tenantId, month, res!["row_count"], res!["last_seq"], res!["last_hash"], now],
          );
        }
      }
      return { checked: chains.length, broken };
    });
  }
}
