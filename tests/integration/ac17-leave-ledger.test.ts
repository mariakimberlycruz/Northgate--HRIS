import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { ledgerRows, leaveWorld, MON, sumLedger, type LeaveWorld } from "./leave-helpers";

// AC-17: "Accrue, use, cancel, expire -> the balance equals the ledger sum and every entry has a reference."
// All numbers are synthetic test values; no statutory entitlement is used anywhere.
let ctx: TestContext;
let W: LeaveWorld;
let vl: string; // a leave type counted in working days
let policyId: string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "ac17");
  vl = (await ctx.services.leave.createType(W.T.tenantId, W.hr, { code: "VL", name: "Vacation", dayCount: "working", allowHalfDay: true })).id;
  policyId = (
    await ctx.services.leave.createPolicy(W.T.tenantId, W.hr, {
      leaveTypeId: vl, name: "Vacation: front-loaded", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "0",
    })
  ).id;
});
afterAll(() => ctx.close());

const L = () => ctx.services.leave;
const bal = async (who = W.emp, asOf = "2099-12-31") => {
  const r = await L().balance(W.T.tenantId, who.principal, who.empId, asOf);
  return r.balances.find((b) => b.leaveTypeId === vl)!;
};

describe("AC-17 the ledger: accrue, use, cancel, expire", () => {
  it("accrual is posted once per period however often the job runs", async () => {
    const first = await L().runDaily(W.T.tenantId, "2030-01-02");
    expect(first.accrued).toBeGreaterThanOrEqual(3); // the three employees
    const again = await L().runDaily(W.T.tenantId, "2030-01-02");
    expect(again.accrued).toBe(0);
    const rows = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "accrual");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ days: "10.00", ref_type: "leave_policy", ref_id: policyId, eff: "2030-01-01", period_key: "y2030" });
    expect((await bal()).balance).toBe("10.00");
  });

  it("use: an approved request posts a negative entry that points at the request", async () => {
    const req = await L().request(W.T.tenantId, W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: "2030-03-06" });
    expect(req).toMatchObject({ status: "pending", days: "3.00" });
    expect(await bal()).toMatchObject({ balance: "10.00", pending: "3.00", available: "7.00" });
    await ctx.services.workflow.approve(W.T.tenantId, W.mgr.userId, req.workflowInstanceId);
    await W.dispatch();
    expect((await L().getRequest(W.T.tenantId, W.emp.principal, req.id)).status).toBe("approved");
    const use = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "use");
    expect(use).toEqual([expect.objectContaining({ days: "-3.00", ref_type: "leave_request", ref_id: req.id, eff: MON })]);
    expect(await bal()).toMatchObject({ balance: "7.00", pending: "0.00", available: "7.00" });

    // delivering the same outcome again must not post it twice
    await W.dispatch();
    expect((await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "use")).toHaveLength(1);
    (global as any).__req1 = req.id;
  });

  it("cancel: cancelling approved leave writes a reversal entry, once", async () => {
    const id: string = (global as any).__req1;
    const out = await L().cancel(W.T.tenantId, W.emp.principal, id, "plans changed");
    expect(out.status).toBe("cancelled");
    const rev = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "reversal");
    expect(rev).toEqual([expect.objectContaining({ days: "3.00", ref_type: "leave_request", ref_id: id })]);
    expect((await bal()).balance).toBe("10.00");
    await expect(L().cancel(W.T.tenantId, W.emp.principal, id)).rejects.toMatchObject({ status: 409 });
    expect((await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "reversal")).toHaveLength(1);
  });

  it("adjustment: needs a reason, and is itself an entry with a reference", async () => {
    await expect(L().adjust(W.T.tenantId, W.hr, W.emp.empId, { leaveTypeId: vl, days: "1", reason: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(L().adjust(W.T.tenantId, W.hr, W.emp.empId, { leaveTypeId: vl, days: "0", reason: "nothing" })).rejects.toMatchObject({ status: 400 });
    await L().adjust(W.T.tenantId, W.hr, W.emp.empId, { leaveTypeId: vl, days: "-2", reason: "Correction of a data-entry error", effectiveDate: "2030-02-01" });
    const adj = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "adjustment");
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ days: "-2.00", ref_type: "adjustment", eff: "2030-02-01" });
    expect(adj[0]!.ref_id).toBeTruthy();
    expect((await bal()).balance).toBe("8.00");
    // an employee cannot adjust their own balance
    await expect(L().adjust(W.T.tenantId, W.emp.principal, W.emp.empId, { leaveTypeId: vl, days: "5", reason: "mine" })).rejects.toMatchObject({ status: 403 });
  });

  it("expire: at year end the unused days over the carry-over cap expire, and the new year accrues", async () => {
    const r = await L().runDaily(W.T.tenantId, "2031-01-02");
    expect(r.expired).toBeGreaterThanOrEqual(1);
    const exp = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((x) => x.entry_type === "expiry");
    expect(exp).toEqual([expect.objectContaining({ days: "-8.00", ref_type: "leave_policy", ref_id: policyId, eff: "2031-01-01", period_key: "ye:2030" })]);
    expect((await bal(W.emp, "2030-12-31")).balance).toBe("8.00"); // as of the last day of the year nothing had expired yet
    expect((await bal(W.emp, "2031-01-01")).balance).toBe("10.00"); // 8 - 8 expired + 10 new
    const again = await L().runDaily(W.T.tenantId, "2031-01-02");
    expect(again.expired).toBe(0);
    expect(again.accrued).toBe(0);
  });

  it("the balance always equals the ledger sum, as of any date, and every entry has a reference", async () => {
    for (const person of [W.emp, W.emp2, W.mgr]) {
      for (const asOf of ["2030-01-01", "2030-03-04", "2030-12-31", "2031-01-01", "2031-06-01"]) {
        expect((await bal(person, asOf)).balance, `${person.empId} ${asOf}`).toBe(await sumLedger(ctx, W.T, person.empId, vl, asOf));
      }
    }
    const missing = await ctx.admin.query(`SELECT count(*)::int AS n FROM leave_ledger WHERE tenant_id = $1 AND (ref_type IS NULL OR ref_id IS NULL OR days = 0)`, [W.T.tenantId]);
    expect(missing.rows[0].n).toBe(0);
    const all = await ctx.admin.query(`SELECT count(*)::int AS n FROM leave_ledger WHERE tenant_id = $1`, [W.T.tenantId]);
    expect(all.rows[0].n).toBeGreaterThan(5);
  });

  it("the ledger is append-only for every database role, including the owner", async () => {
    const id = (await ctx.admin.query(`SELECT id FROM leave_ledger WHERE tenant_id = $1 LIMIT 1`, [W.T.tenantId])).rows[0].id;
    await expect(ctx.admin.query(`UPDATE leave_ledger SET days = 99 WHERE id = $1`, [id])).rejects.toThrow();
    await expect(ctx.admin.query(`DELETE FROM leave_ledger WHERE id = $1`, [id])).rejects.toThrow();
    await expect(ctx.services.db.withTenant(W.T.tenantId, (tx) => tx.query(`UPDATE leave_ledger SET days = 99 WHERE id = $1`, [id]))).rejects.toThrow();
    await expect(ctx.services.db.withTenant(W.T.tenantId, (tx) => tx.query(`DELETE FROM leave_ledger WHERE id = $1`, [id]))).rejects.toThrow();
  });
});

describe("carry-over with a cap and a carry expiry", () => {
  it("days above the cap expire at year end, and carried days that stay unused expire after the carry period", async () => {
    const t2 = await leaveWorld(ctx, "ac17b");
    const type = (await ctx.services.leave.createType(t2.T.tenantId, t2.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
    await ctx.services.leave.createPolicy(t2.T.tenantId, t2.hr, {
      leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "3", carryOverExpiryMonths: 3,
    });
    await ctx.services.leave.runDaily(t2.T.tenantId, "2030-01-02");
    await ctx.services.leave.runDaily(t2.T.tenantId, "2031-01-02");
    let rows = await ledgerRows(ctx, t2.T, t2.emp.empId, type);
    expect(rows.filter((r) => r.entry_type === "expiry")).toEqual([expect.objectContaining({ days: "-7.00", period_key: "ye:2030", eff: "2031-01-01" })]);
    expect(await sumLedger(ctx, t2.T, t2.emp.empId, type)).toBe("13.00"); // 3 carried + 10 new
    // before the carry period ends nothing more expires
    await ctx.services.leave.runDaily(t2.T.tenantId, "2031-03-15");
    expect((await ledgerRows(ctx, t2.T, t2.emp.empId, type)).filter((r) => r.entry_type === "expiry")).toHaveLength(1);
    // once it has ended, the unused carried days expire (3), and only once
    await ctx.services.leave.runDaily(t2.T.tenantId, "2031-04-02");
    await ctx.services.leave.runDaily(t2.T.tenantId, "2031-04-03");
    rows = await ledgerRows(ctx, t2.T, t2.emp.empId, type);
    expect(rows.filter((r) => r.entry_type === "expiry" && r.period_key === "ce:2030")).toEqual([expect.objectContaining({ days: "-3.00", eff: "2031-04-01" })]);
    expect(await sumLedger(ctx, t2.T, t2.emp.empId, type)).toBe("10.00");
  });
});
