import type { Principal } from "@northgate/platform-identity";
import { iso, need, todayOf, type PrivacyDeps } from "./common.js";
import { CLASS_INFO, type DataClass } from "./holds.js";

/** One look for the data protection officer: what is open or overdue, what is waiting to be removed from storage, and what the weekly retention check found. */
export class OverviewService {
  constructor(private readonly d: PrivacyDeps) {}

  async overview(tenantId: string, principal: Principal) {
    need(principal, "privacy.read", tenantId);
    const today = todayOf(this.d.clock);
    const now = this.d.clock.now();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [req] = await tx.query(
        `SELECT count(*) FILTER (WHERE status IN ('received','in_progress'))::int AS open, count(*) FILTER (WHERE status IN ('received','in_progress') AND due_on < $1::date)::int AS overdue FROM privacy_request`,
        [today],
      );
      const [br] = await tx.query(
        `SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
                count(*) FILTER (WHERE status <> 'closed' AND npc_notified_at IS NULL AND npc_due_at < $1
                                  AND NOT (sensitive_involved IS FALSE OR acquired_by_unauthorised IS FALSE OR real_risk_serious_harm IS FALSE))::int AS overdue FROM breach`,
        [now],
      );
      const [ca] = await tx.query(`SELECT count(*)::int AS open FROM consent_action WHERE status = 'open'`);
      const [fr] = await tx.query(`SELECT count(*)::int AS pending, count(*) FILTER (WHERE last_error IS NOT NULL)::int AS failed FROM document_file_removal WHERE status = 'pending'`);
      const [lg] = await tx.query(`SELECT count(*)::int AS pending, count(*) FILTER (WHERE last_error IS NOT NULL)::int AS failed FROM erasure_ledger_pending WHERE status = 'pending'`);
      const [latest] = await tx.query(`SELECT max(run_at) AS at FROM purge_run WHERE scheduled`);
      let last = null;
      if (latest?.["at"]) {
        const rows = await tx.query(
          `SELECT r.id, r.data_class, r.eligible_count, r.protected, EXISTS (SELECT 1 FROM purge_review v WHERE v.purge_run_id = r.id) AS reviewed, EXISTS (SELECT 1 FROM purge_run e WHERE e.dry_run_id = r.id) AS used
             FROM purge_run r WHERE r.scheduled AND r.run_at = $1 ORDER BY r.data_class`,
          [latest["at"]],
        );
        last = {
          at: iso(latest["at"]),
          classes: rows.map((r) => ({ id: r["id"], dataClass: r["data_class"], label: CLASS_INFO[r["data_class"] as DataClass].label, eligibleCount: r["eligible_count"], protected: r["protected"], reviewed: r["reviewed"], used: r["used"] })),
          totalPurgeable: rows.filter((r) => !r["protected"]).reduce((n, r) => n + (r["eligible_count"] as number), 0),
          totalReportOnly: rows.filter((r) => r["protected"]).reduce((n, r) => n + (r["eligible_count"] as number), 0),
          reviewed: rows.some((r) => r["reviewed"]),
        };
      }
      return {
        requests: { open: req!["open"], overdue: req!["overdue"] },
        breaches: { open: br!["open"], overdue: br!["overdue"] },
        consentActions: { open: ca!["open"] },
        fileRemovals: { pending: fr!["pending"], failed: fr!["failed"] },
        ledger: { pending: lg!["pending"], failed: lg!["failed"] },
        lastScheduledCheck: last,
      };
    });
  }
}
