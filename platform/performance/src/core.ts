import { Decimal } from "decimal.js";
import { isUuid, newId, recordAudit, type Tx } from "@northgate/platform-db";
import { loadScope } from "@northgate/platform-hr";
import type { Principal } from "@northgate/platform-identity";
import { forbidden, notFound } from "@northgate/validation";
import { achievementPct, bandFor, overallScore, suggestedScore, weightsTotal, type Band, type Direction, type MeasureType } from "./scoring.js";
import { dec, hasPerm, iso, isHr, myEmployee, today, viewsAll, type PerformanceDeps, type Row } from "./common.js";

// What the scorecard flow shares: who may see and do what, the views, notices and the actuals read from attendance.

export type Status = "draft" | "goals_submitted" | "goals_approved" | "self_evaluation" | "hr_screening" | "manager_evaluation" | "hr_review" | "finalized" | "withdrawn";
export const OPEN_STATUSES: Status[] = ["draft", "goals_submitted", "goals_approved", "self_evaluation", "hr_screening", "manager_evaluation", "hr_review"];

export interface Access {
  /** performance.manage: runs the cycle (screens, sends on, finalizes). */
  hr: boolean;
  /** may read it (HR, view_all, the person, their reviewer or a manager above them). */
  read: boolean;
  /** the person it belongs to. */
  self: boolean;
  /** the reviewer named on it (the manager who evaluates). */
  reviewer: boolean;
  /** a manager above the person (reads; may set goals before the evaluation). */
  team: boolean;
  me: string | null;
}

export interface ItemView {
  id: string; kpiId: string | null; createdByRole: string; title: string; description: string | null; howMeasured: string | null; measureType: string;
  systemSource: string | null; direction: string | null; unit: string | null; weight: string; target: string | null; targetDate: string | null;
  actual: string | null; actualSource: string; overrideReason: string | null; achievementPct: string | null; suggestedScore: string | null;
  selfScore: string | null; selfComment: string | null; managerScore: string | null; managerComment: string | null;
  files: Array<{ id: string; stage: string; fileName: string; contentType: string; sizeBytes: number }>;
}
export interface ScorecardSummary {
  id: string; cycleId: string; cycleName: string; cycleStatus: string; employeeId: string; employeeName: string; employeeNo: string;
  department: string | null; position: string | null; reviewerEmployeeId: string | null; reviewerName: string | null; status: Status;
  selfEvalRequired: boolean; selfEvalWaived: boolean; overallScore: string | null; ratingLabel: string | null; acknowledgedAt: string | null;
}
export interface ScorecardView extends ScorecardSummary {
  periodStart: string; periodEnd: string; assessmentClose: string; capPct: string;
  scale: { min: string; max: string; bands: Band[] };
  weightTotal: string; previewScore: string | null; previewLabel: string | null;
  returnedReason: string | null; managerComment: string | null; employeeComment: string | null; withdrawnReason: string | null;
  selfEvalWaiveReason: string | null; lockedAt: string | null; goalsApprovedAt: string | null;
  items: ItemView[];
  checkIns: Array<{ id: string; authorName: string; note: string; at: string }>;
  reopen: { status: string; reason: string } | null;
  can: Record<"editGoals" | "submitGoals" | "reviseGoals" | "selfEvaluate" | "managerEvaluate" | "screen" | "review" | "acknowledge" | "reopen" | "withdraw" | "checkIn", boolean>;
}

export const SC_SELECT = `
  SELECT s.*, c.name AS cycle_name, c.status AS cycle_status, c.rating_scale_id, c.achievement_cap_pct, to_char(c.period_start,'YYYY-MM-DD') AS ps,
         to_char(c.period_end,'YYYY-MM-DD') AS pe, to_char(c.assessment_close,'YYYY-MM-DD') AS ac,
         e.first_name, e.last_name, e.employee_no, e.user_id AS employee_user_id, e.company_id,
         r.first_name AS r_first, r.last_name AS r_last, r.user_id AS reviewer_user_id
    FROM perf_scorecard s
    JOIN perf_cycle c ON c.id = s.cycle_id
    JOIN employee e ON e.id = s.employee_id
    LEFT JOIN employee r ON r.id = s.reviewer_employee_id`;

const name = (a: unknown, b: unknown) => [a, b].filter(Boolean).join(" ");

export class Core {
  constructor(readonly d: PerformanceDeps) {}

  now() {
    return this.d.clock.now();
  }
  today() {
    return today(this.d.clock);
  }

  audit(tx: Tx, tenantId: string, actor: string | null, action: string, entity: string, entityId: string, extra: { before?: Record<string, unknown>; after?: Record<string, unknown>; reason?: string | null } = {}) {
    return recordAudit(tx, { tenantId, action, entity, entityId, actorUserId: actor, ...extra, occurredAt: this.now() });
  }

  async load(tx: Tx, id: string, lock = false): Promise<Row> {
    if (!isUuid(id)) throw notFound("Scorecard");
    const [s] = await tx.query(`${SC_SELECT} WHERE s.id = $1 AND s.deleted_at IS NULL ${lock ? "FOR UPDATE OF s" : ""}`, [id]);
    if (!s) throw notFound("Scorecard");
    return s;
  }

  async access(tx: Tx, p: Principal, tenantId: string, s: Row): Promise<Access> {
    if (p.tenantId !== tenantId) throw forbidden();
    const hr = isHr(p, tenantId);
    const all = viewsAll(p, tenantId);
    const me = (await myEmployee(tx, p))?.["id"] ?? null;
    const self = me !== null && me === s["employee_id"] && hasPerm(p, tenantId, "performance.self");
    const canReview = hasPerm(p, tenantId, "performance.review");
    const reviewer = canReview && me !== null && me === s["reviewer_employee_id"];
    let team = false;
    if (canReview && me !== null && !self) {
      const scope = await loadScope(tx, p, this.today());
      team = scope.isInTeam?.(p, { tenantId, subjectId: s["employee_id"] }) ?? false;
    }
    return { hr, read: hr || all || self || reviewer || team, self, reviewer, team, me };
  }

  /** Loads a scorecard the principal may read; anyone else gets 404 (as if it did not exist). */
  async readable(tx: Tx, p: Principal, tenantId: string, id: string, lock = false): Promise<{ s: Row; a: Access }> {
    const s = await this.load(tx, id, lock);
    const a = await this.access(tx, p, tenantId, s);
    if (!a.read) throw notFound("Scorecard");
    return { s, a };
  }

  async scaleOf(tx: Tx, scaleId: string): Promise<{ min: string; max: string; bands: Band[] }> {
    const [sc] = await tx.query(`SELECT min_score, max_score FROM perf_rating_scale WHERE id = $1`, [scaleId]);
    const bands = await tx.query(`SELECT min_score, max_score, label FROM perf_rating_band WHERE scale_id = $1 ORDER BY sort`, [scaleId]);
    return {
      min: dec(sc!["min_score"], 4)!, max: dec(sc!["max_score"], 4)!,
      bands: bands.map((b) => ({ minScore: dec(b["min_score"], 4)!, maxScore: dec(b["max_score"], 4)!, label: b["label"] })),
    };
  }

  async items(tx: Tx, scorecardId: string): Promise<Row[]> {
    return tx.query(`SELECT *, to_char(target_date,'YYYY-MM-DD') AS td FROM perf_item WHERE scorecard_id = $1 AND deleted_at IS NULL ORDER BY sort, created_at, id`, [scorecardId]);
  }

  /** Recomputes an item's achievement % from its actual and target (after any change to either). */
  async recompute(tx: Tx, itemId: string, capPct: string): Promise<void> {
    const [i] = await tx.query(`SELECT measure_type, direction, target, actual FROM perf_item WHERE id = $1`, [itemId]);
    if (!i) return;
    const pct = achievementPct({ type: i["measure_type"] as MeasureType, direction: (i["direction"] ?? null) as Direction | null, target: i["target"] ?? null, actual: i["actual"] ?? null, capPct });
    await tx.query(`UPDATE perf_item SET achievement_pct = $2 WHERE id = $1 AND achievement_pct IS DISTINCT FROM $2::numeric`, [itemId, pct]);
  }

  /** Reads the actual of each 'system' KPI from attendance for the cycle period (to today), unless the manager overrode it (GK6). */
  async refreshSystemActuals(tx: Tx, s: Row): Promise<number> {
    const items = await tx.query(`SELECT id, system_source FROM perf_item WHERE scorecard_id = $1 AND measure_type = 'system' AND actual_source <> 'override' AND deleted_at IS NULL`, [s["id"]]);
    if (!items.length) return 0;
    const to = this.today() < s["pe"] ? this.today() : s["pe"];
    const [a] = await tx.query(
      `SELECT count(*) FILTER (WHERE late_minutes > 0) AS late_days, coalesce(sum(late_minutes),0) AS late_minutes,
              count(*) FILTER (WHERE status = 'absent') AS absent_days, coalesce(sum(undertime_minutes),0) AS undertime_minutes
         FROM attendance_day WHERE employee_id = $1 AND work_date BETWEEN $2::date AND $3::date`,
      [s["employee_id"], s["ps"], to],
    );
    let n = 0;
    for (const i of items) {
      const key = String(i["system_source"]).split(".")[1]!;
      const value = String(a?.[key] ?? 0);
      const r = await tx.query(`UPDATE perf_item SET actual = $2, actual_source = 'system' WHERE id = $1 AND actual IS DISTINCT FROM $2::numeric RETURNING id`, [i["id"], value]);
      await this.recompute(tx, i["id"], String(s["achievement_cap_pct"]));
      n += r.length;
    }
    return n;
  }

  /** Queues a notice (in the app and by e-mail, per each person's preferences). The payload holds ids and names only, never scores. */
  async notify(tx: Tx, tenantId: string, topic: string, s: Row, userIds: Array<string | null | undefined>, extra: Record<string, unknown> = {}, dedupe?: string) {
    const ids = [...new Set(userIds.filter((u): u is string => typeof u === "string"))];
    if (!ids.length) return;
    await this.d.outbox.enqueue(tx, {
      tenantId, topic,
      payload: { scorecardId: s["id"], cycleName: s["cycle_name"], employeeName: name(s["first_name"], s["last_name"]), userIds: ids, ...extra },
      ...(dedupe ? { dedupeKey: dedupe } : {}),
    });
  }

  /** Everyone who runs KPI cycles in the company (performance.manage), for "sent to HR" notices. */
  async hrUsers(tx: Tx): Promise<string[]> {
    const rows = await tx.query(
      `SELECT DISTINCT u.id FROM app_user u JOIN user_role ur ON ur.user_id = u.id AND ur.deleted_at IS NULL
         JOIN role_permission rp ON rp.role_id = ur.role_id AND rp.deleted_at IS NULL AND rp.permission = 'performance.manage'
        WHERE u.status = 'active' AND u.deleted_at IS NULL`,
    );
    return rows.map((r) => r["id"]);
  }

  summary(s: Row): ScorecardSummary {
    const snap = (s["job_snapshot"] ?? {}) as Row;
    return {
      id: s["id"], cycleId: s["cycle_id"], cycleName: s["cycle_name"], cycleStatus: s["cycle_status"], employeeId: s["employee_id"],
      employeeName: name(s["first_name"], s["last_name"]), employeeNo: s["employee_no"], department: snap["departmentName"] ?? null, position: snap["positionTitle"] ?? null,
      reviewerEmployeeId: s["reviewer_employee_id"] ?? null, reviewerName: s["reviewer_employee_id"] ? name(s["r_first"], s["r_last"]) : null, status: s["status"],
      selfEvalRequired: s["self_eval_required"], selfEvalWaived: Boolean(s["self_eval_waived_by"]),
      overallScore: s["status"] === "finalized" ? dec(s["overall_score"], 4) : null, ratingLabel: s["status"] === "finalized" ? (s["rating_label"] ?? null) : null,
      acknowledgedAt: iso(s["acknowledged_at"]),
    };
  }

  /**
   * The full scorecard as this person may see it. The employee does not see the manager's scores and comments until the scorecard is
   * finalized; the manager sees the self-evaluation once it reached them. Reading a finalized scorecard of someone else is access-logged.
   */
  async view(tx: Tx, tenantId: string, p: Principal, s: Row, a: Access): Promise<ScorecardView> {
    const st = s["status"] as Status;
    const finalized = st === "finalized";
    const scale = await this.scaleOf(tx, s["rating_scale_id"]);
    const cap = String(s["achievement_cap_pct"]);
    const rows = await this.items(tx, s["id"]);
    const files = rows.length
      ? await tx.query(`SELECT id, item_id, stage, original_name, content_type, size_bytes FROM perf_item_file WHERE item_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY created_at`, [rows.map((r) => r["id"])])
      : [];
    const showManager = !a.self || finalized || a.hr || a.reviewer || a.team;
    const afterSelf = ["hr_screening", "manager_evaluation", "hr_review", "finalized"].includes(st);
    const showSelf = a.self || a.hr || ((a.reviewer || a.team) && afterSelf) || viewsAll(p, tenantId);
    const items: ItemView[] = rows.map((i) => {
      const pct = i["achievement_pct"] !== null ? dec(i["achievement_pct"], 2) : null;
      return {
        id: i["id"], kpiId: i["kpi_id"] ?? null, createdByRole: i["created_by_role"], title: i["title"], description: i["description"] ?? null, howMeasured: i["how_measured"] ?? null,
        measureType: i["measure_type"], systemSource: i["system_source"] ?? null, direction: i["direction"] ?? null, unit: i["unit"] ?? null, weight: dec(i["weight"], 2)!,
        target: dec(i["target"], 4), targetDate: i["td"] ?? null, actual: dec(i["actual"], 4), actualSource: i["actual_source"], overrideReason: showManager ? (i["override_reason"] ?? null) : null,
        achievementPct: pct, suggestedScore: suggestedScore(pct, scale, cap),
        selfScore: showSelf ? dec(i["self_score"], 4) : null, selfComment: showSelf ? (i["self_comment"] ?? null) : null,
        managerScore: showManager ? dec(i["manager_score"], 4) : null, managerComment: showManager ? (i["manager_comment"] ?? null) : null,
        files: files.filter((f) => f["item_id"] === i["id"]).map((f) => ({ id: f["id"], stage: f["stage"], fileName: f["original_name"], contentType: f["content_type"], sizeBytes: Number(f["size_bytes"]) })),
      };
    });
    const scored = rows.length > 0 && rows.every((i) => i["manager_score"] !== null);
    const preview = scored && showManager ? overallScore(rows.map((i) => ({ weight: String(i["weight"]), score: String(i["manager_score"]) }))) : null;
    const checkIns = await tx.query(
      `SELECT ci.id, ci.note, ci.created_at, coalesce(e.first_name || ' ' || e.last_name, u.email) AS who FROM perf_check_in ci
         LEFT JOIN app_user u ON u.id = ci.author_id LEFT JOIN employee e ON e.user_id = ci.author_id AND e.deleted_at IS NULL
        WHERE ci.scorecard_id = $1 ORDER BY ci.created_at`,
      [s["id"]],
    );
    const [reopen] = await tx.query(`SELECT status, reason FROM perf_reopen WHERE scorecard_id = $1 ORDER BY created_at DESC LIMIT 1`, [s["id"]]);
    const cycle = s["cycle_status"] as string;
    const goalsOpen = ["goal_setting", "in_progress", "assessment"].includes(cycle);
    const setsGoals = a.self || a.reviewer || a.team || a.hr;
    if (finalized && !a.self) {
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,'perf_scorecard',$5,$6,$7,$8)`,
        [newId(), tenantId, p.userId, p.roles.join(","), s["id"], ["overall_score", "rating_label", "manager_score"], "finalized KPI scorecard read", this.now()],
      );
    }
    return {
      ...this.summary(s),
      overallScore: finalized ? dec(s["overall_score"], 4) : null,
      periodStart: s["ps"], periodEnd: s["pe"], assessmentClose: s["ac"], capPct: dec(cap, 2)!, scale,
      weightTotal: weightsTotal(rows.map((i) => String(i["weight"]))), previewScore: preview, previewLabel: preview ? bandFor(preview, scale.bands) : null,
      returnedReason: s["returned_reason"] ?? null, managerComment: showManager ? (s["manager_comment"] ?? null) : null, employeeComment: s["employee_comment"] ?? null,
      withdrawnReason: s["withdrawn_reason"] ?? null, selfEvalWaiveReason: s["self_eval_waive_reason"] ?? null, lockedAt: iso(s["locked_at"]), goalsApprovedAt: iso(s["goals_approved_at"]),
      items, checkIns: checkIns.map((c) => ({ id: c["id"], authorName: c["who"] ?? "", note: c["note"], at: iso(c["created_at"])! })),
      reopen: reopen ? { status: reopen["status"], reason: reopen["reason"] } : null,
      can: {
        editGoals: st === "draft" && goalsOpen && setsGoals,
        submitGoals: st === "draft" && goalsOpen && setsGoals,
        reviseGoals: st === "goals_approved" && cycle !== "assessment" && setsGoals,
        selfEvaluate: st === "self_evaluation" && a.self,
        managerEvaluate: st === "manager_evaluation" && a.reviewer,
        screen: st === "hr_screening" && a.hr,
        review: st === "hr_review" && a.hr,
        acknowledge: finalized && a.self && !s["acknowledged_at"],
        reopen: finalized && a.hr && reopen?.["status"] !== "pending",
        withdraw: OPEN_STATUSES.includes(st) && a.hr,
        checkIn: ["goals_approved", "self_evaluation", "hr_screening", "manager_evaluation"].includes(st) && (a.self || a.reviewer || a.team || a.hr),
      },
    };
  }

  /** An amount like "25" for a weight check message. */
  static pct(v: string): string {
    return new Decimal(v).toString();
  }
}
