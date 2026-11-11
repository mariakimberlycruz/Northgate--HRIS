import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "@northgate/platform-db";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-28: tamper with one audit row; the nightly verification flags it.
// Also covers C3: hash chain per tenant per month, audit and change commit together, append-only.
let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());

const audit = (tenantId: string, i: number) =>
  ctx.services.db.withTenant(tenantId, (tx) =>
    recordAudit(tx, { tenantId, action: "test.event", entity: "test", after: { i }, occurredAt: ctx.clock.now() }),
  );

async function seeded(label: string, n = 5): Promise<TestTenant> {
  const t = await ctx.newTenant(label);
  for (let i = 0; i < n; i++) await audit(t.tenantId, i);
  return t;
}

/** Edits the table the way only a superuser can: with triggers switched off. This is the attack AC-28 must catch. */
async function asAttacker(sql: string, params: unknown[]): Promise<void> {
  const c = await ctx.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, params);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

const breaksOf = async (tenantId: string) => (await ctx.services.chain.verifyAll()).broken.filter((b) => b.tenantId === tenantId);

describe("AC-28 audit chain", () => {
  it("an untouched chain verifies", async () => {
    const t = await seeded("clean");
    const report = await ctx.services.chain.verifyAll();
    expect(report.checked).toBeGreaterThan(0);
    expect(report.broken.filter((b) => b.tenantId === t.tenantId)).toEqual([]);
    const rows = (await ctx.admin.query(`SELECT seq, prev_hash, hash FROM audit_log WHERE tenant_id=$1 ORDER BY seq`, [t.tenantId])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    expect(rows[0].prev_hash).toBe("0".repeat(64));
    for (let i = 1; i < rows.length; i++) expect(rows[i].prev_hash).toBe(rows[i - 1].hash);
  });

  it("flags a row whose content was changed", async () => {
    const t = await seeded("edit");
    await asAttacker(`UPDATE audit_log SET after = '{"i": 999}' WHERE tenant_id=$1 AND action='test.event' AND (after->>'i') = '2'`, [t.tenantId]);
    const b = await breaksOf(t.tenantId);
    expect(b).toHaveLength(1);
    expect(b[0]!.problem).toMatch(/hash mismatch/i);
    const stored = (await ctx.admin.query(`SELECT status, first_bad_seq FROM audit_chain_check WHERE tenant_id=$1`, [t.tenantId])).rows;
    expect(stored.some((r) => r.status === "broken" && r.first_bad_seq === b[0]!.firstBadSeq)).toBe(true);
  });

  it("flags a row that was deleted from the middle", async () => {
    const t = await seeded("gap");
    await asAttacker(`DELETE FROM audit_log WHERE tenant_id=$1 AND (after->>'i') = '2'`, [t.tenantId]);
    const b = await breaksOf(t.tenantId);
    expect(b).toHaveLength(1);
    expect(b[0]!.problem).toMatch(/gap|link/i);
  });

  it("flags a deleted tail on the next run, using the last verified checkpoint", async () => {
    const t = await seeded("tail");
    expect(await breaksOf(t.tenantId)).toEqual([]); // records the checkpoint
    await asAttacker(`DELETE FROM audit_log WHERE tenant_id=$1 AND seq = (SELECT max(seq) FROM audit_log WHERE tenant_id=$1)`, [t.tenantId]);
    const b = await breaksOf(t.tenantId);
    expect(b).toHaveLength(1);
    expect(b[0]!.problem).toMatch(/checkpoint|missing|truncat/i);
  });

  it("flags a month whose rows were all removed after a checkpoint", async () => {
    const t = await seeded("wipe");
    expect(await breaksOf(t.tenantId)).toEqual([]);
    await asAttacker(`DELETE FROM audit_log WHERE tenant_id=$1`, [t.tenantId]);
    const b = await breaksOf(t.tenantId);
    expect(b.length).toBeGreaterThanOrEqual(1);
    expect(b[0]!.problem).toMatch(/checkpoint|missing|truncat/i);
  });

  it("is append-only: the application role cannot change or remove rows, and neither can the table owner", async () => {
    const t = await seeded("immutable", 2);
    await expect(ctx.services.db.withTenant(t.tenantId, (tx) => tx.query(`UPDATE audit_log SET reason='x'`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withTenant(t.tenantId, (tx) => tx.query(`DELETE FROM audit_log`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withTenant(t.tenantId, (tx) => tx.query(`TRUNCATE audit_log`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.admin.query(`UPDATE audit_log SET reason='x' WHERE tenant_id=$1`, [t.tenantId])).rejects.toThrow(/append-only/i);
    await expect(ctx.admin.query(`DELETE FROM audit_log WHERE tenant_id=$1`, [t.tenantId])).rejects.toThrow(/append-only/i);
  });

  it("the caller cannot choose sequence or hashes: the database computes them", async () => {
    const t = await ctx.newTenant("forge");
    await ctx.services.db.withTenant(t.tenantId, (tx) =>
      tx.query(
        `INSERT INTO audit_log (id, tenant_id, action, entity, occurred_at, seq, prev_hash, hash, chain_month)
         VALUES (gen_random_uuid(), $1, 'forged', 'x', $2, 99, 'aa', 'bb', '2000-01-01')`,
        [t.tenantId, ctx.clock.now()],
      ),
    );
    const row = (await ctx.admin.query(`SELECT seq, prev_hash, hash, chain_month FROM audit_log WHERE tenant_id=$1 AND action='forged'`, [t.tenantId])).rows[0];
    expect(row.seq).not.toBe(99);
    expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.prev_hash).not.toBe("aa");
    expect(await breaksOf(t.tenantId)).toEqual([]);
  });

  it("stays consistent under concurrent writers in the same tenant", async () => {
    const t = await ctx.newTenant("race");
    const before = Number((await ctx.admin.query(`SELECT count(*) FROM audit_log WHERE tenant_id=$1`, [t.tenantId])).rows[0].count);
    await Promise.all(Array.from({ length: 25 }, (_, i) => audit(t.tenantId, i)));
    const rows = (await ctx.admin.query(`SELECT seq FROM audit_log WHERE tenant_id=$1 AND chain_month = (SELECT max(chain_month) FROM audit_log WHERE tenant_id=$1) ORDER BY seq`, [t.tenantId])).rows;
    expect(rows).toHaveLength(before + 25);
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    expect(await breaksOf(t.tenantId)).toEqual([]);
  });

  it("keeps one chain per tenant per month", async () => {
    const t = await seeded("month", 2);
    ctx.clock.advance(40 * 24 * 3600_000); // always crosses at least one month boundary
    await audit(t.tenantId, 100);
    const chains = (await ctx.admin.query(
      `SELECT chain_month, min(seq) AS first, max(seq) AS last, (array_agg(prev_hash ORDER BY seq))[1] AS genesis
         FROM audit_log WHERE tenant_id=$1 GROUP BY chain_month ORDER BY chain_month`, [t.tenantId])).rows;
    expect(chains.length).toBeGreaterThanOrEqual(2);
    for (const c of chains) {
      expect(c.first).toBe(1);
      expect(c.genesis).toBe("0".repeat(64));
    }
    expect(await breaksOf(t.tenantId)).toEqual([]);
    const other = await ctx.newTenant("month2");
    await audit(other.tenantId, 1);
    const otherChain = (await ctx.admin.query(`SELECT min(seq) AS first FROM audit_log WHERE tenant_id=$1 GROUP BY chain_month`, [other.tenantId])).rows;
    for (const c of otherChain) expect(c.first).toBe(1); // a different tenant never shares a chain
  });

  it("audit and change commit together: a rolled-back change leaves no audit row", async () => {
    const t = await ctx.newTenant("atomic");
    const key = `rolled-back-${Date.now()}`;
    await expect(
      ctx.services.db.withTenant(t.tenantId, async (tx) => {
        await tx.query(`INSERT INTO role (id, tenant_id, key, name) VALUES (gen_random_uuid(), $1, $2, 'x')`, [t.tenantId, key]);
        await recordAudit(tx, { tenantId: t.tenantId, action: "role.created", entity: "role", reason: key, occurredAt: ctx.clock.now() });
        throw new Error("business failure after audit");
      }),
    ).rejects.toThrow(/business failure/);
    expect((await ctx.admin.query(`SELECT 1 FROM role WHERE key=$1`, [key])).rows).toHaveLength(0);
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE reason=$1`, [key])).rows).toHaveLength(0);
  });

  it("if the audit write fails, the business change fails too", async () => {
    const t = await ctx.newTenant("auditfail");
    const other = await ctx.newTenant("auditfail2");
    const key = `must-not-persist-${Date.now()}`;
    await expect(
      ctx.services.db.withTenant(t.tenantId, async (tx) => {
        await tx.query(`INSERT INTO role (id, tenant_id, key, name) VALUES (gen_random_uuid(), $1, $2, 'x')`, [t.tenantId, key]);
        // an audit entry for another tenant is refused by row-level security, which aborts the whole transaction
        await recordAudit(tx, { tenantId: other.tenantId, action: "role.created", entity: "role", occurredAt: ctx.clock.now() });
      }),
    ).rejects.toThrow(/row-level security/i);
    expect((await ctx.admin.query(`SELECT 1 FROM role WHERE key=$1`, [key])).rows).toHaveLength(0);
  });

  it("a tenant cannot read another tenant's audit rows", async () => {
    const a = await seeded("isoa", 2);
    const b = await seeded("isob", 2);
    const rows = await ctx.services.db.withTenant(a.tenantId, (tx) => tx.query(`SELECT 1 FROM audit_log WHERE tenant_id=$1`, [b.tenantId]));
    expect(rows).toHaveLength(0);
  });

  it("security-relevant platform events are written into the chain (replaces the interim table)", async () => {
    const t = await ctx.newTenant("events");
    const actions = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id=$1`, [t.tenantId])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["tenant.provisioned", "user.activated"]));
    const legacy = await ctx.admin.query(`SELECT to_regclass('public.security_event') AS t`);
    expect(legacy.rows[0].t).toBeNull();
  });
});
