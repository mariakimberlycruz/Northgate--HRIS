import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowService } from "@northgate/platform-workflow";
import { newId } from "@northgate/platform-db";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { FakeOrg, leaveDefinition, newWorkflow, ownerId, publishDefinition, submit } from "./workflow-helpers";

// AC-12: requester is also the approver -> the step is skipped to the next approver. Never self-approval.
let ctx: TestContext;
let T: TestTenant;
let org: FakeOrg;
let wf: WorkflowService;
let employee: string;
let hrA: string;
let hrB: string;
let owner: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("wf12");
  org = new FakeOrg();
  wf = newWorkflow(ctx, org);
  employee = (await ctx.addUser(T, "employee")).userId;
  hrA = (await ctx.addUser(T, "hr_admin")).userId;
  hrB = (await ctx.addUser(T, "hr_admin")).userId;
  owner = await ownerId(ctx, T);
});
afterAll(() => ctx.close());

const view = (id: string) => wf.view(T.tenantId, id);
const pending = async (id: string) => (await view(id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId).sort();

describe("AC-12 no self-approval", () => {
  it("when the requester is the only approver of a step, the step is skipped to the next approver", async () => {
    // an HR Admin files a request whose first step is "HR Admin" and whose second step is "owner"
    await publishDefinition(ctx, wf, T, leaveDefinition({
      key: "hr_then_owner",
      steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }, { id: "owner", approver: { type: "role", role: "owner" } }],
    }));
    // make hrA the only active HR Admin for this check, then restore
    await ctx.admin.query(`UPDATE app_user SET status='disabled' WHERE id=$1`, [hrB]);
    try {
      const inst = await submit(ctx, wf, T, { definitionKey: "hr_then_owner", entityType: "x", requester: hrA });
      const v = await view(inst.id);
      expect(v.steps.map((s) => [s.key, s.status, s.skipReason ?? null])).toEqual([["hr", "skipped", "requester_is_approver"], ["owner", "active", null]]);
      expect(await pending(inst.id)).toEqual([owner]);
      expect(v.actions.map((a) => a.action)).toEqual(["submit", "skip", "activate"]);
      expect(v.actions.find((a) => a.action === "skip")).toMatchObject({ stepKey: "hr", reason: "requester_is_approver" });
      const audited = (await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='workflow.skip'`, [T.tenantId, inst.id])).rows;
      expect(audited).toHaveLength(1);
      await wf.approve(T.tenantId, owner, inst.id);
      expect((await view(inst.id)).status).toBe("approved");
    } finally {
      await ctx.admin.query(`UPDATE app_user SET status='active' WHERE id=$1`, [hrB]);
    }
  });

  it("when the requester is one of several approvers, the others still get the task and the requester does not", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "hr_only", steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "hr_only", entityType: "y", requester: hrA });
    expect(await pending(inst.id)).toEqual([hrB]);
    await expect(wf.approve(T.tenantId, hrA, inst.id)).rejects.toMatchObject({ status: 403 });
    await wf.approve(T.tenantId, hrB, inst.id);
    expect((await view(inst.id)).status).toBe("approved");
  });

  it("a requester who is somehow assigned a task still cannot decide their own request", async () => {
    const inst = await submit(ctx, wf, T, { definitionKey: "hr_only", entityType: "z", requester: hrA });
    const v = await view(inst.id);
    const stepId = (await ctx.admin.query(`SELECT id FROM workflow_step WHERE instance_id=$1 AND step_key='hr'`, [inst.id])).rows[0].id;
    // a bug or a bad data fix puts the requester on the task list: defence in depth must still hold
    await ctx.admin.query(
      `INSERT INTO workflow_task (id, tenant_id, instance_id, step_id, assignee_user_id, source, status) VALUES ($1,$2,$3,$4,$5,'primary','pending')`,
      [newId(), T.tenantId, inst.id, stepId, hrA],
    );
    await expect(wf.approve(T.tenantId, hrA, inst.id)).rejects.toMatchObject({ status: 403, code: "self_approval_forbidden" });
    await expect(wf.reject(T.tenantId, hrA, inst.id, "reject myself")).rejects.toMatchObject({ status: 403, code: "self_approval_forbidden" });
    expect((await view(inst.id)).status).toBe("in_progress");
    expect(v.status).toBe("in_progress");
  });

  it("a request nobody else can approve is refused up front and leaves nothing behind", async () => {
    const solo = await ctx.newTenant("wf12solo"); // only the owner exists
    const soloWf = newWorkflow(ctx);
    const soloOwner = await ownerId(ctx, solo);
    await publishDefinition(ctx, soloWf, solo, leaveDefinition({ key: "owner_only", steps: [{ id: "o", approver: { type: "role", role: "owner" } }] }));
    const entityId = randomUUID();
    await expect(submit(ctx, soloWf, solo, { definitionKey: "owner_only", requester: soloOwner, entityId })).rejects.toMatchObject({ status: 409, code: "no_eligible_approver" });
    expect((await ctx.admin.query(`SELECT 1 FROM workflow_instance WHERE entity_id=$1`, [entityId])).rows).toHaveLength(0);
    expect((await ctx.admin.query(`SELECT 1 FROM outbox WHERE payload->>'entityId'=$1`, [entityId])).rows).toHaveLength(0);
  });

  it("skipping for self-approval can never turn into an approval nobody gave", async () => {
    // two steps, both only the requester: nothing is left to approve, so this must be refused rather than auto-approved
    await publishDefinition(ctx, wf, T, leaveDefinition({
      key: "double_self",
      steps: [{ id: "a", approver: { type: "user", user_id: hrA } }, { id: "b", approver: { type: "user", user_id: hrA } }],
    }));
    await expect(submit(ctx, wf, T, { definitionKey: "double_self", entityType: "d", requester: hrA })).rejects.toMatchObject({ status: 409, code: "no_eligible_approver" });
  });

  it("a named user who is the requester is skipped like any other approver", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({
      key: "named_then_owner",
      steps: [{ id: "a", approver: { type: "user", user_id: employee } }, { id: "b", approver: { type: "role", role: "owner" } }],
    }));
    const inst = await submit(ctx, wf, T, { definitionKey: "named_then_owner", entityType: "n", requester: employee });
    expect((await view(inst.id)).steps.map((s) => s.status)).toEqual(["skipped", "active"]);
    expect(await pending(inst.id)).toEqual([owner]);
  });

  it("a manager who files their own leave goes to the next level, never to themselves", async () => {
    const manager = (await ctx.addUser(T, "manager")).userId;
    const director = (await ctx.addUser(T, "manager")).userId;
    org.managers.set(manager, director);
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "mgr_only", steps: [{ id: "mgr", approver: { type: "direct_manager" } }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "mgr_only", entityType: "m", requester: manager });
    expect(await pending(inst.id)).toEqual([director]);
    // and an org that wrongly makes someone their own manager is caught the same way
    org.managers.set(director, director);
    const inst2 = await submit(ctx, wf, T, { definitionKey: "mgr_only", entityType: "m2", requester: director });
    expect(await pending(inst2.id)).not.toContain(director);
  });

  it("the audit chain still verifies after all of this", async () => {
    expect((await ctx.services.chain.verifyAll()).broken.filter((b) => b.tenantId === T.tenantId)).toEqual([]);
  });
});
