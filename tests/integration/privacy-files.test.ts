import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyPerson, type PrivacyWorld } from "./privacy-helpers";

// The encrypted document files of an erased person are removed from storage, not just hidden: by an erasure request, and by a retention
// purge of people past their period. The database record stays, marked as removed. A failed delete is kept and retried. Nobody under a
// retention hold has a file touched. Fake files only; the removal log holds counts, never a key, a name or a title.
let ctx: TestContext;
let W: PrivacyWorld;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "files");
});
afterAll(() => ctx.close());

const MARKER = (n: string) => `FAKE-CONTRACT-TEXT-${n}`;
const upload = async (empId: string, title: string, n: string) =>
  (await ctx.services.documents.upload(W.T.tenantId, W.hr, empId, { docType: "contract", title, contentType: "application/pdf", filename: `${n}.pdf`, content: Buffer.from(`%PDF-1.4\n% ${MARKER(n)}\n%%EOF\n`) })).id as string;
const keysOf = async (empId: string) => (await ctx.admin.query(`SELECT v.storage_key FROM document_version v JOIN document d ON d.id = v.document_id WHERE d.employee_id = $1 ORDER BY v.created_at`, [empId])).rows.map((r) => r.storage_key as string);
const stored = (keys: string[]) => keys.filter((k) => ctx.storage.objects.has(k));
const removals = async (empId: string) => (await ctx.admin.query(`SELECT status, attempts, last_error, removed_at FROM document_file_removal WHERE employee_id = $1 ORDER BY requested_at, id`, [empId])).rows;

/** A person separated long ago, with a login and the given documents. */
async function leaver(label: string, docs: number): Promise<PrivacyPerson & { keys: string[]; docIds: string[] }> {
  const p = await W.person({ lastName: `Leaver-${label}` }, true);
  const docIds: string[] = [];
  for (let i = 1; i <= docs; i++) docIds.push(await upload(p.empId, `Contract ${label}-${i}`, `${label}${i}`));
  await W.separateLongAgo(p.empId);
  return { ...p, keys: await keysOf(p.empId), docIds };
}
const erase = async (p: PrivacyPerson) => {
  const id = (await W.as("dpo", "POST", "/v1/privacy/requests", { employeeId: p.empId, requestType: "erasure", channel: "email", details: "Please erase my data" })).body.id as string;
  await W.as("dpo", "POST", `/v1/privacy/requests/${id}/verify-identity`, { note: "Verified in person" });
  return { id, res: await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo }) };
};
const filesAudit = async () => (await ctx.admin.query(`SELECT after, entity_id FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.files_removed' ORDER BY seq`, [W.T.tenantId])).rows;

describe("erasure removes the files", () => {
  it("deletes each stored file, marks the record as removed, and logs counts only", async () => {
    const gone = await leaver("a", 2);
    const kept = await W.person({}, false);
    await upload(kept.empId, "Someone else's contract", "keep1");
    const keptKeys = await keysOf(kept.empId);
    expect(gone.keys).toHaveLength(2);
    expect(stored(gone.keys)).toHaveLength(2);

    const { id, res } = await erase(gone);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe("completed");

    expect(stored(gone.keys)).toHaveLength(0); // the encrypted bytes are gone from storage
    expect(stored(keptKeys)).toHaveLength(1); // someone else's file is not
    const rows = await removals(gone.empId);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ status: "removed", attempts: 1, last_error: null, removed_at: expect.any(Date) });
    // the database record stays, marked as removed
    const docs = (await ctx.admin.query(`SELECT deleted_at, files_removed_at, status FROM document WHERE employee_id = $1`, [gone.empId])).rows;
    expect(docs).toHaveLength(2);
    for (const d of docs) expect(d).toMatchObject({ deleted_at: expect.any(Date), files_removed_at: expect.any(Date), status: "archived" });
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM document_version v JOIN document d ON d.id = v.document_id WHERE d.employee_id = $1`, [gone.empId])).rows[0].n).toBe(2);

    // counts only: in the audit log and on the request's timeline
    const audit = (await filesAudit()).filter((a) => a.after.requestId === id);
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toEqual({ removed: 2, failed: 0, pending: 0, purgeRunId: expect.any(String), requestId: id });
    const timeline = (await W.as("dpo", "GET", `/v1/privacy/requests/${id}`)).body.events.find((e: any) => e.eventType === "files_removed");
    expect(timeline.data).toEqual({ removed: 2, failed: 0, pending: 0 });
    const everything = JSON.stringify([audit, timeline, (await W.as("dpo", "GET", "/v1/privacy/file-removals")).body]);
    for (const secret of [...gone.keys, "Contract a-1", "a1.pdf", MARKER("a1"), gone.employeeNo]) expect(everything, secret).not.toContain(secret);
  });

  it("an erased person's document can no longer be reached", async () => {
    const gone = await leaver("b", 1);
    await erase(gone);
    expect(stored(gone.keys)).toHaveLength(0);
    const link = await W.as("hr", "POST", `/v1/documents/${gone.docIds[0]}/download-link`, { reason: "Checking after erasure" });
    expect([404, 410]).toContain(link.status);
  });
});

describe("a failed delete is kept and retried", () => {
  it("leaves the file and a pending record when storage fails, still completes the request, and removes the file on the next sweep", async () => {
    const gone = await leaver("c", 2);
    ctx.storage.failDeletes = 1; // the first delete of the batch fails, the second works
    const { id, res } = await erase(gone);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe("completed"); // the person is anonymised; the files follow

    expect(stored(gone.keys)).toHaveLength(1);
    const rows = await removals(gone.empId);
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "removed"]);
    const pending = rows.find((r) => r.status === "pending")!;
    expect(pending).toMatchObject({ attempts: 1, last_error: expect.stringMatching(/storage unavailable/), removed_at: null });
    const docs = (await ctx.admin.query(`SELECT files_removed_at FROM document WHERE employee_id = $1 ORDER BY created_at`, [gone.empId])).rows;
    expect(docs.filter((d) => d.files_removed_at !== null)).toHaveLength(1); // only the document whose file is gone is marked
    const first = (await filesAudit()).filter((a) => a.after.requestId === id);
    expect(first[0].after).toMatchObject({ removed: 1, failed: 1, pending: 1 });
    expect((await W.as("dpo", "GET", "/v1/privacy/file-removals")).body).toMatchObject({ pending: expect.any(Number), failed: expect.any(Number) });
    expect((await W.as("dpo", "GET", "/v1/privacy/file-removals")).body.failed).toBeGreaterThanOrEqual(1);

    // the sweep the worker runs retries it
    const swept = await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId);
    expect(swept.removed).toBeGreaterThanOrEqual(1);
    expect(stored(gone.keys)).toHaveLength(0);
    const after = await removals(gone.empId);
    expect(after.every((r) => r.status === "removed")).toBe(true);
    expect(after.find((r) => r.attempts === 2), "the retried one counts its attempts").toBeTruthy();
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM document WHERE employee_id = $1 AND files_removed_at IS NOT NULL`, [gone.empId])).rows[0].n).toBe(2);
    expect((await filesAudit()).filter((a) => a.after.removed === 1 && a.after.failed === 0).length).toBeGreaterThanOrEqual(1);
    // and a further sweep has nothing left to do
    expect((await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId)).removed).toBe(0);
  });

  it("the worker's sweep reaches every active company (and is the same work)", async () => {
    const gone = await leaver("g", 1);
    ctx.storage.failDeletes = 1;
    await erase(gone);
    expect(stored(gone.keys)).toHaveLength(1);
    const all = await ctx.services.privacySweeper.retryFileRemovalsAll({ tenantIds: [W.T.tenantId] });
    expect(all.removed).toBeGreaterThanOrEqual(1);
    expect(stored(gone.keys)).toHaveLength(0);
  });

  it("keeps trying on every sweep while storage stays down, and says how many are stuck", async () => {
    const gone = await leaver("d", 1);
    ctx.storage.failDeletes = 3;
    await erase(gone);
    expect(stored(gone.keys)).toHaveLength(1);
    await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId);
    await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId);
    expect((await removals(gone.empId))[0]).toMatchObject({ status: "pending", attempts: 3 });
    expect((await W.as("dpo", "GET", "/v1/privacy/file-removals")).body.failed).toBeGreaterThanOrEqual(1);
    await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId); // storage is back (the third failure was used up above)
    expect(stored(gone.keys)).toHaveLength(1 - 1);
    expect((await removals(gone.empId))[0].status).toBe("removed");
  });

  it("treats a file that is already gone as removed (a delete is safe to repeat)", async () => {
    const gone = await leaver("e", 1);
    for (const k of gone.keys) ctx.storage.objects.delete(k); // gone from storage before the erasure ran
    const { res } = await erase(gone);
    expect(res.status).toBe(200);
    expect((await removals(gone.empId))[0]).toMatchObject({ status: "removed", last_error: null });
  });
});

describe("files under a retention hold are never touched", () => {
  it("an erasure refused for retention removes nothing and queues nothing", async () => {
    const held = await W.person({}, true); // still employed: a blocking hold
    await upload(held.empId, "Held contract", "held1");
    const keys = await keysOf(held.empId);
    const deletesBefore = ctx.storage.deleted.length;
    const { res } = await erase(held);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("retention_hold");
    expect(stored(keys)).toHaveLength(1);
    expect(ctx.storage.deleted.length).toBe(deletesBefore);
    expect(await removals(held.empId)).toEqual([]);
    expect((await ctx.admin.query(`SELECT files_removed_at, deleted_at FROM document WHERE employee_id = $1`, [held.empId])).rows[0]).toEqual({ files_removed_at: null, deleted_at: null });
    await ctx.services.privacySweeper.retryFileRemovals(W.T.tenantId);
    expect(stored(keys)).toHaveLength(1);
  });

  it("a retention purge removes the files of the people it anonymises and no one else's, in the same run", async () => {
    const past = await leaver("f", 1); // separated long ago: past the period
    const recent = await W.person({ lastName: "Recent-Leaver" }, false); // separated yesterday: inside the period
    await upload(recent.empId, "Recent leaver contract", "recent1");
    const recentKeys = await keysOf(recent.empId);
    const yesterday = new Date(ctx.clock.now().getTime() - 86400_000).toISOString().slice(0, 10);
    await W.separateLongAgo(recent.empId, yesterday);

    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["employee_anonymisation"] })).body.runs[0];
    expect(dry.sampleIds).toContain(past.empId);
    expect(dry.sampleIds).not.toContain(recent.empId);
    const exec = await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: dry.id, reason: "Scheduled retention run, leavers past five years" });
    expect(exec.status, JSON.stringify(exec.body)).toBe(200);

    expect(stored(past.keys)).toHaveLength(0);
    expect(stored(recentKeys)).toHaveLength(1);
    expect(await removals(recent.empId)).toEqual([]);
    expect((await ctx.admin.query(`SELECT erased_at FROM employee WHERE id = $1`, [recent.empId])).rows[0].erased_at).toBeNull();
    const audit = (await filesAudit()).filter((a) => a.after.purgeRunId === exec.body.runs[0].id);
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toMatchObject({ removed: 1, failed: 0, pending: 0 });
  });

  it("purges of other classes never touch a file, and a dry run touches nothing", async () => {
    const someone = await W.person({}, false);
    await upload(someone.empId, "Untouched contract", "untouched1");
    const keys = await keysOf(someone.empId);
    await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'files.test', '{}', 'delivered', now(), now() - interval '500 days')`, [randomUUID(), W.T.tenantId]);
    const before = ctx.storage.deleted.length;
    const dry = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", {})).body.runs;
    expect(ctx.storage.deleted.length).toBe(before);
    const outbox = dry.find((r: any) => r.dataClass === "outbox");
    expect((await W.as("dpo2", "POST", "/v1/privacy/purge/execute", { dryRunId: outbox.id, reason: "Scheduled retention run, outbox over 90 days" })).status).toBe(200);
    expect(ctx.storage.deleted.length).toBe(before);
    expect(stored(keys)).toHaveLength(1);
  });
});

describe("who may see the removal summary", () => {
  it("is for those who may read the privacy registers", async () => {
    for (const who of ["owner", "hr", "dpo", "auditor"]) expect((await W.as(who, "GET", "/v1/privacy/file-removals")).status, who).toBe(200);
    for (const who of ["payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "GET", "/v1/privacy/file-removals")).status);
  });
});
