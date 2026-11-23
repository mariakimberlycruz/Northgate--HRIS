import { newId, isUuid, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import type { OutboxService } from "@northgate/platform-jobs";
import { evaluateCondition, ExpressionError } from "@northgate/platform-rules";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { planSteps, validateDefinition, type ApproverRule, type StepDef, type WorkflowDefinition } from "./definition.js";
import { noOrgResolver, type OrgResolver } from "./org.js";

type Row = Record<string, any>;
/** A step's approver as stored on a request: a definition rule, or one person in the requester's chain (D242). */
type StepRule = ApproverRule | { type: "chain"; user_id: string; position: number };

export type InstanceStatus = "pending" | "in_progress" | "approved" | "rejected" | "cancelled" | "expired";
type Stage = "primary" | "manager" | "hr" | "owner";
type ActionName =
  | "submit" | "activate" | "approve" | "reject" | "cancel" | "skip" | "escalate"
  | "reassign" | "remind" | "expire" | "condition_error" | "auto_approve" | "change_decision";

/** One request this person decided (D223). `lastDecisionMine`: they made the final decision, so they may change it while its day is ahead. */
export interface DecisionSummary {
  instanceId: string;
  definitionKey: string;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  status: InstanceStatus;
  myAction: "approve" | "reject" | "change_decision";
  myComment: string | null;
  decidedAt: string;
  lastDecisionMine: boolean;
  changed: boolean;
  outcomeReason: string | null;
}

export interface DefinitionSummary {
  id: string;
  key: string;
  version: number;
  status: "draft" | "published" | "retired";
}
export interface StepView {
  key: string;
  position: number;
  status: string;
  skipReason: string | null;
  parallelGroup: string | null;
  escalationLevel: number;
  dueAt: string | null;
  /** Who decided the step, and when (D264). */
  decidedBy: string | null;
  decidedAt: string | null;
  /**
   * The people on the step (D264): who decided it, who it is waiting for now (with delegates), or, for a step not started yet, who it
   * is expected to go to under today's rules (`expected`). Empty when nobody is known yet (it then goes up the line or to HR).
   */
  people: Array<{ userId: string; name: string }>;
  expected: boolean;
}
export interface TaskView {
  id: string;
  stepKey: string;
  assigneeUserId: string;
  source: string;
  status: string;
  delegatedFromUserId: string | null;
}
export interface ActionView {
  action: string;
  stepKey: string | null;
  actorUserId: string | null;
  onBehalfOfUserId: string | null;
  reason: string | null;
  details: Record<string, unknown>;
  instanceStatus: string;
  occurredAt: string;
}
export interface InstanceView {
  id: string;
  status: InstanceStatus;
  definitionKey: string;
  definitionVersion: number;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  completedAt: string | null;
  steps: StepView[];
  tasks: TaskView[];
  actions: ActionView[];
}
export interface TaskSummary {
  taskId: string;
  instanceId: string;
  definitionKey: string;
  stepKey: string;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  dueAt: string | null;
  source: string;
  delegatedFromUserId: string | null;
}
export interface SubmitInput {
  tenantId: string;
  definitionKey: string;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  /** The data conditions are evaluated against (request.days ...). Ids and non-sensitive values only. */
  payload: Record<string, unknown>;
}
export interface Actor {
  userId: string;
  /** Holds workflow.manage for this tenant. */
  canManage: boolean;
}
export interface DelegationInput {
  delegatorUserId?: string | undefined;
  delegateUserId: string;
  startsAt: Date | string;
  endsAt: Date | string;
  workflowKey?: string | null | undefined;
}
export interface DelegationView {
  id: string;
  delegatorUserId: string;
  delegateUserId: string;
  workflowKey: string | null;
  startsAt: string;
  endsAt: string;
}
export interface SweepResult {
  reminded: number;
  escalated: number;
  expired: number;
  reassigned: number;
}

interface Ctx {
  tx: Tx;
  tenantId: string;
  now: Date;
}
interface Inst {
  id: string;
  definitionId: string;
  definitionKey: string;
  definitionVersion: number;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  status: InstanceStatus;
}
interface Next {
  users: string[];
  stage: Stage;
  anchor: string | null;
}

const TERMINAL = new Set<string>(["approved", "rejected", "cancelled", "expired"]);
const iso = (d: unknown): string | null => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const HOUR = 3_600_000;

export class WorkflowService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: OutboxService,
    private readonly org: OrgResolver = noOrgResolver,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Definitions
  // ---------------------------------------------------------------------------------------------------------------

  async createDefinition(tenantId: string, actorUserId: string, input: unknown): Promise<DefinitionSummary> {
    const def = validateDefinition(input);
    return this.db.withTenant(tenantId, async (tx) => {
      await this.checkRefs(tx, def);
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 11))`, [`${tenantId}:${def.key}`]);
      const [v] = await tx.query(`SELECT COALESCE(max(version), 0) + 1 AS v FROM workflow_definition WHERE key = $1`, [def.key]);
      const id = newId();
      const version = Number(v!["v"]);
      await tx.query(
        `INSERT INTO workflow_definition (id, tenant_id, key, version, status, definition, created_by) VALUES ($1,$2,$3,$4,'draft',$5,$6)`,
        [id, tenantId, def.key, version, JSON.stringify(def), actorUserId],
      );
      await recordAudit(tx, {
        tenantId, action: "workflow_definition.create", entity: "workflow_definition", entityId: id, actorUserId,
        after: { key: def.key, version }, occurredAt: this.clock.now(),
      });
      return { id, key: def.key, version, status: "draft" as const };
    });
  }

  async updateDraft(tenantId: string, actorUserId: string, id: string, input: unknown): Promise<DefinitionSummary> {
    if (!isUuid(id)) throw notFound("Workflow definition");
    return this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT id, key, version, status FROM workflow_definition WHERE id = $1 FOR UPDATE`, [id]);
      if (!row) throw notFound("Workflow definition");
      if (row["status"] !== "draft") throw new DomainError(409, "definition_not_draft", "Only a draft can be edited. Create a new version instead.");
      const def = validateDefinition(input);
      if (def.key !== row["key"]) throw new DomainError(400, "invalid_definition", "The key of a definition cannot be changed.");
      await this.checkRefs(tx, def);
      await tx.query(`UPDATE workflow_definition SET definition = $2, updated_by = $3 WHERE id = $1`, [id, JSON.stringify(def), actorUserId]);
      await recordAudit(tx, {
        tenantId, action: "workflow_definition.update", entity: "workflow_definition", entityId: id, actorUserId,
        after: { key: def.key, version: row["version"] }, occurredAt: this.clock.now(),
      });
      return { id, key: def.key, version: row["version"], status: "draft" as const };
    });
  }

  async publish(tenantId: string, actorUserId: string, id: string): Promise<DefinitionSummary> {
    if (!isUuid(id)) throw notFound("Workflow definition");
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT id, key, version, status FROM workflow_definition WHERE id = $1 FOR UPDATE`, [id]);
      if (!row) throw notFound("Workflow definition");
      if (row["status"] !== "draft") throw new DomainError(409, "definition_not_draft", "Only a draft can be published.");
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 11))`, [`${tenantId}:${row["key"]}`]);
      await tx.query(`UPDATE workflow_definition SET status = 'retired' WHERE key = $1 AND status = 'published'`, [row["key"]]);
      await tx.query(`UPDATE workflow_definition SET status = 'published', published_at = $2, published_by = $3 WHERE id = $1`, [id, now, actorUserId]);
      await recordAudit(tx, {
        tenantId, action: "workflow_definition.publish", entity: "workflow_definition", entityId: id, actorUserId,
        after: { key: row["key"], version: row["version"] }, occurredAt: now,
      });
      return { id, key: row["key"], version: row["version"], status: "published" as const };
    });
  }

  async listDefinitions(tenantId: string, key?: string): Promise<DefinitionSummary[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT id, key, version, status FROM workflow_definition WHERE deleted_at IS NULL ${key ? "AND key = $1" : ""} ORDER BY key, version DESC`,
        key ? [key] : [],
      ),
    );
    return rows.map((r) => ({ id: r["id"], key: r["key"], version: r["version"], status: r["status"] }));
  }

  async getDefinition(tenantId: string, id: string): Promise<DefinitionSummary & { definition: WorkflowDefinition }> {
    if (!isUuid(id)) throw notFound("Workflow definition");
    const [r] = await this.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT id, key, version, status, definition FROM workflow_definition WHERE id = $1 AND deleted_at IS NULL`, [id]),
    );
    if (!r) throw notFound("Workflow definition");
    return { id: r["id"], key: r["key"], version: r["version"], status: r["status"], definition: r["definition"] };
  }

  private async checkRefs(tx: Tx, def: WorkflowDefinition): Promise<void> {
    for (const s of def.steps) {
      if (s.approver.type === "role") {
        const r = await tx.query(`SELECT 1 FROM role WHERE key = $1 AND deleted_at IS NULL`, [s.approver.role]);
        if (r.length === 0) throw new DomainError(400, "invalid_definition", `Invalid workflow definition: step "${s.id}" uses an unknown role "${s.approver.role}"`);
      } else if (s.approver.type === "user") {
        const r = await tx.query(`SELECT 1 FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [s.approver.user_id]);
        if (r.length === 0) throw new DomainError(400, "invalid_definition", `Invalid workflow definition: step "${s.id}" names a user that does not exist`);
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Starting a request. Runs in the CALLER's transaction: the request, its history, its audit rows and its outbox
  // events commit together with the business change that asked for approval, or not at all.
  // ---------------------------------------------------------------------------------------------------------------

  async submit(tx: Tx, input: SubmitInput): Promise<InstanceView> {
    const c: Ctx = { tx, tenantId: input.tenantId, now: this.clock.now() };
    if (!isUuid(input.entityId) || !isUuid(input.requesterUserId)) throw new DomainError(400, "validation_error", "entityId and requesterUserId must be UUIDs.");
    if (input.entityType.trim().length === 0 || input.entityType.length > 64) throw new DomainError(400, "validation_error", "entityType is required (at most 64 characters).");
    if (JSON.stringify(input.payload).length > 20_000) throw new DomainError(400, "validation_error", "The request payload is too large.");

    const [defRow] = await tx.query(`SELECT id, version, definition FROM workflow_definition WHERE key = $1 AND status = 'published'`, [input.definitionKey]);
    if (!defRow) throw notFound("Published workflow definition");
    const def = defRow["definition"] as WorkflowDefinition;

    const [req] = await tx.query(`SELECT status FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [input.requesterUserId]);
    if (!req || req["status"] !== "active") throw new DomainError(400, "validation_error", "The requester is not an active user of this tenant.");

    const open = await tx.query(
      `SELECT 1 FROM workflow_instance WHERE entity_type = $1 AND entity_id = $2 AND status IN ('pending','in_progress')`,
      [input.entityType, input.entityId],
    );
    if (open.length > 0) throw new DomainError(409, "already_in_flight", "This request already has an approval in progress.");

    const inst: Inst = {
      id: newId(), definitionId: defRow["id"], definitionKey: input.definitionKey, definitionVersion: defRow["version"],
      entityType: input.entityType, entityId: input.entityId, requesterUserId: input.requesterUserId, status: "pending",
    };
    await tx.query("SAVEPOINT wf_instance");
    try {
      await tx.query(
        `INSERT INTO workflow_instance (id, tenant_id, definition_id, definition_key, definition_version, entity_type, entity_id, requester_user_id, payload, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$8)`,
        [inst.id, c.tenantId, inst.definitionId, inst.definitionKey, inst.definitionVersion, inst.entityType, inst.entityId, inst.requesterUserId, JSON.stringify(input.payload)],
      );
      await tx.query("RELEASE SAVEPOINT wf_instance");
    } catch (err) {
      await tx.query("ROLLBACK TO SAVEPOINT wf_instance");
      if ((err as { code?: string }).code === "23505") throw new DomainError(409, "already_in_flight", "This request already has an approval in progress.");
      throw err;
    }

    await this.act(c, inst, { action: "submit", actor: input.requesterUserId, details: { definitionVersion: inst.definitionVersion } });

    // Conditions are evaluated once, here, against the request as submitted, so routing is reproducible.
    const vars = { request: input.payload };
    // the requester's approvers in order (D242): two or more turn a "direct manager" step into one step per person, one after the other
    const chain = await this.chainFor(tx, input.requesterUserId, input.definitionKey);
    // each condition once, against the request as submitted; one that cannot be evaluated keeps its step (fail closed)
    const conditions = new Map<StepDef, { required: boolean; error: string | null }>();
    for (const s of def.steps) {
      let required = true;
      let error: string | null = null;
      if (s.condition !== undefined) {
        try {
          required = evaluateCondition(s.condition, vars);
        } catch (e) {
          if (!(e instanceof ExpressionError)) throw e;
          required = true;
          error = e.message;
        }
      }
      conditions.set(s, { required, error });
    }
    // named approvers in place of manager and level steps (D242, D260), worked out the same way as the approval tree
    let position = 0;
    for (const { step: s, mode } of planSteps(def.steps, chain.length, (x) => conditions.get(x)!.required)) {
      const { required, error: conditionError } = conditions.get(s)!;
      const rules: Array<{ key: string; approver: StepRule }> = mode === "chain"
        ? chain.map((user_id, i) => ({ key: i === 0 ? s.id : `${s.id}_${i + 1}`, approver: { type: "chain", user_id, position: i + 1 } }))
        : [{ key: s.id, approver: s.approver }];
      const skipReason = !required ? "condition_false" : mode === "named_instead" ? "named_approvers" : null;
      for (const r of rules) {
        await tx.query(
          `INSERT INTO workflow_step (id, tenant_id, instance_id, step_key, position, parallel_group, approver, sla_hours, on_timeout, status, skip_reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [newId(), c.tenantId, inst.id, r.key, position++, s.parallel_group ?? null, JSON.stringify(r.approver), s.sla_hours ?? null, s.on_timeout,
           skipReason ? "skipped" : "waiting", skipReason],
        );
      }
      if (conditionError) await this.act(c, inst, { action: "condition_error", stepKey: s.id, reason: conditionError, details: { condition: s.condition } });
      if (!required) await this.act(c, inst, { action: "skip", stepKey: s.id, reason: "condition_false", details: { condition: s.condition } });
      else if (mode === "named_instead") await this.act(c, inst, { action: "skip", stepKey: s.id, reason: "named_approvers" });
    }

    await this.advance(c, inst, true);
    return this.viewIn(c, inst.id);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Decisions
  // ---------------------------------------------------------------------------------------------------------------

  async approve(tenantId: string, actorUserId: string, instanceId: string, comment?: string): Promise<{ id: string; status: InstanceStatus }> {
    return this.decide(tenantId, actorUserId, instanceId, "approve", comment);
  }

  async reject(tenantId: string, actorUserId: string, instanceId: string, reason?: string): Promise<{ id: string; status: InstanceStatus }> {
    return this.decide(tenantId, actorUserId, instanceId, "reject", reason);
  }

  private async decide(tenantId: string, actorUserId: string, instanceId: string, kind: "approve" | "reject", text?: string) {
    if (!isUuid(instanceId)) throw notFound("Request");
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const c: Ctx = { tx, tenantId, now };
      const inst = await this.lockInstance(c, instanceId);
      const note = text?.trim() ?? "";
      if (kind === "reject" && note.length === 0) throw new DomainError(400, "reason_required", "A reason is required to reject a request.");
      if (TERMINAL.has(inst.status)) throw new DomainError(409, "not_open", `This request is already ${inst.status}.`);
      if (actorUserId === inst.requesterUserId) throw new DomainError(403, "self_approval_forbidden", "You cannot decide your own request.");

      const [task] = await tx.query(
        `SELECT t.id, t.source, t.delegated_from_user_id, s.id AS step_id, s.step_key
           FROM workflow_task t JOIN workflow_step s ON s.id = t.step_id
          WHERE t.instance_id = $1 AND t.assignee_user_id = $2 AND t.status = 'pending' AND s.status = 'active'
          ORDER BY t.id LIMIT 1`,
        [instanceId, actorUserId],
      );
      if (!task) throw forbidden("This request is not waiting for your decision.");

      const onBehalfOf = task["source"] === "delegate" ? (task["delegated_from_user_id"] as string) : null;
      await tx.query(
        `UPDATE workflow_step SET status = $2, decided_by = $3, decided_at = $4, decision_comment = $5 WHERE id = $1`,
        [task["step_id"], kind === "approve" ? "approved" : "rejected", actorUserId, now, note || null],
      );
      await tx.query(`UPDATE workflow_task SET status = 'done' WHERE id = $1`, [task["id"]]);
      await tx.query(`UPDATE workflow_task SET status = 'superseded' WHERE step_id = $1 AND status = 'pending'`, [task["step_id"]]);

      if (kind === "reject") {
        await this.complete(c, inst, "rejected", note, actorUserId);
        await this.act(c, inst, { action: "reject", stepKey: task["step_key"], actor: actorUserId, onBehalfOf, reason: note });
      } else {
        await this.act(c, inst, { action: "approve", stepKey: task["step_key"], actor: actorUserId, onBehalfOf, reason: note || null });
        await this.advance(c, inst, false);
        // D264: still open after this approval: tell the employee who approved and who it now waits for (the final outcome has its own notice)
        if (!TERMINAL.has(inst.status)) {
          const next = await tx.query(
            `SELECT DISTINCT t.assignee_user_id FROM workflow_task t JOIN workflow_step s ON s.id = t.step_id
              WHERE t.instance_id = $1 AND t.status = 'pending' AND s.status = 'active' ORDER BY t.assignee_user_id`,
            [inst.id],
          );
          await this.event(c, inst, "workflow.step_approved", {
            stepKey: task["step_key"], decidedBy: actorUserId, onBehalfOf, nextApprovers: next.map((r) => r["assignee_user_id"] as string),
          }, `step_approved:${task["step_id"]}`);
        }
      }
      return { id: inst.id, status: inst.status };
    });
  }

  async cancel(tenantId: string, actor: Actor, instanceId: string, reason?: string): Promise<{ id: string; status: InstanceStatus }> {
    if (!isUuid(instanceId)) throw notFound("Request");
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const c: Ctx = { tx, tenantId, now };
      const inst = await this.lockInstance(c, instanceId);
      if (actor.userId !== inst.requesterUserId && !actor.canManage) throw forbidden("Only the requester or a workflow manager can cancel a request.");
      if (TERMINAL.has(inst.status)) throw new DomainError(409, "not_open", `This request is already ${inst.status}.`);
      await this.complete(c, inst, "cancelled", reason?.trim() || null, actor.userId);
      await this.act(c, inst, { action: "cancel", actor: actor.userId, reason: reason?.trim() || null });
      return { id: inst.id, status: inst.status };
    });
  }

  /**
   * Changes the final decision of a finished request (D223), inside the caller's transaction: the leave or attendance service has checked
   * that the request's day is still ahead and applies the effect (balance, status) in the same transaction. Only the person who made the
   * last decision may change it, with a reason; a declined request that still needed later approvers cannot simply become approved.
   * The original decision stays in the history; the change is one more entry, and the requester is told as for any decision.
   */
  async changeDecisionIn(tx: Tx, tenantId: string, actorUserId: string, instanceId: string, to: "approved" | "rejected", reason: string): Promise<{ from: string; to: string }> {
    if (!isUuid(instanceId)) throw notFound("Request");
    const note = reason.trim();
    if (note.length === 0) throw new DomainError(400, "reason_required", "Give a reason for changing the decision.");
    const c: Ctx = { tx, tenantId, now: this.clock.now() };
    const inst = await this.lockInstance(c, instanceId);
    const from = inst.status;
    if (from !== "approved" && from !== "rejected") throw new DomainError(409, "not_decided", `Only an approved or declined request can be changed; this one is ${from}.`);
    if (from === to) throw new DomainError(409, "same_decision", `This request is already ${to === "approved" ? "approved" : "declined"}.`);
    const [last] = await tx.query(
      `SELECT actor_user_id, on_behalf_of_user_id FROM workflow_action WHERE instance_id = $1 AND action IN ('approve','reject','change_decision','auto_approve')
        ORDER BY occurred_at DESC, id DESC LIMIT 1`, [instanceId]);
    if (!last || (last["actor_user_id"] !== actorUserId && last["on_behalf_of_user_id"] !== actorUserId)) throw forbidden("Only the person who made the decision can change it.");
    const [step] = await tx.query(`SELECT id, step_key, position FROM workflow_step WHERE instance_id = $1 AND status IN ('approved','rejected') ORDER BY position DESC, step_key DESC LIMIT 1`, [instanceId]);
    if (to === "approved" && step) {
      const [later] = await tx.query(`SELECT 1 FROM workflow_step WHERE instance_id = $1 AND position > $2 AND status = 'cancelled' LIMIT 1`, [instanceId, step["position"]]);
      if (later) throw new DomainError(409, "needs_more_approvers", "Other approvers still had to decide on this request after you. Ask the employee to file it again.");
    }
    if (step) {
      await tx.query(`UPDATE workflow_step SET status = $2, decided_by = $3, decided_at = $4, decision_comment = $5 WHERE id = $1`, [step["id"], to, actorUserId, c.now, note]);
    }
    await tx.query(`UPDATE workflow_instance SET status = $2, completed_at = $3, outcome_reason = $4 WHERE id = $1`, [inst.id, to, c.now, note]);
    inst.status = to;
    await this.act(c, inst, { action: "change_decision", ...(step ? { stepKey: step["step_key"] as string } : {}), actor: actorUserId, reason: note, details: { from, to } });
    // the requester hears about it like any decision; a new key each time, so a second change is not swallowed as a duplicate
    await this.event(c, inst, `workflow.${to}`, { reason: note, decidedBy: actorUserId, changed: true }, `${to}:${inst.id}:changed:${c.now.getTime()}`);
    return { from, to };
  }

  /** The requests this person decided (approved, declined, or changed), newest first, with whether they made the last decision (D223). */
  async myDecisions(tenantId: string, userId: string, limit = 100): Promise<DecisionSummary[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `WITH mine AS (
           SELECT DISTINCT ON (a.instance_id) a.instance_id, a.action, a.reason, a.occurred_at
             FROM workflow_action a
            WHERE (a.actor_user_id = $1 OR a.on_behalf_of_user_id = $1) AND a.action IN ('approve','reject','change_decision')
            ORDER BY a.instance_id, a.occurred_at DESC, a.id DESC),
         last AS (
           SELECT DISTINCT ON (a.instance_id) a.instance_id, a.actor_user_id, a.on_behalf_of_user_id
             FROM workflow_action a JOIN mine m ON m.instance_id = a.instance_id
            WHERE a.action IN ('approve','reject','change_decision','auto_approve')
            ORDER BY a.instance_id, a.occurred_at DESC, a.id DESC)
         SELECT i.id, i.definition_key, i.entity_type, i.entity_id, i.requester_user_id, i.status, i.outcome_reason, m.action, m.reason, m.occurred_at,
                (l.actor_user_id = $1 OR l.on_behalf_of_user_id = $1) AS last_mine,
                EXISTS (SELECT 1 FROM workflow_action x WHERE x.instance_id = i.id AND x.action = 'change_decision') AS changed
           FROM mine m JOIN workflow_instance i ON i.id = m.instance_id LEFT JOIN last l ON l.instance_id = i.id
          ORDER BY m.occurred_at DESC LIMIT $2`,
        [userId, Math.min(Math.max(limit, 1), 500)],
      );
      return rows.map((r) => ({
        instanceId: r["id"], definitionKey: r["definition_key"], entityType: r["entity_type"], entityId: r["entity_id"], requesterUserId: r["requester_user_id"],
        status: r["status"], myAction: r["action"], myComment: r["reason"] ?? null, decidedAt: iso(r["occurred_at"])!, lastDecisionMine: r["last_mine"] === true,
        changed: r["changed"] === true, outcomeReason: r["outcome_reason"] ?? null,
      }));
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------------------------------------------

  async view(tenantId: string, instanceId: string): Promise<InstanceView> {
    if (!isUuid(instanceId)) throw notFound("Request");
    return this.db.withTenant(tenantId, (tx) => this.viewIn({ tx, tenantId, now: this.clock.now() }, instanceId));
  }

  private async viewIn(c: Ctx, instanceId: string): Promise<InstanceView> {
    const [i] = await c.tx.query(`SELECT * FROM workflow_instance WHERE id = $1`, [instanceId]);
    if (!i) throw notFound("Request");
    const steps = await c.tx.query(`SELECT * FROM workflow_step WHERE instance_id = $1 ORDER BY position, step_key`, [instanceId]);
    const tasks = await c.tx.query(
      `SELECT t.*, s.step_key FROM workflow_task t JOIN workflow_step s ON s.id = t.step_id WHERE t.instance_id = $1 ORDER BY t.id`,
      [instanceId],
    );
    const actions = await c.tx.query(`SELECT * FROM workflow_action WHERE instance_id = $1 ORDER BY id`, [instanceId]);
    const stepPeople = await this.stepPeople(c, { requesterUserId: i["requester_user_id"], definitionKey: i["definition_key"], status: i["status"] }, steps, tasks);
    const names = await this.namesOf(c.tx, [...new Set([...stepPeople.values()].flatMap((p) => p.ids))]);
    return {
      id: i["id"], status: i["status"], definitionKey: i["definition_key"], definitionVersion: i["definition_version"],
      entityType: i["entity_type"], entityId: i["entity_id"], requesterUserId: i["requester_user_id"], completedAt: iso(i["completed_at"]),
      steps: steps.map((s) => {
        const p = stepPeople.get(s["id"]);
        return {
          key: s["step_key"], position: s["position"], status: s["status"], skipReason: s["skip_reason"], parallelGroup: s["parallel_group"],
          escalationLevel: s["escalation_level"], dueAt: iso(s["due_at"]),
          decidedBy: s["decided_by"] ?? null, decidedAt: iso(s["decided_at"]),
          people: (p?.ids ?? []).map((u) => ({ userId: u, name: names.get(u) ?? "Someone" })), expected: p?.expected ?? false,
        };
      }),
      tasks: tasks.map((t) => ({
        id: t["id"], stepKey: t["step_key"], assigneeUserId: t["assignee_user_id"], source: t["source"], status: t["status"],
        delegatedFromUserId: t["delegated_from_user_id"],
      })),
      actions: actions.map((a) => ({
        action: a["action"], stepKey: a["step_key"], actorUserId: a["actor_user_id"], onBehalfOfUserId: a["on_behalf_of_user_id"],
        reason: a["reason"], details: a["details"], instanceStatus: a["instance_status"], occurredAt: iso(a["occurred_at"])!,
      })),
    };
  }

  /** Open tasks waiting for this user (own tasks and delegated ones). */
  async myTasks(tenantId: string, userId: string): Promise<TaskSummary[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT t.id AS task_id, t.instance_id, t.source, t.delegated_from_user_id, s.step_key, s.due_at,
                i.definition_key, i.entity_type, i.entity_id, i.requester_user_id
           FROM workflow_task t
           JOIN workflow_step s ON s.id = t.step_id
           JOIN workflow_instance i ON i.id = t.instance_id
          WHERE t.assignee_user_id = $1 AND t.status = 'pending' AND s.status = 'active' AND i.status IN ('pending','in_progress')
          ORDER BY s.due_at NULLS LAST, t.id`,
        [userId],
      ),
    );
    return rows.map((r) => ({
      taskId: r["task_id"], instanceId: r["instance_id"], definitionKey: r["definition_key"], stepKey: r["step_key"],
      entityType: r["entity_type"], entityId: r["entity_id"], requesterUserId: r["requester_user_id"], dueAt: iso(r["due_at"]),
      source: r["source"], delegatedFromUserId: r["delegated_from_user_id"],
    }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Delegations
  // ---------------------------------------------------------------------------------------------------------------

  async createDelegation(tenantId: string, actor: Actor, input: DelegationInput): Promise<DelegationView> {
    const delegator = input.delegatorUserId ?? actor.userId;
    if (delegator !== actor.userId && !actor.canManage) throw forbidden("You can only delegate your own approvals.");
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      throw new DomainError(400, "validation_error", "endsAt must be after startsAt.");
    }
    if (delegator === input.delegateUserId) throw new DomainError(400, "validation_error", "You cannot delegate to yourself.");
    if (!isUuid(delegator) || !isUuid(input.delegateUserId)) throw new DomainError(400, "validation_error", "Delegator and delegate must be user ids.");
    return this.db.withTenant(tenantId, async (tx) => {
      const found = await tx.query(`SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active' AND deleted_at IS NULL`, [[delegator, input.delegateUserId]]);
      if (found.length !== 2) throw new DomainError(400, "validation_error", "Both users must be active users of this tenant.");
      const id = newId();
      await tx.query(
        `INSERT INTO workflow_delegation (id, tenant_id, delegator_user_id, delegate_user_id, workflow_key, starts_at, ends_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, tenantId, delegator, input.delegateUserId, input.workflowKey ?? null, startsAt, endsAt, actor.userId],
      );
      await recordAudit(tx, {
        tenantId, action: "workflow_delegation.create", entity: "workflow_delegation", entityId: id, actorUserId: actor.userId,
        after: { delegator, delegate: input.delegateUserId, workflowKey: input.workflowKey ?? null, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
        occurredAt: this.clock.now(),
      });
      return { id, delegatorUserId: delegator, delegateUserId: input.delegateUserId, workflowKey: input.workflowKey ?? null, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
    });
  }

  async listDelegations(tenantId: string, actor: Actor): Promise<DelegationView[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT id, delegator_user_id, delegate_user_id, workflow_key, starts_at, ends_at FROM workflow_delegation
          WHERE revoked_at IS NULL AND deleted_at IS NULL ${actor.canManage ? "" : "AND (delegator_user_id = $1 OR delegate_user_id = $1)"}
          ORDER BY starts_at DESC, id`,
        actor.canManage ? [] : [actor.userId],
      ),
    );
    return rows.map((r) => ({
      id: r["id"], delegatorUserId: r["delegator_user_id"], delegateUserId: r["delegate_user_id"], workflowKey: r["workflow_key"],
      startsAt: iso(r["starts_at"])!, endsAt: iso(r["ends_at"])!,
    }));
  }

  async revokeDelegation(tenantId: string, actor: Actor, id: string): Promise<void> {
    if (!isUuid(id)) throw notFound("Delegation");
    await this.db.withTenant(tenantId, async (tx) => {
      const [d] = await tx.query(`SELECT id, delegator_user_id, revoked_at FROM workflow_delegation WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!d) throw notFound("Delegation");
      if (d["delegator_user_id"] !== actor.userId && !actor.canManage) throw forbidden();
      if (d["revoked_at"]) return;
      await tx.query(`UPDATE workflow_delegation SET revoked_at = $2, updated_by = $3 WHERE id = $1`, [id, this.clock.now(), actor.userId]);
      await recordAudit(tx, {
        tenantId, action: "workflow_delegation.revoke", entity: "workflow_delegation", entityId: id, actorUserId: actor.userId, occurredAt: this.clock.now(),
      });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // SLA: reminders, escalation, expiry, reassignment of departed approvers. Idempotent; run by the scheduler.
  // ---------------------------------------------------------------------------------------------------------------

  /** Sweeps every active customer tenant. Per-tenant failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<SweepResult & { tenants: number }> {
    const tenants = await this.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { reminded: 0, escalated: 0, expired: 0, reassigned: 0, tenants: tenants.length };
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.sweep(t["id"]);
        total.reminded += r.reminded;
        total.escalated += r.escalated;
        total.expired += r.expired;
        total.reassigned += r.reassigned;
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`workflow SLA sweep failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return total;
  }

  async sweep(tenantId: string): Promise<SweepResult> {
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const c: Ctx = { tx, tenantId, now };
      const result: SweepResult = { reminded: 0, escalated: 0, expired: 0, reassigned: 0 };

      // 1. approvers who left or were disabled: move the task to their manager
      const gone = await tx.query(
        `SELECT t.id AS task_id, t.assignee_user_id, s.id AS step_id, i.id AS instance_id
           FROM workflow_task t
           JOIN workflow_step s ON s.id = t.step_id
           JOIN workflow_instance i ON i.id = t.instance_id
           JOIN app_user u ON u.id = t.assignee_user_id
          WHERE t.status = 'pending' AND s.status = 'active' AND i.status IN ('pending','in_progress')
            AND (u.status <> 'active' OR u.deleted_at IS NOT NULL)
          ORDER BY s.id, t.id
            FOR UPDATE OF i SKIP LOCKED`,
      );
      const byStep = new Map<string, Row[]>();
      for (const g of gone) byStep.set(g["step_id"], [...(byStep.get(g["step_id"]) ?? []), g]);
      for (const [stepId, tasks] of byStep) {
        const [step] = await tx.query(`SELECT * FROM workflow_step WHERE id = $1`, [stepId]);
        const stillCovered = await tx.query(
          `SELECT 1 FROM workflow_task t JOIN app_user u ON u.id = t.assignee_user_id
            WHERE t.step_id = $1 AND t.status = 'pending' AND u.status = 'active' AND u.deleted_at IS NULL`,
          [stepId],
        );
        if (stillCovered.length > 0 || !step) {
          await tx.query(`UPDATE workflow_task SET status = 'superseded' WHERE id = ANY($1::uuid[])`, [tasks.map((t) => t["task_id"])]);
          continue;
        }
        const inst = await this.loadInst(c, tasks[0]!["instance_id"]);
        const from = tasks.map((t) => t["assignee_user_id"] as string);
        const next = await this.nextAssignees(c, inst, step, from[0]!, step["escalation_stage"]);
        if (!next) continue; // nobody to move it to: the SLA timer handles it
        await tx.query(`UPDATE workflow_task SET status = 'superseded' WHERE id = ANY($1::uuid[])`, [tasks.map((t) => t["task_id"])]);
        await tx.query(`UPDATE workflow_step SET escalation_stage = $2, escalation_anchor_user = $3 WHERE id = $1`, [stepId, next.stage, next.anchor]);
        await this.assign(c, inst, stepId, next.users, "escalation");
        await this.act(c, inst, { action: "reassign", stepKey: step["step_key"], reason: "approver_inactive", details: { from, to: next.users } });
        await this.event(c, inst, "workflow.task_assigned", { stepKey: step["step_key"], assignees: next.users });
        result.reassigned++;
      }

      // 2. SLA exceeded: escalate or expire
      const due = await tx.query(
        `SELECT s.id, s.instance_id, s.on_timeout FROM workflow_step s JOIN workflow_instance i ON i.id = s.instance_id
          WHERE s.status = 'active' AND s.due_at IS NOT NULL AND s.due_at <= $1 AND i.status IN ('pending','in_progress')
          ORDER BY s.due_at, s.id
            FOR UPDATE OF i SKIP LOCKED`,
        [now],
      );
      for (const d of due) {
        const [step] = await tx.query(`SELECT * FROM workflow_step WHERE id = $1`, [d["id"]]);
        if (!step || step["status"] !== "active") continue;
        const inst = await this.loadInst(c, d["instance_id"]);
        if (d["on_timeout"] === "expire") {
          await this.expire(c, inst, step, "sla_exceeded");
          result.expired++;
        } else if (d["on_timeout"] === "escalate") {
          if ((await this.escalate(c, inst, step)) === "escalated") result.escalated++;
          else result.expired++;
        }
      }

      // 3. half the SLA has passed: remind the current approvers once per window
      const remind = await tx.query(
        `SELECT s.id, s.instance_id FROM workflow_step s JOIN workflow_instance i ON i.id = s.instance_id
          WHERE s.status = 'active' AND s.sla_hours IS NOT NULL AND s.reminded_at IS NULL AND s.due_at IS NOT NULL
            AND s.due_at > $1 AND s.due_at - (s.sla_hours * interval '30 minutes') <= $1 AND i.status IN ('pending','in_progress')
          ORDER BY s.due_at, s.id
            FOR UPDATE OF i SKIP LOCKED`,
        [now],
      );
      for (const r of remind) {
        const [step] = await tx.query(`SELECT * FROM workflow_step WHERE id = $1`, [r["id"]]);
        const inst = await this.loadInst(c, r["instance_id"]);
        const assignees = (await tx.query(`SELECT assignee_user_id FROM workflow_task WHERE step_id = $1 AND status = 'pending' ORDER BY id`, [r["id"]])).map((t) => t["assignee_user_id"] as string);
        await tx.query(`UPDATE workflow_step SET reminded_at = $2 WHERE id = $1`, [r["id"], now]);
        await this.act(c, inst, { action: "remind", stepKey: step!["step_key"], details: { assignees } });
        await this.event(c, inst, "workflow.reminder", { stepKey: step!["step_key"], assignees, dueAt: iso(step!["due_at"]) }, `remind:${r["id"]}:${step!["escalation_level"]}`);
        result.reminded++;
      }
      return result;
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Engine internals
  // ---------------------------------------------------------------------------------------------------------------

  private async loadInst(c: Ctx, id: string): Promise<Inst> {
    const [i] = await c.tx.query(`SELECT * FROM workflow_instance WHERE id = $1`, [id]);
    if (!i) throw notFound("Request");
    return {
      id: i["id"], definitionId: i["definition_id"], definitionKey: i["definition_key"], definitionVersion: i["definition_version"],
      entityType: i["entity_type"], entityId: i["entity_id"], requesterUserId: i["requester_user_id"], status: i["status"],
    };
  }

  private async lockInstance(c: Ctx, id: string): Promise<Inst> {
    const [i] = await c.tx.query(`SELECT * FROM workflow_instance WHERE id = $1 FOR UPDATE`, [id]);
    if (!i) throw notFound("Request");
    return {
      id: i["id"], definitionId: i["definition_id"], definitionKey: i["definition_key"], definitionVersion: i["definition_version"],
      entityType: i["entity_type"], entityId: i["entity_id"], requesterUserId: i["requester_user_id"], status: i["status"],
    };
  }

  private async setStatus(c: Ctx, inst: Inst, status: InstanceStatus): Promise<void> {
    await c.tx.query(`UPDATE workflow_instance SET status = $2 WHERE id = $1`, [inst.id, status]);
    inst.status = status;
  }

  /** History row (append-only) plus the hash-chained audit entry, in the same transaction. */
  private async act(
    c: Ctx,
    inst: Inst,
    a: { action: ActionName; stepKey?: string; actor?: string | null; onBehalfOf?: string | null; reason?: string | null; details?: Record<string, unknown> },
  ): Promise<void> {
    await c.tx.query(
      `INSERT INTO workflow_action (id, tenant_id, instance_id, step_key, actor_user_id, on_behalf_of_user_id, action, instance_status, reason, details, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [newId(), c.tenantId, inst.id, a.stepKey ?? null, a.actor ?? null, a.onBehalfOf ?? null, a.action, inst.status, a.reason ?? null, JSON.stringify(a.details ?? {}), c.now],
    );
    await recordAudit(c.tx, {
      tenantId: c.tenantId,
      action: `workflow.${a.action}`,
      entity: "workflow_instance",
      entityId: inst.id,
      actorUserId: a.actor ?? null,
      after: {
        status: inst.status,
        ...(a.stepKey ? { step: a.stepKey } : {}),
        ...(a.onBehalfOf ? { onBehalfOf: a.onBehalfOf } : {}),
        ...(a.details ?? {}),
      },
      reason: a.reason ?? null,
      occurredAt: c.now,
    });
  }

  private async event(c: Ctx, inst: Inst, topic: string, extra: Record<string, unknown>, dedupeKey?: string): Promise<void> {
    await this.outbox.enqueue(c.tx, {
      tenantId: c.tenantId,
      topic,
      payload: {
        instanceId: inst.id, definitionKey: inst.definitionKey, definitionVersion: inst.definitionVersion,
        entityType: inst.entityType, entityId: inst.entityId, requesterUserId: inst.requesterUserId,
        approvers: await this.approversSnapshot(c, inst), ...extra,
      },
      ...(dedupeKey ? { dedupeKey } : {}),
    });
  }

  /** Who is on each step (D264): decided, waiting now, or expected for a step that has not started. */
  private async stepPeople(
    c: Ctx, i: { requesterUserId: string; definitionKey: string; status: string }, steps: Row[], tasks: Row[],
  ): Promise<Map<string, { ids: string[]; expected: boolean }>> {
    const requester = i.requesterUserId;
    const open = !TERMINAL.has(i.status as InstanceStatus);
    const already = new Set<string>(steps.filter((s) => s["decided_by"]).map((s) => s["decided_by"] as string));
    const stepPeople = new Map<string, { ids: string[]; expected: boolean }>();
    for (const s of steps) {
      if (s["decided_by"]) stepPeople.set(s["id"], { ids: [s["decided_by"]], expected: false });
      else if (s["status"] === "active") {
        const ids = [...new Set(tasks.filter((t) => t["step_id"] === s["id"] && t["status"] === "pending").map((t) => t["assignee_user_id"] as string))];
        ids.forEach((u) => already.add(u));
        stepPeople.set(s["id"], { ids, expected: false });
      } else if (s["status"] === "waiting" && open) {
        const { candidates } = await this.resolve(c, s["approver"] as StepRule, requester, i.definitionKey, already);
        const ids = candidates.filter((u) => u !== requester).slice(0, 20);
        if (ids.length === 1) already.add(ids[0]!);
        stepPeople.set(s["id"], { ids, expected: true });
      }
    }
    return stepPeople;
  }

  /**
   * The approvers in order as they stand at this event (D268), kept with the event so the e-mail lists them: each step that was not
   * skipped, with its people's names, its status and when it was decided. Never blocks the decision: on any error the list is left out.
   */
  private async approversSnapshot(c: Ctx, inst: Inst): Promise<Array<{ status: string; names: string[]; decidedAt: string | null; expected: boolean }> | null> {
    // a savepoint, so a failed query here cannot abort the decision's transaction
    await c.tx.query(`SAVEPOINT approvers_snapshot`);
    try {
      const steps = (await c.tx.query(`SELECT * FROM workflow_step WHERE instance_id = $1 ORDER BY position, step_key`, [inst.id])).filter((s) => s["status"] !== "skipped");
      const tasks = await c.tx.query(`SELECT step_id, status, assignee_user_id FROM workflow_task WHERE instance_id = $1 ORDER BY id`, [inst.id]);
      const people = await this.stepPeople(c, inst, steps, tasks);
      const names = await this.namesOf(c.tx, [...new Set([...people.values()].flatMap((p) => p.ids))]);
      await c.tx.query(`RELEASE SAVEPOINT approvers_snapshot`);
      return steps.map((s) => {
        const p = people.get(s["id"]);
        return { status: s["status"], names: (p?.ids ?? []).map((u) => names.get(u) ?? "Someone"), decidedAt: iso(s["decided_at"]), expected: p?.expected ?? false };
      });
    } catch {
      await c.tx.query(`ROLLBACK TO SAVEPOINT approvers_snapshot`);
      return null;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Named approvers per employee, and the approval map (D199). The caller checks workflow.manage.
  // ---------------------------------------------------------------------------------------------------------------

  /** The named approver for the person who asks (their employee record), for this kind of request or for all kinds. */
  private async overrideFor(tx: Tx, requesterUserId: string, workflowKey?: string): Promise<string | null> {
    const [o] = await tx.query(
      `SELECT o.approver_user_id FROM approver_override o JOIN employee e ON e.id = o.employee_id
        WHERE e.user_id = $1 AND e.deleted_at IS NULL AND o.deleted_at IS NULL AND (o.workflow_key = $2 OR o.workflow_key IS NULL)
        ORDER BY (o.workflow_key IS NULL), o.position, o.created_at DESC LIMIT 1`,
      [requesterUserId, workflowKey ?? null],
    );
    return (o?.["approver_user_id"] as string | undefined) ?? null;
  }

  /**
   * The requester's approvers in order (D242), for this kind of request if it has its own chain, otherwise the chain for every kind.
   * Empty when none is set (the reporting line decides).
   */
  private async chainFor(tx: Tx, requesterUserId: string, workflowKey?: string): Promise<string[]> {
    const rows = await tx.query(
      `SELECT o.approver_user_id, o.workflow_key FROM approver_override o JOIN employee e ON e.id = o.employee_id
        WHERE e.user_id = $1 AND e.deleted_at IS NULL AND o.deleted_at IS NULL AND (o.workflow_key = $2 OR o.workflow_key IS NULL)
        ORDER BY (o.workflow_key IS NULL), o.position`,
      [requesterUserId, workflowKey ?? null],
    );
    if (rows.length === 0) return [];
    const own = rows[0]!["workflow_key"] ?? null;
    return rows.filter((r) => (r["workflow_key"] ?? null) === own).map((r) => r["approver_user_id"] as string);
  }

  /**
   * Sets an employee's approvers in order (D242): `approverUserIds` [first, second, ...], 1 to 10 different active users, never the
   * employee; for every kind of request (workflowKey empty) or one kind. Replaces the chain that was there; the old rows keep their history.
   * An empty list removes the chain.
   */
  async setChain(tenantId: string, actorUserId: string, input: unknown): Promise<{ ids: string[] }> {
    return this.db.withTenant(tenantId, (tx) => this.setChainIn(tx, tenantId, actorUserId, input));
  }

  /** setChain() inside the caller's transaction (the employee import, D253); the caller has checked workflow.manage. */
  async setChainIn(tx: Tx, tenantId: string, actorUserId: string, input: unknown): Promise<{ ids: string[] }> {
    const v = (input ?? {}) as Record<string, unknown>;
    const extra = Object.keys(v).filter((k) => !["employeeId", "approverUserIds", "workflowKey", "note"].includes(k));
    if (extra.length > 0) throw new DomainError(400, "validation_error", `Invalid request: unknown field ${extra.join(", ")}.`);
    const employeeId = v["employeeId"];
    const list = v["approverUserIds"];
    const workflowKey = v["workflowKey"] === undefined || v["workflowKey"] === null || v["workflowKey"] === "" ? null : v["workflowKey"];
    const note = typeof v["note"] === "string" && v["note"].trim() ? v["note"].trim().slice(0, 200) : null;
    if (!isUuid(employeeId)) throw new DomainError(400, "validation_error", "Invalid request: employeeId must be an id.");
    if (!Array.isArray(list) || list.length > 10 || list.some((x) => !isUuid(x))) throw new DomainError(400, "validation_error", "Invalid request: approverUserIds must be a list of up to 10 user ids, in order.");
    if (new Set(list).size !== list.length) throw new DomainError(400, "invalid_approver", "The same person is in the list twice.");
    if (workflowKey !== null && (typeof workflowKey !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(workflowKey))) throw new DomainError(400, "validation_error", "Invalid request: workflowKey is not a request kind.");
    const ids = list as string[];
    const [e] = await tx.query(`SELECT id, user_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
    if (!e) throw notFound("Employee");
    if (ids.includes(e["user_id"])) throw new DomainError(400, "invalid_approver", "A person cannot approve their own requests.");
    const active = await this.activeUsers(tx, ids);
    if (ids.some((u) => !active.has(u))) throw new DomainError(400, "invalid_approver", "Every approver must be an active user of this company.");
    const now = this.clock.now();
    await tx.query(`UPDATE approver_override SET deleted_at = $3, updated_by = $4 WHERE employee_id = $1 AND COALESCE(workflow_key, '*') = COALESCE($2::text, '*') AND deleted_at IS NULL`, [employeeId, workflowKey, now, actorUserId]);
    const made: string[] = [];
    for (const [i, u] of ids.entries()) {
      const id = newId();
      await tx.query(`INSERT INTO approver_override (id, tenant_id, employee_id, approver_user_id, workflow_key, note, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, tenantId, employeeId, u, workflowKey, note, i + 1, actorUserId]);
      made.push(id);
    }
    await recordAudit(tx, { tenantId, action: ids.length > 0 ? "workflow_approver.chain_set" : "workflow_approver.chain_remove", entity: "employee", entityId: employeeId as string, actorUserId, after: { approverUserIds: ids, workflowKey }, occurredAt: now });
    return { ids: made };
  }

  async listOverrides(tenantId: string): Promise<{ items: Array<{ id: string; employeeId: string; approverUserId: string; workflowKey: string | null; note: string | null; position: number }> }> {
    const rows = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM approver_override WHERE deleted_at IS NULL ORDER BY employee_id, workflow_key NULLS FIRST, position, created_at`));
    return { items: rows.map((r) => ({ id: r["id"], employeeId: r["employee_id"], approverUserId: r["approver_user_id"], workflowKey: r["workflow_key"] ?? null, note: r["note"] ?? null, position: Number(r["position"] ?? 1) })) };
  }

  /** Sets (or replaces) an employee's named approver, for all kinds of request or one. */
  async setOverride(tenantId: string, actorUserId: string, input: unknown): Promise<{ id: string }> {
    const v = (input ?? {}) as Record<string, unknown>;
    const employeeId = v["employeeId"];
    const approverUserId = v["approverUserId"];
    const workflowKey = v["workflowKey"] === undefined || v["workflowKey"] === null || v["workflowKey"] === "" ? null : v["workflowKey"];
    const note = typeof v["note"] === "string" && v["note"].trim() ? v["note"].trim().slice(0, 200) : null;
    const extra = Object.keys(v).filter((k) => !["employeeId", "approverUserId", "workflowKey", "note"].includes(k));
    if (extra.length > 0) throw new DomainError(400, "validation_error", `Invalid request: unknown field ${extra.join(", ")}.`);
    if (!isUuid(employeeId) || !isUuid(approverUserId)) throw new DomainError(400, "validation_error", "Invalid request: employeeId and approverUserId must be ids.");
    if (workflowKey !== null && (typeof workflowKey !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(workflowKey))) throw new DomainError(400, "validation_error", "Invalid request: workflowKey is not a request kind.");
    return this.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id, user_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
      if (!e) throw notFound("Employee");
      if ((await this.activeUsers(tx, [approverUserId as string])).size === 0) throw new DomainError(400, "invalid_approver", "The approver must be an active user of this company.");
      if (e["user_id"] === approverUserId) throw new DomainError(400, "invalid_approver", "A person cannot approve their own requests.");
      const now = this.clock.now();
      await tx.query(`UPDATE approver_override SET deleted_at = $3, updated_by = $4 WHERE employee_id = $1 AND COALESCE(workflow_key, '*') = COALESCE($2::text, '*') AND deleted_at IS NULL`, [employeeId, workflowKey, now, actorUserId]);
      const id = newId();
      await tx.query(`INSERT INTO approver_override (id, tenant_id, employee_id, approver_user_id, workflow_key, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, tenantId, employeeId, approverUserId, workflowKey, note, actorUserId]);
      await recordAudit(tx, { tenantId, action: "workflow_approver.set", entity: "approver_override", entityId: id, actorUserId, after: { employeeId, approverUserId, workflowKey }, occurredAt: now });
      return { id };
    });
  }

  async removeOverride(tenantId: string, actorUserId: string, id: string): Promise<void> {
    if (!isUuid(id)) throw notFound("Approver");
    await this.db.withTenant(tenantId, async (tx) => {
      const [o] = await tx.query(`SELECT id FROM approver_override WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!o) throw notFound("Approver");
      await tx.query(`UPDATE approver_override SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [id, this.clock.now(), actorUserId]);
      await recordAudit(tx, { tenantId, action: "workflow_approver.remove", entity: "approver_override", entityId: id, actorUserId, occurredAt: this.clock.now() });
    });
  }

  /**
   * Who would approve each active employee's request of this kind under the published definition, step by step, worked out with the
   * same rules as a real request (named approvers, managers, department heads, roles, named users). For the approval tree.
   */
  async approvalMap(tenantId: string, workflowKey: string): Promise<{
    key: string; version: number;
    steps: Array<{ id: string; approver: ApproverRule; condition: string | null }>;
    people: Array<{ employeeId: string; userId: string; name: string; employeeNo: string; steps: Array<{ stepId: string; approvers: Array<{ userId: string; name: string }>; via: string }> }>;
  }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [d] = await tx.query(`SELECT version, definition FROM workflow_definition WHERE key = $1 AND status = 'published' AND deleted_at IS NULL`, [workflowKey]);
      if (!d) throw notFound("Published workflow");
      const def = d["definition"] as WorkflowDefinition;
      const c: Ctx = { tx, tenantId, now: this.clock.now() };
      const people = await tx.query(
        `SELECT e.id, e.user_id, e.first_name, e.last_name, e.employee_no FROM employee e
          WHERE e.deleted_at IS NULL AND e.erased_at IS NULL AND e.user_id IS NOT NULL AND e.status IN ('active', 'on_leave')
          ORDER BY e.last_name, e.first_name LIMIT 1000`,
      );
      const nameCache = new Map<string, string>();
      const nameOf = async (userId: string) => {
        if (!nameCache.has(userId)) {
          const [n] = await tx.query(`SELECT COALESCE(e.first_name || ' ' || e.last_name, u.display_name, u.email) AS n FROM app_user u LEFT JOIN employee e ON e.user_id = u.id AND e.deleted_at IS NULL WHERE u.id = $1`, [userId]);
          nameCache.set(userId, String(n?.["n"] ?? "Someone"));
        }
        return nameCache.get(userId)!;
      };
      const out = [];
      for (const p of people) {
        const steps = [];
        const chain = await this.chainFor(tx, p["user_id"], workflowKey);
        // who the earlier steps would go to: a level step passes over them, as on a real request (D260)
        const before = new Set<string>();
        for (const { step: s, mode } of planSteps(def.steps, chain.length)) {
          if (mode === "named_instead") {
            steps.push({ stepId: s.id, approvers: [], via: "named_instead" });
            continue;
          }
          if (mode === "chain") {
            const inOrder = chain.filter((u) => u !== p["user_id"]);
            inOrder.forEach((u) => before.add(u));
            steps.push({ stepId: s.id, approvers: await Promise.all(inOrder.map(async (u) => ({ userId: u, name: await nameOf(u) }))), via: inOrder.length === 0 ? "nobody" : "chain" });
            continue;
          }
          const named = s.approver.type === "direct_manager" ? await this.overrideFor(tx, p["user_id"], workflowKey) : null;
          const { candidates } = await this.resolve(c, s.approver, p["user_id"], workflowKey, before);
          const eligible = candidates.filter((u) => u !== p["user_id"]);
          if (eligible.length === 1) before.add(eligible[0]!);
          steps.push({
            stepId: s.id,
            approvers: await Promise.all(eligible.slice(0, 20).map(async (u) => ({ userId: u, name: await nameOf(u) }))),
            via: eligible.length === 0 ? "nobody" : named ? "named" : s.approver.type,
          });
        }
        out.push({ employeeId: p["id"], userId: p["user_id"], name: `${p["first_name"]} ${p["last_name"]}`, employeeNo: p["employee_no"], steps });
      }
      return { key: workflowKey, version: d["version"], steps: def.steps.map((s) => ({ id: s.id, approver: s.approver, condition: s.condition ?? null })), people: out };
    });
  }

  /** Display names: the employee's name, else the account's display name or e-mail. */
  private async namesOf(tx: Tx, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.query(
      `SELECT u.id, COALESCE(e.first_name || ' ' || e.last_name, u.display_name, u.email) AS n FROM app_user u
         LEFT JOIN employee e ON e.user_id = u.id AND e.deleted_at IS NULL WHERE u.id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r["id"] as string, String(r["n"] ?? "Someone")]));
  }

  private async activeUsers(tx: Tx, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await tx.query(`SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active' AND deleted_at IS NULL`, [ids]);
    return new Set(rows.map((r) => r["id"] as string));
  }

  private async roleHolders(tx: Tx, roleKey: string): Promise<string[]> {
    const rows = await tx.query(
      `SELECT DISTINCT u.id FROM app_user u
         JOIN user_role ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id AND ur.deleted_at IS NULL
         JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id AND r.deleted_at IS NULL
        WHERE r.key = $1 AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.id`,
      [roleKey],
    );
    return rows.map((r) => r["id"] as string);
  }

  /** Who the rule points at, before the requester is removed. `anchor` is the person whose manager is "next" on escalation. */
  private async resolve(c: Ctx, rule: StepRule, requester: string, workflowKey?: string, skip: ReadonlySet<string> = new Set()): Promise<{ candidates: string[]; anchor: string | null }> {
    // one person in the requester's chain (D242); if they cannot act, the request goes up their reporting line
    if (rule.type === "chain") return { candidates: [...(await this.activeUsers(c.tx, [rule.user_id]))], anchor: rule.user_id };
    // a named approver for this employee (D199) takes the place of their direct manager; escalation then climbs from them
    if (rule.type === "direct_manager") {
      const named = await this.overrideFor(c.tx, requester, workflowKey);
      if (named) return { candidates: [...(await this.activeUsers(c.tx, [named]))], anchor: named };
    }
    switch (rule.type) {
      case "role":
        return { candidates: await this.roleHolders(c.tx, rule.role), anchor: null };
      case "user":
        return { candidates: [...(await this.activeUsers(c.tx, [rule.user_id]))], anchor: null };
      case "manager_at_level": {
        // D260: up the reporting line to the first person at that level, passing the requester and anyone who already approved
        const m = await this.org.managerAtLevel(c.tx, requester, { category: rule.min_category, rank: rule.min_rank }, new Set([requester, ...skip]));
        if (!m) return { candidates: [], anchor: null };
        return { candidates: [...(await this.activeUsers(c.tx, [m]))], anchor: m };
      }
      case "direct_manager":
      case "n_level_manager":
      case "department_head": {
        const m =
          rule.type === "department_head"
            ? await this.org.departmentHeadOf(c.tx, requester)
            : await this.org.managerOf(c.tx, requester, rule.type === "n_level_manager" ? rule.level : 1);
        if (!m) return { candidates: [], anchor: null };
        return { candidates: [...(await this.activeUsers(c.tx, [m]))], anchor: m };
      }
    }
  }

  /** Inserts tasks for the users plus any in-range delegates. Returns everybody who can now act. */
  private async assign(c: Ctx, inst: Inst, stepId: string, users: string[], source: "primary" | "escalation"): Promise<string[]> {
    const all = [...users];
    for (const u of users) {
      await c.tx.query(`INSERT INTO workflow_task (id, tenant_id, instance_id, step_id, assignee_user_id, source) VALUES ($1,$2,$3,$4,$5,$6)`, [
        newId(), c.tenantId, inst.id, stepId, u, source,
      ]);
    }
    const del = await c.tx.query(
      `SELECT delegator_user_id, delegate_user_id FROM workflow_delegation
        WHERE delegator_user_id = ANY($1::uuid[]) AND revoked_at IS NULL AND deleted_at IS NULL
          AND starts_at <= $2 AND ends_at > $2 AND (workflow_key IS NULL OR workflow_key = $3)
        ORDER BY id`,
      [users, c.now, inst.definitionKey],
    );
    const active = await this.activeUsers(c.tx, del.map((d) => d["delegate_user_id"] as string));
    for (const d of del) {
      const delegate = d["delegate_user_id"] as string;
      if (!active.has(delegate) || delegate === inst.requesterUserId || all.includes(delegate)) continue;
      await c.tx.query(
        `INSERT INTO workflow_task (id, tenant_id, instance_id, step_id, assignee_user_id, source, delegated_from_user_id) VALUES ($1,$2,$3,$4,$5,'delegate',$6)`,
        [newId(), c.tenantId, inst.id, stepId, delegate, d["delegator_user_id"]],
      );
      all.push(delegate);
    }
    return all;
  }

  /**
   * Who takes a step next when its approver is unreachable: the manager above the current approver (skipping people
   * who already had it, and the requester), then HR Admin, then the tenant owner. `null` means nobody is left.
   */
  private async nextAssignees(c: Ctx, inst: Inst, step: Row, anchor: string | null, stage: Stage): Promise<Next | null> {
    const had = await c.tx.query(`SELECT DISTINCT assignee_user_id FROM workflow_task WHERE step_id = $1`, [step["id"]]);
    const visited = new Set<string>([inst.requesterUserId, ...had.map((r) => r["assignee_user_id"] as string)]);

    if ((stage === "primary" || stage === "manager") && anchor) {
      let cur = anchor;
      for (let hop = 0; hop < 10; hop++) {
        const m = await this.org.managerOf(c.tx, cur, 1);
        if (!m) break;
        cur = m;
        if (!visited.has(m) && (await this.activeUsers(c.tx, [m])).has(m)) return { users: [m], stage: "manager", anchor: m };
      }
    }
    if (stage === "primary" || stage === "manager") {
      const hr = (await this.roleHolders(c.tx, "hr_admin")).filter((u) => !visited.has(u));
      if (hr.length > 0) return { users: hr, stage: "hr", anchor: null };
    }
    if (stage !== "owner") {
      const owners = (await this.roleHolders(c.tx, "owner")).filter((u) => !visited.has(u));
      if (owners.length > 0) return { users: owners, stage: "owner", anchor: null };
    }
    return null;
  }

  /** Activates the next step, or the next parallel group, or finishes the request. */
  private async advance(c: Ctx, inst: Inst, initial: boolean): Promise<void> {
    for (;;) {
      const steps = await c.tx.query(`SELECT * FROM workflow_step WHERE instance_id = $1 ORDER BY position, step_key`, [inst.id]);
      if (steps.some((s) => s["status"] === "active")) return; // still waiting on someone

      const next = steps.find((s) => s["status"] === "waiting");
      if (!next) {
        const approved = steps.filter((s) => s["status"] === "approved").length;
        const selfSkipped = steps.filter((s) => s["skip_reason"] === "requester_is_approver").length;
        if (approved === 0 && selfSkipped > 0) {
          // Nobody other than the requester could approve. Never let that turn into an approval nobody gave.
          throw new DomainError(409, "no_eligible_approver", "Nobody other than the requester can approve this request.");
        }
        const auto = approved === 0;
        await this.complete(c, inst, "approved", null, null);
        if (auto) await this.act(c, inst, { action: "auto_approve", reason: "no_approval_required" });
        return;
      }

      const group = next["parallel_group"] ? steps.filter((s) => s["status"] === "waiting" && s["parallel_group"] === next["parallel_group"]) : [next];
      for (const s of group) {
        const outcome = await this.activateStep(c, inst, s);
        if (outcome === "none") {
          if (initial) throw new DomainError(409, "no_eligible_approver", "Nobody is available to approve this request.");
          await this.expire(c, inst, s, "no_eligible_approver");
          return;
        }
      }
    }
  }

  private async activateStep(c: Ctx, inst: Inst, step: Row): Promise<"active" | "skipped" | "none"> {
    const rule = step["approver"] as StepRule;
    // the same person never approves one request twice through a level step (D260)
    const approvedBy = rule.type === "manager_at_level"
      ? (await c.tx.query(`SELECT decided_by FROM workflow_step WHERE instance_id = $1 AND status = 'approved' AND decided_by IS NOT NULL`, [inst.id])).map((r) => r["decided_by"] as string)
      : [];
    const { candidates, anchor } = await this.resolve(c, rule, inst.requesterUserId, inst.definitionKey, new Set(approvedBy));
    const eligible = candidates.filter((u) => u !== inst.requesterUserId);
    const isManager = rule.type === "direct_manager" || rule.type === "n_level_manager" || rule.type === "department_head" || rule.type === "chain" || rule.type === "manager_at_level";

    if (eligible.length > 0) {
      await this.makeActive(c, inst, step, eligible, "primary", "primary", anchor, null);
      return "active";
    }
    if (!isManager && candidates.length > 0) {
      // the requester is the only person who could approve this step: skip it (AC-12)
      await c.tx.query(`UPDATE workflow_step SET status = 'skipped', skip_reason = 'requester_is_approver' WHERE id = $1`, [step["id"]]);
      await this.act(c, inst, { action: "skip", stepKey: step["step_key"], reason: "requester_is_approver" });
      return "skipped";
    }
    // unresolved, departed, or the requester is their own manager: route up the chain instead of guessing
    const next = await this.nextAssignees(c, inst, step, anchor, "primary");
    if (!next) return "none";
    await this.makeActive(c, inst, step, next.users, "escalation", next.stage, next.anchor, "approver_unresolved");
    return "active";
  }

  private async makeActive(
    c: Ctx, inst: Inst, step: Row, users: string[], source: "primary" | "escalation", stage: Stage, anchor: string | null, escalateReason: string | null,
  ): Promise<void> {
    const due = step["sla_hours"] ? new Date(c.now.getTime() + Number(step["sla_hours"]) * HOUR) : null;
    await c.tx.query(
      `UPDATE workflow_step SET status = 'active', activated_at = $2, due_at = $3, escalation_stage = $4, escalation_anchor_user = $5 WHERE id = $1`,
      [step["id"], c.now, due, stage, anchor],
    );
    if (inst.status === "pending") await this.setStatus(c, inst, "in_progress");
    const everyone = await this.assign(c, inst, step["id"], users, source);
    if (escalateReason) {
      await this.act(c, inst, { action: "escalate", stepKey: step["step_key"], reason: escalateReason, details: { from: [], to: users } });
      await this.event(c, inst, "workflow.escalated", { stepKey: step["step_key"], from: [], to: users, reason: escalateReason }, `escalate:${step["id"]}:0`);
    } else {
      await this.act(c, inst, { action: "activate", stepKey: step["step_key"], details: { assignees: everyone } });
    }
    await this.event(c, inst, "workflow.task_assigned", { stepKey: step["step_key"], assignees: everyone, dueAt: iso(due) });
  }

  private async escalate(c: Ctx, inst: Inst, step: Row): Promise<"escalated" | "expired"> {
    const pending = (await c.tx.query(`SELECT assignee_user_id FROM workflow_task WHERE step_id = $1 AND status = 'pending' ORDER BY id`, [step["id"]])).map((t) => t["assignee_user_id"] as string);
    const next = await this.nextAssignees(c, inst, step, step["escalation_anchor_user"], step["escalation_stage"]);
    if (!next) {
      await this.expire(c, inst, step, "sla_exceeded");
      return "expired";
    }
    const level = Number(step["escalation_level"]) + 1;
    await c.tx.query(`UPDATE workflow_task SET status = 'superseded' WHERE step_id = $1 AND status = 'pending'`, [step["id"]]);
    await c.tx.query(
      `UPDATE workflow_step SET escalation_level = $2, escalation_stage = $3, escalation_anchor_user = $4, due_at = $5, reminded_at = NULL WHERE id = $1`,
      [step["id"], level, next.stage, next.anchor, new Date(c.now.getTime() + Number(step["sla_hours"]) * HOUR)],
    );
    const everyone = await this.assign(c, inst, step["id"], next.users, "escalation");
    await this.act(c, inst, { action: "escalate", stepKey: step["step_key"], reason: "sla_exceeded", details: { from: pending, to: next.users, level } });
    await this.event(c, inst, "workflow.escalated", { stepKey: step["step_key"], from: pending, to: next.users, reason: "sla_exceeded", level }, `escalate:${step["id"]}:${level}`);
    await this.event(c, inst, "workflow.task_assigned", { stepKey: step["step_key"], assignees: everyone });
    return "escalated";
  }

  private async expire(c: Ctx, inst: Inst, step: Row, reason: string): Promise<void> {
    await c.tx.query(`UPDATE workflow_step SET status = 'expired' WHERE id = $1`, [step["id"]]);
    await this.complete(c, inst, "expired", reason, null);
    await this.act(c, inst, { action: "expire", stepKey: step["step_key"], reason });
  }

  /** Closes the request: remaining steps are cancelled, open tasks superseded, and the outcome event is queued. */
  private async complete(c: Ctx, inst: Inst, status: Exclude<InstanceStatus, "pending" | "in_progress">, reason: string | null, decidedBy: string | null): Promise<void> {
    await c.tx.query(`UPDATE workflow_step SET status = 'cancelled' WHERE instance_id = $1 AND status IN ('waiting','active')`, [inst.id]);
    await c.tx.query(`UPDATE workflow_task SET status = 'superseded' WHERE instance_id = $1 AND status = 'pending'`, [inst.id]);
    await c.tx.query(`UPDATE workflow_instance SET status = $2, completed_at = $3, outcome_reason = $4 WHERE id = $1`, [inst.id, status, c.now, reason]);
    inst.status = status;
    const [d] = await c.tx.query(`SELECT definition FROM workflow_definition WHERE id = $1`, [inst.definitionId]);
    const def = d?.["definition"] as WorkflowDefinition | undefined;
    const extra: Record<string, unknown> = { ...(reason ? { reason } : {}), ...(decidedBy ? { decidedBy } : {}) };
    if (status === "approved" && def?.on_approve) extra["onApprove"] = def.on_approve;
    if (status === "rejected" && def?.on_reject) extra["onReject"] = def.on_reject;
    await this.event(c, inst, `workflow.${status}`, extra, `${status}:${inst.id}`);
  }
}
