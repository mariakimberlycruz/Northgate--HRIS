import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { MON, leaveWorld, type LeaveWorld } from "./leave-helpers";

// D199: a named approver per employee takes the place of their direct manager (for every kind of request or one kind), the approval
// map shows who approves whom with the same rules, and the steps can be changed by publishing a new version. Made-up people.
let ctx: TestContext;
let W: LeaveWorld;
let vl: string;
const T = () => W.T.tenantId;
const WF = () => ctx.services.workflow;
const assignees = async (instanceId: string) =>
  (await ctx.admin.query(`SELECT assignee_user_id FROM workflow_task WHERE instance_id = $1 AND status = 'pending' ORDER BY assignee_user_id`, [instanceId])).rows.map((r) => r.assignee_user_id as string);
let day = 0;
const nextDay = () => `2030-03-${String(4 + day++).padStart(2, "0")}`; // working days in March 2030 from Monday the 4th
const ask = async () => {
  const d = nextDay();
  return (await ctx.services.leave.request(T(), W.emp.principal, { leaveTypeId: vl, startDate: d, endDate: d })).workflowInstanceId as string;
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "apov");
  const L = ctx.services.leave;
  vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "20", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");
  void MON;
});
afterAll(() => ctx.close());

describe("approver per employee (D199)", () => {
  it("by default the request goes to the manager", async () => {
    expect(await assignees(await ask())).toEqual([W.mgr.userId]);
  });

  it("a named approver for every kind of request takes the manager's place", async () => {
    await WF().setOverride(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserId: W.emp2.userId });
    expect(await assignees(await ask())).toEqual([W.emp2.userId]);
  });

  it("one for leave only wins over the all-kinds one, and a new one replaces the old", async () => {
    await WF().setOverride(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserId: W.S.hr.user.userId, workflowKey: "leave_request" });
    expect(await assignees(await ask())).toEqual([W.S.hr.user.userId]);
    const live = (await WF().listOverrides(T())).items.filter((o) => o.employeeId === W.emp.empId);
    expect(live.map((o) => o.workflowKey).sort()).toEqual([null, "leave_request"].sort());
  });

  it("refuses a person as their own approver, an inactive or unknown approver, and an odd request kind", async () => {
    await expect(WF().setOverride(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserId: W.emp.userId })).rejects.toMatchObject({ status: 400 });
    await expect(WF().setOverride(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ status: 400 });
    await expect(WF().setOverride(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserId: W.mgr.userId, workflowKey: "Leave!" })).rejects.toMatchObject({ status: 400 });
  });

  it("the approval map shows each person's approvers with the same rules", async () => {
    const map = await WF().approvalMap(T(), "leave_request");
    expect(map.steps.length).toBeGreaterThan(0);
    const emp = map.people.find((p) => p.employeeId === W.emp.empId)!;
    expect(emp.steps[0]).toMatchObject({ via: "named", approvers: [{ userId: W.S.hr.user.userId }] });
    const emp2 = map.people.find((p) => p.employeeId === W.emp2.empId)!;
    expect(emp2.steps[0]).toMatchObject({ via: "direct_manager", approvers: [{ userId: W.mgr.userId }] });
  });

  it("removing the named approvers sends requests to the manager again", async () => {
    for (const o of (await WF().listOverrides(T())).items.filter((x) => x.employeeId === W.emp.empId)) await WF().removeOverride(T(), W.S.owner.principal.userId, o.id);
    expect(await assignees(await ask())).toEqual([W.mgr.userId]);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action IN ('workflow_approver.set','workflow_approver.remove')`, [T()])).rows[0].n).toBeGreaterThanOrEqual(4);
  });

  it("publishing new steps changes who approves new requests", async () => {
    const [cur] = (await WF().listDefinitions(T(), "leave_request")).filter((d) => d.status === "published");
    const def = (await WF().getDefinition(T(), cur!.id)).definition;
    const draft = await WF().createDefinition(T(), W.S.owner.principal.userId, { ...def, steps: [{ id: "hr_only", approver: { type: "role", role: "hr_admin" } }] });
    await WF().publish(T(), W.S.owner.principal.userId, draft.id);
    expect(await assignees(await ask())).toEqual([W.S.hr.user.userId]);
  });
});

describe("over HTTP (D199)", () => {
  it("only workflow managers see or change approvers and the map", async () => {
    const empToken = (await ctx.signIn(W.T, { email: W.emp.email, password: PASSWORD })).accessToken;
    for (const [m, p] of [["GET", "/v1/workflows/approvers"], ["GET", "/v1/workflows/approval-map/leave_request"], ["POST", "/v1/workflows/approvers"]] as const) {
      const r = await ctx.http(m, p, { token: empToken, ...(m === "POST" ? { body: { employeeId: W.emp2.empId, approverUserId: W.mgr.userId } } : {}) });
      expect(r.status, `${m} ${p}`).toBe(403);
    }
  });
});
