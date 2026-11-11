import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// AC-26: a preparer who tries to approve their own run is denied. The rule is enforced in the service, and again by the database.
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;
const body = (over: Record<string, unknown> = {}) => ({ payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay, ...over });
const APRIL = { periodStart: "2025-04-01", periodEnd: "2025-04-15", payDate: "2025-04-20" };
const LATE_APRIL = { periodStart: "2025-04-16", periodEnd: "2025-04-30", payDate: "2025-05-05" };

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "ac26");
});
afterAll(() => ctx.close());

/** A reviewed run prepared and computed by `who`. */
async function reviewedRun(who: Principal, over: Record<string, unknown> = {}) {
  const run = await P().createRun(T(), who, body(over));
  await P().compute(T(), who, run.id, {});
  await P().review(T(), who, run.id, {});
  return run.id as string;
}

describe("AC-26 separation of duties", () => {
  it("the permissions are split: an officer prepares, an approver approves, neither does the other's job", async () => {
    const id = await reviewedRun(W.officer);
    await expect(P().approve(T(), W.officer, id)).rejects.toMatchObject({ status: 403 });
    await expect(P().lock(T(), W.officer, id)).rejects.toMatchObject({ status: 403 });
    await expect(P().compute(T(), W.approver, id, {})).rejects.toMatchObject({ status: 403 });
    await expect(P().review(T(), W.approver, id, {})).rejects.toMatchObject({ status: 403 });
    await expect(P().voidRun(T(), W.emp.principal, id, { reason: "x" })).rejects.toMatchObject({ status: 403 });
    expect((await P().approve(T(), W.approver, id)).status).toBe("approved");
    await P().voidRun(T(), W.officer, id, { reason: "test finished" });
  });

  it("a preparer who also holds the approver's permission is still denied on their own run", async () => {
    const both = W.both(W.officer, W.approver); // one person with both sets of grants
    const id = await reviewedRun(both);
    await expect(P().approve(T(), both, id)).rejects.toMatchObject({ status: 403, code: "separation_of_duties" });
    // and the denial is on the record
    const denied = await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_run.denied' AND entity_id = $2`, [T(), id]);
    expect(denied.rows[0].n).toBe(1);
    expect((await P().getRun(T(), W.officer, id)).status).toBe("reviewed");
    // someone else may approve it
    expect((await P().approve(T(), W.approver, id)).status).toBe("approved");
    // the preparer may not lock it either
    await expect(P().lock(T(), both, id)).rejects.toMatchObject({ status: 403, code: "separation_of_duties" });
    expect((await P().lock(T(), W.approver2, id)).status).toBe("locked");
  });

  it("whoever computed the run cannot approve it, even if someone else prepared it", async () => {
    const w = await payrollWorld(ctx, "ac26b");
    const tid = w.T.tenantId;
    const run = await P().createRun(tid, w.officer, { payGroupId: w.groupId, periodStart: w.period.start, periodEnd: w.period.end, payDate: w.period.pay });
    const computer = w.both(w.officer2, w.approver2); // a second officer who also holds approval rights
    await P().compute(tid, computer, run.id, {});
    await P().review(tid, w.officer, run.id, {});
    expect((await P().getRun(tid, w.officer, run.id)).computedBy).toBe(w.officer2.userId);
    await expect(P().approve(tid, computer, run.id)).rejects.toMatchObject({ status: 403, code: "separation_of_duties" });
    const preparer = w.both(w.officer, w.approver);
    await expect(P().approve(tid, preparer, run.id)).rejects.toMatchObject({ status: 403, code: "separation_of_duties" });
    expect((await P().approve(tid, w.approver, run.id)).status).toBe("approved");
  });

  it("the database enforces it too: an approval by the preparer cannot be written, whoever asks", async () => {
    const id = await reviewedRun(W.officer2, LATE_APRIL);
    const [prep] = (await ctx.admin.query(`SELECT prepared_by FROM payroll_run WHERE id = $1`, [id])).rows;
    await expect(ctx.admin.query(`UPDATE payroll_run SET approved_by = $2, approved_at = now(), status = 'approved' WHERE id = $1`, [id, prep.prepared_by])).rejects.toThrow(/check|violat/i);
    await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(`UPDATE payroll_run SET locked_by = $2 WHERE id = $1`, [id, prep.prepared_by]))).rejects.toThrow();
    // a different person is accepted
    await ctx.admin.query(`UPDATE payroll_run SET approved_by = $2, approved_at = now(), status = 'approved' WHERE id = $1`, [id, W.approver.userId]);
    expect((await P().getRun(T(), W.officer, id)).status).toBe("approved");
  });

  it("an approval needs a reviewed run, and no unresolved errors", async () => {
    const run = await P().createRun(T(), W.officer, body(APRIL));
    await expect(P().approve(T(), W.approver, run.id)).rejects.toMatchObject({ status: 409 }); // draft
    await P().compute(T(), W.officer, run.id, {});
    await expect(P().approve(T(), W.approver, run.id)).rejects.toMatchObject({ status: 409 }); // computed, not reviewed
    await expect(P().lock(T(), W.approver, run.id)).rejects.toMatchObject({ status: 409 }); // not approved
    await expect(P().markPaid(T(), W.approver, run.id, { paymentReference: "x" })).rejects.toMatchObject({ status: 409 });
  });
});
