import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, SENSITIVE_VALUES, type PrivacyPerson, type PrivacyWorld } from "./privacy-helpers";

// The erasure ledger: every completed erasure and purge is written OUTSIDE the main tables (object storage here a fake of it), with
// identifiers and timestamps only; a failed write is kept and retried; the ledger can be read back and replayed. The full restore drill,
// with a real database restored from an earlier copy, is in privacy-ledger-drill.test.ts.
let ctx: TestContext;
let W: PrivacyWorld;
const DAY = 86400_000;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "ledger");
});
afterAll(() => ctx.close());

const prefix = () => `ledger/${W.T.tenantId}/`;
const entries = async () => {
  const keys = await ctx.storage.list(prefix());
  return Promise.all(keys.map(async (k) => JSON.parse(Buffer.from(await ctx.storage.get(k)).toString())));
};
const leaver = async (label: string): Promise<PrivacyPerson> => {
  const p = await W.person({ lastName: `Ledger-${label}`, mobile: "09171234567" }, true);
  await W.separateLongAgo(p.empId);
  return p;
};
const erase = async (p: PrivacyPerson) => {
  const id = (await W.as("dpo", "POST", "/v1/privacy/requests", { employeeId: p.empId, requestType: "erasure", channel: "email", details: "Please erase my data" })).body.id as string;
  await W.as("dpo", "POST", `/v1/privacy/requests/${id}/verify-identity`, { note: "Verified in person" });
  return { id, res: await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo }) };
};
const outboxRow = async (ageDays: number) => {
  const id = randomUUID();
  await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'ledger.test', '{}', 'delivered', now(), $3)`, [id, W.T.tenantId, new Date(ctx.clock.now().getTime() - ageDays * DAY).toISOString()]);
  return id;
};
const pending = async () => (await ctx.admin.query(`SELECT status, attempts, last_error FROM erasure_ledger_pending WHERE tenant_id = $1 ORDER BY created_at, id`, [W.T.tenantId])).rows;

describe("what is written, and when", () => {
  it("an erasure writes one entry, after it commits, naming the person's id, the request and the run, and nothing about the person", async () => {
    const p = await leaver("a");
    const before = (await entries()).length;
    const { id, res } = await erase(p);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const all = await entries();
    expect(all).toHaveLength(before + 1);
    const e = all[all.length - 1];
    expect(Object.keys(e).sort()).toEqual(["at", "dataClass", "extraIds", "id", "ids", "kind", "prev", "purgeRunId", "requestId", "sha256", "tenantId", "v"].sort());
    expect(e).toMatchObject({ v: 1, tenantId: W.T.tenantId, kind: "anonymise", dataClass: "employee_anonymisation", ids: [p.empId], extraIds: [], requestId: id });
    expect(e.at).toBe(ctx.clock.now().toISOString());
    // identifiers and timestamps only
    const text = JSON.stringify(e);
    for (const secret of [...SENSITIVE_VALUES, p.employeeNo, p.email, "Ledger-a", "09171234567", "Ana"]) expect(text, secret).not.toContain(secret);
    // and it is on its way to being a durable record: written, with its place in storage
    const row = (await pending()).pop()!;
    expect(row).toMatchObject({ status: "written", attempts: 1, last_error: null });
  });

  it("writes nothing for an erasure that was refused, a dry run, or a protected class", async () => {
    const before = (await entries()).length;
    const held = await W.person({}, false); // employed: the retention check refuses
    const refused = await erase(held);
    expect(refused.res.status).toBe(409);
    await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", {});
    const audit = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["audit_log"] })).body.runs[0];
    await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: audit.id, reason: "Trying a protected class" });
    expect((await entries()).length).toBe(before);
  });

  it("a retention purge of outbox rows writes one entry with exactly the ids it removed", async () => {
    const gone = [await outboxRow(300), await outboxRow(250)];
    const kept = await outboxRow(10);
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    const exec = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run, outbox over 90 days" });
    expect(exec.status, JSON.stringify(exec.body)).toBe(200);
    const e = (await entries()).filter((x) => x.dataClass === "outbox").pop();
    expect(e).toMatchObject({ kind: "purge", purgeRunId: exec.body.runs[0].id });
    expect(e.ids).toEqual(expect.arrayContaining(gone));
    expect(e.ids).not.toContain(kept);
    expect(e.ids).toHaveLength(exec.body.runs[0].purgedCount);
  });

  it("a purge of people past their period writes an entry naming them, and the entry for a notification purge names notices and deliveries separately", async () => {
    const a = await leaver("b");
    const b = await leaver("c");
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["employee_anonymisation"] })).body.runs[0];
    const exec = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run, leavers past five years" });
    expect(exec.status).toBe(200);
    const e = (await entries()).filter((x) => x.dataClass === "employee_anonymisation").pop();
    expect(e.ids).toEqual(expect.arrayContaining([a.empId, b.empId]));
    expect(e.kind).toBe("purge");

    await W.as("dpo", "PUT", "/v1/privacy/retention/notifications", { periodValue: 30, periodUnit: "days" });
    const nid = randomUUID();
    const did = randomUUID();
    const old = new Date(ctx.clock.now().getTime() - 200 * DAY).toISOString();
    await ctx.admin.query(`INSERT INTO notification (id, tenant_id, user_id, category, template_key, title, body, created_at) VALUES ($1, $2, $3, 'workflow', 'ledger.test', 'T', 'B', $4)`, [nid, W.T.tenantId, W.emp.userId, old]);
    await ctx.admin.query(`INSERT INTO notification_delivery (id, tenant_id, user_id, notification_id, kind, channel, status, deliver_after, created_at) VALUES ($1, $2, $3, $4, 'single', 'email', 'sent', now(), $5)`, [did, W.T.tenantId, W.emp.userId, nid, old]);
    const dry2 = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["notifications"] })).body.runs[0];
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry2.id, reason: "Scheduled retention run, notices over 30 days" })).status).toBe(200);
    const n = (await entries()).filter((x) => x.dataClass === "notifications").pop();
    expect(n.ids).toContain(nid);
    expect(n.extraIds).toContain(did);
  });
});

describe("a write that fails is kept and retried", () => {
  it("leaves the intent in the database, completes the erasure, and writes the entry on the next sweep, chained to the one before", async () => {
    const p = await leaver("d");
    const before = await entries();
    ctx.storage.failPuts = 1;
    const { res } = await erase(p);
    expect(res.status).toBe(200); // the erasure stands; the record follows
    expect((await entries()).length).toBe(before.length);
    const row = (await pending()).pop()!;
    expect(row).toMatchObject({ status: "pending", attempts: 1, last_error: expect.stringMatching(/storage unavailable/) });
    expect((await W.as("dpo", "GET", "/v1/privacy/overview")).body.ledger).toMatchObject({ pending: 1, failed: 1 });

    const r = await ctx.services.privacySweeper.flushLedger(W.T.tenantId);
    expect(r).toMatchObject({ written: 1, failed: 0 });
    const after = await entries();
    expect(after).toHaveLength(before.length + 1);
    expect(after[after.length - 1].prev).toBe(before[before.length - 1].sha256);
    expect(after[after.length - 1].ids).toEqual([p.empId]);
    expect((await W.as("dpo", "GET", "/v1/privacy/overview")).body.ledger).toMatchObject({ pending: 0, failed: 0 });
    expect((await ctx.services.privacySweeper.flushLedger(W.T.tenantId)).written).toBe(0);
  });

  it("is safe to repeat: an entry already in storage is not written twice, and is marked written", async () => {
    const p = await leaver("e");
    ctx.storage.failPuts = 0;
    await erase(p);
    const key = (await ctx.storage.list(prefix())).pop()!;
    // as if the process died after the object was written and before the database was told
    await ctx.admin.query(`UPDATE erasure_ledger_pending SET status = 'pending', written_at = NULL, storage_key = NULL WHERE tenant_id = $1 AND id = $2`, [W.T.tenantId, key.split("/").pop()!.replace(".json", "")]);
    const n = (await ctx.storage.list(prefix())).length;
    expect((await ctx.services.privacySweeper.flushLedger(W.T.tenantId)).written).toBe(1);
    expect((await ctx.storage.list(prefix())).length).toBe(n);
    expect((await pending()).every((r) => r.status === "written")).toBe(true);
  });

  it("the worker's sweep reaches every active company's pending entries", async () => {
    const p = await leaver("f");
    ctx.storage.failPuts = 1;
    await erase(p);
    expect((await pending()).some((r) => r.status === "pending")).toBe(true);
    const all = await ctx.services.privacySweeper.flushLedgerAll({ tenantIds: [W.T.tenantId] });
    expect(all.written).toBe(1);
    expect((await pending()).every((r) => r.status === "written")).toBe(true);
  });
});

describe("reading it back", () => {
  it("returns every entry in order, each verified, with the chain intact", async () => {
    const r = await ctx.services.privacyLedger.read(W.T.tenantId);
    expect(r.entries.length).toBeGreaterThanOrEqual(6);
    expect(r.invalid).toEqual([]);
    expect(r.chainBreaks).toBe(0);
    expect(r.entries.map((e) => e.id)).toEqual([...r.entries.map((e) => e.id)].sort());
  });

  it("reports an entry that was altered or removed, and applies none of the altered ones", async () => {
    const keys = await ctx.storage.list(prefix());
    const victim = keys[1]!;
    const original = Buffer.from(await ctx.storage.get(victim));
    const tampered = JSON.parse(original.toString());
    tampered.ids = [randomUUID()];
    ctx.storage.objects.set(victim, Buffer.from(JSON.stringify(tampered)));
    const r = await ctx.services.privacyLedger.read(W.T.tenantId);
    expect(r.invalid.map((x) => x.key)).toEqual([victim]);
    expect(r.invalid[0]!.problem).toMatch(/hash|changed/i);
    expect(r.entries).toHaveLength(keys.length - 1);

    ctx.storage.objects.set(victim, original); // put back
    const gone = keys[2]!;
    const kept = ctx.storage.objects.get(gone)!;
    ctx.storage.objects.delete(gone);
    expect((await ctx.services.privacyLedger.read(W.T.tenantId)).chainBreaks).toBeGreaterThanOrEqual(1);
    ctx.storage.objects.set(gone, kept);
    expect((await ctx.services.privacyLedger.read(W.T.tenantId)).chainBreaks).toBe(0);
  });

  it("an entry that names another company is not accepted, even with a correct hash", async () => {
    const other = await ctx.newTenant("ledger-other");
    const { sealEntry } = await import("../../platform/hr/src/privacy/ledger.js");
    const forged = sealEntry({ v: 1, id: randomUUID(), tenantId: other.tenantId, kind: "anonymise", dataClass: "employee_anonymisation", ids: [W.emp.empId], extraIds: [], requestId: randomUUID(), purgeRunId: randomUUID(), at: ctx.clock.now().toISOString(), prev: "" });
    const key = `${prefix()}${forged.id}.json`;
    ctx.storage.objects.set(key, Buffer.from(JSON.stringify(forged)));
    const r = await ctx.services.privacyLedger.read(W.T.tenantId);
    expect(r.invalid.map((x) => x.key)).toContain(key);
    const replay = await ctx.services.privacyLedger.replay(W.T.tenantId, { dryRun: true });
    expect(replay.invalid).toBeGreaterThanOrEqual(1);
    ctx.storage.objects.delete(key);
  });
});

describe("replaying it", () => {
  it("does nothing when everything in the ledger is already applied, and says so", async () => {
    const runsBefore = Number((await ctx.admin.query(`SELECT count(*) AS n FROM purge_run WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].n);
    const r = await ctx.services.privacyLedger.replay(W.T.tenantId);
    expect(r).toMatchObject({ applied: 0, invalid: 0, chainBreaks: 0 });
    expect(r.alreadyApplied).toBeGreaterThan(0);
    expect(Number((await ctx.admin.query(`SELECT count(*) AS n FROM purge_run WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].n)).toBe(runsBefore);
  });

  it("deletes again what a restore brought back (outbox rows and notices), as an execution that names its ledger entry, and writes no new ledger entry", async () => {
    const gone = [await outboxRow(400), await outboxRow(350)];
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0];
    await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run, outbox over 90 days" });
    const entry = (await entries()).filter((x) => x.dataClass === "outbox").pop();
    expect(entry.ids).toEqual(expect.arrayContaining(gone));
    // a restore from an earlier copy brings the rows back
    for (const id of gone) await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'ledger.test', '{}', 'delivered', now(), now() - interval '400 days')`, [id, W.T.tenantId]);
    const n = (await entries()).length;

    const dryReplay = await ctx.services.privacyLedger.replay(W.T.tenantId, { dryRun: true });
    expect(dryReplay.applied).toBeGreaterThanOrEqual(2);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM outbox WHERE id = ANY($1::uuid[])`, [gone])).rows[0].n).toBe(2); // a dry replay deletes nothing

    const r = await ctx.services.privacyLedger.replay(W.T.tenantId);
    expect(r.applied).toBeGreaterThanOrEqual(2);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM outbox WHERE id = ANY($1::uuid[])`, [gone])).rows[0].n).toBe(0);
    const run = (await ctx.admin.query(`SELECT mode, data_class, requested_by, ledger_entry_id, reason, purged_count FROM purge_run WHERE tenant_id = $1 AND ledger_entry_id = $2`, [W.T.tenantId, entry.id])).rows;
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ mode: "execute", data_class: "outbox", requested_by: null, purged_count: 2, reason: expect.stringMatching(/replay of the erasure ledger/i) });
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.ledger_replay' AND after->>'entryId' = $2`, [W.T.tenantId, entry.id])).rows).toHaveLength(1);
    expect((await entries()).length).toBe(n); // replaying does not add to the ledger
    // and again: nothing left to do
    expect((await ctx.services.privacyLedger.replay(W.T.tenantId)).applied).toBe(0);
  });

  it("is an operator's tool, not a web call: no route exposes it", async () => {
    for (const path of ["/v1/privacy/ledger/replay", "/v1/privacy/ledger", "/v1/privacy/replay"]) {
      for (const method of ["GET", "POST"]) expect([404, 405], `${method} ${path}`).toContain((await W.as("owner", method, path, method === "POST" ? {} : undefined)).status);
    }
  });
});
