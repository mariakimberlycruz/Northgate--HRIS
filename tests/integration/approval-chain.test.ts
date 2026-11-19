import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// D242: an employee's approvers in order. A supervisor first, then a manager (as many as HR sets): the next one only sees the request
// once the one before has approved, a decline ends it, the chain for one kind of request wins over the all-kinds chain, and the
// approval map shows the people in order. Made-up people.
let ctx: TestContext;
let W: LeaveWorld;
let vl: string;
const T = () => W.T.tenantId;
const WF = () => ctx.services.workflow;
const owner = () => W.S.owner.principal.userId;
const assignees = async (instanceId: string) =>
  (await ctx.admin.query(`SELECT assignee_user_id FROM workflow_task WHERE instance_id = $1 AND status = 'pending' ORDER BY assignee_user_id`, [instanceId])).rows.map((r) => r.assignee_user_id as string);
const status = async (instanceId: string) => (await ctx.admin.query(`SELECT status FROM workflow_instance WHERE id = $1`, [instanceId])).rows[0].status as string;
let day = 0;
const nextDay = () => `2030-04-${String(1 + day++).padStart(2, "0")}`;
const ask = async () => {
  let d = nextDay();
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = nextDay();
  return (await ctx.services.leave.request(T(), W.emp.principal, { leaveTypeId: vl, startDate: d, endDate: d })).workflowInstanceId as string;
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "chain");
  const L = ctx.services.leave;
  vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "30", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");
});
afterAll(() => ctx.close());

describe("approvers in order (D242)", () => {
  it("goes to the 1st approver only, then the 2nd after the 1st approves, then is approved", async () => {
    await WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: [W.emp2.userId, W.mgr.userId] });
    const id = await ask();
    expect(await assignees(id)).toEqual([W.emp2.userId]);
    // the 2nd cannot act before the 1st
    await expect(WF().approve(T(), W.mgr.userId, id)).rejects.toMatchObject({ status: expect.any(Number) });
    await WF().approve(T(), W.emp2.userId, id, "ok from the supervisor");
    expect(await assignees(id)).toEqual([W.mgr.userId]);
    await WF().approve(T(), W.mgr.userId, id);
    expect(await status(id)).toBe("approved");
  });

  it("three approvers: a decline by any of them ends the request", async () => {
    await WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: [W.emp2.userId, W.mgr.userId, W.S.hr.user.userId] });
    const id = await ask();
    await WF().approve(T(), W.emp2.userId, id);
    expect(await assignees(id)).toEqual([W.mgr.userId]);
    await WF().reject(T(), W.mgr.userId, id, "Too many people out that week");
    expect(await status(id)).toBe("rejected");
    expect(await assignees(id)).toEqual([]);
  });

  it("a chain for leave only wins over the all-kinds chain, and the approval map lists the people in order", async () => {
    await WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: [W.S.hr.user.userId, W.emp2.userId], workflowKey: "leave_request" });
    const id = await ask();
    expect(await assignees(id)).toEqual([W.S.hr.user.userId]);
    const map = await WF().approvalMap(T(), "leave_request");
    const me = map.people.find((p) => p.employeeId === W.emp.empId)!;
    expect(me.steps[0]).toMatchObject({ via: "chain", approvers: [{ userId: W.S.hr.user.userId }, { userId: W.emp2.userId }] });
    const rows = (await WF().listOverrides(T())).items.filter((o) => o.employeeId === W.emp.empId && o.workflowKey === "leave_request");
    expect(rows.map((o) => [o.approverUserId, o.position])).toEqual([[W.S.hr.user.userId, 1], [W.emp2.userId, 2]]);
  });

  it("refuses the person themself, the same person twice, more than 10, and someone inactive", async () => {
    const set = (ids: string[]) => WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: ids });
    await expect(set([W.mgr.userId, W.emp.userId])).rejects.toMatchObject({ status: 400 });
    await expect(set([W.mgr.userId, W.mgr.userId])).rejects.toMatchObject({ status: 400 });
    await expect(set(Array.from({ length: 11 }, () => W.mgr.userId))).rejects.toMatchObject({ status: 400 });
    await expect(set([W.mgr.userId, "00000000-0000-4000-8000-000000000000"])).rejects.toMatchObject({ status: 400 });
  });

  it("an empty list removes the chain; requests go to the manager again, and every change is audited", async () => {
    await WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: [] });
    await WF().setChain(T(), owner(), { employeeId: W.emp.empId, approverUserIds: [], workflowKey: "leave_request" });
    expect(await assignees(await ask())).toEqual([W.mgr.userId]);
    const n = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action LIKE 'workflow_approver.chain_%'`, [T()])).rows[0].n;
    expect(n).toBeGreaterThanOrEqual(5);
  });

  it("only workflow managers may set a chain over HTTP", async () => {
    const tok = (await ctx.signIn(W.T, { email: W.emp.email, password: PASSWORD })).accessToken;
    const r = await ctx.http("PUT", "/v1/workflows/approvers/chain", { token: tok, body: { employeeId: W.emp.empId, approverUserIds: [W.mgr.userId] } });
    expect(r.status).toBe(403);
  });
});
