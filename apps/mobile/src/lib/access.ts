// Who may see which screen. Same rules as the web app (apps/web/src/routes.tsx): a gate decides what the MENU shows, nothing more;
// every action is checked again by the API. Pure, so it is unit tested.

export interface Me {
  userId: string;
  email: string | null;
  displayName: string | null;
  roles: string[];
  permissions: string[];
  /** held over the whole company, not only the person's own record (D327) */
  broadPermissions?: string[];
  employee: {
    id: string; employeeNo: string; name: string; department: string | null; position: string | null;
    /** Overtime paid, taken as offset hours, or the person's choice per request (D270). */
    overtimeHandling?: "paid" | "offset" | "choice";
    /** False for a person who does not clock in and out; older servers send nothing, which means yes. */
    clocksInOut?: boolean;
  } | null;
  isManager: boolean;
}

export type Gate = (m: Me) => boolean;
export const anyone: Gate = () => true;
export const can = (...perms: string[]): Gate => (m) => perms.some((p) => m.permissions.includes(p));
/** Same rule as the web app: an employee who clocks in and out and may punch (D273). */
export const clocksInOut = (m: Me): boolean => m.employee !== null && m.employee.clocksInOut !== false && can("attendance.punch")(m);

/** Roles whose work happens in the staff screens (see the web app for why "read" permissions alone are not enough). */
/** Everyone except employees, managers and system connections (built-in staff roles, IT / Device Admin, and roles the company made, D327). */
export const isStaffRole = (r: string): boolean => !["employee", "manager", "integration_client"].includes(r);
export const isStaff = (m: Me): boolean => m.roles.some(isStaffRole);
const BUILT_IN_STAFF = ["owner", "hr_admin", "payroll_officer", "payroll_approver", "auditor", "payroll_specialist", "platform_super_admin", "data_protection_officer"];
/** Built-in staff roles are judged by permission names; IT / Device Admin and made roles by what they hold over the whole company (see the web app). */
export const staffCan = (...perms: string[]): Gate => (m) =>
  m.roles.some((r) => BUILT_IN_STAFF.includes(r)) ? perms.some((p) => m.permissions.includes(p)) : isStaff(m) && perms.some((p) => (m.broadPermissions ?? []).includes(p));
export const platformStaff: Gate = (m) => m.roles.some((r) => ["platform_super_admin", "payroll_specialist"].includes(r));
export const auditRoles: Gate = (m) => m.roles.some((r) => ["owner", "auditor"].includes(r));
export const approver: Gate = (m) => m.isManager || staffCan("leave.manage", "attendance.manage", "workflow.manage")(m);

export function matchRoute(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/").filter(Boolean);
  const b = path.split("?")[0]!.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!;
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(b[i]!);
    else if (p !== b[i]) return null;
  }
  return params;
}

/** A literal match wins over one with parameters (so /people/new is not read as /people/:id). */
export function resolve<T extends { pattern: string }>(defs: T[], path: string): { def: T; params: Record<string, string> } | null {
  const sorted = [...defs].sort((x, y) => (x.pattern.includes(":") ? 1 : 0) - (y.pattern.includes(":") ? 1 : 0));
  for (const def of sorted) {
    const params = matchRoute(def.pattern, path);
    if (params) return { def, params };
  }
  return null;
}
