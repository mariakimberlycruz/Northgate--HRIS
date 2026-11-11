import { randomUUID } from "node:crypto";
import { WorkflowService, type InstanceView, type OrgResolver } from "@northgate/platform-workflow";
import type { Tx } from "@northgate/platform-db";
import type { TestContext, TestTenant } from "./harness";

/** Org data does not exist until Block 6, so tests supply the manager chain through the OrgResolver port. */
export class FakeOrg implements OrgResolver {
  readonly managers = new Map<string, string>();
  readonly deptHeads = new Map<string, string>();
  async managerOf(_tx: Tx, userId: string, level: number): Promise<string | null> {
    let cur = userId;
    for (let i = 0; i < level; i++) {
      const next = this.managers.get(cur);
      if (!next) return null;
      cur = next;
    }
    return cur;
  }
  async departmentHeadOf(_tx: Tx, userId: string): Promise<string | null> {
    return this.deptHeads.get(userId) ?? null;
  }
}

export const mgrStep = { id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" };
export const hrStep = { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" };

export const leaveDefinition = (over: Record<string, unknown> = {}) => ({
  key: "leave_request",
  steps: [mgrStep, hrStep],
  on_approve: "post_leave_ledger",
  on_reject: "notify_requester",
  ...over,
});

export async function ownerId(ctx: TestContext, t: TestTenant): Promise<string> {
  const r = await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 AND lower(email)=lower($2)`, [t.tenantId, t.owner.email]);
  return r.rows[0].id as string;
}

export function newWorkflow(ctx: TestContext, org: OrgResolver = new FakeOrg()): WorkflowService {
  return new WorkflowService(ctx.services.db, ctx.clock, ctx.services.outbox, org);
}

/** Creates and publishes a definition as the tenant owner. */
export async function publishDefinition(ctx: TestContext, wf: WorkflowService, t: TestTenant, def: unknown): Promise<{ id: string; version: number }> {
  const actor = await ownerId(ctx, t);
  const draft = await wf.createDefinition(t.tenantId, actor, def);
  const pub = await wf.publish(t.tenantId, actor, draft.id);
  return { id: pub.id, version: pub.version };
}

export interface SubmitArgs {
  definitionKey?: string;
  requester: string;
  payload?: Record<string, unknown>;
  entityType?: string;
  entityId?: string;
}

export function submit(ctx: TestContext, wf: WorkflowService, t: TestTenant, a: SubmitArgs): Promise<InstanceView> {
  return ctx.services.db.withTenant(t.tenantId, (tx) =>
    wf.submit(tx, {
      tenantId: t.tenantId,
      definitionKey: a.definitionKey ?? "leave_request",
      entityType: a.entityType ?? "leave_request",
      entityId: a.entityId ?? randomUUID(),
      requesterUserId: a.requester,
      payload: a.payload ?? { days: 6 },
    }),
  );
}

export async function events(ctx: TestContext, t: TestTenant, topic: string): Promise<Array<Record<string, any>>> {
  const r = await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id=$1 AND topic=$2 ORDER BY created_at, id`, [t.tenantId, topic]);
  return r.rows.map((x) => x.payload as Record<string, any>);
}

export const HOUR = 3600_000;
