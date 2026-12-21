import type { ReactNode } from "react";
import type { Me } from "./api";

// The route table. A route is a hash path with :params, a menu label, the section it lives in, and a gate. The gate decides what the
// menu SHOWS, nothing more: every action behind a screen is checked again by the API.

export type Section = "ess" | "people" | "time" | "payroll" | "admin";
export interface RouteArgs {
  me: Me;
  params: Record<string, string>;
  query: URLSearchParams;
}
export interface RouteDef {
  pattern: string;
  label: string;
  section: Section;
  /** Shown in the menu (otherwise it is a screen reached from another). */
  menu?: boolean;
  gate: (m: Me) => boolean;
  render: (a: RouteArgs) => ReactNode;
}

export const SECTION_LABEL: Record<Section, string> = { ess: "My work", people: "People", time: "Time and leave", payroll: "Payroll", admin: "Administration" };

export const can = (...perms: string[]) => (m: Me) => perms.some((p) => m.permissions.includes(p));
export const anyone = () => true;
/** Shows the web clock: the person may punch and their record says they clock in and out (D194; missing means yes). */
export const clocksInOut = (m: Me): boolean => m.employee !== null && m.employee.clocksInOut !== false && can("attendance.punch")(m);

/**
 * Roles whose work happens in the staff screens. An employee or a manager also holds "read" permissions (for their own record or their
 * team), which would otherwise put a People menu in front of everyone; the API still scopes what any of them can read.
 */
/** Everyone except employees, managers and system connections: the built-in staff roles, IT / Device Admin, and any role the company made (D327). */
const isStaffRole = (r: string): boolean => !["employee", "manager", "integration_client"].includes(r);
/** The owner and the auditor read the audit and access logs. */
export const auditRoles = (m: { roles: string[] }): boolean => m.roles.some((r) => ["owner", "auditor"].includes(r));
/** Holds a role whose work happens in the staff screens. */
export const isStaff = (m: Me): boolean => m.roles.some(isStaffRole);
/**
 * A built-in staff role is judged by its permission names, as always. IT / Device Admin and roles the company made are judged by what they hold over
 * the whole company, because everyone holds "read" permissions for their own record and that must not open an admin tab (D327).
 */
const BUILT_IN_STAFF = ["owner", "hr_admin", "payroll_officer", "payroll_approver", "auditor", "payroll_specialist", "platform_super_admin", "platform_support", "data_protection_officer"];
export const staffCan = (...perms: string[]) => (m: Me) =>
  m.roles.some((r) => BUILT_IN_STAFF.includes(r))
    ? perms.some((p) => m.permissions.includes(p))
    : m.roles.some(isStaffRole) && perms.some((p) => (m.broadPermissions ?? []).includes(p));

export function matchRoute(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/").filter(Boolean);
  const b = path.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!;
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(b[i]!);
    else if (p !== b[i]) return null;
  }
  return params;
}

export function resolve(defs: RouteDef[], path: string): { def: RouteDef; params: Record<string, string> } | null {
  // a literal match wins over one with parameters (so /people/new is not read as /people/:id)
  const sorted = [...defs].sort((x, y) => (x.pattern.includes(":") ? 1 : 0) - (y.pattern.includes(":") ? 1 : 0));
  for (const def of sorted) {
    const params = matchRoute(def.pattern, path);
    if (params) return { def, params };
  }
  return null;
}
