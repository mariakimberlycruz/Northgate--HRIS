import { z } from "zod";
import { isUuid, newId, type Tx } from "@northgate/platform-db";
import { CURRENT_EMPLOYMENT } from "@northgate/platform-hr";
import type { Principal } from "@northgate/platform-identity";
import { notFound } from "@northgate/validation";
import { Core, OPEN_STATUSES, SC_SELECT } from "./core.js";
import type { PerformanceLibrary } from "./library.js";
import { dec, fail, isoDate, needHr, parseWith, viewsAll, type Row } from "./common.js";

// Review cycles (Blocks K2, K3): HR creates a cycle, opens goal setting (one scorecard per eligible person), starts it, opens the
// assessment, and closes it once every scorecard is finalized or withdrawn. A daily sweep keeps reviewers and separations current, moves
// phases on their dates, refreshes attendance-based actuals and sends reminders.

export type CycleStatus = "draft" | "goal_setting" | "in_progress" | "assessment" | "finalized" | "cancelled";
export interface CycleView {
  id: string; name: string; periodStart: string; periodEnd: string; goalSettingOpen: string; goalSettingClose: string; assessmentOpen: string; assessmentClose: string;
  ratingScaleId: string; achievementCapPct: string; eligibilityDays: number; selfEval: { mode: "all" | "none" | "selected"; departmentIds: string[]; positionIds: string[]; jobGradeIds: string[]; employeeIds: string[] };
  defaultTemplateId: string | null; status: CycleStatus; counts: Record<string, number>;
}

const ids = z.array(z.string().uuid()).max(2000).optional();
const cycleInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    periodStart: isoDate, periodEnd: isoDate, goalSettingOpen: isoDate, goalSettingClose: isoDate, assessmentOpen: isoDate, assessmentClose: isoDate,
    ratingScaleId: z.string().uuid().nullish(),
    achievementCapPct: z.string().regex(/^\d{3}(\.\d{1,2})?$/, "a percentage from 100 to 300").optional(),
    eligibilityDays: z.number().int().min(0).max(365).optional(),
    selfEval: z.object({ mode: z.enum(["all", "none", "selected"]), departmentIds: ids, positionIds: ids, jobGradeIds: ids, employeeIds: ids }).strict().optional(),
    defaultTemplateId: z.string().uuid().nullish(),
  })
  .strict();

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const realDate = (d: string) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

export class PerformanceCycles {
  constructor(private readonly c: Core, private readonly lib: PerformanceLibrary) {}

  private get d() {
    return this.c.d;
  }

  private async view(tx: Tx, r: Row): Promise<CycleView> {
    const sel = (r["self_eval_selection"] ?? {}) as Row;
    const counts = await tx.query(`SELECT status, count(*)::int AS n FROM perf_scorecard WHERE cycle_id = $1 AND deleted_at IS NULL GROUP BY status`, [r["id"]]);
    return {
      id: r["id"], name: r["name"], periodStart: r["ps"], periodEnd: r["pe"], goalSettingOpen: r["gso"], goalSettingClose: r["gsc"], assessmentOpen: r["ao"], assessmentClose: r["ac"],
      ratingScaleId: r["rating_scale_id"], achievementCapPct: dec(r["achievement_cap_pct"], 2)!, eligibilityDays: r["eligibility_days"],
      selfEval: { mode: r["self_eval_mode"], departmentIds: sel["departmentIds"] ?? [], positionIds: sel["positionIds"] ?? [], jobGradeIds: sel["jobGradeIds"] ?? [], employeeIds: sel["employeeIds"] ?? [] },
      defaultTemplateId: r["default_template_id"] ?? null, status: r["status"], counts: Object.fromEntries(counts.map((x) => [x["status"], x["n"]])),
    };
  }
  private static SELECT = `SELECT *, to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe, to_char(goal_setting_open,'YYYY-MM-DD') AS gso,
    to_char(goal_setting_close,'YYYY-MM-DD') AS gsc, to_char(assessment_open,'YYYY-MM-DD') AS ao, to_char(assessment_close,'YYYY-MM-DD') AS ac FROM perf_cycle`;

  async loadCycle(tx: Tx, id: string, lock = false): Promise<Row> {
    if (!isUuid(id)) throw notFound("Cycle");
    const [r] = await tx.query(`${PerformanceCycles.SELECT} WHERE id = $1 AND deleted_at IS NULL ${lock ? "FOR UPDATE" : ""}`, [id]);
    if (!r) throw notFound("Cycle");
    return r;
  }

  async list(tenantId: string, p: Principal): Promise<{ items: CycleView[] }> {
    if (!viewsAll(p, tenantId)) throw fail(403, "forbidden", "Only HR can see review cycles.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`${PerformanceCycles.SELECT} WHERE deleted_at IS NULL ORDER BY period_start DESC, created_at DESC`);
      return { items: await Promise.all(rows.map((r) => this.view(tx, r))) };
    });
  }

  async get(tenantId: string, p: Principal, id: string): Promise<CycleView> {
    if (!viewsAll(p, tenantId)) throw fail(403, "forbidden", "Only HR can see review cycles.");
    return this.d.db.withTenant(tenantId, async (tx) => this.view(tx, await this.loadCycle(tx, id)));
  }

  private async validate(tx: Tx, tenantId: string, p: Principal, v: z.infer<typeof cycleInput>) {
    const dates = [v.periodStart, v.periodEnd, v.goalSettingOpen, v.goalSettingClose, v.assessmentOpen, v.assessmentClose];
    if (!dates.every(realDate)) throw fail(400, "validation_error", "Every date must be a real date like 2030-01-31.");
    if (v.periodEnd < v.periodStart) throw fail(400, "invalid_dates", "The period must end on or after it starts.");
    if (v.periodEnd > addDays(v.periodStart, 366)) throw fail(400, "invalid_dates", "A review period can be at most 12 months.");
    if (!(v.goalSettingOpen <= v.goalSettingClose && v.goalSettingClose <= v.assessmentOpen && v.assessmentOpen <= v.assessmentClose)) {
      throw fail(400, "invalid_dates", "The phases must be in order: goal setting opens, closes, then the assessment opens and closes.");
    }
    const scaleId = v.ratingScaleId ?? (await this.lib.ensureDefaultScale(tx, tenantId, p.userId));
    if (!(await tx.query(`SELECT 1 FROM perf_rating_scale WHERE id = $1 AND active AND deleted_at IS NULL`, [scaleId])).length) throw notFound("Rating scale");
    if (v.defaultTemplateId && !(await tx.query(`SELECT 1 FROM perf_template WHERE id = $1 AND active AND deleted_at IS NULL`, [v.defaultTemplateId])).length) throw notFound("Template");
    const sel = v.selfEval ?? { mode: "all" as const };
    const selection = sel.mode === "selected"
      ? { departmentIds: sel.departmentIds ?? [], positionIds: sel.positionIds ?? [], jobGradeIds: sel.jobGradeIds ?? [], employeeIds: sel.employeeIds ?? [] }
      : {};
    if (sel.mode === "selected" && Object.values(selection).every((a) => (a as string[]).length === 0)) {
      throw fail(400, "empty_selection", "Choose at least one department, position, job level or person who self-evaluates, or pick everyone or no one.");
    }
    return { scaleId, mode: sel.mode, selection };
  }

  async create(tenantId: string, p: Principal, input: unknown): Promise<CycleView> {
    needHr(p, tenantId);
    const v = parseWith(cycleInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { scaleId, mode, selection } = await this.validate(tx, tenantId, p, v);
      const id = newId();
      await tx.query(
        `INSERT INTO perf_cycle (id, tenant_id, name, period_start, period_end, goal_setting_open, goal_setting_close, assessment_open, assessment_close, rating_scale_id,
                                 achievement_cap_pct, eligibility_days, self_eval_mode, self_eval_selection, default_template_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, tenantId, v.name, v.periodStart, v.periodEnd, v.goalSettingOpen, v.goalSettingClose, v.assessmentOpen, v.assessmentClose, scaleId,
          v.achievementCapPct ?? "120", v.eligibilityDays ?? 30, mode, JSON.stringify(selection), v.defaultTemplateId ?? null, p.userId],
      );
      await this.c.audit(tx, tenantId, p.userId, "perf_cycle.create", "perf_cycle", id, { after: { name: v.name, periodStart: v.periodStart, periodEnd: v.periodEnd, selfEval: mode } });
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  /** Only a draft cycle can be changed. */
  async update(tenantId: string, p: Principal, id: string, input: unknown): Promise<CycleView> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      const v = parseWith(cycleInput, input);
      if (r["status"] !== "draft") throw fail(409, "cycle_started", "Only a draft cycle can be changed.");
      const { scaleId, mode, selection } = await this.validate(tx, tenantId, p, v);
      await tx.query(
        `UPDATE perf_cycle SET name=$2, period_start=$3, period_end=$4, goal_setting_open=$5, goal_setting_close=$6, assessment_open=$7, assessment_close=$8, rating_scale_id=$9,
                achievement_cap_pct=$10, eligibility_days=$11, self_eval_mode=$12, self_eval_selection=$13, default_template_id=$14, updated_by=$15 WHERE id = $1`,
        [id, v.name, v.periodStart, v.periodEnd, v.goalSettingOpen, v.goalSettingClose, v.assessmentOpen, v.assessmentClose, scaleId,
          v.achievementCapPct ?? "120", v.eligibilityDays ?? 30, mode, JSON.stringify(selection), v.defaultTemplateId ?? null, p.userId],
      );
      await this.c.audit(tx, tenantId, p.userId, "perf_cycle.update", "perf_cycle", id, { after: { name: v.name, selfEval: mode } });
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  private async setStatus(tx: Tx, tenantId: string, actor: string | null, r: Row, to: string) {
    await tx.query(`UPDATE perf_cycle SET status = $2, updated_by = $3 WHERE id = $1`, [r["id"], to, actor]);
    await this.c.audit(tx, tenantId, actor, `perf_cycle.${to}`, "perf_cycle", r["id"], { before: { status: r["status"] }, after: { status: to } });
  }

  /** Opens goal setting: one scorecard for each eligible person, from their position's template or the cycle's default. */
  async openGoalSetting(tenantId: string, p: Principal, id: string): Promise<CycleView & { created: number }> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      if (r["status"] !== "draft") throw fail(409, "wrong_phase", "Goal setting can only be opened on a draft cycle.");
      await this.setStatus(tx, tenantId, p.userId, r, "goal_setting");
      const created = await this.generate(tx, tenantId, p.userId, { ...r, status: "goal_setting" });
      return { ...(await this.view(tx, await this.loadCycle(tx, id))), created };
    });
  }

  /** Adds people who became eligible since goal setting opened (new hires). */
  async addNewlyEligible(tenantId: string, p: Principal, id: string): Promise<{ created: number }> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      if (!["goal_setting", "in_progress"].includes(r["status"])) throw fail(409, "wrong_phase", "People can be added only while goal setting is open or the cycle is in progress.");
      return { created: await this.generate(tx, tenantId, p.userId, r) };
    });
  }

  private async generate(tx: Tx, tenantId: string, actor: string, r: Row): Promise<number> {
    const asOf = this.c.today() < r["pe"] ? this.c.today() : r["pe"];
    const lastHire = addDays(r["pe"], -Number(r["eligibility_days"]));
    const people = await tx.query(
      `SELECT e.id, e.user_id, m.position_id, m.department_id, m.job_grade_id, m.manager_employee_id, pos.title AS position_title, dep.name AS department_name
         FROM employee e
         JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$1")}
         LEFT JOIN position pos ON pos.id = m.position_id
         LEFT JOIN department dep ON dep.id = m.department_id
        WHERE e.deleted_at IS NULL AND e.erased_at IS NULL AND e.status IN ('active', 'on_leave') AND e.date_hired <= $2::date
          AND NOT EXISTS (SELECT 1 FROM perf_scorecard s WHERE s.cycle_id = $3 AND s.employee_id = e.id)
        ORDER BY e.employee_no`,
      [asOf, lastHire, r["id"]],
    );
    const sel = (r["self_eval_selection"] ?? {}) as Record<string, string[]>;
    const has = (k: string, v: unknown) => typeof v === "string" && (sel[k] ?? []).includes(v);
    let n = 0;
    for (const e of people) {
      // a person without a login cannot fill a self-evaluation; their scorecard goes straight to HR
      const required = Boolean(e["user_id"]) && (r["self_eval_mode"] === "all"
        || (r["self_eval_mode"] === "selected" && (has("employeeIds", e["id"]) || has("departmentIds", e["department_id"]) || has("positionIds", e["position_id"]) || has("jobGradeIds", e["job_grade_id"]))));
      const sid = newId();
      const reviewer = e["manager_employee_id"] && e["manager_employee_id"] !== e["id"] ? e["manager_employee_id"] : null;
      await tx.query(
        `INSERT INTO perf_scorecard (id, tenant_id, cycle_id, employee_id, reviewer_employee_id, job_snapshot, self_eval_required, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [sid, tenantId, r["id"], e["id"], reviewer, JSON.stringify({ positionId: e["position_id"], positionTitle: e["position_title"], departmentId: e["department_id"], departmentName: e["department_name"], jobGradeId: e["job_grade_id"] }), required, actor],
      );
      const [tpl] = e["position_id"] ? await tx.query(`SELECT id FROM perf_template WHERE position_id = $1 AND active AND deleted_at IS NULL`, [e["position_id"]]) : [];
      const templateId = tpl?.["id"] ?? r["default_template_id"] ?? null;
      if (templateId) {
        const lines = await tx.query(`SELECT i.*, k.name, k.description, k.how_measured, k.measure_type, k.unit, k.system_source, k.direction FROM perf_template_item i JOIN perf_kpi k ON k.id = i.kpi_id WHERE i.template_id = $1 ORDER BY i.sort`, [templateId]);
        for (const l of lines) {
          await tx.query(
            `INSERT INTO perf_item (id, tenant_id, scorecard_id, kpi_id, created_by_role, title, description, how_measured, measure_type, system_source, direction, unit, weight, target, sort, created_by)
             VALUES ($1,$2,$3,$4,'template',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [newId(), tenantId, sid, l["kpi_id"], l["name"], l["description"], l["how_measured"], l["measure_type"], l["system_source"], l["direction"], l["unit"], l["weight"], l["default_target"], l["sort"], actor],
          );
        }
      }
      await this.c.audit(tx, tenantId, actor, "perf_scorecard.create", "perf_scorecard", sid, { after: { cycleId: r["id"], employeeId: e["id"], selfEvalRequired: required, templateId } });
      const s = await this.c.load(tx, sid);
      await this.c.notify(tx, tenantId, "performance.goals_open", s, [e["user_id"]], {}, `performance.goals_open:${sid}`);
      n++;
    }
    return n;
  }

  async start(tenantId: string, p: Principal, id: string): Promise<CycleView> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      if (r["status"] !== "goal_setting") throw fail(409, "wrong_phase", "Only a cycle in goal setting can be started.");
      await this.setStatus(tx, tenantId, p.userId, r, "in_progress");
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  async openAssessment(tenantId: string, p: Principal, id: string): Promise<CycleView> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      if (!["goal_setting", "in_progress"].includes(r["status"])) throw fail(409, "wrong_phase", "The assessment can be opened only after goal setting.");
      await this.doOpenAssessment(tx, tenantId, p.userId, r);
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  /** Every scorecard with approved goals moves to its first evaluation step; the reviewer is the manager as of today (AK1). */
  async doOpenAssessment(tx: Tx, tenantId: string, actor: string | null, r: Row): Promise<void> {
    await this.setStatus(tx, tenantId, actor, r, "assessment");
    const ready = await tx.query(`${SC_SELECT} WHERE s.cycle_id = $1 AND s.status = 'goals_approved' AND s.deleted_at IS NULL`, [r["id"]]);
    for (const s of ready) await this.advanceApproved(tx, tenantId, actor, s);
  }

  /** Approved goals in an open assessment: to the self-evaluation if HR asked for one, otherwise straight to HR. */
  async advanceApproved(tx: Tx, tenantId: string, actor: string | null, s: Row): Promise<void> {
    await this.syncReviewer(tx, tenantId, actor, s);
    const to = s["self_eval_required"] ? "self_evaluation" : "hr_screening";
    await tx.query(`UPDATE perf_scorecard SET status = $2, returned_reason = NULL, updated_by = $3 WHERE id = $1`, [s["id"], to, actor]);
    await this.c.audit(tx, tenantId, actor, `perf_scorecard.${to}`, "perf_scorecard", s["id"], { before: { status: s["status"] }, after: { status: to } });
    await this.c.refreshSystemActuals(tx, s);
    if (to === "self_evaluation") await this.c.notify(tx, tenantId, "performance.self_evaluation_open", s, [s["employee_user_id"]], { closes: s["ac"] }, `performance.self_open:${s["id"]}`);
    else await this.c.notify(tx, tenantId, "performance.to_hr", s, await this.c.hrUsers(tx), { stage: "screening" });
  }

  /** The reviewer follows the person's current manager until the manager evaluation starts (AK1, AC-K08). */
  async syncReviewer(tx: Tx, tenantId: string, actor: string | null, s: Row): Promise<boolean> {
    const [m] = await tx.query(`SELECT m.manager_employee_id FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} ORDER BY m.effective_from DESC LIMIT 1`, [s["employee_id"], this.c.today()]);
    const mgr = m?.["manager_employee_id"] && m["manager_employee_id"] !== s["employee_id"] ? m["manager_employee_id"] : null;
    if (!mgr || mgr === s["reviewer_employee_id"]) return false;
    await tx.query(`UPDATE perf_scorecard SET reviewer_employee_id = $2, updated_by = $3 WHERE id = $1`, [s["id"], mgr, actor]);
    await this.c.audit(tx, tenantId, actor, "perf_scorecard.reviewer_changed", "perf_scorecard", s["id"], { before: { reviewer: s["reviewer_employee_id"] }, after: { reviewer: mgr } });
    s["reviewer_employee_id"] = mgr;
    return true;
  }

  /** Closes the cycle once every scorecard is finalized or withdrawn. */
  async close(tenantId: string, p: Principal, id: string): Promise<CycleView> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      if (r["status"] !== "assessment") throw fail(409, "wrong_phase", "Only a cycle in its assessment can be closed.");
      const [open] = await tx.query(`SELECT count(*)::int AS n FROM perf_scorecard WHERE cycle_id = $1 AND status = ANY($2::text[]) AND deleted_at IS NULL`, [id, OPEN_STATUSES]);
      if (open!["n"] > 0) throw fail(409, "scorecards_open", `${open!["n"]} scorecard(s) are not finalized yet. Finalize or withdraw them first.`);
      await this.setStatus(tx, tenantId, p.userId, r, "finalized");
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  /** A cycle that has not reached the assessment can be cancelled; its scorecards are withdrawn. */
  async cancel(tenantId: string, p: Principal, id: string, input: unknown): Promise<CycleView> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id, true);
      const v = parseWith(z.object({ reason: z.string().trim().min(1).max(500) }).strict(), input);
      if (!["draft", "goal_setting", "in_progress"].includes(r["status"])) throw fail(409, "wrong_phase", "A cycle in its assessment or closed cannot be cancelled.");
      await tx.query(`UPDATE perf_scorecard SET status = 'withdrawn', withdrawn_reason = $2, updated_by = $3 WHERE cycle_id = $1 AND status = ANY($4::text[])`, [id, `Cycle cancelled: ${v.reason}`.slice(0, 500), p.userId, OPEN_STATUSES]);
      await this.setStatus(tx, tenantId, p.userId, r, "cancelled");
      return this.view(tx, await this.loadCycle(tx, id));
    });
  }

  // -- the daily sweep -------------------------------------------------------------------------------------------------------------------

  /**
   * For one company: separated people's open scorecards are withdrawn; reviewers follow manager changes until the evaluation starts; a
   * cycle moves to in progress after goal setting closes and to its assessment on the opening date; attendance actuals are refreshed
   * during the assessment; employees are reminded 3 days before the self-evaluation closes and the day after it closed.
   */
  async sweep(tenantId: string): Promise<{ withdrawn: number; reviewers: number; phases: number; refreshed: number; reminded: number }> {
    const out = { withdrawn: 0, reviewers: 0, phases: 0, refreshed: 0, reminded: 0 };
    const today = this.c.today();
    await this.d.db.withTenant(tenantId, async (tx) => {
      const gone = await tx.query(
        `UPDATE perf_scorecard s SET status = 'withdrawn', withdrawn_reason = 'The employee has separated.'
           FROM employee e WHERE e.id = s.employee_id AND s.status = ANY($1::text[]) AND s.deleted_at IS NULL
            AND (e.status = 'separated' OR e.erased_at IS NOT NULL OR (e.separated_on IS NOT NULL AND e.separated_on <= $2::date))
         RETURNING s.id`,
        [OPEN_STATUSES, today],
      );
      for (const g of gone) await this.c.audit(tx, tenantId, null, "perf_scorecard.withdrawn", "perf_scorecard", g["id"], { reason: "employee separated" });
      out.withdrawn = gone.length;

      const early = await tx.query(`${SC_SELECT} WHERE s.status IN ('draft','goals_submitted','goals_approved') AND s.deleted_at IS NULL AND c.status IN ('goal_setting','in_progress')`);
      for (const s of early) if (await this.syncReviewer(tx, tenantId, null, s)) out.reviewers++;

      const cycles = await tx.query(`${PerformanceCycles.SELECT} WHERE deleted_at IS NULL AND status IN ('goal_setting','in_progress','assessment')`);
      for (const r of cycles) {
        if (r["status"] === "goal_setting" && today > r["gsc"]) {
          await this.setStatus(tx, tenantId, null, r, "in_progress");
          r["status"] = "in_progress";
          out.phases++;
        }
        if (r["status"] === "in_progress" && today >= r["ao"]) {
          await this.doOpenAssessment(tx, tenantId, null, r);
          out.phases++;
          continue;
        }
        if (r["status"] === "assessment") {
          const live = await tx.query(`${SC_SELECT} WHERE s.cycle_id = $1 AND s.status IN ('self_evaluation','hr_screening','manager_evaluation') AND s.deleted_at IS NULL`, [r["id"]]);
          for (const s of live) out.refreshed += await this.c.refreshSystemActuals(tx, s);
          const remind = today === addDays(r["ac"], -3) ? "soon" : today === addDays(r["ac"], 1) ? "overdue" : null;
          if (remind) {
            for (const s of live.filter((x) => x["status"] === "self_evaluation")) {
              await this.c.notify(tx, tenantId, "performance.reminder", s, [s["employee_user_id"]], { when: remind, closes: r["ac"] }, `performance.reminder:${s["id"]}:${today}`);
              out.reminded++;
            }
          }
        }
      }
    });
    return out;
  }

  async sweepAll(): Promise<{ tenants: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const errors: string[] = [];
    for (const t of tenants) {
      try {
        await this.sweep(t["id"]);
      } catch (e) {
        errors.push(`${t["id"]}: ${(e as Error).message}`);
      }
    }
    if (errors.length) throw new Error(`KPI sweep failed for ${errors.length} company(ies): ${errors.join("; ")}`);
    return { tenants: tenants.length };
  }

  // -- reports (K4) ------------------------------------------------------------------------------------------------------------------

  /** Completion by department, the rating distribution, and achievement by KPI, for one cycle. HR and view_all only. */
  async report(tenantId: string, p: Principal, id: string) {
    if (!viewsAll(p, tenantId)) throw fail(403, "forbidden", "Only HR can see KPI reports.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadCycle(tx, id);
      const byDepartment = await tx.query(
        `SELECT coalesce(s.job_snapshot->>'departmentName', '(no department)') AS department, count(*)::int AS total,
                count(*) FILTER (WHERE s.status = 'finalized')::int AS finalized, count(*) FILTER (WHERE s.status = 'withdrawn')::int AS withdrawn
           FROM perf_scorecard s WHERE s.cycle_id = $1 AND s.deleted_at IS NULL GROUP BY 1 ORDER BY 1`,
        [id],
      );
      const bands = await tx.query(`SELECT label FROM perf_rating_band WHERE scale_id = $1 ORDER BY sort`, [r["rating_scale_id"]]);
      const dist = await tx.query(`SELECT rating_label, count(*)::int AS n FROM perf_scorecard WHERE cycle_id = $1 AND status = 'finalized' GROUP BY 1`, [id]);
      const kpis = await tx.query(
        `SELECT coalesce(k.code, '(own KPI)') AS code, coalesce(k.name, '') AS name, count(*)::int AS items, round(avg(i.achievement_pct), 2)::text AS avg_achievement
           FROM perf_item i JOIN perf_scorecard s ON s.id = i.scorecard_id LEFT JOIN perf_kpi k ON k.id = i.kpi_id
          WHERE s.cycle_id = $1 AND s.status = 'finalized' AND i.deleted_at IS NULL GROUP BY 1, 2 ORDER BY 1`,
        [id],
      );
      return {
        cycleId: id, cycleName: r["name"],
        byDepartment: byDepartment.map((x) => ({ department: x["department"], total: x["total"], finalized: x["finalized"], withdrawn: x["withdrawn"], open: x["total"] - x["finalized"] - x["withdrawn"] })),
        distribution: bands.map((b) => ({ label: b["label"], count: dist.find((x) => x["rating_label"] === b["label"])?.["n"] ?? 0 })),
        kpis: kpis.map((k) => ({ code: k["code"], name: k["name"], items: k["items"], averageAchievementPct: k["avg_achievement"] })),
      };
    });
  }

  /** The cycle's scorecards as CSV (one line per person). Reading it is access-logged like opening each finalized scorecard. */
  async exportCsv(tenantId: string, p: Principal, id: string): Promise<string> {
    if (!viewsAll(p, tenantId)) throw fail(403, "forbidden", "Only HR can export KPI results.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.loadCycle(tx, id);
      const rows = await tx.query(`${SC_SELECT} WHERE s.cycle_id = $1 AND s.deleted_at IS NULL ORDER BY e.employee_no`, [id]);
      const cell = (v: unknown) => {
        const s = String(v ?? "");
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const lines = [["Employee no", "Employee", "Department", "Position", "Reviewer", "Status", "Overall score", "Rating", "Acknowledged"].join(",")];
      for (const s of rows) {
        const v = this.c.summary(s);
        lines.push([v.employeeNo, v.employeeName, v.department, v.position, v.reviewerName, v.status, v.overallScore, v.ratingLabel, v.acknowledgedAt].map(cell).join(","));
      }
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,'perf_cycle',$5,$6,$7,$8)`,
        [newId(), tenantId, p.userId, p.roles.join(","), id, ["overall_score", "rating_label"], "KPI results exported", this.c.now()],
      );
      return lines.join("\r\n") + "\r\n";
    });
  }
}
