import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { createEmail } from "@northgate/platform-adapters";
import { AuditChainVerifier } from "@northgate/platform-audit";
import { Db, systemClock } from "@northgate/platform-db";
import { DocumentService } from "@northgate/platform-documents";
import { HrSweeper, PgOrgResolver, pgActiveSeatCounter } from "@northgate/platform-hr";
import { RoleService } from "@northgate/platform-identity";
import { SeatService } from "@northgate/platform-tenant";
import { AttendanceService } from "@northgate/platform-attendance";
import { LeaveService } from "@northgate/platform-leave";
import { RuleService } from "@northgate/platform-rules";
import { OutboxService, runJob } from "@northgate/platform-jobs";
import { NotificationService } from "@northgate/platform-notifications";
import { WorkflowService } from "@northgate/platform-workflow";
import { loadConfig } from "@northgate/validation";

const cfg = loadConfig();
if (!cfg.databaseWorkerUrl) throw new Error("DATABASE_WORKER_URL is required for the worker role");

const db = new Db({ appUrl: cfg.databaseUrl, workerUrl: cfg.databaseWorkerUrl });
const connection = new Redis(cfg.redisUrl, { maxRetriesPerRequest: null });

// Outbox handlers are registered here as their blocks arrive; an unhandled topic retries and dead-letters visibly
// rather than being dropped. Email goes out through the EmailAdapter; with EMAIL_PROVIDER=none people get in-app notices only.
const outbox = new OutboxService(db, systemClock);
const email = cfg.emailProvider === "smtp" ? createEmail("smtp", { smtpUrl: cfg.smtpUrl!, from: cfg.emailFrom! }) : null;
const notifications = new NotificationService(db, systemClock, outbox, email);
notifications.register(outbox);
// Escalations climb the real reporting lines (employment records).
const workflow = new WorkflowService(db, systemClock, outbox, new PgOrgResolver(systemClock));
const leave = new LeaveService({ db, clock: systemClock, workflow, rules: new RuleService(db, systemClock) });
// an approved leave request is posted to the ledger when its workflow outcome event arrives
leave.register(outbox);
const attendance = new AttendanceService({ db, clock: systemClock, workflow });
// approved overtime and corrections take effect when their workflow outcome event arrives
attendance.register(outbox);
const deps = {
  outbox,
  chain: new AuditChainVerifier(db, systemClock),
  workflow,
  leave,
  attendance,
  notifications,
  // the daily jobs need no key material or file access, so the worker holds neither
  hr: new HrSweeper(db, systemClock, new SeatService(db, pgActiveSeatCounter, systemClock)),
  documents: new DocumentService({ db, clock: systemClock, cipher: null, outbox, storage: null, scanner: null, secret: "unused" }),
  roles: new RoleService(db),
};

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, role: "worker", msg, ...extra }));

const worker = new Worker(
  "default",
  async (job) => {
    const result = await runJob(job.name, deps);
    // the frequent jobs (outbox dispatch every 5 s, SLA sweep every minute, digest every 15 minutes) only log when they did something
    const quiet = job.name === "outbox.dispatch" || job.name === "workflow.sla_sweep" || job.name === "notification.digest";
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
