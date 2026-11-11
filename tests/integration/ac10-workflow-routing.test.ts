import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAudit } from "@northgate/platform-db";
import type { WorkflowService } from "@northgate/platform-workflow";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { events, FakeOrg, leaveDefinition, newWorkflow, ownerId, publishDefinition, submit } from "./workflow-helpers";

// AC-10: leave of 6 days with a conditional HR step routes manager then HR, and the history is immutable.
let ctx: TestContext;
let T: TestTenant;
let org: FakeOrg;
let wf: WorkflowService;
let requester: string;
let manager: string;
let hr: string;
let employee2: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("wf10");
  org = new FakeOrg();
  wf = newWorkflow(ctx, org);
  requester = (await ctx.addUser(T, "employee")).userId;
  employee2 = (await ctx.addUser(T, "employee")).userId;
  manager = (await ctx.addUser(T, "manager")).userId;
  hr = (await ctx.addUser(T, "hr_admin")).userId;
  org.managers.set(requester, manager);
  await publishDefinition(ctx, wf, T, leaveDefinition());
});
afterAll(() => ctx.close());

const view = (id: string) => wf.view(T.tenantId, id);
const verbs = async (id: string) => (await view(id)).actions.map((a) => a.action);

describe("AC-10 routing", () => {
  it("a 6-day leave routes manager first, then HR, and approves after both", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 6 } });
    expect(inst.status).toBe("in_progress");

    let v = await view(inst.id);
    expect(v.steps.map((s) => [s.key, s.status])).toEqual([["mgr", "active"], ["hr", "waiting"]]);
    expect(v.tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId)).toEqual([manager]);

    // only the assigned approver can act, and only on the active step
    await expect(wf.approve(T.tenantId, employee2, inst.id)).rejects.toMatchObject({ status: 403 });
    await expect(wf.approve(T.tenantId, hr, inst.id)).rejects.toMatchObject({ status: 403 }); // HR step is not active yet
    expect((await view(inst.id)).status).toBe("in_progress");

    await wf.approve(T.tenantId, manager, inst.id, "ok from me");
    v = await view(inst.id);
    expect(v.status).toBe("in_progress");
    expect(v.steps.map((s) => [s.key, s.status])).toEqual([["mgr", "approved"], ["hr", "active"]]);
    expect(v.tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId)).toEqual([hr]);

    await wf.approve(T.tenantId, hr, inst.id);
    v = await view(inst.id);
    expect(v.status).toBe("approved");
    expect(v.completedAt).not.toBeNull();
    expect(v.steps.map((s) => s.status)).toEqual(["approved", "approved"]);
    expect(await verbs(inst.id)).toEqual(["submit", "activate", "approve", "activate", "approve"]);

    const approved = (await events(ctx, T, "workflow.approved")).filter((e) => e["instanceId"] === inst.id);
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({ requesterUserId: requester, onApprove: "post_leave_ledger", definitionKey: "leave_request", entityType: "leave_request" });
  });

  it("a 3-day leave skips the conditional HR step", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    const v = await view(inst.id);
    expect(v.steps.map((s) => [s.key, s.status, s.skipReason ?? null])).toEqual([["mgr", "active", null], ["hr", "skipped", "condition_false"]]);
    await wf.approve(T.tenantId, manager, inst.id);
    expect((await view(inst.id)).status).toBe("approved");
    expect(await verbs(inst.id)).toEqual(["submit", "skip", "activate", "approve"]);
  });

  it("a rejection ends the request, needs a reason, and never reaches HR", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 8 } });
    await expect(wf.reject(T.tenantId, manager, inst.id, "  ")).rejects.toMatchObject({ status: 400, code: "reason_required" });
    await wf.reject(T.tenantId, manager, inst.id, "Peak season, please move it");
    const v = await view(inst.id);
    expect(v.status).toBe("rejected");
    expect(v.steps.map((s) => s.status)).toEqual(["rejected", "cancelled"]);
    expect(v.actions.at(-1)).toMatchObject({ action: "reject", actorUserId: manager, reason: "Peak season, please move it" });
    const rejected = (await events(ctx, T, "workflow.rejected")).filter((e) => e["instanceId"] === inst.id);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ onReject: "notify_requester", reason: "Peak season, please move it" });
    await expect(wf.approve(T.tenantId, hr, inst.id)).rejects.toMatchObject({ status: 409 });
  });

  it("a decided step cannot be decided again", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    await wf.approve(T.tenantId, manager, inst.id);
    await expect(wf.approve(T.tenantId, manager, inst.id)).rejects.toMatchObject({ status: 409 });
    await expect(wf.reject(T.tenantId, manager, inst.id, "too late")).rejects.toMatchObject({ status: 409 });
  });

  it("two approvers racing on one step: exactly one wins", async () => {
    const hr2 = (await ctx.addUser(T, "hr_admin")).userId;
    const wf2 = newWorkflow(ctx, new FakeOrg()); // no org data: the manager step falls back to HR Admins
    const inst = await submit(ctx, wf2, T, { requester, payload: { days: 3 } });
    const results = await Promise.allSettled([wf2.approve(T.tenantId, hr, inst.id), wf2.approve(T.tenantId, hr2, inst.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 409 });
    expect((await wf2.view(T.tenantId, inst.id)).actions.filter((a) => a.action === "approve")).toHaveLength(1);
  });

  it("the requester or a workflow manager can cancel; nobody else; cancelled requests cannot be approved", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 6 } });
    await expect(wf.cancel(T.tenantId, { userId: employee2, canManage: false }, inst.id, "not mine")).rejects.toMatchObject({ status: 403 });
    await wf.cancel(T.tenantId, { userId: requester, canManage: false }, inst.id, "changed my mind");
    const v = await view(inst.id);
    expect(v.status).toBe("cancelled");
    expect(v.steps.every((s) => s.status === "cancelled")).toBe(true);
    expect(v.tasks.every((t) => t.status !== "pending")).toBe(true);
    expect((await events(ctx, T, "workflow.cancelled")).filter((e) => e["instanceId"] === inst.id)).toHaveLength(1);
    await expect(wf.approve(T.tenantId, manager, inst.id)).rejects.toMatchObject({ status: 409 });
    const inst2 = await submit(ctx, wf, T, { requester });
    await wf.cancel(T.tenantId, { userId: await ownerId(ctx, T), canManage: true }, inst2.id, "admin cleanup");
    expect((await view(inst2.id)).status).toBe("cancelled");
  });

  it("only one open request per entity, but a rejected one can be resubmitted", async () => {
    const entityId = randomUUID();
    const first = await submit(ctx, wf, T, { requester, entityId });
    await expect(submit(ctx, wf, T, { requester, entityId })).rejects.toMatchObject({ status: 409, code: "already_in_flight" });
    await wf.reject(T.tenantId, manager, first.id, "fix the dates");
    const second = await submit(ctx, wf, T, { requester, entityId });
    expect(second.id).not.toBe(first.id);
    expect(second.status).toBe("in_progress");
  });

  it("an instance keeps the definition version it started with", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 6 } });
    const before = await view(inst.id);
    // publish version 2: no HR step at all
    const v2 = await publishDefinition(ctx, wf, T, leaveDefinition({ steps: [{ id: "mgr", approver: { type: "direct_manager" } }] }));
    expect(v2.version).toBeGreaterThan(before.definitionVersion);
    await wf.approve(T.tenantId, manager, inst.id);
    const v = await view(inst.id);
    expect(v.definitionVersion).toBe(before.definitionVersion);
    expect(v.status).toBe("in_progress"); // still needs HR, as version 1 says
    expect(v.steps.map((s) => s.key)).toEqual(["mgr", "hr"]);
    const fresh = await submit(ctx, wf, T, { requester, payload: { days: 6 } });
    expect((await view(fresh.id)).definitionVersion).toBe(v2.version);
    expect((await view(fresh.id)).steps.map((s) => s.key)).toEqual(["mgr"]);
    await publishDefinition(ctx, wf, T, leaveDefinition()); // back to the two-step flow for later tests
  });

  it("fails closed: a condition that cannot be evaluated makes the step required, and says so", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "odd_request", steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.nope > 1" }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "odd_request", entityType: "odd", requester, payload: { days: 1 } });
    const v = await view(inst.id);
    expect(v.steps[0]).toMatchObject({ key: "hr", status: "active" });
    expect(v.actions.map((a) => a.action)).toContain("condition_error");
    expect(v.status).toBe("in_progress");
  });

  it("all steps skipped by conditions means no approval is needed: auto-approved and recorded as such", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "small_request", steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "small_request", entityType: "small", requester, payload: { days: 1 } });
    const v = await view(inst.id);
    expect(v.status).toBe("approved");
    expect(v.actions.map((a) => a.action)).toEqual(["submit", "skip", "auto_approve"]);
    expect((await events(ctx, T, "workflow.approved")).some((e) => e["instanceId"] === inst.id)).toBe(true);
  });

  it("parallel steps are activated together, both must approve, and one rejection ends the request", async () => {
    await publishDefinition(ctx, wf, T, leaveDefinition({
      key: "parallel_request",
      steps: [
        { id: "a", approver: { type: "role", role: "hr_admin" }, parallel_group: "g" },
        { id: "b", approver: { type: "role", role: "owner" }, parallel_group: "g" },
        { id: "c", approver: { type: "role", role: "hr_admin" } },
      ],
    }));
    const owner = await ownerId(ctx, T);
    const inst = await submit(ctx, wf, T, { definitionKey: "parallel_request", entityType: "par", requester });
    let v = await view(inst.id);
    expect(v.steps.map((s) => [s.key, s.status])).toEqual([["a", "active"], ["b", "active"], ["c", "waiting"]]);
    await wf.approve(T.tenantId, hr, inst.id);
    v = await view(inst.id);
    expect(v.steps.map((s) => s.status)).toEqual(["approved", "active", "waiting"]); // c waits for the whole group
    await wf.approve(T.tenantId, owner, inst.id);
    v = await view(inst.id);
    expect(v.steps.map((s) => s.status)).toEqual(["approved", "approved", "active"]);
    await wf.approve(T.tenantId, hr, inst.id);
    expect((await view(inst.id)).status).toBe("approved");

    const inst2 = await submit(ctx, wf, T, { definitionKey: "parallel_request", entityType: "par", requester });
    await wf.reject(T.tenantId, owner, inst2.id, "no");
    v = await view(inst2.id);
    expect(v.status).toBe("rejected");
    expect(v.steps.map((s) => s.status)).toEqual(["cancelled", "rejected", "cancelled"]);
  });
});

describe("AC-10 history is immutable and audited", () => {
  it("workflow_action rows cannot be changed or removed by anyone", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 3 } });
    await wf.approve(T.tenantId, manager, inst.id);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE workflow_action SET reason='x'`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`DELETE FROM workflow_action`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.admin.query(`UPDATE workflow_action SET reason='x' WHERE instance_id=$1`, [inst.id])).rejects.toThrow(/append-only/i);
    await expect(ctx.admin.query(`DELETE FROM workflow_action WHERE instance_id=$1`, [inst.id])).rejects.toThrow(/append-only/i);
  });

  it("every transition is also in the hash-chained audit log, and the chain verifies", async () => {
    const inst = await submit(ctx, wf, T, { requester, payload: { days: 6 } });
    await wf.approve(T.tenantId, manager, inst.id);
    await wf.reject(T.tenantId, hr, inst.id, "no");
    const audit = (await ctx.admin.query(`SELECT action, actor_user_id FROM audit_log WHERE tenant_id=$1 AND entity='workflow_instance' AND entity_id=$2 ORDER BY seq`, [T.tenantId, inst.id])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["workflow.submit", "workflow.approve", "workflow.reject"]));
    expect(audit.find((a) => a.action === "workflow.approve")!.actor_user_id).toBe(manager);
    expect((await ctx.services.chain.verifyAll()).broken.filter((b) => b.tenantId === T.tenantId)).toEqual([]);
  });

  it("a request and its audit rows commit together: a failed caller transaction leaves nothing behind", async () => {
    const entityId = randomUUID();
    await expect(
      ctx.services.db.withTenant(T.tenantId, async (tx) => {
        await wf.submit(tx, { tenantId: T.tenantId, definitionKey: "leave_request", entityType: "leave_request", entityId, requesterUserId: requester, payload: { days: 6 } });
        await recordAudit(tx, { tenantId: T.tenantId, action: "leave.filed", entity: "leave_request", entityId, occurredAt: ctx.clock.now() });
        throw new Error("leave booking failed after submit");
      }),
    ).rejects.toThrow(/leave booking failed/);
    expect((await ctx.admin.query(`SELECT 1 FROM workflow_instance WHERE entity_id=$1`, [entityId])).rows).toHaveLength(0);
    expect((await ctx.admin.query(`SELECT 1 FROM outbox WHERE payload->>'entityId'=$1`, [entityId])).rows).toHaveLength(0);
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE entity_id=$1`, [entityId])).rows).toHaveLength(0);
  });
});

describe("definitions", () => {
  it("are versioned: new versions are drafts, publishing retires the previous one, published ones are immutable", async () => {
    const actor = await ownerId(ctx, T);
    const d1 = await wf.createDefinition(T.tenantId, actor, leaveDefinition({ key: "versioned" }));
    expect(d1).toMatchObject({ version: 1, status: "draft" });
    const edited = await wf.updateDraft(T.tenantId, actor, d1.id, leaveDefinition({ key: "versioned", on_approve: "other_hook" }));
    expect(edited.status).toBe("draft");
    await wf.publish(T.tenantId, actor, d1.id);
    await expect(wf.updateDraft(T.tenantId, actor, d1.id, leaveDefinition({ key: "versioned" }))).rejects.toMatchObject({ status: 409 });
    await expect(ctx.admin.query(`UPDATE workflow_definition SET definition='{}' WHERE id=$1`, [d1.id])).rejects.toThrow(/published|immutable/i);

    const d2 = await wf.createDefinition(T.tenantId, actor, leaveDefinition({ key: "versioned" }));
    expect(d2.version).toBe(2);
    await wf.publish(T.tenantId, actor, d2.id);
    const list = await wf.listDefinitions(T.tenantId, "versioned");
    expect(list.map((d) => [d.version, d.status])).toEqual([[2, "published"], [1, "retired"]]);
  });

  it("are checked when saved: an unknown role is refused", async () => {
    const actor = await ownerId(ctx, T);
    await expect(
      wf.createDefinition(T.tenantId, actor, leaveDefinition({ key: "badrole", steps: [{ id: "x", approver: { type: "role", role: "wizard" } }] })),
    ).rejects.toMatchObject({ status: 400, code: "invalid_definition" });
  });

  it("cannot start a request from an unpublished or unknown definition", async () => {
    const actor = await ownerId(ctx, T);
    await wf.createDefinition(T.tenantId, actor, leaveDefinition({ key: "only_draft" }));
    await expect(submit(ctx, wf, T, { definitionKey: "only_draft", requester })).rejects.toMatchObject({ status: 404 });
    await expect(submit(ctx, wf, T, { definitionKey: "does_not_exist", requester })).rejects.toMatchObject({ status: 404 });
  });

  it("are private to their tenant", async () => {
    const other = await ctx.newTenant("wf10b");
    expect(await wf.listDefinitions(other.tenantId)).toEqual([]);
    await expect(submit(ctx, wf, other, { requester })).rejects.toMatchObject({ status: 404 }); // tenant A's definition is invisible
  });
});
