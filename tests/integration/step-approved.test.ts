import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxService } from "@northgate/platform-jobs";
import { NotificationService } from "@northgate/platform-notifications";
import { createTestContext, type TestContext } from "./harness";
import { MON, leaveWorld, type LeaveWorld } from "./leave-helpers";
import { drain, FakeEmail } from "./notification-helpers";

// D264: on a request with more than one approver, (1) the request shows each step's people: who decided it, who it is waiting for now,
// and who it is expected to go to next; (2) the employee is told each time one approver approves and the request still needs another.
// Made-up people.
let ctx: TestContext;
let W: LeaveWorld;
let mail: FakeEmail;
let outbox: OutboxService;
let instanceId: string;
const T = () => W.T.tenantId;
const WF = () => ctx.services.workflow;
const nameOf = async (userId: string) => {
  const r = (await ctx.admin.query(`SELECT first_name || ' ' || last_name AS n FROM employee WHERE user_id = $1`, [userId])).rows[0];
  return r.n as string;
};
const notices = async (userId: string, key: string) =>
  (await ctx.admin.query(`SELECT title, body, data FROM notification WHERE user_id = $1 AND template_key = $2 ORDER BY created_at`, [userId, key])).rows;
const emailOf = async (userId: string) =>
  (await ctx.admin.query(`SELECT COALESCE(e.email_work, u.email) AS e FROM app_user u LEFT JOIN employee e ON e.user_id = u.id WHERE u.id = $1`, [userId])).rows[0].e as string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "stepok");
  const L = ctx.services.leave;
  const vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");
  // two approvers in order: a supervisor, then the manager
  await WF().setChain(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserIds: [W.emp2.userId, W.mgr.userId] });

  mail = new FakeEmail();
  outbox = new OutboxService(ctx.services.db, ctx.clock, { tenantId: T() });
  new NotificationService(ctx.services.db, ctx.clock, outbox, mail, { appBaseUrl: "https://hris.example.test/" }).register(outbox);
  ctx.services.leave.register(outbox);

  instanceId = (await L.request(T(), W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: MON, reason: "Trip (test)" })).workflowInstanceId as string;
  await drain(outbox);
});
afterAll(() => ctx.close());

describe("who still has to approve, and a notice for each approval (D264)", () => {
  it("before anyone decides: step 1 is waiting for the supervisor, step 2 is expected to go to the manager", async () => {
    const v = await WF().view(T(), instanceId);
    // the manager step is skipped: the named approvers stand in for it (D260)
    expect(v.steps.filter((s) => s.status === "skipped").map((s) => s.people)).toEqual([[]]);
    const live = v.steps.filter((s) => s.status !== "skipped");
    expect(live).toHaveLength(2);
    expect(live[0]).toMatchObject({ status: "active", expected: false, decidedBy: null, people: [{ userId: W.emp2.userId, name: await nameOf(W.emp2.userId) }] });
    expect(live[1]).toMatchObject({ status: "waiting", expected: true, people: [{ userId: W.mgr.userId, name: await nameOf(W.mgr.userId) }] });
  });

  it("after the 1st approves: the employee is told who approved and who it is waiting for, in the app and by e-mail", async () => {
    await WF().approve(T(), W.emp2.userId, instanceId, "Fine by me (test)");
    await drain(outbox);
    const [n, ...more] = await notices(W.emp.userId, "workflow.step_approved");
    expect(more).toHaveLength(0);
    const sup = await nameOf(W.emp2.userId);
    const mgr = await nameOf(W.mgr.userId);
    expect(n.title).toContain(sup);
    expect(n.body).toContain(mgr);
    expect(n.data).toMatchObject({ instanceId });
    const m = mail.to(await emailOf(W.emp.userId)).at(-1)!;
    expect(m.subject).toContain(sup);
    for (const s of ["Approved by", sup, "Fine by me (test)", "Still waiting for", mgr, "View my leave"]) expect(m.text).toContain(s);
    // the next approver is asked as before
    expect((await notices(W.mgr.userId, "workflow.task_assigned")).length).toBe(1);
  });

  it("the request now shows step 1 decided by the supervisor and step 2 waiting for the manager", async () => {
    const live = (await WF().view(T(), instanceId)).steps.filter((s) => s.status !== "skipped");
    expect(live[0]).toMatchObject({ status: "approved", decidedBy: W.emp2.userId, expected: false, people: [{ userId: W.emp2.userId }] });
    expect(live[0]!.decidedAt).toEqual(expect.any(String));
    expect(live[1]).toMatchObject({ status: "active", expected: false, people: [{ userId: W.mgr.userId }] });
  });

  it("the last approval sends the final 'approved' notice and no extra step notice", async () => {
    await WF().approve(T(), W.mgr.userId, instanceId);
    await drain(outbox);
    expect(await notices(W.emp.userId, "workflow.step_approved")).toHaveLength(1);
    expect(await notices(W.emp.userId, "workflow.approved")).toHaveLength(1);
  });

  it("the new notice has an editable template and is listed with the others", async () => {
    const list = await ctx.services.notifications.listTemplates(T());
    expect(list.map((t: { key: string }) => t.key)).toContain("workflow.step_approved");
  });
});
