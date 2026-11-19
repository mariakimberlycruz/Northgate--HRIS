import type { Clock, Tx } from "@northgate/platform-db";
import type { ActiveSeatCounter } from "@northgate/platform-tenant";
import { meetsLevel, type LevelGroup, type OrgResolver } from "@northgate/platform-workflow";
import { businessDate, CURRENT_EMPLOYMENT } from "./access.js";

/**
 * The real organisation behind the workflow engine (replaces the "nobody" resolver, decision D30). It follows today's
 * reporting lines. The answer is a USER id, so a manager who has no login account is "nobody" and the engine falls back
 * to HR Admin rather than waiting on someone who cannot act.
 */
export class PgOrgResolver implements OrgResolver {
  constructor(private readonly clock: Clock) {}

  async managerOf(tx: Tx, userId: string, level: number): Promise<string | null> {
    const today = businessDate(this.clock.now());
    const [me] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [userId]);
    let cur: string | null = me?.["id"] ?? null;
    for (let i = 0; i < level && cur; i++) {
      const [m] = await tx.query(`SELECT m.manager_employee_id FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} LIMIT 1`, [cur, today]);
      cur = m?.["manager_employee_id"] ?? null;
    }
    if (!cur || !me) return null;
    const [u] = await tx.query(`SELECT user_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [cur]);
    return u?.["user_id"] ?? null;
  }

  /**
   * Up today's reporting line to the first person whose level meets the minimum (D260). A person's level is their position's job grade,
   * or their own grade when the position has none (as on the org chart). People in `skip`, and people without an active sign-in, are
   * passed over and the walk goes on above them. Stops at the top, or after 30 people (a broken loop in the data never hangs a request).
   */
  async managerAtLevel(tx: Tx, userId: string, min: { category: LevelGroup; rank?: number | undefined }, skip: ReadonlySet<string>): Promise<string | null> {
    const today = businessDate(this.clock.now());
    const [me] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [userId]);
    let cur: string | null = me?.["id"] ?? null;
    const seen = new Set<string>();
    for (let hop = 0; hop < 30 && cur; hop++) {
      seen.add(cur);
      const [m] = await tx.query(`SELECT m.manager_employee_id FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} LIMIT 1`, [cur, today]);
      const next: string | null = m?.["manager_employee_id"] ?? null;
      if (!next || seen.has(next)) return null;
      const [boss] = await tx.query(
        `SELECT e.user_id, u.status, g.category, g.rank FROM employee e
           LEFT JOIN app_user u ON u.id = e.user_id AND u.deleted_at IS NULL
           LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
           LEFT JOIN position p ON p.id = m.position_id
           LEFT JOIN job_grade g ON g.id = COALESCE(p.job_grade_id, m.job_grade_id) AND g.deleted_at IS NULL
          WHERE e.id = $1 AND e.deleted_at IS NULL LIMIT 1`,
        [next, today],
      );
      const uid = boss?.["user_id"] as string | null | undefined;
      const canAct = uid && boss?.["status"] === "active" && !skip.has(uid);
      if (canAct && meetsLevel({ category: boss["category"] ?? null, rank: boss["rank"] ?? null }, min)) return uid;
      cur = next;
    }
    return null;
  }

  async departmentHeadOf(tx: Tx, userId: string): Promise<string | null> {
    const today = businessDate(this.clock.now());
    const [row] = await tx.query(
      `SELECT h.user_id FROM employee e
         JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
         JOIN department d ON d.id = m.department_id AND d.deleted_at IS NULL
         JOIN employee h ON h.id = d.head_employee_id AND h.deleted_at IS NULL
        WHERE e.user_id = $1 AND e.deleted_at IS NULL LIMIT 1`,
      [userId, today],
    );
    return row?.["user_id"] ?? null;
  }
}

/** Seats used = people who are on the payroll roll: active or on leave. Pre-hires and separated staff do not count. */
export const pgActiveSeatCounter: ActiveSeatCounter = {
  async count(tx) {
    const [r] = await tx.query(`SELECT count(*)::int AS n FROM employee WHERE status IN ('active', 'on_leave') AND deleted_at IS NULL`);
    return r!["n"] as number;
  },
};
