import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// D260: approvers chosen by level. A step "the first manager up the line at Supervisory or above" walks the real reporting line and
// stops at the first person whose position is at that level; a later step never goes to someone who already approved; nobody at that
// level means HR; a person's own named approvers win over level steps. Made-up people.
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
const ask = async (who: LeaveWorld["emp"]) => {
  let d = "";
  do d = `2030-05-${String(1 + day++).padStart(2, "0")}`;
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  return (await ctx.services.leave.request(T(), who.principal, { leaveTypeId: vl, startDate: d, endDate: d })).workflowInstanceId as string;
};
let ron: LeaveWorld["emp"];
let maria: LeaveWorld["emp"];
let lea: LeaveWorld["emp"];
let juan: LeaveWorld["emp"];
let grades: Record<string, string>;
let posMaria: string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "lvlappr");
  const O = ctx.services.org;
  grades = {};
  for (const [code, name, rank, category] of [["RF-1", "Rank and file 1", 1, "rank_and_file"], ["SUP-3", "Supervisory 3", 3, "supervisory"], ["MGR-5", "Managerial 5", 5, "managerial"]] as const) {
    grades[code] = (await O.create(T(), W.hr, "job_grade", { code, name, rank, category }))["id"];
  }
  const pos = async (code: string, title: string, grade?: string) => (await O.create(T(), W.hr, "position", { code, title, ...(grade ? { jobGradeId: grades[grade] } : {}) }))["id"] as string;
  const [pRon, pMaria, pLea, pJuan] = [await pos("LV-HEAD", "IT Head", "MGR-5"), await pos("LV-DBA", "DBA", "SUP-3"), await pos("LV-LEAD", "Team lead"), await pos("LV-ASST", "DBA assistant", "RF-1")];
  posMaria = pMaria;
  // Juan -> Lea (no level) -> Maria (Supervisory 3) -> Ron (Managerial 5)
  ron = await W.person("manager", { positionId: pRon });
  maria = await W.person("manager", { managerEmployeeId: ron.empId, positionId: pMaria });
  lea = await W.person("manager", { managerEmployeeId: maria.empId, positionId: pLea });
  juan = await W.person("employee", { managerEmployeeId: lea.empId, positionId: pJuan });

  const L = ctx.services.leave;
  vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "30", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");

  const def = await WF().createDefinition(T(), owner(), {
    key: "leave_request",
    steps: [
      { id: "sup", approver: { type: "manager_at_level", min_category: "supervisory" } },
      { id: "mgr", approver: { type: "manager_at_level", min_category: "managerial" } },
    ],
    on_approve: "post_leave_ledger",
    on_reject: "notify_requester",
  });
  await WF().publish(T(), owner(), def.id);
});
afterAll(() => ctx.close());

describe("approvers chosen by level (D260)", () => {
  it("goes up the line to the first Supervisory (passing a lead with no level), then to the first Managerial", async () => {
    const id = await ask(juan);
    expect(await assignees(id)).toEqual([maria.userId]);
    await WF().approve(T(), maria.userId, id);
    expect(await assignees(id)).toEqual([ron.userId]);
    await WF().approve(T(), ron.userId, id);
    expect(await status(id)).toBe("approved");
  });

  it("never sends one request to the same person twice: a Managerial first approver is passed over by the Managerial step", async () => {
    await ctx.services.org.update(T(), W.hr, "position", posMaria, { jobGradeId: grades["MGR-5"] });
    try {
      const id = await ask(juan);
      expect(await assignees(id)).toEqual([maria.userId]);
      await WF().approve(T(), maria.userId, id);
      expect(await assignees(id)).toEqual([ron.userId]);
    } finally {
      await ctx.services.org.update(T(), W.hr, "position", posMaria, { jobGradeId: grades["SUP-3"] });
    }
  });

  it("with nobody at the level above them, the request goes to HR", async () => {
    // Ron is at the top: nobody above him is Supervisory or above
    const id = await ask(ron);
    const hr = W.S.hr.user.userId;
    expect(await assignees(id)).toContain(hr);
  });

  it("a person's own approvers win over the level steps; the level steps they stand in for are skipped", async () => {
    await WF().setChain(T(), owner(), { employeeId: juan.empId, approverUserIds: [W.emp2.userId] });
    try {
      const id = await ask(juan);
      expect(await assignees(id)).toEqual([W.emp2.userId]);
      await WF().approve(T(), W.emp2.userId, id);
      expect(await status(id)).toBe("approved");
      const skipped = (await ctx.admin.query(`SELECT step_key, skip_reason FROM workflow_step WHERE instance_id = $1 AND status = 'skipped'`, [id])).rows;
      expect(skipped).toEqual([{ step_key: "mgr", skip_reason: "named_approvers" }]);

      const map = await WF().approvalMap(T(), "leave_request");
      expect(map.people.find((p) => p.employeeId === juan.empId)!.steps.map((s) => s.via)).toEqual(["chain", "named_instead"]);
    } finally {
      await WF().setChain(T(), owner(), { employeeId: juan.empId, approverUserIds: [] });
    }
  });

  it("the approval tree shows who each level step finds, and a level number narrows it within the group", async () => {
    const map = await WF().approvalMap(T(), "leave_request");
    const steps = map.people.find((p) => p.employeeId === juan.empId)!.steps;
    expect(steps.map((s) => [s.via, s.approvers.map((a) => a.userId)])).toEqual([["manager_at_level", [maria.userId]], ["manager_at_level", [ron.userId]]]);

    // "Supervisory 4 or above": Maria (Supervisory 3) no longer qualifies, Ron (Managerial 5) does
    const v2 = await WF().createDefinition(T(), owner(), { key: "leave_request", steps: [{ id: "sup", approver: { type: "manager_at_level", min_category: "supervisory", min_rank: 4 } }], on_approve: "post_leave_ledger", on_reject: "notify_requester" });
    await WF().publish(T(), owner(), v2.id);
    expect(await assignees(await ask(juan))).toEqual([ron.userId]);
  });

  it("refuses a level the engine does not know", async () => {
    await expect(WF().createDefinition(T(), owner(), { key: "leave_request", steps: [{ id: "x", approver: { type: "manager_at_level", min_category: "boss" } }] })).rejects.toMatchObject({ status: 400 });
  });
});
