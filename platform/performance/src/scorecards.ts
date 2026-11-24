import { createHash } from "node:crypto";
import { z } from "zod";
import { isUuid, newId, type Tx } from "@northgate/platform-db";
import { checkUploadedFile } from "@northgate/platform-documents";
import { authorize, type Principal } from "@northgate/platform-identity";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import { forbidden, notFound } from "@northgate/validation";
import { Core, OPEN_STATUSES, SC_SELECT, type ScorecardSummary, type ScorecardView, type Status } from "./core.js";
import type { PerformanceCycles } from "./cycles.js";
import { bandFor, overallScore, weightsTotal } from "./scoring.js";
import { decimal, fail, hasPerm, isHr, isoDate, MEASURE_TYPES, myEmployee, parseWith, viewsAll, weight, type Row } from "./common.js";

// The scorecard flow (D310): the employee enters their own KPIs (title, description, how measured, type, unit, target, weight %, target
// date, files); goals are approved through the workflow engine (performance_goals); then self-evaluation (if HR asked for one) -> HR
// screening -> HR sends to the manager -> manager evaluation -> HR final review -> finalized and locked -> the employee acknowledges.
// A finalized scorecard is reopened only through performance_reopen, with a reason (D308).

export const GOALS_WORKFLOW = { key: "performance_goals", steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 72, on_timeout: "escalate" }] };
export const REOPEN_WORKFLOW = { key: "performance_reopen", steps: [{ id: "owner", approver: { type: "role", role: "owner" } }] };
const OUTCOMES = ["workflow.approved", "workflow.rejected", "workflow.cancelled", "workflow.expired"] as const;
const MAX_ITEMS = 15;
const MAX_FILES_PER_ITEM = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const itemInput = z
  .object({
    kpiId: z.string().uuid().nullish(),
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2000).nullish(),
    howMeasured: z.string().trim().max(1000).nullish(),
    measureType: z.enum(MEASURE_TYPES).optional(),
    unit: z.string().trim().max(20).nullish(),
    weight,
    target: decimal.nullish(),
    targetDate: isoDate.nullish(),
  })
  .strict();
const score = z.string().trim().regex(/^\d{1,3}(\.\d{1,4})?$/, "a score like 3.5");
const selfInput = z.object({
  items: z.array(z.object({ itemId: z.string().uuid(), actual: decimal.nullish(), selfScore: score.nullish(), selfComment: z.string().trim().max(2000).nullish() }).strict()).max(MAX_ITEMS),
}).strict();
const managerInput = z.object({
  items: z.array(z.object({
    itemId: z.string().uuid(), managerScore: score.nullish(), managerComment: z.string().trim().max(2000).nullish(),
    actual: decimal.nullish(), overrideReason: z.string().trim().min(1).max(500).nullish(),
  }).strict()).max(MAX_ITEMS),
  overallComment: z.string().trim().max(2000).nullish(),
}).strict();
const reason = z.object({ reason: z.string().trim().min(1, "a reason is required").max(500) }).strict();
const bulk = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();

export class PerformanceScorecards {
  constructor(private readonly c: Core, private readonly cycles: PerformanceCycles) {}

  private get d() {
    return this.c.d;
  }

  // -- reading -----------------------------------------------------------------------------------------------------------------------

  async get(tenantId: string, p: Principal, id: string): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id);
      return this.c.view(tx, tenantId, p, s, a);
    });
  }

  /** mine: my own; team: the ones I review or that belong to people under me; all: every one (HR / view_all). */
  async list(tenantId: string, p: Principal, q: { view?: unknown; cycleId?: unknown; status?: unknown }): Promise<{ items: ScorecardSummary[] }> {
    const view = q.view === "team" || q.view === "all" ? q.view : "mine";
    const cycleId = typeof q.cycleId === "string" && isUuid(q.cycleId) ? q.cycleId : null;
    const status = typeof q.status === "string" && /^[a-z_]{1,30}$/.test(q.status) ? q.status : null;
    if (p.tenantId !== tenantId) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const me = (await myEmployee(tx, p))?.["id"] ?? null;
      let where: string;
      const args: unknown[] = [cycleId, status];
      if (view === "all") {
        if (!viewsAll(p, tenantId)) throw forbidden();
        where = "TRUE";
      } else if (view === "team") {
        if (!hasPerm(p, tenantId, "performance.review") || !me) throw forbidden();
        args.push(me, this.c.today());
        where = `(s.reviewer_employee_id = $3 OR s.employee_id IN (
          WITH RECURSIVE reports(id) AS (
            SELECT m.employee_id FROM employment m WHERE m.manager_employee_id = $3 AND m.deleted_at IS NULL AND m.effective_from <= $4::date AND (m.effective_to IS NULL OR m.effective_to >= $4::date)
            UNION SELECT m.employee_id FROM employment m JOIN reports r ON m.manager_employee_id = r.id WHERE m.deleted_at IS NULL AND m.effective_from <= $4::date AND (m.effective_to IS NULL OR m.effective_to >= $4::date)
          ) SELECT id FROM reports)) AND s.employee_id <> $3`;
      } else {
        if (!hasPerm(p, tenantId, "performance.self")) throw forbidden();
        if (!me) return { items: [] };
        args.push(me);
        where = "s.employee_id = $3";
      }
      const rows = await tx.query(
        `${SC_SELECT} WHERE s.deleted_at IS NULL AND c.status <> 'draft' AND ($1::uuid IS NULL OR s.cycle_id = $1) AND ($2::text IS NULL OR s.status = $2) AND ${where}
          ORDER BY c.period_start DESC, e.last_name, e.first_name LIMIT 2000`,
        args,
      );
      return { items: rows.map((s) => this.c.summary(s)) };
    });
  }

  // -- goal setting: KPIs ---------------------------------------------------------------------------------------------------------------

  /** Who may set goals now, and in which role: the person, their reviewer or a manager above them, or HR. Draft only. */
  private async goalEditor(tx: Tx, p: Principal, tenantId: string, id: string): Promise<{ s: Row; role: "employee" | "manager" | "hr" }> {
    const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
    if (s["status"] !== "draft") throw fail(409, "not_editable", "The goals can only be changed while the scorecard is a draft. Use \"Revise goals\" to change approved goals.");
    if (!["goal_setting", "in_progress", "assessment"].includes(s["cycle_status"])) throw fail(409, "wrong_phase", "Goal setting is not open for this cycle.");
    const role = a.self ? "employee" : a.reviewer || a.team ? "manager" : a.hr ? "hr" : null;
    if (!role) throw forbidden();
    return { s, role };
  }

  private async resolveItem(tx: Tx, v: z.infer<typeof itemInput>, current?: Row) {
    let fromKpi: Row | null = null;
    if (v.kpiId) {
      fromKpi = (await tx.query(`SELECT * FROM perf_kpi WHERE id = $1 AND active AND deleted_at IS NULL`, [v.kpiId]))[0] ?? null;
      if (!fromKpi) throw fail(400, "unknown_kpi", "That KPI is not in the company's library.");
    }
    const measureType = fromKpi?.["measure_type"] === "system" ? "system" : (v.measureType ?? fromKpi?.["measure_type"] ?? current?.["measure_type"]);
    if (!measureType) throw fail(400, "validation_error", "Invalid request: measureType is required for a KPI you write yourself.");
    if (measureType === "system" && !fromKpi) throw fail(400, "system_from_library", "An attendance-based KPI can only be picked from the library.");
    const title = v.title ?? fromKpi?.["name"] ?? current?.["title"];
    if (!title) throw fail(400, "validation_error", "Invalid request: title is required.");
    const target = v.target === undefined ? (current?.["target"] ?? null) : v.target;
    if (["higher_better", "lower_better"].includes(measureType) || (measureType === "system")) {
      if (target === null || Number(target) <= 0) throw fail(400, "target_required", `"${title}" needs a target above 0.`);
    }
    if (v.targetDate && Number.isNaN(Date.parse(`${v.targetDate}T00:00:00Z`))) throw fail(400, "validation_error", "Invalid request: targetDate must be a real date.");
    return {
      kpiId: fromKpi?.["id"] ?? null, title, measureType,
      description: v.description !== undefined ? v.description || null : (current?.["description"] ?? fromKpi?.["description"] ?? null),
      howMeasured: v.howMeasured !== undefined ? v.howMeasured || null : (current?.["how_measured"] ?? fromKpi?.["how_measured"] ?? null),
      unit: v.unit !== undefined ? v.unit || null : (current?.["unit"] ?? fromKpi?.["unit"] ?? (measureType === "percent" ? "%" : null)),
      systemSource: measureType === "system" ? fromKpi!["system_source"] : null,
      direction: measureType === "system" ? fromKpi!["direction"] : null,
      weight: v.weight, target, targetDate: v.targetDate ?? null,
    };
  }

  async addItem(tenantId: string, p: Principal, scorecardId: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, role } = await this.goalEditor(tx, p, tenantId, scorecardId);
      const v = parseWith(itemInput, input);
      const count = (await this.c.items(tx, s["id"])).length;
      if (count >= MAX_ITEMS) throw fail(422, "too_many_items", `A scorecard can have at most ${MAX_ITEMS} KPIs.`);
      const r = await this.resolveItem(tx, v);
      const id = newId();
      await tx.query(
        `INSERT INTO perf_item (id, tenant_id, scorecard_id, kpi_id, created_by_role, title, description, how_measured, measure_type, system_source, direction, unit, weight, target, target_date, sort, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [id, tenantId, s["id"], r.kpiId, role, r.title, r.description, r.howMeasured, r.measureType, r.systemSource, r.direction, r.unit, r.weight, r.target, r.targetDate, count, p.userId],
      );
      await this.c.audit(tx, tenantId, p.userId, "perf_item.create", "perf_item", id, { after: { scorecardId: s["id"], title: r.title, measureType: r.measureType, weight: r.weight, target: r.target, by: role } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), await this.c.access(tx, p, tenantId, s));
    });
  }

  private async itemOf(tx: Tx, itemId: string): Promise<Row> {
    if (!isUuid(itemId)) throw notFound("KPI");
    const [i] = await tx.query(`SELECT * FROM perf_item WHERE id = $1 AND deleted_at IS NULL`, [itemId]);
    if (!i) throw notFound("KPI");
    return i;
  }

  async updateItem(tenantId: string, p: Principal, itemId: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const before = await this.itemOf(tx, itemId);
      const v = parseWith(itemInput, input);
      const { s, role } = await this.goalEditor(tx, p, tenantId, before["scorecard_id"]);
      const r = await this.resolveItem(tx, { ...v, kpiId: v.kpiId === undefined ? before["kpi_id"] : v.kpiId }, before);
      await tx.query(
        `UPDATE perf_item SET kpi_id=$2, title=$3, description=$4, how_measured=$5, measure_type=$6, system_source=$7, direction=$8, unit=$9, weight=$10, target=$11, target_date=$12, updated_by=$13 WHERE id = $1`,
        [itemId, r.kpiId, r.title, r.description, r.howMeasured, r.measureType, r.systemSource, r.direction, r.unit, r.weight, r.target, r.targetDate, p.userId],
      );
      await this.c.audit(tx, tenantId, p.userId, "perf_item.update", "perf_item", itemId, {
        before: { title: before["title"], weight: String(before["weight"]), target: before["target"] }, after: { title: r.title, weight: r.weight, target: r.target, by: role },
      });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), await this.c.access(tx, p, tenantId, s));
    });
  }

  async removeItem(tenantId: string, p: Principal, itemId: string): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const before = await this.itemOf(tx, itemId);
      const { s } = await this.goalEditor(tx, p, tenantId, before["scorecard_id"]);
      await tx.query(`UPDATE perf_item SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [itemId, this.c.now(), p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_item.remove", "perf_item", itemId, { before: { title: before["title"], weight: String(before["weight"]) } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** Sends the goals for approval (AC-K02: weights total exactly 100.00; 1 to 15 KPIs). */
  async submitGoals(tenantId: string, p: Principal, id: string): Promise<ScorecardView> {
    await this.ensureWorkflow(tenantId, p.userId, GOALS_WORKFLOW);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, role } = await this.goalEditor(tx, p, tenantId, id);
      const items = await this.c.items(tx, s["id"]);
      if (items.length === 0) throw fail(422, "no_items", "Add at least one KPI first.");
      const total = weightsTotal(items.map((i) => String(i["weight"])));
      if (total !== "100.00") throw fail(422, "weights_not_100", `The weights add up to ${Core.pct(total)}%; they must add up to exactly 100%.`);
      // the request is the employee's (so it goes to their manager), even when the manager or HR filled it in
      const requester = s["employee_user_id"] ?? p.userId;
      const inst = await this.d.workflow.submit(tx, {
        tenantId, definitionKey: GOALS_WORKFLOW.key, entityType: "perf_scorecard", entityId: s["id"], requesterUserId: requester,
        payload: { employeeId: s["employee_id"], items: items.length, cycleId: s["cycle_id"] },
      });
      await tx.query(`UPDATE perf_scorecard SET status = 'goals_submitted', goals_instance_id = $2, returned_reason = NULL, updated_by = $3 WHERE id = $1`, [s["id"], inst.id, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.goals_submitted", "perf_scorecard", s["id"], { after: { items: items.length, weightTotal: total, by: role } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** Approved goals go back to draft to be changed (and approved again), until the assessment opens. */
  async reviseGoals(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      const v = parseWith(reason, input);
      if (!(a.self || a.reviewer || a.team || a.hr)) throw forbidden();
      if (s["status"] !== "goals_approved" || s["cycle_status"] === "assessment") throw fail(409, "not_revisable", "Only approved goals can be revised, and only before the assessment opens.");
      await tx.query(`UPDATE perf_scorecard SET status = 'draft', goals_approved_at = NULL, returned_reason = $2, updated_by = $3 WHERE id = $1`, [s["id"], v.reason, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.goals_revise", "perf_scorecard", s["id"], { before: { status: "goals_approved" }, after: { status: "draft" }, reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), a);
    });
  }

  private async ensureWorkflow(tenantId: string, actorUserId: string, def: { key: string }) {
    const existing = await this.d.workflow.listDefinitions(tenantId, def.key);
    if (existing.some((x) => x.status === "published")) return;
    const draft = await this.d.workflow.createDefinition(tenantId, actorUserId, def);
    await this.d.workflow.publish(tenantId, actorUserId, draft.id);
  }

  /** Publishes the default goal approval (the direct manager) and reopen approval (the company owner) unless the company has its own. */
  async setupWorkflows(tenantId: string, p: Principal): Promise<{ created: string[] }> {
    if (!isHr(p, tenantId)) throw forbidden();
    const created: string[] = [];
    for (const def of [GOALS_WORKFLOW, REOPEN_WORKFLOW]) {
      const had = (await this.d.workflow.listDefinitions(tenantId, def.key)).some((x) => x.status === "published");
      await this.ensureWorkflow(tenantId, p.userId, def);
      if (!had) created.push(def.key);
    }
    return { created };
  }

  // -- check-ins -----------------------------------------------------------------------------------------------------------------------

  async addCheckIn(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id);
      const v = parseWith(z.object({ note: z.string().trim().min(1).max(2000) }).strict(), input);
      if (!(a.self || a.reviewer || a.team || a.hr)) throw forbidden();
      if (!["goals_approved", "self_evaluation", "hr_screening", "manager_evaluation"].includes(s["status"])) throw fail(409, "wrong_phase", "Check-ins are for scorecards in progress.");
      const cid = newId();
      await tx.query(`INSERT INTO perf_check_in (id, tenant_id, scorecard_id, author_id, note) VALUES ($1,$2,$3,$4,$5)`, [cid, tenantId, s["id"], p.userId, v.note]);
      await this.c.audit(tx, tenantId, p.userId, "perf_check_in.create", "perf_scorecard", s["id"], { after: { checkInId: cid } });
      return this.c.view(tx, tenantId, p, s, a);
    });
  }

  // -- self-evaluation -------------------------------------------------------------------------------------------------------------

  private checkScore(value: string | null | undefined, scale: { min: string; max: string }, what: string) {
    if (value === null || value === undefined) return;
    if (Number(value) < Number(scale.min) || Number(value) > Number(scale.max)) throw fail(400, "score_out_of_range", `${what} must be between ${scale.min} and ${scale.max}.`);
  }
  private checkActual(i: Row, actual: string | null | undefined, cap: string) {
    if (actual === null || actual === undefined) return;
    if (i["measure_type"] === "percent" && (Number(actual) < 0 || Number(actual) > Number(cap))) throw fail(400, "percent_out_of_range", `"${i["title"]}": the % accomplished must be between 0 and ${Number(cap)}.`);
    if (i["measure_type"] === "binary" && !["0", "1"].includes(String(Number(actual)))) throw fail(400, "validation_error", `"${i["title"]}": enter 1 (met) or 0 (not met).`);
    if (Number(actual) < 0) throw fail(400, "validation_error", `"${i["title"]}": the actual cannot be below 0.`);
  }

  /** Saves the employee's actuals (or % accomplished), self-scores and comments; can be done many times before submitting. */
  async saveSelf(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      const v = parseWith(selfInput, input);
      if (!a.self) throw forbidden();
      if (s["status"] !== "self_evaluation") throw fail(409, "wrong_phase", "Your self-evaluation is not open.");
      const scale = await this.c.scaleOf(tx, s["rating_scale_id"]);
      const cap = String(s["achievement_cap_pct"]);
      const items = await this.c.items(tx, s["id"]);
      for (const x of v.items) {
        const i = items.find((r) => r["id"] === x.itemId);
        if (!i) throw notFound("KPI");
        this.checkScore(x.selfScore, scale, `Your score for "${i["title"]}"`);
        if (x.actual !== undefined && i["measure_type"] === "system") throw fail(409, "system_actual", `"${i["title"]}" is read from attendance; it cannot be typed in.`);
        if (x.actual !== undefined && i["measure_type"] === "scale") throw fail(400, "validation_error", `"${i["title"]}" is rated directly; it has no actual.`);
        this.checkActual(i, x.actual, cap);
        await tx.query(
          `UPDATE perf_item SET actual = CASE WHEN $2 THEN $3::numeric ELSE actual END, self_score = CASE WHEN $4 THEN $5::numeric ELSE self_score END,
                  self_comment = CASE WHEN $6 THEN $7 ELSE self_comment END, updated_by = $8 WHERE id = $1`,
          [i["id"], x.actual !== undefined, x.actual ?? null, x.selfScore !== undefined, x.selfScore ?? null, x.selfComment !== undefined, x.selfComment || null, p.userId],
        );
        await this.c.recompute(tx, i["id"], cap);
      }
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.self_saved", "perf_scorecard", s["id"], { after: { items: v.items.length } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), a);
    });
  }

  /** Submits the self-evaluation: it goes to HR (not to the manager), and HR is told (D310). */
  async submitSelf(tenantId: string, p: Principal, id: string): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      if (!a.self) throw forbidden();
      if (s["status"] !== "self_evaluation") throw fail(409, "wrong_phase", "Your self-evaluation is not open.");
      for (const i of await this.c.items(tx, s["id"])) {
        if (i["self_score"] === null) throw fail(422, "incomplete", `Give your own score for "${i["title"]}".`);
        if (["higher_better", "lower_better", "percent", "binary"].includes(i["measure_type"]) && i["actual"] === null) {
          throw fail(422, "incomplete", i["measure_type"] === "percent" ? `Enter the % accomplished for "${i["title"]}".` : `Enter the actual result for "${i["title"]}".`);
        }
      }
      await tx.query(`UPDATE perf_scorecard SET status = 'hr_screening', self_submitted_at = $2, returned_reason = NULL, updated_by = $3 WHERE id = $1`, [s["id"], this.c.now(), p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.self_submitted", "perf_scorecard", s["id"], { before: { status: "self_evaluation" }, after: { status: "hr_screening" } });
      await this.c.notify(tx, tenantId, "performance.to_hr", s, await this.c.hrUsers(tx), { stage: "screening" });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), a);
    });
  }

  // -- HR between every step --------------------------------------------------------------------------------------------------------

  private async hrStep(tx: Tx, p: Principal, tenantId: string, id: string, from: Status): Promise<Row> {
    if (!isHr(p, tenantId)) throw forbidden();
    const s = await this.c.load(tx, id, true);
    if (s["status"] !== from) throw fail(409, "wrong_phase", `This scorecard is not waiting for HR (${String(s["status"]).replace(/_/g, " ")}).`);
    if (s["employee_user_id"] && s["employee_user_id"] === p.userId) throw fail(403, "own_scorecard", "You cannot handle your own scorecard; another HR person must.");
    return s;
  }

  /** HR decides per person whether a self-evaluation is needed, until that person has started it. */
  async setSelfEvalRequired(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    if (!isHr(p, tenantId)) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.c.load(tx, id, true);
      const v = parseWith(z.object({ required: z.boolean() }).strict(), input);
      const started = (await tx.query(`SELECT 1 FROM perf_item WHERE scorecard_id = $1 AND deleted_at IS NULL AND (self_score IS NOT NULL OR self_comment IS NOT NULL) LIMIT 1`, [id])).length > 0;
      const early = ["draft", "goals_submitted", "goals_approved"].includes(s["status"]);
      if (!(early || (s["status"] === "self_evaluation" && !started) || (s["status"] === "hr_screening" && !s["self_submitted_at"] && v.required))) {
        throw fail(409, "self_eval_started", "This can no longer be changed: the self-evaluation has started or is done.");
      }
      if (v.required && !s["employee_user_id"]) throw fail(409, "no_login", "This person has no login, so they cannot fill a self-evaluation.");
      await tx.query(`UPDATE perf_scorecard SET self_eval_required = $2, updated_by = $3 WHERE id = $1`, [id, v.required, p.userId]);
      if (!early) {
        // the assessment is open: move them to the step that now comes first
        const to = v.required ? "self_evaluation" : "hr_screening";
        await tx.query(`UPDATE perf_scorecard SET status = $2 WHERE id = $1`, [id, to]);
        if (to === "self_evaluation") await this.c.notify(tx, tenantId, "performance.self_evaluation_open", s, [s["employee_user_id"]], { closes: s["ac"] });
      }
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.self_eval_setting", "perf_scorecard", id, { before: { required: s["self_eval_required"] }, after: { required: v.required } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** HR waives a missed self-evaluation (with a reason) and it moves to HR screening. */
  async waiveSelf(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.hrStep(tx, p, tenantId, id, "self_evaluation");
      const v = parseWith(reason, input);
      await tx.query(`UPDATE perf_scorecard SET status = 'hr_screening', self_eval_waived_by = $2, self_eval_waive_reason = $3, updated_by = $2 WHERE id = $1`, [id, p.userId, v.reason]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.self_waived", "perf_scorecard", id, { before: { status: "self_evaluation" }, after: { status: "hr_screening" }, reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** HR sends a self-evaluation back to the employee, with a reason. */
  async returnToEmployee(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.hrStep(tx, p, tenantId, id, "hr_screening");
      const v = parseWith(reason, input);
      if (!s["self_eval_required"] || s["self_eval_waived_by"] || !s["self_submitted_at"]) throw fail(409, "no_self_eval", "There is no self-evaluation to send back.");
      await tx.query(`UPDATE perf_scorecard SET status = 'self_evaluation', returned_reason = $2, self_submitted_at = NULL, updated_by = $3 WHERE id = $1`, [id, v.reason, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.returned_to_employee", "perf_scorecard", id, { before: { status: "hr_screening" }, after: { status: "self_evaluation" }, reason: v.reason });
      await this.c.notify(tx, tenantId, "performance.returned", s, [s["employee_user_id"]], { to: "employee", reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** HR sends screened scorecards to their managers (one or many). The manager can evaluate only after this. */
  async sendToManager(tenantId: string, p: Principal, input: unknown): Promise<{ sent: string[]; skipped: Array<{ id: string; reason: string }> }> {
    const v = parseWith(bulk, input);
    if (!isHr(p, tenantId)) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const sent: string[] = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      for (const id of v.ids) {
        try {
          const s = await this.hrStep(tx, p, tenantId, id, "hr_screening");
          if (!s["reviewer_employee_id"]) throw fail(409, "no_reviewer", "No manager is set to evaluate this person. Choose one first.");
          await tx.query(`UPDATE perf_scorecard SET status = 'manager_evaluation', returned_reason = NULL, updated_by = $2 WHERE id = $1`, [id, p.userId]);
          await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.sent_to_manager", "perf_scorecard", id, { before: { status: "hr_screening" }, after: { status: "manager_evaluation", reviewer: s["reviewer_employee_id"] } });
          await this.c.notify(tx, tenantId, "performance.to_manager", s, [s["reviewer_user_id"]]);
          sent.push(id);
        } catch (e) {
          if (v.ids.length === 1) throw e;
          skipped.push({ id, reason: (e as Error).message });
        }
      }
      return { sent, skipped };
    });
  }

  /** HR chooses who evaluates (before the manager evaluation starts or while it waits for them). */
  async setReviewer(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    if (!isHr(p, tenantId)) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.c.load(tx, id, true);
      const v = parseWith(z.object({ employeeId: z.string().uuid() }).strict(), input);
      if (!OPEN_STATUSES.includes(s["status"]) || s["status"] === "hr_review") throw fail(409, "wrong_phase", "The evaluator can no longer be changed.");
      if (v.employeeId === s["employee_id"]) throw fail(400, "self_reviewer", "A person cannot evaluate themselves.");
      const [e] = await tx.query(`SELECT id, user_id FROM employee WHERE id = $1 AND deleted_at IS NULL AND status IN ('active','on_leave')`, [v.employeeId]);
      if (!e) throw notFound("Employee");
      await tx.query(`UPDATE perf_scorecard SET reviewer_employee_id = $2, updated_by = $3 WHERE id = $1`, [id, v.employeeId, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.reviewer_set", "perf_scorecard", id, { before: { reviewer: s["reviewer_employee_id"] }, after: { reviewer: v.employeeId } });
      if (s["status"] === "manager_evaluation") await this.c.notify(tx, tenantId, "performance.to_manager", s, [e["user_id"]]);
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  // -- manager evaluation -------------------------------------------------------------------------------------------------------------

  async saveManager(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      const v = parseWith(managerInput, input);
      if (!a.reviewer) throw forbidden();
      if (s["status"] !== "manager_evaluation") throw fail(409, "not_sent", "HR has not sent this scorecard to you for evaluation.");
      const scale = await this.c.scaleOf(tx, s["rating_scale_id"]);
      const cap = String(s["achievement_cap_pct"]);
      const items = await this.c.items(tx, s["id"]);
      for (const x of v.items) {
        const i = items.find((r) => r["id"] === x.itemId);
        if (!i) throw notFound("KPI");
        this.checkScore(x.managerScore, scale, `The score for "${i["title"]}"`);
        if (x.actual !== undefined && x.actual !== null) {
          if (!x.overrideReason) throw fail(400, "reason_required", `Give a reason for changing the actual of "${i["title"]}".`);
          if (i["measure_type"] === "scale") throw fail(400, "validation_error", `"${i["title"]}" is rated directly; it has no actual.`);
          this.checkActual(i, x.actual, cap);
          await tx.query(`UPDATE perf_item SET actual = $2, actual_source = 'override', override_reason = $3 WHERE id = $1`, [i["id"], x.actual, x.overrideReason]);
          await this.c.audit(tx, tenantId, p.userId, "perf_item.actual_override", "perf_item", i["id"], { before: { actual: i["actual"], source: i["actual_source"] }, after: { actual: x.actual }, reason: x.overrideReason });
          await this.c.recompute(tx, i["id"], cap);
        }
        await tx.query(
          `UPDATE perf_item SET manager_score = CASE WHEN $2 THEN $3::numeric ELSE manager_score END, manager_comment = CASE WHEN $4 THEN $5 ELSE manager_comment END, updated_by = $6 WHERE id = $1`,
          [i["id"], x.managerScore !== undefined, x.managerScore ?? null, x.managerComment !== undefined, x.managerComment || null, p.userId],
        );
      }
      if (v.overallComment !== undefined) await tx.query(`UPDATE perf_scorecard SET manager_comment = $2 WHERE id = $1`, [s["id"], v.overallComment || null]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.manager_saved", "perf_scorecard", s["id"], { after: { items: v.items.length } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), a);
    });
  }

  /** The manager submits: it goes back to HR for the final review (D310). */
  async submitManager(tenantId: string, p: Principal, id: string): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      if (!a.reviewer) throw forbidden();
      if (s["status"] !== "manager_evaluation") throw fail(409, "not_sent", "HR has not sent this scorecard to you for evaluation.");
      for (const i of await this.c.items(tx, s["id"])) if (i["manager_score"] === null) throw fail(422, "incomplete", `Give a score for "${i["title"]}".`);
      await tx.query(`UPDATE perf_scorecard SET status = 'hr_review', manager_submitted_at = $2, returned_reason = NULL, updated_by = $3 WHERE id = $1`, [s["id"], this.c.now(), p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.manager_submitted", "perf_scorecard", s["id"], { before: { status: "manager_evaluation" }, after: { status: "hr_review" } });
      await this.c.notify(tx, tenantId, "performance.to_hr", s, await this.c.hrUsers(tx), { stage: "review" });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, s["id"]), a);
    });
  }

  async returnToManager(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.hrStep(tx, p, tenantId, id, "hr_review");
      const v = parseWith(reason, input);
      await tx.query(`UPDATE perf_scorecard SET status = 'manager_evaluation', returned_reason = $2, updated_by = $3 WHERE id = $1`, [id, v.reason, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.returned_to_manager", "perf_scorecard", id, { before: { status: "hr_review" }, after: { status: "manager_evaluation" }, reason: v.reason });
      await this.c.notify(tx, tenantId, "performance.returned", s, [s["reviewer_user_id"]], { to: "manager", reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  /** HR finalizes (one or many): the overall score and rating are computed from the manager's scores and the scorecard is locked. */
  async finalize(tenantId: string, p: Principal, input: unknown): Promise<{ finalized: string[]; skipped: Array<{ id: string; reason: string }> }> {
    const v = parseWith(bulk, input);
    if (!isHr(p, tenantId)) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const finalized: string[] = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      for (const id of v.ids) {
        try {
          const s = await this.hrStep(tx, p, tenantId, id, "hr_review");
          const items = await this.c.items(tx, id);
          if (!items.length || items.some((i) => i["manager_score"] === null)) throw fail(422, "incomplete", "Every KPI needs the manager's score.");
          const overall = overallScore(items.map((i) => ({ weight: String(i["weight"]), score: String(i["manager_score"]) })));
          const label = bandFor(overall, (await this.c.scaleOf(tx, s["rating_scale_id"])).bands);
          await tx.query(`UPDATE perf_scorecard SET status = 'finalized', overall_score = $2, rating_label = $3, locked_at = $4, locked_by = $5, returned_reason = NULL, updated_by = $5 WHERE id = $1`,
            [id, overall, label, this.c.now(), p.userId]);
          await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.finalized", "perf_scorecard", id, { before: { status: "hr_review" }, after: { status: "finalized", ratingLabel: label } });
          await this.c.notify(tx, tenantId, "performance.finalized", s, [s["employee_user_id"]], {}, `performance.finalized:${id}:${this.c.now().getTime()}`);
          finalized.push(id);
        } catch (e) {
          if (v.ids.length === 1) throw e;
          skipped.push({ id, reason: (e as Error).message });
        }
      }
      return { finalized, skipped };
    });
  }

  async acknowledge(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { s, a } = await this.c.readable(tx, p, tenantId, id, true);
      const v = parseWith(z.object({ comment: z.string().trim().max(2000).nullish() }).strict(), input ?? {});
      if (!a.self) throw forbidden();
      if (s["status"] !== "finalized") throw fail(409, "not_finalized", "Only a finalized scorecard can be acknowledged.");
      if (s["acknowledged_at"]) throw fail(409, "already_acknowledged", "You already acknowledged this scorecard.");
      await tx.query(`UPDATE perf_scorecard SET acknowledged_at = $2, employee_comment = $3, updated_by = $4 WHERE id = $1`, [id, this.c.now(), v.comment || null, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.acknowledged", "perf_scorecard", id, { after: { comment: Boolean(v.comment) } });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), a);
    });
  }

  async withdraw(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    if (!isHr(p, tenantId)) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.c.load(tx, id, true);
      const v = parseWith(reason, input);
      if (!OPEN_STATUSES.includes(s["status"])) throw fail(409, "wrong_phase", "Only an open scorecard can be withdrawn.");
      if (s["goals_instance_id"] && s["status"] === "goals_submitted") {
        await this.d.workflow.cancel(tenantId, { userId: p.userId, canManage: true }, s["goals_instance_id"], "Scorecard withdrawn").catch(() => undefined);
      }
      await tx.query(`UPDATE perf_scorecard SET status = 'withdrawn', withdrawn_reason = $2, updated_by = $3 WHERE id = $1`, [id, v.reason, p.userId]);
      await this.c.audit(tx, tenantId, p.userId, "perf_scorecard.withdrawn", "perf_scorecard", id, { before: { status: s["status"] }, after: { status: "withdrawn" }, reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  // -- reopen (D308) -----------------------------------------------------------------------------------------------------------------

  async requestReopen(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScorecardView> {
    if (!isHr(p, tenantId)) throw forbidden();
    await this.ensureWorkflow(tenantId, p.userId, REOPEN_WORKFLOW);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const s = await this.c.load(tx, id, true);
      const v = parseWith(reason, input);
      if (s["status"] !== "finalized") throw fail(409, "not_finalized", "Only a finalized scorecard can be reopened.");
      if ((await tx.query(`SELECT 1 FROM perf_reopen WHERE scorecard_id = $1 AND status = 'pending'`, [id])).length) throw fail(409, "reopen_pending", "A request to reopen this scorecard is already waiting.");
      const rid = newId();
      await tx.query(`INSERT INTO perf_reopen (id, tenant_id, scorecard_id, reason, requested_by, previous_overall_score, previous_rating_label) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [rid, tenantId, id, v.reason, p.userId, s["overall_score"], s["rating_label"]]);
      const inst = await this.d.workflow.submit(tx, { tenantId, definitionKey: REOPEN_WORKFLOW.key, entityType: "perf_reopen", entityId: rid, requesterUserId: p.userId, payload: { scorecardId: id, employeeId: s["employee_id"] } });
      await tx.query(`UPDATE perf_reopen SET workflow_instance_id = $2 WHERE id = $1`, [rid, inst.id]);
      await this.c.audit(tx, tenantId, p.userId, "perf_reopen.requested", "perf_scorecard", id, { after: { reopenId: rid }, reason: v.reason });
      return this.c.view(tx, tenantId, p, await this.c.load(tx, id), await this.c.access(tx, p, tenantId, s));
    });
  }

  // -- workflow outcomes ---------------------------------------------------------------------------------------------------------------

  register(outbox: OutboxService): void {
    for (const topic of OUTCOMES) outbox.register(topic, (m) => this.onWorkflowOutcome(m));
  }

  async onWorkflowOutcome(m: OutboxMessage): Promise<void> {
    const pl = m.payload as Row;
    if (!isUuid(pl["entityId"]) || !["perf_scorecard", "perf_reopen"].includes(pl["entityType"])) return;
    const outcome = m.topic.slice("workflow.".length);
    const by = isUuid(pl["decidedBy"]) ? (pl["decidedBy"] as string) : null;
    await this.d.db.withTenant(m.tenantId, async (tx) => {
      if (pl["entityType"] === "perf_scorecard") {
        const [row] = await tx.query(`SELECT id FROM perf_scorecard WHERE id = $1 AND goals_instance_id = $2`, [pl["entityId"], pl["instanceId"]]);
        if (!row) return;
        const s = await this.c.load(tx, row["id"], true);
        if (s["status"] !== "goals_submitted") return;
        if (outcome === "approved") {
          await tx.query(`UPDATE perf_scorecard SET status = 'goals_approved', goals_approved_at = $2, updated_by = $3 WHERE id = $1`, [s["id"], this.c.now(), by]);
          await this.c.audit(tx, m.tenantId, by, "perf_scorecard.goals_approved", "perf_scorecard", s["id"], { after: { status: "goals_approved" } });
          if (s["cycle_status"] === "assessment") await this.cycles.advanceApproved(tx, m.tenantId, by, { ...s, status: "goals_approved" });
        } else {
          const why = typeof pl["reason"] === "string" ? pl["reason"].slice(0, 500) : outcome === "rejected" ? "The goals were not approved." : `The approval ${outcome}.`;
          await tx.query(`UPDATE perf_scorecard SET status = 'draft', goals_instance_id = NULL, returned_reason = $2, updated_by = $3 WHERE id = $1`, [s["id"], why, by]);
          await this.c.audit(tx, m.tenantId, by, `perf_scorecard.goals_${outcome}`, "perf_scorecard", s["id"], { after: { status: "draft" }, reason: why });
        }
        return;
      }
      const [r] = await tx.query(`SELECT * FROM perf_reopen WHERE id = $1 AND workflow_instance_id = $2 FOR UPDATE`, [pl["entityId"], pl["instanceId"]]);
      if (!r || r["status"] !== "pending") return;
      await tx.query(`UPDATE perf_reopen SET status = $2, decided_by = $3, decided_at = $4 WHERE id = $1`, [r["id"], outcome, by, this.c.now()]);
      if (outcome !== "approved") return;
      // only this transaction may change the locked scorecard, and only this one
      await tx.query(`SELECT set_config('app.perf_reopen', $1, true)`, [r["scorecard_id"]]);
      await tx.query(`UPDATE perf_scorecard SET status = 'hr_review', overall_score = NULL, rating_label = NULL, locked_at = NULL, locked_by = NULL, acknowledged_at = NULL, updated_by = $2 WHERE id = $1`,
        [r["scorecard_id"], by]);
      await tx.query(`SELECT set_config('app.perf_reopen', '', true)`);
      await this.c.audit(tx, m.tenantId, by, "perf_scorecard.reopened", "perf_scorecard", r["scorecard_id"], {
        before: { status: "finalized", ratingLabel: r["previous_rating_label"] }, after: { status: "hr_review" }, reason: r["reason"],
      });
      const s = await this.c.load(tx, r["scorecard_id"]);
      await this.c.notify(tx, m.tenantId, "performance.reopened", s, [s["employee_user_id"], s["reviewer_user_id"]], { reason: r["reason"] });
    });
  }

  // -- files on a KPI (AC-K12) ------------------------------------------------------------------------------------------------------

  /** A file on a KPI: support when setting goals (draft) or evidence during the evaluations. 5 MB, PDF/PNG/JPEG/.docx, scanned, encrypted. */
  async attachFile(tenantId: string, p: Principal, itemId: string, input: unknown): Promise<ScorecardView> {
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now, so files cannot be attached.");
    let file!: ReturnType<typeof checkUploadedFile>;
    const pre = await this.d.db.withTenant(tenantId, async (tx) => {
      const i = await this.itemOf(tx, itemId);
      const { s, a } = await this.c.readable(tx, p, tenantId, i["scorecard_id"]);
      file = checkUploadedFile((input ?? {}) as Row, MAX_FILE_BYTES);
      const stage = s["status"] === "draft" ? "goal" : "evidence";
      const allowed = (s["status"] === "draft" && (a.self || a.reviewer || a.team || a.hr)) || (s["status"] === "self_evaluation" && a.self) || (s["status"] === "manager_evaluation" && a.reviewer);
      if (!allowed) throw fail(409, "not_editable", "Files can be attached while setting goals, or during your own evaluation step.");
      const [n] = await tx.query(`SELECT count(*)::int AS n FROM perf_item_file WHERE item_id = $1 AND deleted_at IS NULL`, [itemId]);
      if (n!["n"] >= MAX_FILES_PER_ITEM) throw fail(422, "too_many_files", `A KPI can have at most ${MAX_FILES_PER_ITEM} files.`);
      return { s, stage };
    });
    let scan: "clean" | "skipped" = "skipped";
    if (this.d.scanner) {
      let result;
      try {
        result = await this.d.scanner.scan(file.bytes);
      } catch {
        throw fail(503, "scan_unavailable", "The file could not be scanned right now, so it was not accepted. Try again shortly.");
      }
      if (!result.clean) {
        await this.d.db.withTenant(tenantId, (tx) => this.c.audit(tx, tenantId, p.userId, "perf_item_file.rejected_malware", "perf_item", itemId, { after: { signature: result.signature ?? "unknown" } }));
        throw fail(422, "malware_detected", "The file was rejected because it appears to contain malware.");
      }
      scan = result.skipped ? "skipped" : "clean";
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      const fid = newId();
      const sealed = await this.d.cipher!.encrypt(tenantId, file.bytes, `perf_item_file.${fid}`, tx);
      const key = `tenants/${tenantId}/kpi/${pre.s["id"]}/${fid}`;
      await this.d.storage!.put(key, sealed, "application/octet-stream");
      await tx.query(
        `INSERT INTO perf_item_file (id, tenant_id, item_id, stage, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [fid, tenantId, itemId, pre.stage, key, file.bytes.length, createHash("sha256").update(file.bytes).digest("hex"), file.contentType, file.filename, scan, p.userId],
      );
      await this.c.audit(tx, tenantId, p.userId, "perf_item_file.create", "perf_item", itemId, { after: { fileId: fid, stage: pre.stage, sizeBytes: file.bytes.length } });
      const s = await this.c.load(tx, pre.s["id"]);
      return this.c.view(tx, tenantId, p, s, await this.c.access(tx, p, tenantId, s));
    });
  }

  /** Opens a KPI file for anyone who may read the scorecard; every opening by someone other than the employee is logged. */
  async downloadFile(tenantId: string, p: Principal, fileId: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available right now.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!isUuid(fileId)) throw notFound("File");
      const [f] = await tx.query(`SELECT f.*, i.scorecard_id FROM perf_item_file f JOIN perf_item i ON i.id = f.item_id WHERE f.id = $1 AND f.deleted_at IS NULL`, [fileId]);
      if (!f) throw notFound("File");
      let a;
      try {
        a = (await this.c.readable(tx, p, tenantId, f["scorecard_id"])).a;
      } catch {
        throw notFound("File");
      }
      const sealed = await this.d.storage!.get(f["storage_key"]);
      const bytes = Buffer.from(await this.d.cipher!.decrypt(tenantId, sealed, `perf_item_file.${f["id"]}`, tx));
      if (createHash("sha256").update(bytes).digest("hex") !== f["sha256"]) throw fail(500, "integrity_failure", "The stored file failed its integrity check.");
      if (!a.self) {
        await tx.query(
          `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,'perf_item_file',$5,$6,$7,$8)`,
          [newId(), tenantId, p.userId, p.roles.join(","), fileId, ["document"], "KPI file opened", this.c.now()],
        );
      }
      return { bytes, fileName: f["original_name"], contentType: f["content_type"] };
    });
  }

  /** True when the principal is the company owner role (for tests and the reopen approver). */
  static ownerLike(p: Principal, tenantId: string) {
    return authorize(p, "tenant.manage", { tenantId }).allowed;
  }
}
