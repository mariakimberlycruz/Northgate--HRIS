import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOB_DEFINITIONS, runJob } from "@northgate/platform-jobs";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// The weekly retention check runs as a DRY RUN only, by itself, and its result is shown to the data protection officer. Nothing is ever
// purged by it: a purge stays manual, and from a scheduled dry run it needs one person to review and a different person to approve.
let ctx: TestContext;
let W: PrivacyWorld;
const DAY = 86400_000;
const CLASSES = ["audit_log", "employee_anonymisation", "notifications", "outbox", "payroll", "report_exports", "time_attendance"];

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "sched");
});
afterAll(() => ctx.close());

const outboxRow = async (ageDays: number) => {
  const id = randomUUID();
  await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'sched.test', '{}', 'delivered', now(), $3)`, [id, W.T.tenantId, new Date(ctx.clock.now().getTime() - ageDays * DAY).toISOString()]);
  return id;
};
const outboxIds = async () => (await ctx.admin.query(`SELECT id FROM outbox WHERE tenant_id = $1 AND topic = 'sched.test'`, [W.T.tenantId])).rows.map((r) => r.id as string);
const scheduledRuns = async () => (await ctx.admin.query(`SELECT * FROM purge_run WHERE tenant_id = $1 AND scheduled ORDER BY run_at, data_class`, [W.T.tenantId])).rows;
const executes = async () => Number((await ctx.admin.query(`SELECT count(*) AS n FROM purge_run WHERE tenant_id = $1 AND mode = 'execute'`, [W.T.tenantId])).rows[0].n);
const sweep = () => ctx.services.privacySweeper.weeklyDryRun(W.T.tenantId);

describe("the weekly check", () => {
  it("is registered as a weekly job and as a frequent file-removal retry, and nothing else about retention is scheduled", () => {
    const weekly = JOB_DEFINITIONS.find((j) => j.name === "privacy.weekly_dry_run")!;
    expect(weekly.cron).toMatch(/^\d+ \d+ \* \* 1$/); // one weekday, once a week
    expect(weekly.tz).toBe("Asia/Manila");
    expect(JOB_DEFINITIONS.find((j) => j.name === "privacy.file_removals")!.everyMs).toBeLessThanOrEqual(60 * 60_000);
    expect(JOB_DEFINITIONS.filter((j) => /privacy|retention|purge/i.test(j.name)).map((j) => j.name).sort()).toEqual(["privacy.file_removals", "privacy.ledger_flush", "privacy.weekly_dry_run"]);
  });

  it("the worker's job names are run by the services this package provides (and an unknown name is still refused)", async () => {
    const calls: string[] = [];
    const deps = { privacy: { weeklyDryRunAll: async () => (calls.push("weekly"), { tenants: 0 }), retryFileRemovalsAll: async () => (calls.push("files"), { tenants: 0 }), flushLedgerAll: async () => (calls.push("ledger"), { tenants: 0 }) } } as never;
    await runJob("privacy.weekly_dry_run", deps);
    await runJob("privacy.file_removals", deps);
    await runJob("privacy.ledger_flush", deps);
    expect(calls).toEqual(["weekly", "files", "ledger"]);
    await expect(runJob("privacy.purge", deps)).rejects.toThrow(/unknown job/i);
  });

  it("runs a dry run of every class for a company, with no requester, flagged as scheduled; it deletes nothing", async () => {
    const old = [await outboxRow(200), await outboxRow(300)];
    const before = await outboxIds();
    const r = await sweep();
    expect(r.created).toBe(CLASSES.length);
    const runs = await scheduledRuns();
    expect(runs.map((x) => x.data_class).sort()).toEqual(CLASSES);
    for (const x of runs) expect(x).toMatchObject({ mode: "dry_run", scheduled: true, requested_by: null, purged_count: 0 });
    const outbox = runs.find((x) => x.data_class === "outbox")!;
    expect(outbox.eligible_count).toBeGreaterThanOrEqual(2);
    expect(outbox.sample_ids).toEqual(expect.arrayContaining(old));
    for (const c of ["audit_log", "payroll", "time_attendance"]) expect(runs.find((x) => x.data_class === c)!.protected).toBe(true);
    expect(await outboxIds()).toEqual(before); // nothing deleted
    expect(await executes()).toBe(0);
  });

  it("does not repeat within the week, and runs again once a week has passed", async () => {
    const n = (await scheduledRuns()).length;
    expect((await sweep()).created).toBe(0);
    ctx.clock.advance(5 * DAY);
    expect((await sweep()).created).toBe(0);
    expect((await scheduledRuns()).length).toBe(n);
    ctx.clock.advance(2 * DAY);
    expect((await sweep()).created).toBe(CLASSES.length);
    expect((await scheduledRuns()).length).toBe(n + CLASSES.length);
  });

  it("however often it runs and whatever it finds, it never purges: data, files and the purge log's executions are unchanged", async () => {
    const stored = ctx.storage.objects.size;
    const deleted = ctx.storage.deleted.length;
    const rows = await outboxIds();
    for (let i = 0; i < 3; i++) {
      ctx.clock.advance(8 * DAY);
      await sweep();
    }
    expect(await outboxIds()).toEqual(rows);
    expect(await executes()).toBe(0);
    expect(ctx.storage.objects.size).toBe(stored);
    expect(ctx.storage.deleted.length).toBe(deleted);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.purge'`, [W.T.tenantId])).rows[0].n).toBe(0);
  });

  it("covers every active customer company and no other (not the platform, not a suspended company)", async () => {
    const live = await ctx.newTenant("sched-live");
    const suspended = await ctx.newTenant("sched-susp");
    await ctx.admin.query(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [suspended.tenantId]);
    const all = await ctx.services.privacySweeper.weeklyDryRunAll({ tenantIds: [live.tenantId, suspended.tenantId] }); // this test's companies only: the database is shared with other tests
    expect(all.tenants).toBe(1);
    const count = async (t: string) => Number((await ctx.admin.query(`SELECT count(*) AS n FROM purge_run WHERE tenant_id = $1 AND scheduled`, [t])).rows[0].n);
    expect(await count(live.tenantId)).toBe(CLASSES.length);
    expect(await count(suspended.tenantId)).toBe(0);
    expect(Number((await ctx.admin.query(`SELECT count(*) AS n FROM purge_run r JOIN tenant t ON t.id = r.tenant_id WHERE r.scheduled AND t.kind = 'platform'`)).rows[0].n)).toBe(0);
  });
});

describe("the result is shown to the officer", () => {
  it("is in the purge log, marked as scheduled, to everyone who reads the privacy registers, and to no one else", async () => {
    for (const who of ["dpo", "owner", "hr", "auditor"]) {
      const r = await W.as(who, "GET", "/v1/privacy/purge-runs?limit=200");
      expect(r.status, who).toBe(200);
      const s = r.body.items.filter((x: any) => x.scheduled);
      expect(s.length, who).toBeGreaterThan(0);
      expect(s[0]).toMatchObject({ scheduled: true, requestedBy: null, mode: "dry_run", reviewedBy: null });
    }
    for (const who of ["payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "GET", "/v1/privacy/purge-runs")).status);
  });

  it("is summarised on the officer's overview: when it ran, how much is past its period, what is only reported, and whether anyone has reviewed it", async () => {
    const r = await W.as("dpo", "GET", "/v1/privacy/overview");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const last = r.body.lastScheduledCheck;
    expect(last.at).toBeTruthy();
    expect(last.classes.map((c: any) => c.dataClass).sort()).toEqual(CLASSES);
    expect(last.totalPurgeable).toBeGreaterThanOrEqual(2);
    expect(last.totalReportOnly).toBeGreaterThanOrEqual(0);
    expect(last.reviewed).toBe(false);
    expect(r.body).toMatchObject({ requests: { open: expect.any(Number), overdue: expect.any(Number) }, breaches: { open: expect.any(Number), overdue: expect.any(Number) }, consentActions: { open: expect.any(Number) }, fileRemovals: { pending: expect.any(Number), failed: expect.any(Number) } });
    expect(Object.keys(r.body).sort()).toEqual(["breaches", "consentActions", "fileRemovals", "lastScheduledCheck", "ledger", "requests"]);
    for (const who of ["payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "GET", "/v1/privacy/overview")).status);
  });

  it("is null before any check has run", async () => {
    const t = await ctx.newTenant("sched-none");
    const o = (await ctx.signIn(t, t.owner)).accessToken;
    const r = await ctx.http("GET", "/v1/privacy/overview", { token: o });
    expect(r.body.lastScheduledCheck).toBeNull();
  });
});

describe("a purge from a scheduled dry run still needs two people", () => {
  const latestOutbox = async () => (await scheduledRuns()).filter((x) => x.data_class === "outbox").pop()!;

  it("is refused until a person has reviewed it, and the reviewer cannot also approve it", async () => {
    ctx.clock.advance(8 * DAY);
    await sweep();
    await outboxRow(400);
    // the dry run is fresh: a new row appeared after it, so the count changes; take one made after that row exists
    ctx.clock.advance(8 * DAY);
    await sweep();
    const dry = await latestOutbox();
    expect(dry.requested_by).toBeNull();

    const early = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Weekly check reviewed and approved" });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("review_required");

    for (const who of ["auditor", "payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "POST", `/v1/privacy/purge-runs/${dry.id}/review`, {})).status);
    const rev = await W.as("dpo", "POST", `/v1/privacy/purge-runs/${dry.id}/review`, { note: "Looked at the ids; they are old outbox rows" });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(rev.body).toMatchObject({ id: dry.id, reviewedBy: expect.any(String) });
    expect((await W.as("dpo", "POST", `/v1/privacy/purge-runs/${dry.id}/review`, {})).status).toBe(409); // once each

    const same = await W.as("dpo", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Weekly check reviewed and approved" });
    expect(same.status).toBe(409);
    expect(same.body.code).toBe("second_person_required");
    expect(await executes()).toBe(0);
  });

  it("goes ahead with a different approver, and the log names both people", async () => {
    const dry = await latestOutbox();
    const before = (await outboxIds()).length;
    const exec = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Weekly check reviewed and approved" });
    expect(exec.status, JSON.stringify(exec.body)).toBe(200);
    const run = exec.body.runs[0];
    expect(run).toMatchObject({ mode: "execute", dataClass: "outbox", purgedCount: dry.eligible_count, dryRunId: dry.id });
    expect(run.requestedBy).toBeTruthy(); // the reviewer
    expect(run.approvedBy).toBeTruthy();
    expect(run.requestedBy).not.toBe(run.approvedBy);
    expect((await outboxIds()).length).toBe(before - dry.eligible_count);
    expect(await executes()).toBe(1);
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Weekly check, a second time" })).status).toBe(409);
  });

  it("a review is only for a scheduled dry run: a dry run someone ran themselves already has its first person", async () => {
    const mine = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    const r = await W.as("hr", "POST", `/v1/privacy/purge-runs/${mine.id}/review`, {});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("review_not_needed");
    expect((await W.as("hr", "POST", `/v1/privacy/purge-runs/${randomUUID()}/review`, {})).status).toBe(404);
  });
});
