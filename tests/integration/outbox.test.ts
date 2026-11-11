import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OutboxService, type OutboxMessage } from "@northgate/platform-jobs";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// C5 / Block 3: transactional outbox. Written with the business change, delivered by the worker with exponential
// retry (max 8 attempts), then dead-lettered. Never blocks the business transaction.
let ctx: TestContext;
let T: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("outbox");
});
afterAll(() => ctx.close());

// The dispatcher is global (it serves every tenant), so each test starts from a clean queue.
beforeEach(async () => {
  await ctx.admin.query(`UPDATE outbox SET status='delivered', last_error='test reset' WHERE status='pending' AND topic LIKE 't.%'`);
});

const newOutbox = (opts: ConstructorParameters<typeof OutboxService>[2] = {}) => new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "t.", ...opts });
const enqueue = (o: OutboxService, topic: string, extra: Record<string, unknown> = {}) =>
  ctx.services.db.withTenant(T.tenantId, (tx) => o.enqueue(tx, { tenantId: T.tenantId, topic, payload: { hello: "world" }, ...extra }));
const rowsOf = async (topic: string) => (await ctx.admin.query(`SELECT * FROM outbox WHERE topic=$1 ORDER BY created_at`, [topic])).rows;
const topic = () => `t.${randomUUID()}`;

describe("outbox: written with the business change", () => {
  it("commits with the change and rolls back with it", async () => {
    const o = newOutbox();
    const kept = topic();
    const dropped = topic();
    await ctx.services.db.withTenant(T.tenantId, async (tx) => {
      await o.enqueue(tx, { tenantId: T.tenantId, topic: kept, payload: { a: 1 } });
    });
    await expect(
      ctx.services.db.withTenant(T.tenantId, async (tx) => {
        await o.enqueue(tx, { tenantId: T.tenantId, topic: dropped, payload: { a: 2 } });
        throw new Error("business failure");
      }),
    ).rejects.toThrow(/business failure/);
    expect(await rowsOf(kept)).toHaveLength(1);
    expect(await rowsOf(dropped)).toHaveLength(0);
  });

  it("ignores a duplicate dedupe key", async () => {
    const o = newOutbox();
    const tp = topic();
    await enqueue(o, tp, { dedupeKey: "same" });
    await enqueue(o, tp, { dedupeKey: "same" });
    expect(await rowsOf(tp)).toHaveLength(1);
  });

  it("is invisible to other tenants", async () => {
    const o = newOutbox();
    const tp = topic();
    await enqueue(o, tp);
    const other = await ctx.newTenant("outbox2");
    const seen = await ctx.services.db.withTenant(other.tenantId, (tx) => tx.query(`SELECT 1 FROM outbox WHERE topic=$1`, [tp]));
    expect(seen).toHaveLength(0);
  });
});

describe("outbox: delivery", () => {
  it("delivers to the handler with tenant, topic and payload, and marks it delivered", async () => {
    const o = newOutbox();
    const tp = topic();
    const seen: OutboxMessage[] = [];
    o.register(tp, async (m) => void seen.push(m));
    await enqueue(o, tp);
    const r = await o.dispatchBatch();
    expect(r).toMatchObject({ delivered: 1, retried: 0, dead: 0 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tenantId: T.tenantId, topic: tp, payload: { hello: "world" } });
    const row = (await rowsOf(tp))[0];
    expect(row.status).toBe("delivered");
    expect(row.delivered_at).not.toBeNull();
    expect((await o.dispatchBatch()).delivered).toBe(0); // not delivered twice
  });

  it("retries with exponential backoff and does not re-claim before the retry time", async () => {
    const o = newOutbox();
    const tp = topic();
    let calls = 0;
    o.register(tp, async () => {
      calls++;
      if (calls < 3) throw new Error(`boom ${calls}`);
    });
    await enqueue(o, tp);
    expect((await o.dispatchBatch()).retried).toBe(1);
    expect((await o.dispatchBatch()).claimed).toBe(0); // still backing off
    const first = (await rowsOf(tp))[0];
    expect(first).toMatchObject({ status: "pending", attempts: 1 });
    expect(first.last_error).toMatch(/boom 1/);

    ctx.clock.advance(o.backoffMs(1) + 1);
    expect((await o.dispatchBatch()).retried).toBe(1);
    const second = (await rowsOf(tp))[0];
    const gap1 = new Date(first.next_attempt_at).getTime() - ctx.clock.now().getTime();
    const gap2 = new Date(second.next_attempt_at).getTime() - ctx.clock.now().getTime();
    expect(gap2).toBeGreaterThan(0);
    expect(o.backoffMs(2)).toBeGreaterThan(o.backoffMs(1));
    expect(gap1).toBeLessThanOrEqual(o.backoffMs(1)); // sanity: the first gap has been consumed

    ctx.clock.advance(o.backoffMs(2) + 1);
    expect((await o.dispatchBatch()).delivered).toBe(1);
    expect((await rowsOf(tp))[0].status).toBe("delivered");
  });

  it("dead-letters after 8 attempts and keeps the last error", async () => {
    const o = newOutbox();
    const tp = topic();
    o.register(tp, async () => {
      throw new Error("provider down");
    });
    await enqueue(o, tp);
    for (let i = 1; i <= 8; i++) {
      const r = await o.dispatchBatch();
      expect(r.claimed, `attempt ${i}`).toBe(1);
      ctx.clock.advance(o.backoffMs(i) + 1);
    }
    const row = (await rowsOf(tp))[0];
    expect(row).toMatchObject({ status: "dead", attempts: 8 });
    expect(row.last_error).toMatch(/provider down/);
    expect((await o.dispatchBatch()).claimed).toBe(0);
  });

  it("treats a topic with no handler as a failure that eventually dead-letters, never silently drops it", async () => {
    const o = newOutbox({ maxAttempts: 2 });
    const tp = topic();
    await enqueue(o, tp);
    await o.dispatchBatch();
    ctx.clock.advance(o.backoffMs(1) + 1);
    await o.dispatchBatch();
    const row = (await rowsOf(tp))[0];
    expect(row.status).toBe("dead");
    expect(row.last_error).toMatch(/no handler/i);
  });

  it("two dispatchers never deliver the same message twice", async () => {
    const a = newOutbox();
    const b = newOutbox();
    const tp = topic();
    const seen: string[] = [];
    for (const o of [a, b]) o.register(tp, async (m) => void seen.push(m.id));
    for (let i = 0; i < 12; i++) await enqueue(a, tp, { dedupeKey: `k${i}` });
    await Promise.all([a.dispatchBatch(), b.dispatchBatch(), a.dispatchBatch(), b.dispatchBatch()]);
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
  });

  it("re-delivers a message whose worker crashed after claiming it, once the lease expires", async () => {
    const o = newOutbox({ leaseMs: 60_000 });
    const tp = topic();
    const seen: string[] = [];
    o.register(tp, async (m) => void seen.push(m.id));
    await enqueue(o, tp);
    const claimed = await o.claimBatch(10); // the "crashed" worker: claims, never finishes
    expect(claimed.filter((m) => m.topic === tp)).toHaveLength(1);
    expect((await o.dispatchBatch()).claimed).toBe(0); // still leased
    ctx.clock.advance(61_000);
    expect((await o.dispatchBatch()).delivered).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it("a failing handler never affects the business transaction that queued the message", async () => {
    const o = newOutbox();
    const tp = topic();
    o.register(tp, async () => {
      throw new Error("down");
    });
    const key = `biz-${Date.now()}`;
    await ctx.services.db.withTenant(T.tenantId, async (tx) => {
      await tx.query(`INSERT INTO role (id, tenant_id, key, name) VALUES (gen_random_uuid(), $1, $2, 'x')`, [T.tenantId, key]);
      await o.enqueue(tx, { tenantId: T.tenantId, topic: tp, payload: {} });
    });
    await o.dispatchBatch();
    expect((await ctx.admin.query(`SELECT 1 FROM role WHERE key=$1`, [key])).rows).toHaveLength(1);
  });

  it("raises an alert when the dead-letter queue passes the threshold", async () => {
    const o = newOutbox({ maxAttempts: 1, deadLetterAlertThreshold: 2 });
    const tp = topic();
    o.register(tp, async () => {
      throw new Error("down");
    });
    await ctx.admin.query(`UPDATE outbox SET status='delivered' WHERE status='dead'`); // earlier tests left dead rows
    expect((await o.stats()).alert).toBe(false);
    for (let i = 0; i < 3; i++) await enqueue(o, tp, { dedupeKey: `d${i}` });
    await o.dispatchBatch();
    const s = await o.stats();
    expect(s.dead).toBeGreaterThanOrEqual(3);
    expect(s.alert).toBe(true);
  });
});

describe("outbox: replay and scoping", () => {
  it("replays dead-lettered messages: they get a fresh set of attempts, and only the ones asked for", async () => {
    const o = newOutbox({ maxAttempts: 1 });
    const a = topic();
    const b = topic();
    let healthy = false;
    for (const tp of [a, b]) {
      o.register(tp, async () => {
        if (!healthy) throw new Error("down");
      });
      await enqueue(o, tp);
    }
    await o.dispatchBatch();
    expect((await rowsOf(a))[0].status).toBe("dead");
    expect((await rowsOf(b))[0].status).toBe("dead");

    healthy = true;
    expect(await o.replayDead({ topic: a })).toBe(1);
    expect((await rowsOf(a))[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect((await rowsOf(b))[0].status).toBe("dead");
    await o.dispatchBatch();
    expect((await rowsOf(a))[0].status).toBe("delivered");
    expect((await rowsOf(b))[0].status).toBe("dead");
  });

  it("a dispatcher confined to one tenant never claims another tenant's messages", async () => {
    const other = await ctx.newTenant("outbox3");
    const mine = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "t.", tenantId: other.tenantId });
    const tp = topic();
    mine.register(tp, async () => undefined);
    await enqueue(newOutbox(), tp); // queued for tenant T, not for "other"
    expect((await mine.dispatchBatch()).claimed).toBe(0);
    expect((await rowsOf(tp))[0].status).toBe("pending");
  });
});

describe("worker database role", () => {
  it("can see the queue across tenants but no HR or identity data", async () => {
    const o = newOutbox();
    await enqueue(o, topic());
    const visible = await ctx.services.db.withWorker((tx) => tx.query(`SELECT DISTINCT tenant_id FROM outbox`));
    expect(visible.length).toBeGreaterThanOrEqual(1);
    for (const t of ["app_user", "role", "auth_session", "refresh_token", "access_log", "tenant_data_key"]) {
      await expect(ctx.services.db.withWorker((tx) => tx.query(`SELECT 1 FROM ${t}`)), t).rejects.toThrow(/permission denied/i);
    }
    await expect(ctx.services.db.withWorker((tx) => tx.query(`UPDATE outbox SET payload='{}'`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withWorker((tx) => tx.query(`DELETE FROM outbox`))).rejects.toThrow(/permission denied/i);
  });
});
