import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { createEmail, createKms, createSecrets, createStorageFromSettings, kmsOptionsFromEnv } from "@northgate/platform-adapters";
import { AuditChainVerifier, SensitiveReader, logLine } from "@northgate/platform-audit";
import { Db, systemClock } from "@northgate/platform-db";
import { IntegrationService } from "@northgate/platform-integration";
import { ReportingService } from "@northgate/platform-reporting";
import { DocumentService } from "@northgate/platform-documents";
import { HrPolicyService, HrSweeper, PgOrgResolver, PrivacySweeper, pgActiveSeatCounter } from "@northgate/platform-hr";
import { AccessService, RoleService } from "@northgate/platform-identity";
import { FieldCipher, PgDataKeyStore, SeatService } from "@northgate/platform-tenant";
import { AttendanceService, BiometricDeviceService, pullConfigFromEnv } from "@northgate/platform-attendance";
import { LeaveService } from "@northgate/platform-leave";
import { RuleService } from "@northgate/platform-rules";
import { OutboxService, runJob } from "@northgate/platform-jobs";
import { MailSettingsService, NotificationService } from "@northgate/platform-notifications";
import { PayrollOutputsService, PayslipBackfill, PayslipReleaseNotifier } from "@northgate/platform-payroll";
import { PerformanceService } from "@northgate/platform-performance";
import { PortalService } from "@northgate/platform-portal";
import { WorkflowService } from "@northgate/platform-workflow";
import { loadConfig } from "@northgate/validation";

const cfg = loadConfig();
if (!cfg.databaseWorkerUrl) throw new Error("DATABASE_WORKER_URL is required for the worker role");

const db = new Db({ appUrl: cfg.databaseUrl, workerUrl: cfg.databaseWorkerUrl });
// From Block 13 the worker holds the encryption key and object storage: scheduled reports are stored encrypted, and a webhook's signing
// secret is kept encrypted. Block 14's security review should weigh this against the earlier "worker holds no key material" posture (D100).
const secrets = createSecrets(cfg.secretsProvider);
const cipher = new FieldCipher(createKms(cfg.kmsProvider, kmsOptionsFromEnv(cfg.kmsProvider, process.env, cfg.kmsProvider === "local" ? await secrets.get("KMS_LOCAL_MASTER_KEY") : undefined)), new PgDataKeyStore(db));
const storage = await createStorageFromSettings(
  { provider: cfg.storageProvider, bucket: cfg.storageBucket, endpoint: cfg.storageEndpoint, region: cfg.storageRegion, azureAccount: cfg.storageAzureAccount },
  (n) => secrets.get(n),
);
await storage.ensureReady();
const access = new AccessService(db, systemClock);
const connection = new Redis(cfg.redisUrl, { maxRetriesPerRequest: null });

// Outbox handlers are registered here as their blocks arrive; an unhandled topic retries and dead-letters visibly
// rather than being dropped. Email goes out through the EmailAdapter; with EMAIL_PROVIDER=none people get in-app notices only.
const outbox = new OutboxService(db, systemClock);
const email = cfg.emailProvider === "smtp" ? createEmail("smtp", { smtpUrl: cfg.smtpUrl!, from: cfg.emailFrom! }) : null;
// a company with its own mail server switched on sends through it, from its own address (D188); the rest use the system server above
const mailSettings = new MailSettingsService({ db, clock: systemClock, cipher, allowLocalHosts: process.env["MAIL_ALLOW_LOCAL_HOSTS"] === "true" });
// the payslip release e-mail attaches the person's password-protected payslip (D317), so the worker reads it from storage with the key it already holds
const payrollOutputs = new PayrollOutputsService({ db, clock: systemClock, sensitive: new SensitiveReader(db, cipher, systemClock), cipher, storage });
const notifications = new NotificationService(db, systemClock, outbox, email, { mailFor: (t) => mailSettings.mailFor(t), appBaseUrl: cfg.appBaseUrl, payslipFile: (t, r, e, u) => payrollOutputs.payslipForEmail(t, r, e, u) });
notifications.register(outbox);
// Escalations climb the real reporting lines (employment records).
const workflow = new WorkflowService(db, systemClock, outbox, new PgOrgResolver(systemClock));
const leave = new LeaveService({ db, clock: systemClock, workflow, rules: new RuleService(db, systemClock), outbox });
// an approved leave request is posted to the ledger when its workflow outcome event arrives
leave.register(outbox);
const attendance = new AttendanceService({ db, clock: systemClock, workflow });
// approved overtime and corrections take effect when their workflow outcome event arrives
attendance.register(outbox);
// KPI goal approvals and scorecard reopens take effect when their workflow outcome event arrives (D310, D308)
const performance = new PerformanceService({ db, clock: systemClock, workflow, outbox });
performance.register(outbox);
const deps = {
  outbox,
  chain: new AuditChainVerifier(db, systemClock),
  workflow,
  leave,
  attendance,
  // network time clocks are read by IP address when due (D326); off unless DEVICE_PULL_ENABLED=true, and only inside DEVICE_PULL_ALLOWED_CIDRS
  devicePull: new BiometricDeviceService({ db, clock: systemClock, attendance, pull: { config: pullConfigFromEnv(process.env) } }),
  notifications,
  // the daily jobs need no key material or file access, so the worker holds neither
  hr: new HrSweeper(db, systemClock, new SeatService(db, pgActiveSeatCounter, systemClock)),
  probation: new HrPolicyService({ db, clock: systemClock, outbox }),
  documents: new DocumentService({ db, clock: systemClock, cipher: null, outbox, storage: null, scanner: null, secret: "unused" }),
  roles: new RoleService(db),
  reporting: new ReportingService({ db, clock: systemClock, sensitive: new SensitiveReader(db, cipher, systemClock), cipher, storage, loadPrincipal: (t, u) => access.loadPrincipal(t, u), minUse: (tx, y, a) => leave.minUseRowsIn(tx, y, a) }),
  // birthday greetings (D209): announcements posted for people who opted in, e-mailed through the outbox
  portal: new PortalService({ db, clock: systemClock, outbox }),
  // payslip release notices (D285): no key material needed, the notice carries the period and pay date only
  payslips: new PayslipReleaseNotifier({ db, clock: systemClock, outbox }),
  // payslips that should exist and do not are made as the person who locked the run (D320); the worker holds the key and storage for this already
  payslipBackfill: new PayslipBackfill({ db, outputs: payrollOutputs, loadPrincipal: (t, u) => access.loadPrincipal(t, u) }),
  performance,
  integration: new IntegrationService({ db, clock: systemClock, cipher, allowLocalTargets: process.env["WEBHOOK_ALLOW_LOCAL_TARGETS"] === "true" }),
  // the weekly retention check (a dry run) and the retry of stored-file removals; the worker never purges
  privacy: new PrivacySweeper({ db, clock: systemClock, storage }),
};

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(logLine({ level, role: "worker", msg, ...extra })); // RB-18: redacted

const worker = new Worker(
  "default",
  async (job) => {
    const result = await runJob(job.name, deps);
    // the frequent jobs (outbox dispatch every 5 s, SLA sweep every minute, digest every 15 minutes) only log when they did something
    const quiet = job.name === "outbox.dispatch" || job.name === "workflow.sla_sweep" || job.name === "notification.digest" || job.name === "webhooks.sweep" || job.name === "reports.scheduled" || job.name === "attendance.device_pull";
    const did = typeof result === "object" && result !== null && Object.entries(result).some(([k, v]) => k !== "tenants" && typeof v === "number" && v > 0);
    if (!quiet || did) log("info", "job done", { job: job.name, result });
    return result;
  },
  { connection },
);

worker.on("failed", (job, err) => log("error", "job failed", { job: job?.name, error: err.message }));
worker.on("error", (err) => log("error", err.message));
log("info", "started", { queue: "default" });

async function shutdown(): Promise<void> {
  await worker.close();
  await connection.quit();
  await db.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
