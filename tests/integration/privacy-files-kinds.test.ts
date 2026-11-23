import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext } from "./harness";
import { employeeInput, principalOf } from "./hr-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Payslip files and report-export files are removed from storage too: an erasure removes the payslip files of the person and the exports run
// from their account; a retention purge removes report exports past their period; both log counts only, mark the records, are retried, and
// never touch payslips under a payroll hold. Fake files only.
let ctx: TestContext;
let W: PayrollWorld;
let owner: Principal; // holds every privacy right
let dpo: Principal; // a different person, to approve a purge
let runId: string;
const DAY = 86400_000;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "fk");
  owner = W.owner;
  const dpoUser = await ctx.addUser(W.T, "data_protection_officer");
  dpo = await principalOf(ctx, W.T, dpoUser.userId);
  const P = ctx.services.payroll;
  runId = (await P.createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" })).id;
  await P.compute(T(), W.officer, runId, {});
  await P.review(T(), W.officer, runId, {});
  await P.approve(T(), W.approver, runId);
  await P.lock(T(), W.approver, runId);
  await ctx.services.payrollOutputs.generatePayslips(T(), W.officer, runId);
});
afterAll(() => ctx.close());

/** A stored (fake, encrypted-looking) file, and the key it is under. */
const putFile = async (label: string) => {
  const key = `tenants/${T()}/fake/${label}-${randomUUID()}`;
  await ctx.storage.put(key, Buffer.from(`FAKE-ENCRYPTED-${label}`), "application/octet-stream");
  return key;
};
const has = (key: string) => ctx.storage.objects.has(key);

/** Rows written with the owner's role and triggers off for this transaction only (the application never writes old or orphaned rows). */
async function asOwner(sql: string, args: unknown[]): Promise<void> {
  const c = await ctx.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, args);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}
const payslip = async (employeeId: string) => {
  const id = randomUUID();
  const key = await putFile("payslip");
  await asOwner(
    `INSERT INTO payroll_output (id, tenant_id, run_id, kind, employee_id, label, content_type, storage_key, size_bytes, sha256) VALUES ($1, $2, $3, 'payslip', $4, 'Payslip (fake)', 'application/pdf', $5, 10, repeat('a', 64))`,
    [id, T(), randomUUID(), employeeId, key],
  );
  return { id, key };
};
const exportBy = async (userId: string, ageDays: number) => {
  const id = randomUUID();
  const key = await putFile("export");
  await ctx.admin.query(
    `INSERT INTO report_export (id, tenant_id, report_key, format, row_count, storage_key, size_bytes, sha256, owner_user_id, generated_at) VALUES ($1, $2, 'headcount', 'csv', 3, $3, 10, repeat('b', 64), $4, $5)`,
    [id, T(), key, userId, new Date(ctx.clock.now().getTime() - ageDays * DAY).toISOString()],
  );
  return { id, key };
};
const leaver = async (label: string) => {
  const user = await ctx.addUser(W.T, "employee");
  const e = await ctx.services.employees.create(T(), W.hr, employeeInput({ userId: user.userId, lastName: `Fk-${label}` }));
  await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [e["id"]]);
  return { empId: e["id"] as string, userId: user.userId, employeeNo: e["employeeNo"] as string };
};
const erase = async (p: { empId: string; employeeNo: string }) => {
  const req = await ctx.services.privacy.requests.create(T(), owner, { employeeId: p.empId, requestType: "erasure", channel: "email", details: "Please erase my data" });
  await ctx.services.privacy.requests.verifyIdentity(T(), owner, req.id, { note: "Verified in person" });
  return { id: req.id as string, done: await ctx.services.privacy.requests.erase(T(), owner, req.id, { confirmEmployeeNo: p.employeeNo }) };
};
const removalRows = async (kind: string, ids: string[]) => q(`SELECT file_kind, status, attempts, removed_at FROM stored_file_removal WHERE file_kind = $1 AND source_id = ANY($2::uuid[]) ORDER BY requested_at, id`, [kind, ids]);
const filesAudit = async (requestId: string) => (await q(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.files_removed' AND after->>'requestId' = $2`, [T(), requestId])).map((r) => r.after);

describe("an erasure removes the person's payslip files and the exports run from their account", () => {
  it("deletes each, leaves everyone else's, marks the records, and logs counts only", async () => {
    const p = await leaver("a");
    const q1 = await leaver("b"); // someone else, left alone
    const mine = [await payslip(p.empId), await payslip(p.empId)];
    const theirs = await payslip(q1.empId);
    const exp = await exportBy(p.userId, 3);
    const others = await exportBy(W.owner.userId, 3);

    const { id } = await erase(p);
    for (const f of [...mine, exp]) expect(has(f.key), "removed").toBe(false);
    for (const f of [theirs, others]) expect(has(f.key), "kept").toBe(true);

    expect(await removalRows("payslip", mine.map((m) => m.id))).toHaveLength(2);
    expect((await removalRows("payslip", mine.map((m) => m.id))).every((r) => r.status === "removed")).toBe(true);
    expect((await removalRows("report_export", [exp.id]))[0]).toMatchObject({ status: "removed", attempts: 1 });
    expect(await removalRows("payslip", [theirs.id])).toEqual([]);
    expect(await removalRows("report_export", [others.id])).toEqual([]);

    // counts only
    const audit = await filesAudit(id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual({ removed: 3, failed: 0, pending: 0, purgeRunId: expect.any(String), requestId: id });
    const timeline = (await ctx.services.privacy.requests.get(T(), owner, id)).events.find((e: { eventType: string }) => e.eventType === "files_removed")!;
    expect(timeline.data).toEqual({ removed: 3, failed: 0, pending: 0 });
    const everything = JSON.stringify([audit, timeline]);
    for (const secret of [...mine.map((m) => m.key), exp.key, p.employeeNo, "Fk-a"]) expect(everything, secret).not.toContain(secret);
  });

  it("a payslip or export whose file is gone answers 'removed', not a storage error", async () => {
    const p = await leaver("c");
    const slip = await payslip(p.empId);
    const exp = await exportBy(p.userId, 1);
    await erase(p);
    await expect(ctx.services.payrollOutputs.download(T(), W.officer, slip.id)).rejects.toMatchObject({ status: 410, code: "file_removed" });
    await expect(ctx.services.reporting.downloadExport(T(), { ...W.owner, userId: p.userId }, exp.id)).rejects.toMatchObject({ status: 410, code: "file_removed" });
  });

  it("a failed delete is kept and retried, for payslips and exports as for documents", async () => {
    const p = await leaver("d");
    const slip = await payslip(p.empId);
    const exp = await exportBy(p.userId, 1);
    ctx.storage.failDeletes = 1;
    const { id } = await erase(p);
    expect([has(slip.key), has(exp.key)].filter(Boolean)).toHaveLength(1); // one failed, one worked
    expect((await filesAudit(id))[0]).toMatchObject({ removed: 1, failed: 1, pending: 1 });
    expect((await ctx.services.privacySweeper.retryFileRemovals(T())).removed).toBe(1);
    expect(has(slip.key) || has(exp.key)).toBe(false);
  });
});

describe("an erasure removes the files on the person's certificate requests (D284)", () => {
  it("their attached documents and an issued file go from storage; the names go from the records; someone else's stay", async () => {
    const type = await ctx.services.coe.createType(T(), W.hr, { name: "Clearance (fk test)", delivery: "uploaded", requirements: [{ label: "Clearance form" }] });
    const ask = async (p: { userId: string }) =>
      ctx.services.coe.request(T(), await principalOf(ctx, W.T, p.userId), {
        certificateTypeId: type.id, purpose: "fk test", attachments: [{ requirementKey: type.requirements[0]!.key, filename: "my-clearance.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 fk").toString("base64") }],
      });
    const p = await leaver("cert");
    const other = await leaver("cert2");
    const mine = await ask(p);
    await ctx.services.coe.issue(T(), W.hr, mine.id, { file: { filename: "issued.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 issued").toString("base64") } });
    const theirs = await ask(other);
    const keys = async (requestId: string) => (await q(`SELECT id, storage_key FROM certificate_attachment WHERE request_id = $1`, [requestId])) as Array<{ id: string; storage_key: string }>;
    const myFiles = await keys(mine.id);
    expect(myFiles).toHaveLength(2); // the attached form and the issued file

    await erase(p);
    for (const f of myFiles) expect(has(f.storage_key), "removed").toBe(false);
    for (const f of await keys(theirs.id)) expect(has(f.storage_key), "kept").toBe(true);
    expect((await removalRows("certificate_file", myFiles.map((f) => f.id))).every((r) => r.status === "removed")).toBe(true);
    expect((await q(`SELECT DISTINCT original_name FROM certificate_attachment WHERE request_id = $1`, [mine.id])).map((r) => r.original_name)).toEqual(["[erased]"]);
    await expect(ctx.services.coe.downloadAttachment(T(), W.hr, myFiles[0]!.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("payslips under a payroll hold are never touched", () => {
  it("a real payslip of a person with payroll inside its period survives an erasure request, which is refused", async () => {
    const real = (await ctx.services.payrollOutputs.listOutputs(T(), W.officer, runId, { kind: "payslip" })).items.find((o) => o.employeeId === W.emp.empId)!;
    const key = (await q(`SELECT storage_key FROM payroll_output WHERE id = $1`, [real.id]))[0].storage_key as string;
    await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [W.emp.empId]); // left long ago, but paid recently
    const req = await ctx.services.privacy.requests.create(T(), owner, { employeeId: W.emp.empId, requestType: "erasure", channel: "email", details: "Please erase my data" });
    await ctx.services.privacy.requests.verifyIdentity(T(), owner, req.id, { note: "Verified in person" });
    await expect(ctx.services.privacy.requests.erase(T(), owner, req.id, { confirmEmployeeNo: (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId]))[0].employee_no })).rejects.toMatchObject({ status: 409, code: "retention_hold" });
    expect(has(key)).toBe(true);
    expect(await removalRows("payslip", [real.id])).toEqual([]);
    expect((await ctx.services.payrollOutputs.download(T(), W.officer, real.id)).bytes.length).toBeGreaterThan(0); // still readable
  });

  it("the other payroll outputs (register, bank file, journal) are not per-person files and no erasure or purge removes them", async () => {
    await ctx.services.payrollOutputs.generateRegister(T(), W.officer, runId);
    // this company's registers only: other test files share the database (not this file's storage) and may make registers at the same time
    const before = (await q(`SELECT storage_key FROM payroll_output WHERE kind = 'register' AND tenant_id = $1`, [T()])).map((r) => r.storage_key as string);
    expect(before.length).toBeGreaterThan(0);
    const p = await leaver("e");
    await erase(p);
    const dry = (await ctx.services.privacy.retention.dryRun(T(), owner, {})).runs;
    expect(dry.find((r) => r.dataClass === "payroll")).toMatchObject({ protected: true, purgedCount: 0 });
    for (const k of before) expect(has(k)).toBe(true);
  });
});

describe("a retention purge of report exports", () => {
  it("is a class of its own: no period is set by default, so nothing is purged until the company sets one", async () => {
    const r = await ctx.services.privacy.retention.list(T(), owner);
    const c = r.classes.find((x) => x.dataClass === "report_exports")!;
    expect(c).toMatchObject({ periodValue: null, periodUnit: null, protected: false });
    const dry = (await ctx.services.privacy.retention.dryRun(T(), owner, { dataClasses: ["report_exports"] })).runs[0]!;
    expect(dry).toMatchObject({ eligibleCount: 0, protected: false });
    expect(dry.periodText).toMatch(/not set/i);
  });

  it("removes the files of exports past the period, never the newer ones, logs counts only, and the records stay marked", async () => {
    await ctx.services.privacy.retention.setPeriod(T(), owner, "report_exports", { periodValue: 30, periodUnit: "days" });
    const old = [await exportBy(W.owner.userId, 100), await exportBy(W.owner.userId, 60)];
    const fresh = await exportBy(W.owner.userId, 5);
    const dry = (await ctx.services.privacy.retention.dryRun(T(), owner, { dataClasses: ["report_exports"] })).runs[0]!;
    expect(dry.eligibleCount).toBeGreaterThanOrEqual(2);
    expect(dry.sampleIds).toEqual(expect.arrayContaining(old.map((o) => o.id)));
    expect(dry.sampleIds).not.toContain(fresh.id);
    for (const o of old) expect(has(o.key)).toBe(true); // a dry run removes nothing

    const exec = await ctx.services.privacy.retention.execute(T(), dpo, { dryRunId: dry.id, reason: "Scheduled retention run, report exports over 30 days" });
    const run = exec.runs[0]!;
    expect(run).toMatchObject({ dataClass: "report_exports", mode: "execute", purgedCount: dry.eligibleCount });
    for (const o of old) expect(has(o.key), "old export removed").toBe(false);
    expect(has(fresh.key)).toBe(true);
    expect((await removalRows("report_export", old.map((o) => o.id))).every((r) => r.status === "removed")).toBe(true);
    expect(await removalRows("report_export", [fresh.id])).toEqual([]);
    // the export rows themselves are not deleted
    expect((await q(`SELECT count(*)::int AS n FROM report_export WHERE id = ANY($1::uuid[])`, [old.map((o) => o.id)]))[0].n).toBe(2);
    const audit = (await q(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.files_removed' AND after->>'purgeRunId' = $2`, [T(), run.id]))[0]!.after;
    expect(audit).toMatchObject({ removed: dry.eligibleCount, failed: 0, pending: 0 });
    expect(JSON.stringify(audit)).not.toContain(old[0]!.key);
    await expect(ctx.services.reporting.downloadExport(T(), W.owner, old[0]!.id)).rejects.toMatchObject({ status: 410, code: "file_removed" });
    expect((await ctx.services.reporting.downloadExport(T(), W.owner, fresh.id).catch((e) => e)).code).not.toBe("file_removed"); // not removed (it may fail to decrypt a fake file, but not as 'removed')
    // a purge needs a different person than the one who ran the dry run
    const dry2 = (await ctx.services.privacy.retention.dryRun(T(), owner, { dataClasses: ["report_exports"] })).runs[0]!;
    await exportBy(W.owner.userId, 90);
    await expect(ctx.services.privacy.retention.execute(T(), owner, { dryRunId: dry2.id, reason: "Scheduled retention run, report exports over 30 days" })).rejects.toMatchObject({ code: "second_person_required" });
  });

  it("is in the erasure ledger, and replaying the ledger after a restore removes the files again", async () => {
    const entry = (await ctx.services.privacyLedger.read(T())).entries.filter((e) => e.dataClass === "report_exports").pop()!;
    expect(entry).toMatchObject({ kind: "purge" });
    expect(entry.ids.length).toBeGreaterThanOrEqual(2);
    // a restore from an earlier copy forgets the removal records; the exports are back as far as the database knows
    await asOwner(`DELETE FROM stored_file_removal WHERE file_kind = 'report_export' AND source_id = ANY($1::uuid[])`, [entry.ids]);
    const r = await ctx.services.privacyLedger.replay(T());
    expect(r.applied).toBeGreaterThanOrEqual(entry.ids.length);
    expect((await removalRows("report_export", entry.ids)).every((x) => x.status === "removed")).toBe(true);
    expect((await ctx.services.privacyLedger.replay(T())).applied).toBe(0);
  });
});
