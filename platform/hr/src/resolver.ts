import type { Clock, Tx } from "@northgate/platform-db";
import type { ActiveSeatCounter } from "@northgate/platform-tenant";
import type { OrgResolver } from "@northgate/platform-workflow";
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
