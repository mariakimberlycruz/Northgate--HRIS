import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// Retention and purge (BRS 8.5, docs/privacy/retention-schedule.md): the schedule as data, a dry run that shows what would go, an
// execution that needs a second person and (in production mode) counsel's confirmation of the period, a log of every purge, and classes
// this job never purges (payroll, audit log) however old.
let ctx: TestContext;
let W: PrivacyWorld;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "ret");
});
afterAll(() => ctx.close());

const iso = (d: Date) => d.toISOString();
/** Outbox rows with chosen states and ages (written with the owner's database role, because the application never writes old dates). */
async function outboxRow(status: "pending" | "delivered" | "dead", ageDays: number | null) {
  const id = randomUUID();
  const at = ageDays === null ? null : iso(new Date(ctx.clock.now().getTime() - ageDays * 86400_000));
  await ctx.admin.query(
    `INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'test.retention', '{}', $3, now(), $4)`,
    [id, W.T.tenantId, status, at],
  );
  return id;
}
const outboxIds = async () => (await ctx.admin.query(`SELECT id FROM outbox WHERE tenant_id = $1 AND topic = 'test.retention'`, [W.T.tenantId])).rows.map((r) => r.id as string);

describe("the schedule as data", () => {
  it("lists each data class with the BRS default, whether it is a default, and whether this job may ever purge it", async () => {
    const r = await W.as("dpo", "GET", "/v1/privacy/retention");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const by = Object.fromEntries(r.body.classes.map((c: any) => [c.dataClass, c]));
    expect(Object.keys(by).sort()).toEqual(["audit_log", "employee_anonymisation", "notifications", "outbox", "payroll", "report_exports", "time_attendance"]);
    expect(by.outbox).toMatchObject({ periodValue: 90, periodUnit: "days", isDefault: true, protected: false, counselConfirmed: null });
    expect(by.employee_anonymisation).toMatchObject({ periodValue: 5, periodUnit: "years", protected: false });
    expect(by.notifications).toMatchObject({ periodValue: null, periodUnit: null }); // not set: nothing is purged
    expect(by.payroll).toMatchObject({ periodValue: 10, periodUnit: "years", protected: true });
    expect(by.audit_log).toMatchObject({ periodValue: 7, periodUnit: "years", protected: true });
    expect(by.payroll.protectedWhy).toMatch(/locked|immutable|counsel/i);
    expect(by.audit_log.protectedWhy).toMatch(/chain/i);
    expect(by.time_attendance.protected).toBe(true);
    expect(r.body.productionMode).toBe(false);
  });

  it("a period can be set or cleared, with a note; setting it clears counsel's confirmation; bad values are refused", async () => {
    const set = await W.as("dpo", "PUT", "/v1/privacy/retention/notifications", { periodValue: 180, periodUnit: "days", note: "Customer policy, pending counsel" });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ periodValue: 180, periodUnit: "days", isDefault: false });
    const conf = await W.as("dpo", "POST", "/v1/privacy/retention/notifications/confirm", { ref: "Counsel memo 2026-11 (fake)" });
    expect(conf.body.counselConfirmed).toMatchObject({ ref: "Counsel memo 2026-11 (fake)" });
    const again = await W.as("dpo", "PUT", "/v1/privacy/retention/notifications", { periodValue: 120, periodUnit: "days" });
    expect(again.body.counselConfirmed).toBeNull();
    await W.as("dpo", "PUT", "/v1/privacy/retention/notifications", { periodValue: null, periodUnit: null });
    for (const bad of [{ periodValue: 0, periodUnit: "days" }, { periodValue: 5, periodUnit: "fortnights" }, { periodValue: 5 }, { periodValue: 5000, periodUnit: "days" }]) {
      expect((await W.as("dpo", "PUT", "/v1/privacy/retention/outbox", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await W.as("dpo", "PUT", "/v1/privacy/retention/not_a_class", { periodValue: 1, periodUnit: "days" })).status).toBe(404);
    expect((await W.as("dpo", "POST", "/v1/privacy/retention/outbox/confirm", {})).status).toBe(400);
  });
});

describe("a dry run", () => {
  it("shows what would be purged, by class, with counts and ids only, and deletes nothing", async () => {
    const old1 = await outboxRow("delivered", 120);
    const old2 = await outboxRow("delivered", 100);
    const fresh = await outboxRow("delivered", 10);
    const pending = await outboxRow("pending", null);
    const old3 = await outboxRow("dead", 200);
    const before = await outboxIds();
    const r = await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.runs).toHaveLength(1);
    const run = r.body.runs[0];
    expect(run).toMatchObject({ dataClass: "outbox", mode: "dry_run", purgedCount: 0, protected: false });
    expect(run.eligibleCount).toBeGreaterThanOrEqual(2);
    expect(run.sampleIds).toEqual(expect.arrayContaining([old1, old2]));
    expect(run.sampleIds).not.toContain(fresh);
    expect(run.sampleIds).not.toContain(pending);
    expect(run.sampleIds).not.toContain(old3); // only delivered rows are purged: a dead one is still evidence of a failure
    expect(await outboxIds()).toEqual(before);
    const logged = (await W.as("dpo", "GET", "/v1/privacy/purge-runs")).body.items.find((x: any) => x.id === run.id);
    expect(logged).toMatchObject({ mode: "dry_run", dataClass: "outbox" });
  });

  it("covers every class when none is named, and reports the protected ones as eligible-but-never-purged with the reason", async () => {
    const r = await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", {});
    expect(r.status).toBe(200);
    expect(r.body.runs.map((x: any) => x.dataClass).sort()).toEqual(["audit_log", "employee_anonymisation", "notifications", "outbox", "payroll", "report_exports", "time_attendance"]);
    for (const c of ["audit_log", "payroll", "time_attendance"]) {
      const x = r.body.runs.find((y: any) => y.dataClass === c);
      expect(x).toMatchObject({ protected: true, purgedCount: 0 });
      expect(x.protectedWhy).toBeTruthy();
    }
    // a class with no period set purges nothing
    expect(r.body.runs.find((x: any) => x.dataClass === "notifications")).toMatchObject({ eligibleCount: 0, periodText: expect.stringMatching(/not set/i) });
    expect((await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["everything"] })).status).toBe(400);
  });
});

describe("an execution", () => {
  it("needs a dry run, a reason, the purge right, and a different person from the one who ran the dry run", async () => {
    const old = await outboxRow("delivered", 150);
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id })).status).toBe(400); // no reason
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: randomUUID(), reason: "Scheduled retention run" })).status).toBe(404);
    const same = await W.as("dpo", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run" });
    expect(same.status).toBe(409);
    expect(same.body.code).toBe("second_person_required");
    for (const who of ["hr", "auditor", "payroll", "manager", "employee"]) {
      expect([403, 404], who).toContain((await W.as(who, "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run" })).status);
    }
    expect(await outboxIds()).toContain(old);
  });

  it("deletes exactly what the dry run showed, nothing newer or pending, and logs class, count, when, why and who approved", async () => {
    const stillThere = [await outboxRow("delivered", 5), await outboxRow("pending", null), await outboxRow("dead", 300)];
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    const toGo = (await ctx.admin.query(`SELECT id FROM outbox WHERE tenant_id = $1 AND status = 'delivered' AND delivered_at < $2`, [W.T.tenantId, `${dry.cutoff}T00:00:00Z`])).rows.map((r) => r.id);
    expect(toGo.length).toBe(dry.eligibleCount);
    const t0 = ctx.clock.now().toISOString();
    const exec = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run, outbox over 90 days" });
    expect(exec.status, JSON.stringify(exec.body)).toBe(200);
    const run = exec.body.runs[0];
    expect(run).toMatchObject({ dataClass: "outbox", mode: "execute", purgedCount: dry.eligibleCount, dryRunId: dry.id, reason: "Scheduled retention run, outbox over 90 days" });
    expect(run.approvedBy).toBeTruthy();
    expect(run.requestedBy).toBeTruthy();
    expect(run.approvedBy).not.toBe(run.requestedBy);
    expect(run.runAt).toBe(t0);
    const left = await outboxIds();
    for (const id of toGo) expect(left).not.toContain(id);
    for (const id of stillThere) expect(left).toContain(id);
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.purge' AND entity_id = $2`, [W.T.tenantId, run.id])).rows).toHaveLength(1);
    // a dry run is used once
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Running it a second time" })).status).toBe(409);
  });

  it("refuses a stale dry run, and one whose result has changed since", async () => {
    await outboxRow("delivered", 400);
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    await outboxRow("delivered", 401); // one more became eligible after the person looked
    const changed = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run" });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe("changed_since_dry_run");
    const dry2 = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    ctx.clock.advance(8 * 86400_000);
    const stale = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry2.id, reason: "Scheduled retention run" });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("dry_run_stale");
  });

  it("refuses a protected class however old, and a class with no period set, and a dry run of a protected class", async () => {
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["audit_log"] })).body.runs[0];
    const r = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Trying to purge the audit log" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("class_protected");
    const p = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["payroll"] })).body.runs[0];
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: p.id, reason: "Trying to purge payroll" })).body.code).toBe("class_protected");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].n).toBeGreaterThan(0);
    const n = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["notifications"] })).body.runs[0];
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: n.id, reason: "No period is set for this class" })).body.code).toBe("no_period_set");
  });

  it("in production mode a period that counsel has not confirmed is refused, and a confirmed one runs", async () => {
    await outboxRow("delivered", 500);
    await ctx.admin.query(`UPDATE tenant SET production_mode = true WHERE id = $1`, [W.T.tenantId]);
    try {
      const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
      expect(dry.policyConfirmed).toBe(false);
      const refused = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run" });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("period_unconfirmed");
      await W.as("dpo", "POST", "/v1/privacy/retention/outbox/confirm", { ref: "Counsel memo (fake) on the outbox period" });
      const dry2 = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
      expect(dry2.policyConfirmed).toBe(true);
      const ok = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry2.id, reason: "Scheduled retention run" });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    } finally {
      await ctx.admin.query(`UPDATE tenant SET production_mode = false WHERE id = $1`, [W.T.tenantId]);
    }
  });
});

describe("the database itself refuses what the job refuses", () => {
  it("nothing can be deleted from the purgeable tables, or the protected history, outside an approved run", async () => {
    const id = await outboxRow("delivered", 999);
    // as the application role, in one transaction; an optional run id is named first, as the purge service does
    const asApp = async (sql: string, params: unknown[] = [], runId?: string) =>
      ctx.services.db.withTenant(W.T.tenantId, async (tx) => {
        if (runId) await tx.query(`SELECT set_config('app.purge_run_id', $1, true)`, [runId]);
        await tx.query(sql, params);
      });
    await expect(asApp(`DELETE FROM outbox WHERE id = $1`, [id])).rejects.toThrow(/approved purge run/);
    await expect(asApp(`DELETE FROM outbox WHERE id = $1`, [id], randomUUID())).rejects.toThrow(/approved purge run/);
    const dryId = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0].id;
    await expect(asApp(`DELETE FROM outbox WHERE id = $1`, [id], dryId)).rejects.toThrow(/approved purge run/); // a dry run authorises nothing
    expect(await outboxIds()).toContain(id);
    await expect(asApp(`DELETE FROM audit_log WHERE tenant_id = $1`, [W.T.tenantId])).rejects.toThrow();
    await expect(asApp(`DELETE FROM time_log WHERE tenant_id = $1`, [W.T.tenantId])).rejects.toThrow();
    await expect(asApp(`UPDATE purge_run SET purged_count = 99 WHERE id = $1`, [dryId])).rejects.toThrow(/append-only|permission denied/);
    await expect(asApp(`DELETE FROM purge_run WHERE id = $1`, [dryId])).rejects.toThrow(/append-only|permission denied/);
  });
});
