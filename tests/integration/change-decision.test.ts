import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { createTestContext, type TestContext } from "./harness";
import { MON, sumLedger } from "./leave-helpers";

// Changing your mind (decision D223): the approver sees what they decided and may change their own final decision while the request's day
// is still ahead. The original decision stays in the history; the leave balance follows the change; each direction once per leave (the
// ledger holds one use and one reversal per request). All data is made up.
let ctx: TestContext;
let W: AttWorld;
let vl: string;
const T = () => W.T.tenantId;
const L = () => ctx.services.leave;
const A = () => ctx.services.attendance;
const WF = () => ctx.services.workflow;
const day = (offset: number) => {
  const d = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(ctx.clock.now())}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const status = async (table: string, id: string) => (await ctx.admin.query(`SELECT status FROM ${table} WHERE id = $1`, [id])).rows[0].status as string;
const actions = async (instanceId: string) => (await ctx.admin.query(`SELECT action, reason, details FROM workflow_action WHERE instance_id = $1 ORDER BY occurred_at, id`, [instanceId])).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "chgdec");
  vl = (await L().createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L().createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "0" });
  await L().runDaily(T(), "2030-01-02");
});
afterAll(() => ctx.close());

describe("changing an approved leave to declined, while it is still ahead", () => {
  it("gives the days back, keeps the first decision in the history, and tells the employee", async () => {
    const r = await L().request(T(), W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: "2030-03-05" });
    await WF().approve(T(), W.mgr.userId, r.workflowInstanceId!);
    await W.dispatch();
    expect(await sumLedger(ctx, W.T, W.emp.empId, vl)).toBe("8.00");

    const changed = await L().changeDecision(T(), W.mgr.principal, r.id, { to: "rejected", reason: "Stock count moved to that week" });
    expect(changed.status).toBe("rejected");
    expect(await sumLedger(ctx, W.T, W.emp.empId, vl)).toBe("10.00");
    const hist = await actions(r.workflowInstanceId!);
    expect(hist.map((a) => a.action).slice(-2)).toEqual(["approve", "change_decision"]);
    expect(hist.at(-1)).toMatchObject({ reason: "Stock count moved to that week", details: { from: "approved", to: "rejected" } });
    const note = (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id = $1 AND topic = 'workflow.rejected' AND payload->>'instanceId' = $2`, [T(), r.workflowInstanceId])).rows;
    expect(note[0].payload).toMatchObject({ changed: true, decidedBy: W.mgr.userId });
    await W.dispatch(); // the change's own event does nothing more to the leave
    expect(await sumLedger(ctx, W.T, W.emp.empId, vl)).toBe("10.00");

    // listed under "Decided by me", still the manager's to change
    const mine = (await WF().myDecisions(T(), W.mgr.userId)).find((d) => d.entityId === r.id)!;
    expect(mine).toMatchObject({ status: "rejected", myAction: "change_decision", lastDecisionMine: true, changed: true });

    // the ledger allows one use and one reversal per leave: back to approved is refused with a way forward
    await expect(L().changeDecision(T(), W.mgr.principal, r.id, { to: "approved", reason: "Changed again" })).rejects.toMatchObject({ status: 409, code: "already_changed" });
  });
});

describe("changing a declined leave to approved", () => {
  it("checks the balance like a new request and takes the days; then it may still be declined once", async () => {
    const r = await L().request(T(), W.emp2.principal, { leaveTypeId: vl, startDate: "2030-03-11", endDate: "2030-03-11" });
    await WF().reject(T(), W.mgr.userId, r.workflowInstanceId!, "Short staffed");
    await W.dispatch();
    await expect(L().changeDecision(T(), W.mgr.principal, r.id, { to: "approved", reason: "" })).rejects.toMatchObject({ status: 400, code: "reason_required" });
    const ok = await L().changeDecision(T(), W.mgr.principal, r.id, { to: "approved", reason: "Found cover" });
    expect(ok.status).toBe("approved");
    expect(await sumLedger(ctx, W.T, W.emp2.empId, vl)).toBe("9.00");
    await L().changeDecision(T(), W.mgr.principal, r.id, { to: "rejected", reason: "Cover fell through" });
    expect(await sumLedger(ctx, W.T, W.emp2.empId, vl)).toBe("10.00");
  });

  it("is refused when the balance is not enough any more", async () => {
    const big = await L().request(T(), W.emp2.principal, { leaveTypeId: vl, startDate: "2030-04-01", endDate: "2030-04-05" }); // 5 days
    await WF().reject(T(), W.mgr.userId, big.workflowInstanceId!, "Not now");
    // meanwhile 6 more days are approved
    const other = await L().request(T(), W.emp2.principal, { leaveTypeId: vl, startDate: "2030-05-06", endDate: "2030-05-10" });
    await WF().approve(T(), W.mgr.userId, other.workflowInstanceId!);
    await W.dispatch();
    const more = await L().request(T(), W.emp2.principal, { leaveTypeId: vl, startDate: "2030-05-13", endDate: "2030-05-13" });
    await WF().approve(T(), W.mgr.userId, more.workflowInstanceId!);
    await W.dispatch();
    await expect(L().changeDecision(T(), W.mgr.principal, big.id, { to: "approved", reason: "After all" })).rejects.toMatchObject({ status: 422, code: "insufficient_balance" });
  });

  it("is refused when later approvers never saw it (leave over 5 days declined at the manager's step)", async () => {
    const p = await W.person("employee", { managerEmployeeId: W.mgr.empId });
    await L().runDaily(T(), "2030-01-02"); // the new person's yearly days
    const r = await L().request(T(), p.principal, { leaveTypeId: vl, startDate: "2030-06-03", endDate: "2030-06-10" }); // 6 working days: HR step after
    await WF().reject(T(), W.mgr.userId, r.workflowInstanceId!, "Too long");
    await W.dispatch();
    await expect(L().changeDecision(T(), W.mgr.principal, r.id, { to: "approved", reason: "OK then" })).rejects.toMatchObject({ status: 409, code: "needs_more_approvers" });
  });
});

describe("who and when", () => {
  it("only the person who made the decision may change it", async () => {
    const r = await L().request(T(), W.emp.principal, { leaveTypeId: vl, startDate: "2030-07-01", endDate: "2030-07-01" });
    await WF().approve(T(), W.mgr.userId, r.workflowInstanceId!);
    await W.dispatch();
    await expect(L().changeDecision(T(), W.hr, r.id, { to: "rejected", reason: "HR says no" })).rejects.toMatchObject({ status: 403 });
    await expect(L().changeDecision(T(), W.emp.principal, r.id, { to: "rejected", reason: "Me" })).rejects.toMatchObject({ status: 403 });
    expect(await status("leave_request", r.id)).toBe("approved");
  });

  it("overtime ahead can be changed both ways; overtime whose day has come cannot", async () => {
    const ahead = await A().requestOvertime(T(), W.emp.principal, { workDate: day(5), minutes: 90, reason: "Inventory" });
    await WF().approve(T(), W.mgr.userId, ahead.workflowInstanceId!);
    await W.dispatch();
    expect((await A().changeOvertimeDecision(T(), W.mgr.principal, ahead.id, { to: "rejected", reason: "Inventory moved" })).status).toBe("rejected");
    expect((await A().changeOvertimeDecision(T(), W.mgr.principal, ahead.id, { to: "approved", reason: "Inventory back on" })).status).toBe("approved");

    const past = await A().requestOvertime(T(), W.emp.principal, { workDate: day(-2), minutes: 60, reason: "Late delivery" });
    await WF().approve(T(), W.mgr.userId, past.workflowInstanceId!);
    await W.dispatch();
    await expect(A().changeOvertimeDecision(T(), W.mgr.principal, past.id, { to: "rejected", reason: "Oops" })).rejects.toMatchObject({ status: 409, code: "day_passed" });
    expect(await status("overtime_request", past.id)).toBe("approved");
  });
});
