import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { registerSchedules } from "@northgate/platform-jobs";
import { loadConfig } from "@northgate/validation";
import { logLine } from "@northgate/platform-audit";

// Exactly one scheduler replica runs (BRS 7.2). It only registers the recurring schedules; the worker runs the jobs.
// Registration is idempotent by schedule id, so restarts never duplicate a schedule.
const cfg = loadConfig();
const connection = new Redis(cfg.redisUrl, { maxRetriesPerRequest: null });
const queue = new Queue("default", {
  connection,
  defaultJobOptions: { removeOnComplete: 100, removeOnFail: 1000 },
});

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(logLine({ level, role: "scheduler", msg, ...extra })); // RB-18: redacted

connection.on("error", (err) => log("error", err.message));

await registerSchedules({
  async upsert(id, rule) {
    await queue.upsertJobScheduler(
      id,
      {
        ...(rule.every !== undefined ? { every: rule.every } : {}),
        ...(rule.pattern !== undefined ? { pattern: rule.pattern } : {}),
        ...(rule.tz !== undefined ? { tz: rule.tz } : {}),
      },
      { name: id },
    );
    log("info", "schedule registered", { id, ...rule });
  },
});
log("info", "started");

const heartbeat = setInterval(() => log("info", "alive"), 10 * 60_000);

async function shutdown(): Promise<void> {
  clearInterval(heartbeat);
  await queue.close();
  await connection.quit();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
