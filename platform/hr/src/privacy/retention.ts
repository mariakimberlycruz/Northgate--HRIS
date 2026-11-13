import { isUuid, newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { notFound, parse } from "@northgate/validation";
import { z } from "zod";
import { anonymiseEmployee, day, fail, holdPeriods, iso, loadPolicies, need, nameRun, periodOf, todayOf, type PolicyView, type PrivacyDeps, type Row } from "./common.js";
import { queueExportRemovals, type FileRemovalService } from "./files.js";
import { ErasureLedger, LEDGER_CLASSES, type LedgerClass } from "./ledger.js";
import { addPeriod, CLASS_INFO, DATA_CLASSES, periodText, type DataClass, type Period } from "./holds.js";

const DRY_RUN_MAX_AGE_DAYS = 7;
const SAMPLE = 20;

export interface PurgeRunView {
  id: string;
  dataClass: DataClass;
  label: string;
  mode: "dry_run" | "execute";
  cutoff: string | null;
  periodText: string;
  protected: boolean;
  protectedWhy: string | null;
  eligibleCount: number;
  purgedCount: number;
  sampleIds: string[];
  reason: string;
  /** Null for a scheduled dry run: nobody asked for it. For a purge from one, the person who reviewed it. */
  requestedBy: string | null;
  approvedBy: string | null;
  scheduled: boolean;
  /** For a scheduled dry run: the first person who reviewed it (a purge needs a review, and a different approver). */
  reviewedBy: string | null;
  dryRunId: string | null;
  requestId: string | null;
  policyConfirmed: boolean;
  /** A dry run that has already been approved (so it cannot be approved again). */
  used: boolean;
  runAt: string;
}

const view = (r: Row): PurgeRunView => ({
  id: r["id"],
  dataClass: r["data_class"],
  label: CLASS_INFO[r["data_class"] as DataClass].label,
  mode: r["mode"],
  cutoff: day(r["cutoff_s"] ?? r["cutoff"]),
  periodText: r["period_text"],
  protected: r["protected"],
  protectedWhy: r["protected_why"],
  eligibleCount: r["eligible_count"],
  purgedCount: r["purged_count"],
  sampleIds: r["sample_ids"],
  reason: r["reason"],
  requestedBy: r["requested_by"],
  approvedBy: r["approved_by"],
  scheduled: Boolean(r["scheduled"]),
  reviewedBy: r["reviewed_by_first"] ?? null,
  dryRunId: r["dry_run_id"],
  requestId: r["request_id"],
  policyConfirmed: r["policy_confirmed"],
  used: Boolean(r["used"]),
  runAt: iso(r["run_at"])!,
});

const RUN_SQL = `SELECT *, to_char(cutoff,'YYYY-MM-DD') AS cutoff_s, EXISTS (SELECT 1 FROM purge_run e WHERE e.dry_run_id = purge_run.id) AS used,
  (SELECT v.reviewed_by FROM purge_review v WHERE v.purge_run_id = purge_run.id ORDER BY v.reviewed_at, v.id LIMIT 1) AS reviewed_by_first FROM purge_run`;

const setSchema = z.object({ periodValue: z.number().int().min(1).max(10000).nullable(), periodUnit: z.enum(["days", "months", "years"]).nullable(), note: z.string().trim().max(500).optional() }).strict()
  .refine((v) => (v.periodValue === null) === (v.periodUnit === null), { message: "periodValue and periodUnit are both set or both empty" })
  .refine((v) => v.periodValue === null || v.periodValue <= ({ days: 3650, months: 120, years: 100 } as const)[v.periodUnit!], { message: "that period is longer than 100 years" });
const confirmSchema = z.object({ ref: z.string().trim().min(3).max(200) }).strict();
const dryRunSchema = z.object({ dataClasses: z.array(z.enum(DATA_CLASSES)).min(1).max(DATA_CLASSES.length).optional() }).strict();
const reviewSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();
const executeSchema = z.object({ dryRunId: z.string(), reason: z.string().trim().min(3).max(500) }).strict();

/** What is past its period, by class. Returns ids (never values): the full list, to delete or to count, and the first few to show. */
async function eligible(tx: Tx, cls: DataClass, cutoff: string | null, today: string): Promise<{ ids: string[]; extra?: string[] }> {
  if (!cutoff) return { ids: [] };
  const at = `${cutoff}T00:00:00Z`;
  switch (cls) {
    case "outbox":
      return { ids: (await tx.query(`SELECT id FROM outbox WHERE status = 'delivered' AND delivered_at < $1::timestamptz ORDER BY delivered_at, id`, [at])).map((r) => r["id"]) };
    case "notifications": {
      const n = await tx.query(`SELECT id FROM notification WHERE created_at < $1::timestamptz ORDER BY created_at, id`, [at]);
      const d = await tx.query(`SELECT id FROM notification_delivery WHERE created_at < $1::timestamptz ORDER BY created_at, id`, [at]);
      return { ids: n.map((r) => r["id"]), extra: d.map((r) => r["id"]) };
    }
    case "employee_anonymisation": {
      const periods = await holdPeriods(tx);
      // a person is only eligible when no payroll and no attendance fall inside their own periods (a missing period means "any such record blocks")
      const payFrom = periods.payroll ? addPeriod(today, periods.payroll, -1) : "0001-01-01";
      const attFrom = periods.attendance ? addPeriod(today, periods.attendance, -1) : "0001-01-01";
      const rows = await tx.query(
        `SELECT e.id FROM employee e
          WHERE e.status = 'separated' AND e.erased_at IS NULL AND e.separated_on < $1::date
            AND NOT EXISTS (SELECT 1 FROM payroll_run_employee x JOIN payroll_run r ON r.id = x.run_id WHERE x.employee_id = e.id AND r.status IN ('locked','paid','posted') AND r.period_end >= $2::date)
            AND NOT EXISTS (SELECT 1 FROM attendance_day a WHERE a.employee_id = e.id AND a.work_date >= $3::date)
            AND NOT EXISTS (SELECT 1 FROM time_log t WHERE t.employee_id = e.id AND t.punched_at >= $3::timestamptz)
          ORDER BY e.separated_on, e.id`,
        [cutoff, payFrom, attFrom],
      );
      return { ids: rows.map((r) => r["id"]) };
    }
    case "report_exports":
      return {
        ids: (
          await tx.query(
            `SELECT x.id FROM report_export x WHERE x.generated_at < $1::timestamptz
               AND NOT EXISTS (SELECT 1 FROM stored_file_removal r WHERE r.file_kind = 'report_export' AND r.source_id = x.id) ORDER BY x.generated_at, x.id`,
            [at],
          )
        ).map((r) => r["id"]),
      };
    case "time_attendance":
      return { ids: (await tx.query(`SELECT id FROM attendance_day WHERE work_date < $1::date ORDER BY work_date, id`, [cutoff])).map((r) => r["id"]) };
    case "payroll":
      return { ids: (await tx.query(`SELECT id FROM payroll_run WHERE status IN ('locked','paid','posted') AND period_end < $1::date ORDER BY period_end, id`, [cutoff])).map((r) => r["id"]) };
    case "audit_log":
      return { ids: (await tx.query(`SELECT id FROM audit_log WHERE occurred_at < $1::timestamptz ORDER BY seq`, [at])).map((r) => r["id"]) };
  }
}

const cutoffFor = (policy: PolicyView, today: string): string | null => {
  const p = periodOf(policy);
  return p ? addPeriod(today, p, -1) : null;
};

export class RetentionService {
  constructor(private readonly d: PrivacyDeps & { files: FileRemovalService; ledger: ErasureLedger }) {}

  async list(tenantId: string, principal: Principal): Promise<{ classes: PolicyView[]; productionMode: boolean }> {
    need(principal, "privacy.read", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const p = await loadPolicies(tx);
      const [t] = await tx.query(`SELECT production_mode FROM tenant WHERE id = $1`, [tenantId]);
      return { classes: DATA_CLASSES.map((c) => p[c]), productionMode: Boolean(t?.["production_mode"]) };
    });
  }

  private cls(c: string): DataClass {
    if (!(DATA_CLASSES as readonly string[]).includes(c)) throw notFound("Data class");
    return c as DataClass;
  }

  async setPeriod(tenantId: string, principal: Principal, dataClass: string, input: unknown): Promise<PolicyView> {
    need(principal, "privacy.manage", tenantId);
    const cls = this.cls(dataClass);
    const v = parse(setSchema, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO retention_policy (id, tenant_id, data_class, period_value, period_unit, note, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (tenant_id, data_class) DO UPDATE SET period_value = $4, period_unit = $5, note = $6, counsel_confirmed_by = NULL, counsel_confirmed_at = NULL, counsel_ref = NULL, updated_by = $7`,
        [newId(), tenantId, cls, v.periodValue, v.periodUnit, v.note ?? null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "privacy.retention_set", entity: "retention_policy", entityId: null, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { dataClass: cls, periodValue: v.periodValue, periodUnit: v.periodUnit }, occurredAt: this.d.clock.now() });
      return (await loadPolicies(tx))[cls];
    });
  }

  /** The DPO records that counsel has confirmed the period (with a reference to the advice); a statutory-style confirmation, not a legal opinion of the system's. */
  async confirm(tenantId: string, principal: Principal, dataClass: string, input: unknown): Promise<PolicyView> {
    need(principal, "privacy.manage", tenantId);
    const cls = this.cls(dataClass);
    const v = parse(confirmSchema, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const p = (await loadPolicies(tx))[cls];
      if (!periodOf(p)) throw fail(409, "no_period_set", "There is no period to confirm: set one first.");
      await tx.query(
        `INSERT INTO retention_policy (id, tenant_id, data_class, period_value, period_unit, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$6)
         ON CONFLICT (tenant_id, data_class) DO NOTHING`,
        [newId(), tenantId, cls, p.periodValue, p.periodUnit, principal.userId],
      );
      await tx.query(`UPDATE retention_policy SET counsel_confirmed_by = $2, counsel_confirmed_at = $3, counsel_ref = $4, updated_by = $2 WHERE data_class = $1`, [cls, principal.userId, this.d.clock.now(), v.ref]);
      await recordAudit(tx, { tenantId, action: "privacy.retention_confirmed", entity: "retention_policy", entityId: null, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { dataClass: cls }, reason: v.ref, occurredAt: this.d.clock.now() });
      return (await loadPolicies(tx))[cls];
    });
  }

  /** A dry run of each class: what is past its period, by count and the first ids. Deletes nothing. `requestedBy` is null for the weekly scheduled check. */
  private async makeDryRuns(tx: Tx, tenantId: string, classes: DataClass[], requestedBy: string | null, scheduled: boolean): Promise<PurgeRunView[]> {
    const policies = await loadPolicies(tx);
    const today = todayOf(this.d.clock);
    const runs: PurgeRunView[] = [];
    for (const c of classes) {
      const pol = policies[c];
      const cutoff = cutoffFor(pol, today);
      const found = await eligible(tx, c, cutoff, today);
      const all = [...found.ids, ...(found.extra ?? [])];
      const id = newId();
      await tx.query(
        `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, protected_why, eligible_count, purged_count, sample_ids, reason, requested_by, scheduled, policy_confirmed, run_at)
         VALUES ($1,$2,$3,'dry_run',$4::date,$5,$6,$7,$8,0,$9,$10,$11,$12,$13,$14)`,
        [id, tenantId, c, cutoff, periodText(periodOf(pol)), pol.protected, pol.protectedWhy, all.length, JSON.stringify(found.ids.slice(0, SAMPLE)), scheduled ? "Weekly check: a dry run, nothing is deleted" : "Dry run: nothing is deleted", requestedBy, scheduled, pol.counselConfirmed !== null, this.d.clock.now()],
      );
      runs.push(view((await tx.query(`${RUN_SQL} WHERE id = $1`, [id]))[0]!));
    }
    return runs;
  }

  async dryRun(tenantId: string, principal: Principal, input: unknown): Promise<{ runs: PurgeRunView[] }> {
    need(principal, "privacy.manage", tenantId);
    const v = parse(dryRunSchema, input);
    const classes: DataClass[] = v.dataClasses ?? [...DATA_CLASSES];
    return { runs: await this.d.db.withTenant(tenantId, (tx) => this.makeDryRuns(tx, tenantId, classes, principal.userId, false)) };
  }

  /** The weekly check: a dry run of every class with no requester. Never deletes; a purge from it needs a review and a different approver. */
  async scheduledDryRun(tenantId: string): Promise<PurgeRunView[]> {
    return this.d.db.withTenant(tenantId, (tx) => this.makeDryRuns(tx, tenantId, [...DATA_CLASSES], null, true));
  }

  /** The first person of the two a purge from a scheduled dry run needs: someone looks at it and says so. */
  async review(tenantId: string, principal: Principal, runId: string, input: unknown): Promise<PurgeRunView> {
    need(principal, "privacy.manage", tenantId);
    if (!isUuid(runId)) throw notFound("Dry run");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [run] = await tx.query(`${RUN_SQL} WHERE id = $1`, [runId]);
      if (!run) throw notFound("Dry run");
      const v = parse(reviewSchema, input);
      if (run["mode"] !== "dry_run" || !run["scheduled"]) throw fail(409, "review_not_needed", "Only a scheduled dry run is reviewed: a dry run someone ran themselves already has its first person.");
      if (run["used"]) throw fail(409, "dry_run_used", "That dry run has already been approved.");
      if ((await tx.query(`SELECT 1 FROM purge_review WHERE purge_run_id = $1 AND reviewed_by = $2`, [runId, principal.userId])).length > 0) throw fail(409, "already_reviewed", "You have already reviewed this dry run.");
      await tx.query(`INSERT INTO purge_review (id, tenant_id, purge_run_id, reviewed_by, reviewed_at, note) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), tenantId, runId, principal.userId, this.d.clock.now(), v.note ?? null]);
      await recordAudit(tx, { tenantId, action: "privacy.purge_reviewed", entity: "purge_run", entityId: runId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { dataClass: run["data_class"] }, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${RUN_SQL} WHERE id = $1`, [runId]))[0]!);
    });
  }

  async execute(tenantId: string, principal: Principal, input: unknown): Promise<{ runs: PurgeRunView[] }> {
    need(principal, "privacy.purge", tenantId);
    const v = parse(executeSchema, input);
    if (!isUuid(v.dryRunId)) throw notFound("Dry run");
    const result = await this.d.db.withTenant(tenantId, async (tx) => {
      const [dry] = await tx.query(`${RUN_SQL} WHERE id = $1 AND mode = 'dry_run'`, [v.dryRunId]);
      if (!dry) throw notFound("Dry run");
      const cls = dry["data_class"] as DataClass;
      if ((await tx.query(`SELECT 1 FROM purge_run WHERE dry_run_id = $1 AND mode = 'execute'`, [v.dryRunId])).length > 0) throw fail(409, "dry_run_used", "That dry run has already been approved. Run a new one.");
      if (dry["protected"]) throw fail(409, "class_protected", `${CLASS_INFO[cls].label} is never purged by this job. ${CLASS_INFO[cls].protectedWhy}`);
      const now = this.d.clock.now();
      if (now.getTime() - (dry["run_at"] as Date).getTime() > DRY_RUN_MAX_AGE_DAYS * 86400_000) throw fail(409, "dry_run_stale", `That dry run is more than ${DRY_RUN_MAX_AGE_DAYS} days old. Run a new one and look at it again.`);
      if (!dry["cutoff_s"]) throw fail(409, "no_period_set", `No retention period is set for ${CLASS_INFO[cls].label}, so nothing may be purged.`);
      // two people: whoever ran the dry run, or (for a scheduled one, which nobody ran) whoever reviewed it, and a different person to approve
      let firstPerson: string = dry["requested_by"];
      if (dry["scheduled"]) {
        const reviewers = (await tx.query(`SELECT reviewed_by FROM purge_review WHERE purge_run_id = $1 ORDER BY reviewed_at, id`, [dry["id"]])).map((r) => r["reviewed_by"] as string);
        if (reviewers.length === 0) throw fail(409, "review_required", "This is a scheduled dry run and nobody has reviewed it. One person reviews it and a different person approves the purge.");
        const other = reviewers.find((r) => r !== principal.userId);
        if (!other) throw fail(409, "second_person_required", "A purge must be approved by someone other than the person who reviewed the scheduled dry run.");
        firstPerson = other;
      } else if (firstPerson === principal.userId) throw fail(409, "second_person_required", "A purge must be approved by someone other than the person who ran the dry run.");

      const policies = await loadPolicies(tx);
      const [t] = await tx.query(`SELECT production_mode FROM tenant WHERE id = $1`, [tenantId]);
      const pol = policies[cls];
      if (t?.["production_mode"] && !pol.counselConfirmed) throw fail(409, "period_unconfirmed", `The ${periodText(periodOf(pol))} period for ${CLASS_INFO[cls].label} has not been confirmed by counsel, and this company is in production mode.`);
      if (periodText(periodOf(pol)) !== dry["period_text"]) throw fail(409, "changed_since_dry_run", "The retention period changed after the dry run. Run a new one.");

      const today = todayOf(this.d.clock);
      const found = await eligible(tx, cls, dry["cutoff_s"], today);
      const all = [...found.ids, ...(found.extra ?? [])];
      if (all.length !== dry["eligible_count"]) throw fail(409, "changed_since_dry_run", `What is eligible changed since the dry run (${dry["eligible_count"]} then, ${all.length} now). Run a new one and look at it again.`);

      const runId = newId();
      await tx.query(
        `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, eligible_count, purged_count, sample_ids, reason, requested_by, approved_by, dry_run_id, policy_confirmed, run_at)
         VALUES ($1,$2,$3,'execute',$4::date,$5,false,$6,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [runId, tenantId, cls, dry["cutoff_s"], dry["period_text"], all.length, JSON.stringify(found.ids.slice(0, SAMPLE)), v.reason, firstPerson, principal.userId, dry["id"], pol.counselConfirmed !== null, now],
      );
      await nameRun(tx, runId);
      let deleted = 0;
      if (cls === "outbox") deleted = (await tx.query(`DELETE FROM outbox WHERE id = ANY($1::uuid[]) RETURNING id`, [found.ids])).length;
      else if (cls === "notifications") {
        deleted = (await tx.query(`DELETE FROM notification_delivery WHERE id = ANY($1::uuid[]) RETURNING id`, [found.extra ?? []])).length;
        deleted += (await tx.query(`DELETE FROM notification WHERE id = ANY($1::uuid[]) RETURNING id`, [found.ids])).length;
      } else if (cls === "report_exports") {
        // the files go after the commit; the records stay, marked as removed
        deleted = await queueExportRemovals(tx, runId, found.ids, now);
      } else if (cls === "employee_anonymisation") {
        for (const id of found.ids) {
          await anonymiseEmployee(tx, id, now, runId);
          await recordAudit(tx, { tenantId, action: "privacy.anonymise", entity: "employee", entityId: id, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { purgeRunId: runId }, reason: v.reason, occurredAt: now });
          deleted++;
        }
      }
      if (deleted !== all.length) throw fail(500, "purge_mismatch", "The purge did not match what the dry run showed, so it was undone.");
      if ((LEDGER_CLASSES as readonly string[]).includes(cls)) await ErasureLedger.queue(tx, tenantId, { kind: "purge", dataClass: cls as LedgerClass, ids: found.ids, extraIds: found.extra ?? [], requestId: null, purgeRunId: runId }, now);
      await recordAudit(tx, { tenantId, action: "privacy.purge", entity: "purge_run", entityId: runId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { dataClass: cls, purged: deleted, dryRunId: dry["id"] }, reason: v.reason, occurredAt: now });
      return { runs: [view((await tx.query(`${RUN_SQL} WHERE id = $1`, [runId]))[0]!)], runId, cls };
    });
    await this.d.ledger.flush(tenantId).catch(() => undefined);
    // the stored files of anyone just anonymised go after the commit; a failure stays pending and is retried
    if (result.cls === "employee_anonymisation" || result.cls === "report_exports") await this.d.files.process(tenantId, { runId: result.runId, actorUserId: principal.userId });
    return { runs: result.runs };
  }

  async runs(tenantId: string, principal: Principal, query: Record<string, unknown>): Promise<{ items: PurgeRunView[]; total: number }> {
    need(principal, "privacy.read", tenantId);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).strict(), query);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`${RUN_SQL} ORDER BY run_at DESC, id DESC LIMIT $1 OFFSET $2`, [q.limit, q.offset]);
      const [n] = await tx.query(`SELECT count(*)::int AS n FROM purge_run`);
      return { items: rows.map(view), total: n!["n"] };
    });
  }
}

export type { Period };
