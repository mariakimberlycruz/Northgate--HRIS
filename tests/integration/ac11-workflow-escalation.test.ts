import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowService } from "@northgate/platform-workflow";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { events, FakeOrg, HOUR, leaveDefinition, newWorkflow, ownerId, publishDefinition, submit } from "./workflow-helpers";

// AC-11: manager absent, SLA exceeded -> escalates per the definition, and it is logged.
// Also: reminders, delegation (date-ranged substitutes), reassignment when an approver leaves, and expiry.
let ctx: TestContext;
let T: TestTenant;
let org: FakeOrg;
let wf: WorkflowService;
let requester: string;
let manager: string;
let director: string;
let hr: string;
let owner: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("wf11");
  org = new FakeOrg();
  wf = newWorkflow(ctx, org);
  requester = (await ctx.addUser(T, "employee")).userId;
  manager = (await ctx.addUser(T, "manager")).userId;
  director = (await ctx.addUser(T, "manager")).userId;
  hr = (await ctx.addUser(T, "hr_admin")).userId;
  owner = await ownerId(ctx, T);
  org.managers.set(requester, manager);
  org.managers.set(manager, director);
  await publishDefinition(ctx, wf, T, leaveDefinition());
});
afterAll(() => ctx.close());

const view = (id: string) => wf.view(T.tenantId, id);
const pending = async (id: string) => (await view(id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId).sort();
const ev = async (topic: string, id: string) => (await events(ctx, T, topic)).filter((e) => e["instanceId"] === id);

describe("AC-11 SLA, reminder and escalation", () => {
  it("reminds at half the SLA, once, then escalates up the manager chain, to HR, to the owner, and finally expires", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    expect(await pending(inst.id)).toEqual([manager]);
    const due = new Date((await view(inst.id)).steps[0]!.dueAt!).getTime();
    expect(due - ctx.clock.now().getTime()).toBe(48 * HOUR);

    expect(await wf.sweep(T.tenantId)).toMatchObject({ reminded: 0, escalated: 0, expired: 0 }); // nothing is due yet

    ctx.clock.advance(24 * HOUR);
    expect(await wf.sweep(T.tenantId)).toMatchObject({ reminded: 1, escalated: 0 });
    expect(await wf.sweep(T.tenantId)).toMatchObject({ reminded: 0, escalated: 0 }); // idempotent: not reminded twice
    const reminders = await ev("workflow.reminder", inst.id);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ stepKey: "mgr", assignees: [manager] });

    ctx.clock.advance(24 * HOUR); // SLA exceeded
    expect(await wf.sweep(T.tenantId)).toMatchObject({ escalated: 1 });
    expect(await wf.sweep(T.tenantId)).toMatchObject({ escalated: 0 }); // idempotent
    let v = await view(inst.id);
    expect(await pending(inst.id)).toEqual([director]);
    expect(v.tasks.find((t) => t.assigneeUserId === manager)!.status).toBe("superseded");
    expect(v.tasks.find((t) => t.assigneeUserId === director)).toMatchObject({ source: "escalation" });
    expect(v.steps[0]).toMatchObject({ status: "active", escalationLevel: 1 });
    const esc = v.actions.find((a) => a.action === "escalate")!;
    expect(esc).toMatchObject({ stepKey: "mgr", actorUserId: null, reason: "sla_exceeded" });
    expect(esc.details).toMatchObject({ from: [manager], to: [director] });
    const escEvents = await ev("workflow.escalated", inst.id);
    expect(escEvents).toHaveLength(1);
    expect(escEvents[0]).toMatchObject({ stepKey: "mgr", to: [director] });
    const audited = (await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='workflow.escalate'`, [T.tenantId, inst.id])).rows;
    expect(audited).toHaveLength(1);

    // the new approver gets a fresh SLA window
    expect(new Date(v.steps[0]!.dueAt!).getTime() - ctx.clock.now().getTime()).toBe(48 * HOUR);

    ctx.clock.advance(48 * HOUR);
    await wf.sweep(T.tenantId);
    expect(await pending(inst.id)).toEqual([hr]); // no manager above the director: HR Admin

    ctx.clock.advance(48 * HOUR);
    await wf.sweep(T.tenantId);
    expect(await pending(inst.id)).toEqual([owner]); // then the tenant owner

    ctx.clock.advance(48 * HOUR);
    expect(await wf.sweep(T.tenantId)).toMatchObject({ expired: 1 });
    v = await view(inst.id);
    expect(v.status).toBe("expired");
    expect(v.steps[0]!.status).toBe("expired");
    expect(v.actions.at(-1)).toMatchObject({ action: "expire", reason: "sla_exceeded" });
    expect(await ev("workflow.expired", inst.id)).toHaveLength(1);
    await expect(wf.approve(T.tenantId, owner, inst.id)).rejects.toMatchObject({ status: 409 });
  });

  it("an escalated approver can approve, and the original approver can no longer", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    ctx.clock.advance(48 * HOUR);
    await wf.sweep(T.tenantId);
    await expect(wf.approve(T.tenantId, manager, inst.id)).rejects.toMatchObject({ status: 403 });
    await wf.approve(T.tenantId, director, inst.id);
    expect((await view(inst.id)).status).toBe("approved");
  });

  it("a step with on_timeout 'expire' expires at the SLA instead of escalating", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "strict", steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 8, on_timeout: "expire" }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "strict", entityType: "strict", requester });
    ctx.clock.advance(8 * HOUR);
    expect(await wf.sweep(T.tenantId)).toMatchObject({ escalated: 0, expired: 1 });
    expect((await view(inst.id)).status).toBe("expired");
  });

  it("a step without an SLA never times out", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "patient", steps: [{ id: "mgr", approver: { type: "direct_manager" } }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "patient", entityType: "patient", requester });
    expect((await view(inst.id)).steps[0]!.dueAt).toBeNull();
    ctx.clock.advance(1000 * HOUR);
    await wf.sweep(T.tenantId);
    expect((await view(inst.id)).status).toBe("in_progress");
    expect(await pending(inst.id)).toEqual([manager]);
  });

  it("escalation skips the requester when the requester sits above the approver", async () => {
    const o = new FakeOrg();
    o.managers.set(requester, manager);
    o.managers.set(manager, requester); // the requester is the approver's own manager
    const wfx = newWorkflow(ctx, o);
    const inst = await submit(ctx, wfx, T, { requester, payload: { days: 3 } });
    ctx.clock.advance(48 * HOUR);
    await wfx.sweep(T.tenantId);
    const p = (await wfx.view(T.tenantId, inst.id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId);
    expect(p).not.toContain(requester);
    expect(p).toEqual([hr]);
  });
});

describe("AC-11 unresolvable and departed approvers", () => {
  it("with no org data the manager step goes to HR Admin immediately, and says why", async () => {
    const wfx = newWorkflow(ctx); // an empty org: nobody has a manager
    const inst = await submit(ctx, wfx, T, { requester, payload: { days: 3 } });
    const v = await wfx.view(T.tenantId, inst.id);
    expect(v.tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId)).toEqual([hr]);
    expect(v.actions.find((a) => a.action === "escalate")).toMatchObject({ reason: "approver_unresolved" });
  });

  it("when the approver's account is disabled mid-flow, the task moves to their manager", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    expect(await pending(inst.id)).toEqual([manager]);
    await ctx.admin.query(`UPDATE app_user SET status='disabled' WHERE id=$1`, [manager]);
    try {
      expect((await wf.sweep(T.tenantId)).reassigned).toBeGreaterThanOrEqual(1); // other open requests of this manager move too
      expect(await pending(inst.id)).toEqual([director]);
      const a = (await view(inst.id)).actions.find((x) => x.action === "reassign")!;
      expect(a).toMatchObject({ stepKey: "mgr", reason: "approver_inactive" });
    } finally {
      await ctx.admin.query(`UPDATE app_user SET status='active' WHERE id=$1`, [manager]);
    }
  });
});

describe("AC-11 delegation", () => {
  const range = (fromH: number, toH: number) => ({ startsAt: new Date(ctx.clock.now().getTime() + fromH * HOUR), endsAt: new Date(ctx.clock.now().getTime() + toH * HOUR) });

  it("a delegate in range receives the task alongside the manager and approves on their behalf", async () => {
    const delegate = (await ctx.addUser(T, "employee")).userId;
    await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: delegate, ...range(-1, 24) });
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    expect(await pending(inst.id)).toEqual([manager, delegate].sort());
    const task = (await view(inst.id)).tasks.find((t) => t.assigneeUserId === delegate)!;
    expect(task).toMatchObject({ source: "delegate", delegatedFromUserId: manager });

    await wf.approve(T.tenantId, delegate, inst.id, "covering for the manager");
    const v = await view(inst.id);
    expect(v.status).toBe("approved");
    expect(v.actions.find((a) => a.action === "approve")).toMatchObject({ actorUserId: delegate, onBehalfOfUserId: manager });
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='workflow.approve'`, [T.tenantId, inst.id])).rows[0];
    expect(audit.after).toMatchObject({ onBehalfOf: manager });
  });

  it("a delegation outside its dates, or revoked, gives nothing", async () => {
    const future = (await ctx.addUser(T, "employee")).userId;
    const past = (await ctx.addUser(T, "employee")).userId;
    const revoked = (await ctx.addUser(T, "employee")).userId;
    await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: future, ...range(10, 20) });
    await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: past, ...range(-20, -10) });
    const d = await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: revoked, ...range(-1, 24) });
    await wf.revokeDelegation(T.tenantId, { userId: manager, canManage: false }, d.id);
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    const p = await pending(inst.id);
    for (const u of [future, past, revoked]) expect(p).not.toContain(u);
  });

  it("a delegation can be limited to one workflow", async () => {
    const delegate = (await ctx.addUser(T, "employee")).userId;
    await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: delegate, workflowKey: "something_else", ...range(-1, 24) });
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    expect(await pending(inst.id)).not.toContain(delegate);
  });

  it("the requester is never made an approver through a delegation", async () => {
    await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: requester, ...range(-1, 24) });
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    expect(await pending(inst.id)).not.toContain(requester);
  });

  it("people manage only their own delegations; a workflow manager may manage anyone's; bad ranges and self-delegation are refused", async () => {
    const other = (await ctx.addUser(T, "employee")).userId;
    const d = await wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: other, ...range(1, 5) });
    await expect(wf.revokeDelegation(T.tenantId, { userId: other, canManage: false }, d.id)).rejects.toMatchObject({ status: 403 });
    await expect(wf.createDelegation(T.tenantId, { userId: other, canManage: false }, { delegatorUserId: manager, delegateUserId: other, ...range(1, 5) })).rejects.toMatchObject({ status: 403 });
    await expect(wf.createDelegation(T.tenantId, { userId: owner, canManage: true }, { delegatorUserId: manager, delegateUserId: other, ...range(1, 5) })).resolves.toBeTruthy();
    await expect(wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: other, ...range(5, 1) })).rejects.toMatchObject({ status: 400 });
    await expect(wf.createDelegation(T.tenantId, { userId: manager, canManage: false }, { delegateUserId: manager, ...range(1, 5) })).rejects.toMatchObject({ status: 400 });
    await wf.revokeDelegation(T.tenantId, { userId: manager, canManage: false }, d.id);
  });
});
