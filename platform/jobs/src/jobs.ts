import type { AuditChainVerifier } from "@northgate/platform-audit";
import type { OutboxService } from "./outbox.js";

/** What a job needs from the rest of the system. Handlers are plain functions so they can be tested without Redis. */
export interface JobDeps {
  outbox: Pick<OutboxService, "dispatchBatch" | "stats">;
  chain: Pick<AuditChainVerifier, "verifyAll">;
  /** Structural, so this package does not depend on the workflow package. */
  workflow: { sweepAll(): Promise<unknown> };
  notifications: { sweepDigestsAll(): Promise<unknown> };
  hr: { sweepAll(): Promise<unknown> };
  /** D338: probation-ending reminders; optional for older wiring. */
  probation?: { sweepAll(): Promise<unknown> };
  documents: { sweepAll(): Promise<unknown> };
  roles: { syncAllTenants(): Promise<unknown> };
  leave: { sweepAll(): Promise<unknown> };
  attendance: { sweepAll(): Promise<unknown> };
  /** Reads network time clocks by IP address when due (D326). */
  devicePull: { sweepAll(): Promise<unknown> };
  reporting: { sweepAll(): Promise<unknown> };
  integration: { sweepAll(): Promise<unknown> };
  /** Birthday greetings for people who opted in (D209). */
  portal: { sweepBirthdaysAll(): Promise<unknown> };
  /** Payslip release notices (D285). */
  payslips: { sweepAll(): Promise<unknown> };
  /** Makes payslips that should exist and do not, for runs locked before they were made automatically or whose making failed (D320). */
  payslipBackfill: { sweepAll(): Promise<unknown> };
  /** KPI scorecards (D310): separations, reviewer changes, phase dates, attendance actuals and reminders. */
  performance: { sweepAll(): Promise<unknown> };
  /** The weekly retention check (a dry run only) and the retry of stored-file removals; no purge is ever run by a job. */
  privacy: { weeklyDryRunAll(): Promise<unknown>; retryFileRemovalsAll(): Promise<unknown>; flushLedgerAll(): Promise<unknown> };
}

export interface JobDefinition {
  name: string;
  /** Fixed interval in milliseconds. Exactly one of everyMs / cron. */
  everyMs?: number;
  cron?: string;
  tz?: string;
}

/** The recurring jobs registered by the single scheduler replica. All are idempotent (BRS 7.2). */
export const JOB_DEFINITIONS: readonly JobDefinition[] = [
  // deliver due outbox messages (notifications, integrations) with retry and dead-lettering
  { name: "outbox.dispatch", everyMs: 5_000 },
  // workflow SLA timers (BRS C4): reminders, escalation, expiry, reassignment of departed approvers
  { name: "workflow.sla_sweep", everyMs: 60_000 },
  // batches the day's non-urgent notices into each person's digest email once their morning has come
  { name: "notification.digest", everyMs: 15 * 60_000 },
  // separations and hires whose date has arrived (06:00 Manila), expiring documents (06:30), default grants added by newer blocks (03:00)
  { name: "hr.daily_sweep", cron: "0 6 * * *", tz: "Asia/Manila" },
  { name: "document.expiry", cron: "30 6 * * *", tz: "Asia/Manila" },
  // probation ending: HR and the manager are told the company's number of days ahead, and on the last day (06:15 Manila, D338)
  { name: "hr.probation_reminders", cron: "15 6 * * *", tz: "Asia/Manila" },
  // birthday greetings for people who opted in, posted and e-mailed at 07:00 Manila time; one per person per year (D209)
  { name: "portal.birthdays", cron: "0 7 * * *", tz: "Asia/Manila" },
  // payslip release notices: people whose payslip came out (run paid or posted, pay date come) are told once, in the app and by e-mail (D285)
  { name: "payroll.payslip_release", everyMs: 15 * 60_000 },
  // payslips that should exist and do not (a run locked before D318, or a failure at lock) are made, as the person who locked the run (D320)
  { name: "payroll.payslip_backfill", everyMs: 10 * 60_000 },
  // network time clocks set to be pulled: every device that is due (its own interval, 1 to 1440 minutes) is read by IP address (D326)
  { name: "attendance.device_pull", everyMs: 60_000 },
  // KPI scorecards: withdraw separated people, follow manager changes, move phases on their dates, refresh attendance KPIs, remind (06:45 Manila)
  { name: "performance.daily", cron: "45 6 * * *", tz: "Asia/Manila" },
  { name: "roles.sync_defaults", cron: "0 3 * * *", tz: "Asia/Manila" },
  // leave accrual, year-end expiry and expiry of carried days (01:30 Manila time); every entry has a period key, so a re-run adds nothing
  { name: "leave.daily", cron: "30 1 * * *", tz: "Asia/Manila" },
  // attendance: consume recompute requests, then compute yesterday and today (01:45 Manila time); a day is only written when its inputs changed
  { name: "attendance.daily", cron: "45 1 * * *", tz: "Asia/Manila" },
  // scheduled reports that have come due (every 15 minutes); each runs as the person who scheduled it
  { name: "reports.scheduled", everyMs: 15 * 60_000 },
  // webhooks: queue deliveries for new audit events and send what is due, with back-off (every 10 seconds)
  { name: "webhooks.sweep", everyMs: 10_000 },
  // BRS C5: alert when the dead-letter queue exceeds 100
  { name: "outbox.dlq_check", everyMs: 5 * 60_000 },
  // nightly audit-chain verification (AC-28), 02:17 Manila time
  { name: "audit.verify", cron: "17 2 * * *", tz: "Asia/Manila" },
  // privacy: the weekly retention check, Monday 04:00 Manila time, a DRY RUN only (nothing is purged by a job; a purge is started by a person,
  // reviewed by one and approved by another), and the retry of document files whose removal from storage failed (every 15 minutes)
  { name: "privacy.weekly_dry_run", cron: "0 4 * * 1", tz: "Asia/Manila" },
  { name: "privacy.file_removals", everyMs: 15 * 60_000 },
  // the erasure ledger: write to object storage the entries that could not be written when the erasure happened (every 5 minutes)
  { name: "privacy.ledger_flush", everyMs: 5 * 60_000 },
];

const HANDLERS: Record<string, (d: JobDeps) => Promise<unknown>> = {
  "outbox.dispatch": (d) => d.outbox.dispatchBatch(),
  "workflow.sla_sweep": (d) => d.workflow.sweepAll(),
  "notification.digest": (d) => d.notifications.sweepDigestsAll(),
  "hr.daily_sweep": (d) => d.hr.sweepAll(),
  "hr.probation_reminders": (d) => (d.probation ? d.probation.sweepAll() : Promise.resolve({ skipped: true })),
  "document.expiry": (d) => d.documents.sweepAll(),
  "roles.sync_defaults": (d) => d.roles.syncAllTenants(),
  "leave.daily": (d) => d.leave.sweepAll(),
  "attendance.daily": (d) => d.attendance.sweepAll(),
  "reports.scheduled": (d) => d.reporting.sweepAll(),
  "webhooks.sweep": (d) => d.integration.sweepAll(),
  "portal.birthdays": (d) => d.portal.sweepBirthdaysAll(),
  "payroll.payslip_release": (d) => d.payslips.sweepAll(),
  "payroll.payslip_backfill": (d) => d.payslipBackfill.sweepAll(),
  "attendance.device_pull": (d) => d.devicePull.sweepAll(),
  "performance.daily": (d) => d.performance.sweepAll(),
  "privacy.weekly_dry_run": (d) => d.privacy.weeklyDryRunAll(),
  "privacy.file_removals": (d) => d.privacy.retryFileRemovalsAll(),
  "privacy.ledger_flush": (d) => d.privacy.flushLedgerAll(),
  "outbox.dlq_check": async (d) => {
    const s = await d.outbox.stats();
    if (s.alert) throw new Error(`outbox dead-letter queue is over its threshold: ${s.dead} dead, ${s.pending} pending`);
    return s;
  },
  "audit.verify": async (d) => {
    const report = await d.chain.verifyAll();
    if (report.broken.length > 0) {
      // Failing the job makes it visible in the queue and in the logs, which is what the alert hangs off.
      const where = report.broken.map((b) => `${b.tenantId}/${b.month}#${b.firstBadSeq ?? "?"}: ${b.problem}`).join("; ");
      throw new Error(`audit chain broken in ${report.broken.length} of ${report.checked} chains: ${where}`);
    }
    return report;
  },
};

export async function runJob(name: string, deps: JobDeps): Promise<unknown> {
  const handler = HANDLERS[name];
  if (!handler) throw new Error(`Unknown job "${name}"`);
  return handler(deps);
}

export interface ScheduleRule {
  every?: number;
  pattern?: string;
  tz?: string;
}

/** Port over the queue's repeatable-job API, so the scheduler logic is testable without Redis. */
export interface ScheduleRegistrar {
  upsert(id: string, rule: ScheduleRule): Promise<void>;
}

/** Idempotent: re-running on every scheduler start replaces the same schedules rather than adding duplicates. */
export async function registerSchedules(registrar: ScheduleRegistrar): Promise<void> {
  for (const j of JOB_DEFINITIONS) {
    const rule: ScheduleRule = {
      ...(j.everyMs !== undefined ? { every: j.everyMs } : {}),
      ...(j.cron !== undefined ? { pattern: j.cron } : {}),
      ...(j.tz !== undefined ? { tz: j.tz } : {}),
    };
    await registrar.upsert(j.name, rule);
  }
}
