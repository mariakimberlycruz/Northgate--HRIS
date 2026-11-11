import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// AC-25: a locked run is immutable. "Attempt API, SQL update, UI edit: all rejected, audit event." There is no UI yet (Block 13);
// the API and the database are covered here, and the UI will call the same API.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
let loanId: string;
let adjustmentId: string;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;

const snapshot = async () => ({
  run: (await ctx.admin.query(`SELECT status, pay_date::text, input_hash, rule_snapshot, locked_at FROM payroll_run WHERE id = $1`, [runId])).rows[0],
  emps: (await ctx.admin.query(`SELECT employee_id, status, gross::text, net::text FROM payroll_run_employee WHERE run_id = $1 ORDER BY employee_id`, [runId])).rows,
  lines: (await ctx.admin.query(`SELECT id, component_code, amount::text FROM payroll_line WHERE run_id = $1 ORDER BY id`, [runId])).rows,
});
const auditCount = async (action: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = $2 AND entity_id = $3`, [T(), action, runId])).rows[0].n as number;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "ac25");
  adjustmentId = (await P().createAdjustment(T(), W.officer, { employeeId: W.emp3.empId, description: "Bonus (test)", amount: "100", effectiveDate: "2025-03-10", reason: "Test" })).id;
  loanId = (await P().createLoan(T(), W.officer, { employeeId: W.emp3.empId, description: "Loan (test)", principal: "400", installments: 2, firstDue: "2025-03-01" })).id;
  runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
  await P().compute(T(), W.officer, runId, {});
  await P().review(T(), W.officer, runId, {});
  await P().approve(T(), W.approver, runId);
  await P().lock(T(), W.approver, runId);
});
afterAll(() => ctx.close());

describe("AC-25 a locked run is immutable", () => {
  it("locking records who and when, and freezes what the run used", async () => {
    const run = await P().getRun(T(), W.officer, runId);
    expect(run).toMatchObject({ status: "locked", lockedBy: W.approver.userId, approvedBy: W.approver.userId });
    expect(run.lockedAt).toBeTruthy();
    // the attendance days it used are locked too (so they cannot be recomputed under it), the adjustment and the installment are applied
    const days = await ctx.admin.query(`SELECT count(*)::int AS n, count(locked_at)::int AS locked FROM attendance_day WHERE tenant_id = $1 AND work_date BETWEEN $2 AND $3`, [T(), W.period.start, W.period.end]);
    expect(days.rows[0].n).toBeGreaterThan(0);
    expect(days.rows[0].locked).toBe(days.rows[0].n);
    expect((await P().listAdjustments(T(), W.officer, {})).items.find((x) => x.id === adjustmentId)).toMatchObject({ status: "applied", appliedRunId: runId });
    expect((await P().getLoan(T(), W.officer, loanId)).schedule[0]).toMatchObject({ status: "deducted", runId });
  });

  it("every API attempt to change it is refused with run_locked, and each attempt is audited", async () => {
    const before = await snapshot();
    const n0 = await auditCount("payroll_run.edit_rejected");
    const attempts: Array<[string, () => Promise<unknown>]> = [
      ["compute", () => P().compute(T(), W.officer, runId, {})],
      ["review", () => P().review(T(), W.officer, runId, {})],
      ["exclude", () => P().excludeEmployee(T(), W.officer, runId, { employeeId: W.emp.empId, reason: "trying" })],
      ["include", () => P().includeEmployee(T(), W.officer, runId, { employeeId: W.emp.empId })],
      ["void", () => P().voidRun(T(), W.officer, runId, { reason: "trying" })],
      ["approve", () => P().approve(T(), W.approver, runId)],
      ["lock again", () => P().lock(T(), W.approver, runId)],
    ];
    for (const [name, attempt] of attempts) await expect(attempt(), name).rejects.toMatchObject({ status: 409, code: "run_locked" });
    expect(await auditCount("payroll_run.edit_rejected")).toBe(n0 + attempts.length);
    expect(await snapshot()).toEqual(before);
    // refused for people without the permission as well, before anything else
    await expect(P().compute(T(), W.emp.principal, runId, {})).rejects.toMatchObject({ status: 403 });
  });

  it("the database refuses every SQL change, as the application role and as the owner", async () => {
    const before = await snapshot();
    const line = before.lines[0]!.id;
    const emp = before.emps[0]!.employee_id;
    const statements = [
      `UPDATE payroll_run SET pay_date = pay_date + 1 WHERE id = '${runId}'`,
      `UPDATE payroll_run SET status = 'draft' WHERE id = '${runId}'`,
      `UPDATE payroll_run SET status = 'voided' WHERE id = '${runId}'`,
      `UPDATE payroll_run SET rule_snapshot = '{}' WHERE id = '${runId}'`,
      `UPDATE payroll_run SET locked_at = NULL WHERE id = '${runId}'`,
      `DELETE FROM payroll_run WHERE id = '${runId}'`,
      `UPDATE payroll_run_employee SET net = 1 WHERE run_id = '${runId}'`,
      `DELETE FROM payroll_run_employee WHERE run_id = '${runId}'`,
      `UPDATE payroll_line SET amount = 1 WHERE id = '${line}'`,
      `DELETE FROM payroll_line WHERE id = '${line}'`,
      `INSERT INTO payroll_line (id, tenant_id, run_id, run_employee_id, employee_id, seq, component_code, description, kind, amount)
         SELECT gen_random_uuid(), tenant_id, run_id, id, employee_id, 99, 'X', 'late line', 'earning', 1 FROM payroll_run_employee WHERE run_id = '${runId}' AND employee_id = '${emp}'`,
      `UPDATE payroll_adjustment SET status = 'pending' WHERE id = '${adjustmentId}'`,
      `UPDATE payroll_adjustment SET amount = 1 WHERE id = '${adjustmentId}'`,
      `UPDATE loan_installment SET status = 'scheduled' WHERE loan_id = '${loanId}' AND seq = 1`,
      `TRUNCATE payroll_line`,
    ];
    for (const sql of statements) {
      await expect(ctx.admin.query(sql), `owner: ${sql.slice(0, 60)}`).rejects.toThrow();
      await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(sql)), `app role: ${sql.slice(0, 60)}`).rejects.toThrow();
    }
    expect(await snapshot()).toEqual(before);
  });

  it("only the forward steps remain: locked, then paid, then posted, each once", async () => {
    await expect(P().post(T(), W.approver, runId)).rejects.toMatchObject({ status: 409 }); // not paid yet
    await expect(P().markPaid(T(), W.approver, runId, { paymentReference: " " })).rejects.toMatchObject({ status: 400 });
    expect((await P().markPaid(T(), W.approver, runId, { paymentReference: "BATCH-TEST-1" })).status).toBe("paid");
    await expect(P().markPaid(T(), W.approver, runId, { paymentReference: "BATCH-TEST-2" })).rejects.toMatchObject({ status: 409 });
    await expect(ctx.admin.query(`UPDATE payroll_run SET payment_reference = 'CHANGED' WHERE id = '${runId}'`)).rejects.toThrow();
    await expect(ctx.admin.query(`UPDATE payroll_run SET status = 'locked' WHERE id = '${runId}'`)).rejects.toThrow();
    expect((await P().post(T(), W.approver, runId)).status).toBe("posted");
    await expect(ctx.admin.query(`UPDATE payroll_run SET status = 'paid' WHERE id = '${runId}'`)).rejects.toThrow();
    await expect(P().post(T(), W.approver, runId)).rejects.toMatchObject({ status: 409 });
    const run = await P().getRun(T(), W.officer, runId);
    expect(run).toMatchObject({ status: "posted", paymentReference: "BATCH-TEST-1" });
    expect((await snapshot()).lines).toEqual((await snapshot()).lines);
  });
});

describe("corrections to a locked run go into the next run as adjustments", () => {
  it("the locked run is untouched; the next run for the person carries the difference", async () => {
    const before = await snapshot();
    // the original run underpaid emp3 by 500: the correction is an adjustment that names the run it corrects
    const adj = await P().createAdjustment(T(), W.officer, { employeeId: W.emp3.empId, description: "Correction of March 1-15 (test)", amount: "500", effectiveDate: "2025-03-16", reason: "Underpaid in the March 1-15 run", correctsRunId: runId });
    expect(adj).toMatchObject({ status: "pending", correctsRunId: runId });
    await expect(P().createAdjustment(T(), W.officer, { employeeId: W.emp3.empId, description: "x", amount: "1", reason: "x", correctsRunId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ status: 404 });
    expect(await snapshot()).toEqual(before);

    const next = await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: "2025-04-05" });
    await P().compute(T(), W.officer, next.id, {});
    const l = (await P().listLines(T(), W.officer, next.id, { employeeId: W.emp3.empId })).lines.filter((x) => x.kind === "adjustment");
    expect(l.map((x) => [x.description, x.amount, x.refId])).toEqual([["Correction of March 1-15 (test)", "500.00", adj.id]]);
    expect(await snapshot()).toEqual(before);
  });
});

describe("the rest of the world", () => {
  it("another tenant cannot see or touch this run", async () => {
    const other = await payrollWorld(ctx, "ac25other");
    await expect(ctx.services.payroll.getRun(other.T.tenantId, other.officer, runId)).rejects.toMatchObject({ status: 404 });
    await expect(ctx.services.payroll.compute(other.T.tenantId, other.officer, runId, {})).rejects.toMatchObject({ status: 404 });
    await expect(ctx.services.payroll.lock(other.T.tenantId, other.approver, runId)).rejects.toMatchObject({ status: 404 });
  });
});
