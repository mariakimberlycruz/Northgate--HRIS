import type { Tx } from "@northgate/platform-db";
import { authorize, type Principal, type Resource, type ScopeResolver } from "@northgate/platform-identity";

/** Today's business date (Asia/Manila), as YYYY-MM-DD. All "current" lookups use it. */
export const businessDate = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);

export const CURRENT_EMPLOYMENT = (alias: string, p: string): string =>
  `${alias}.deleted_at IS NULL AND ${alias}.effective_from <= ${p}::date AND (${alias}.effective_to IS NULL OR ${alias}.effective_to >= ${p}::date)`;

export interface HrScope extends ScopeResolver {
  /** The principal's own employee record, if they have one. */
  employeeId: string | null;
  companyId: string | null;
}

/**
 * Turns the principal's place in the organisation into the team, department and company scope checks (BRS 4):
 *  - team: everyone who reports to them, directly or indirectly, on today's reporting lines;
 *  - department: everyone currently in their own department (or a department under it);
 *  - company: their own company; a user with no employee record is a tenant-level administrator and covers every company.
 * Anything it cannot establish fails closed.
 */
export async function loadScope(tx: Tx, principal: Principal, today: string): Promise<HrScope> {
  const [me] = await tx.query(`SELECT id, company_id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
  const employeeId: string | null = me?.["id"] ?? null;
  const companyId: string | null = me?.["company_id"] ?? null;

  let team = new Set<string>();
  let dept = new Set<string>();
  if (employeeId) {
    const reports = await tx.query(
      `WITH RECURSIVE reports(id) AS (
         SELECT m.employee_id FROM employment m WHERE m.manager_employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")}
         UNION
         SELECT m.employee_id FROM employment m JOIN reports r ON m.manager_employee_id = r.id WHERE ${CURRENT_EMPLOYMENT("m", "$2")}
       ) SELECT id FROM reports`,
      [employeeId, today],
    );
    team = new Set(reports.map((r) => r["id"] as string));

    const people = await tx.query(
      `WITH RECURSIVE mine AS (
         SELECT m.department_id FROM employment m WHERE m.employee_id = $1 AND m.department_id IS NOT NULL AND ${CURRENT_EMPLOYMENT("m", "$2")}
       ), tree(id) AS (
         SELECT department_id FROM mine
         UNION
         SELECT d.id FROM department d JOIN tree t ON d.parent_id = t.id WHERE d.deleted_at IS NULL
       )
       SELECT m.employee_id FROM employment m WHERE m.department_id IN (SELECT id FROM tree) AND ${CURRENT_EMPLOYMENT("m", "$2")}`,
      [employeeId, today],
    );
    dept = new Set(people.map((r) => r["employee_id"] as string));
  }

  return {
    employeeId,
    companyId,
    isInTeam: (_p, r) => r.subjectId !== undefined && team.has(r.subjectId),
    isInDepartment: (_p, r) => r.subjectId !== undefined && dept.has(r.subjectId),
    // a tenant-level object (no company) is in everybody's company; a user without an employee record covers all companies
    isInCompany: (p, r) => p.tenantId === r.tenantId && (companyId === null || r.companyId === undefined || r.companyId === companyId),
  };
}

/**
 * 'full' when the principal reaches the record through own, company or tenant scope; 'limited' when only through team or
 * department scope (a manager sees a reduced profile of their reports); null when not at all.
 */
export function accessLevel(p: Principal, permission: string, resource: Resource, scope: HrScope): "full" | "limited" | null {
  if (authorize(p, permission, resource, { isInCompany: scope.isInCompany! }).allowed) return "full";
  return authorize(p, permission, resource, scope).allowed ? "limited" : null;
}
