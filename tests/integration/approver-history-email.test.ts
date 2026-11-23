import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxService } from "@northgate/platform-jobs";
import { NotificationService } from "@northgate/platform-notifications";
import { createTestContext, type TestContext } from "./harness";
import { MON, leaveWorld, type LeaveWorld } from "./leave-helpers";
import { drain, FakeEmail } from "./notification-helpers";

// D268: every approval e-mail lists the approvers in order: who approved or declined and when, who it is waiting for now, and who it is
// expected to go to next. Made-up people.
let ctx: TestContext;
let W: LeaveWorld;
let mail: FakeEmail;
let outbox: OutboxService;
let instanceId: string;
let sup: string;
let mgr: string;
const T = () => W.T.tenantId;
const WF = () => ctx.services.workflow;
const nameOf = async (userId: string) =>
  (await ctx.admin.query(`SELECT first_name || ' ' || last_name AS n FROM employee WHERE user_id = $1`, [userId])).rows[0].n as string;
const lastTo = async (userId: string) => {
  const e = (await ctx.admin.query(`SELECT COALESCE(e.email_work, u.email) AS e FROM app_user u LEFT JOIN employee e ON e.user_id = u.id WHERE u.id = $1`, [userId])).rows[0].e;
  return mail.to(e).at(-1)!;
};
/** The "Approvers" block of a plain-text e-mail, one line per step. */
const approversBlock = (text: string) => {
  const at = text.indexOf("\n\nApprovers\n");
  expect(at).toBeGreaterThan(-1);
  return text.slice(at + "\n\nApprovers\n".length).split("\n\n")[0]!.split("\n").map((l) => l.trim());
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "aphist");
  const L = ctx.services.leave;
  const vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");
  // two approvers in order: a supervisor, then the manager
  await WF().setChain(T(), W.S.owner.principal.userId, { employeeId: W.emp.empId, approverUserIds: [W.emp2.userId, W.mgr.userId] });
  sup = await nameOf(W.emp2.userId);
  mgr = await nameOf(W.mgr.userId);

  mail = new FakeEmail();
  outbox = new OutboxService(ctx.services.db, ctx.clock, { tenantId: T() });
  new NotificationService(ctx.services.db, ctx.clock, outbox, mail, { appBaseUrl: "https://hris.example.test/" }).register(outbox);
  ctx.services.leave.register(outbox);

  instanceId = (await L.request(T(), W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: MON, reason: "Trip (test)" })).workflowInstanceId as string;
  await drain(outbox);
});
afterAll(() => ctx.close());

describe("approval e-mails list the approvers and their history (D268)", () => {
  it("the 1st approver's e-mail: step 1 waits for them, step 2 is expected to go to the manager", async () => {
    const m = await lastTo(W.emp2.userId);
    expect(m.subject).toMatch(/Approval needed/);
    expect(approversBlock(m.text)).toEqual([`Step 1: ${sup} - waiting for a decision`, `Step 2: ${mgr} - next`]);
    expect(m.html).toContain(">Approvers<");
  });

  it("after the 1st approves, the employee's e-mail shows who approved and when, and who it waits for", async () => {
    await WF().approve(T(), W.emp2.userId, instanceId, "Fine by me (test)");
    await drain(outbox);
    const m = await lastTo(W.emp.userId);
    expect(m.subject).toContain(sup);
    const [s1, s2, ...rest] = approversBlock(m.text);
    expect(rest).toHaveLength(0);
    expect(s1).toMatch(new RegExp(`^Step 1: ${sup} - approved .+\\d{4}, \\d{1,2}:\\d{2}`));
    expect(s2).toBe(`Step 2: ${mgr} - waiting for a decision`);
    // the manager, now asked, sees the same history
    expect(approversBlock((await lastTo(W.mgr.userId)).text)).toEqual([s1, s2]);
  });

  it("the final 'approved' e-mail shows both approvals", async () => {
    await WF().approve(T(), W.mgr.userId, instanceId);
    await drain(outbox);
    const m = await lastTo(W.emp.userId);
    expect(m.subject).toMatch(/was approved/);
    const lines = approversBlock(m.text);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(new RegExp(`^Step 1: ${sup} - approved `));
    expect(lines[1]).toMatch(new RegExp(`^Step 2: ${mgr} - approved `));
  });
});
