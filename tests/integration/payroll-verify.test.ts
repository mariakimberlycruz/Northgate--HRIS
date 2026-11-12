import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// The recompute check (BRS AC-32): a locked run is worked out again from the data it used and compared, line by line, with what was
// stored. It is what a restore drill runs, and what anyone can run when a stored result is in doubt. Synthetic data.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "verify");
  // inputs of every kind: a positive adjustment, a negative one, and a loan installment due in the period
  await P().createAdjustment(T(), W.officer, { employeeId: W.emp.empId, description: "Bonus (test)", amount: "500", effectiveDate: "2025-03-10", reason: "Test" });
  await P().createAdjustment(T(), W.officer, { employeeId: W.emp2.empId, description: "Uniform (test)", amount: "-150", effectiveDate: "2025-03-10", reason: "Test" });
  await P().createLoan(T(), W.officer, { employeeId: W.emp3.empId, description: "Loan (test)", principal: "300", installments: 3, firstDue: "2025-03-01" });
  runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
  await P().compute(T(), W.officer, runId, {});
});
afterAll(() => ctx.close());

describe("verifying a locked run", () => {
  it("only a locked run can be verified, and by someone who may read payroll", async () => {
    await expect(P().verifyLocked(T(), W.officer, runId)).rejects.toMatchObject({ status: 409, code: "run_not_locked" });
    await P().review(T(), W.officer, runId, {});
    await P().approve(T(), W.approver, runId);
    await P().lock(T(), W.approver, runId);
    await expect(P().verifyLocked(T(), W.hr, runId)).rejects.toMatchObject({ status: 403 });
    await expect(P().verifyLocked(T(), W.emp.principal, runId)).rejects.toMatchObject({ status: 403 });
    await expect(P().verifyLocked(T(), W.officer, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ status: 404 });
  });

  it("recomputing every person from the run's own data gives the stored result, line for line, and is logged", async () => {
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND reason = $2`, [T(), `verify payroll run ${runId}`])).rows[0].n as number;
    const r = await P().verifyLocked(T(), W.officer, runId);
    expect(r).toMatchObject({ runId, status: "locked", employees: 3, matched: 3, mismatches: [] });
    // salary was read through the sensitive reader, once for each person
    const after = (await ctx.admin.query(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND reason = $2`, [T(), `verify payroll run ${runId}`])).rows[0].n as number;
    expect(after - before).toBe(3);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_run.verify' AND entity_id = $2`, [T(), runId])).rows[0].n).toBe(1);
    // it changed nothing
    expect((await P().getRun(T(), W.officer, runId)).status).toBe("locked");
  });

  it("still gives the same answer after the run is paid and posted, and when the rules have moved on since", async () => {
    await P().markPaid(T(), W.approver, runId, { paymentReference: "VERIFY" });
    await P().post(T(), W.approver, runId);
    // a newer version of a rule that the run used, published later, must not change the check: it uses the run's own snapshot
    const [rule] = (await ctx.admin.query(`SELECT s.id, v.body FROM rule_set s JOIN rule_version v ON v.rule_set_id = s.id WHERE s.tenant_id = $1 AND s.key = 'policy.test_tax' LIMIT 1`, [T()])).rows;
    const body = { ...rule.body, parameters: { rate: "0.99" }, examples: [] };
    const v = await ctx.services.rules.createVersion(T(), W.owner, rule.id, { effectiveFrom: "2025-06-01", body });
    await ctx.services.rules.publish(T(), W.approver, v.id);
    const r = await P().verifyLocked(T(), W.officer, runId);
    expect(r).toMatchObject({ status: "posted", matched: 3, mismatches: [] });
  });

  it("finds a stored result that has been changed: which person, which line, what was stored and what it should be", async () => {
    const [line] = (await ctx.admin.query(`SELECT l.id, l.employee_id, l.amount::text AS amount FROM payroll_line l WHERE l.run_id = $1 AND l.component_code = 'WHT' ORDER BY l.seq LIMIT 1`, [runId])).rows;
    const [tot] = (await ctx.admin.query(`SELECT id, net::text AS net FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2`, [runId, line.employee_id])).rows;
    // the immutability triggers stop this for every role, the owner included; the damage is done the way only a superuser can, with triggers off for
    // one transaction only (never for the table: other test files are writing payroll rows at the same time)
    const below = async (statements: Array<[string, unknown[]]>) => {
      const c = await ctx.admin.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        for (const [sql, args] of statements) await c.query(sql, args);
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    };
    try {
      await below([[`UPDATE payroll_line SET amount = amount + 10 WHERE id = $1`, [line.id]], [`UPDATE payroll_run_employee SET net = net - 10 WHERE id = $1`, [tot.id]]]);
      const r = await P().verifyLocked(T(), W.officer, runId);
      expect(r.matched).toBe(2);
      const mine = r.mismatches.filter((m) => m.employeeId === line.employee_id);
      expect(mine.map((m) => m.field)).toEqual(expect.arrayContaining([expect.stringMatching(/^line \d+ WHT$/), "net"]));
      const wht = mine.find((m) => /WHT/.test(m.field))!;
      expect(Number(wht.stored.split(" ")[1])).toBeCloseTo(Number(line.amount) + 10, 2);
      expect(Number(wht.recomputed.split(" ")[1])).toBeCloseTo(Number(line.amount), 2);
      expect(r.mismatches.filter((m) => m.employeeId !== line.employee_id)).toEqual([]);
    } finally {
      await below([[`UPDATE payroll_line SET amount = amount - 10 WHERE id = $1`, [line.id]], [`UPDATE payroll_run_employee SET net = net + 10 WHERE id = $1`, [tot.id]]]);
    }
    expect((await P().verifyLocked(T(), W.officer, runId)).mismatches).toEqual([]);
  });

  it("over HTTP", async () => {
    const tok = (await ctx.signIn(W.T, { email: W.S.payroll.user.email, password: W.S.payroll.user.password })).accessToken;
    const r = await ctx.http("POST", `/v1/payroll/runs/${runId}/verify`, { token: tok });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ matched: 3, mismatches: [] });
    expect((await ctx.http("POST", `/v1/payroll/runs/${runId}/verify`, {})).status).toBe(401);
  });
});
