import type { Grant } from "./rbac.js";

// The "access areas" an owner ticks to build a role for one person or a group (D327). An area is a set of permissions the system already has,
// named by the screens (tabs) it opens, so nobody has to know permission names. A role is only ever built from this list: there is no way to
// type a raw permission, to reach a platform permission, or to grant a sensitive field (salary, bank account) through a custom role.
export interface AccessArea {
  id: string;
  label: string;
  description: string;
  /** The tabs the person will see (for the owner to read; the menu itself follows the permissions) */
  tabs: string[];
  grants: Grant[];
  /** Holding it makes two-step sign-in mandatory, and only an owner may give the role */
  sensitive: boolean;
  /** Needs another area ticked too */
  requires?: string;
}

const t = (permission: string): Grant => ({ permission, scope: "tenant" });

export const ACCESS_AREAS: readonly AccessArea[] = [
  { id: "people_view", label: "People: look up records", description: "See the employee list and each person's record, and the org chart.", tabs: ["People", "Org chart"], grants: [t("employee.read"), t("org.read"), t("directory.read")], sensitive: false },
  { id: "people_manage", label: "People: add and change records", description: "Add employees, change their details, and edit the org structure. Government IDs are visible; salary and bank account never are.", tabs: ["People", "Org chart"], grants: [t("employee.manage"), t("org.manage")], sensitive: true, requires: "people_view" },
  { id: "time_leave", label: "Time and leave: administer", description: "Shifts and schedules, attendance, corrections, leave setup, balances and the leave calendar.", tabs: ["Attendance", "Shifts and schedules", "Leave setup", "Balances and ledger", "Leave calendar", "Time requests"], grants: [t("attendance.read"), t("attendance.manage"), t("leave.read"), t("leave.manage")], sensitive: true },
  { id: "devices", label: "Biometric devices", description: "Add time clocks, import their USB files, pull their logs by IP address, and give people their IDs on them.", tabs: ["Biometric devices"], grants: [t("device.manage")], sensitive: true },
  { id: "timeclock", label: "Payroll: collect time clock data", description: "Before a pay run, read the time clocks and import their USB files. Cannot add or change devices.", tabs: ["Payroll (the pay run screen)"], grants: [t("timeclock.collect")], sensitive: true, requires: "payroll_view" },
  { id: "payroll_view", label: "Payroll: view runs", description: "Look at payroll runs and their results (no preparing, no approving).", tabs: ["Payroll"], grants: [t("payroll.read")], sensitive: true },
  { id: "reports", label: "Reports", description: "Run, schedule and export reports.", tabs: ["Reports"], grants: [t("report.read"), t("report.manage")], sensitive: true },
  { id: "announcements", label: "Announcements", description: "Post company announcements.", tabs: ["Announcements"], grants: [t("announcement.manage")], sensitive: false },
  { id: "documents", label: "Certificates and documents", description: "Handle certificate-of-employment requests and the document settings.", tabs: ["Certificates", "Documents"], grants: [t("coe.manage"), t("document.manage")], sensitive: true },
  { id: "performance", label: "KPI scorecards: administer", description: "Set up KPI periods and see everyone's scorecards.", tabs: ["KPI setup", "KPI scorecards"], grants: [t("performance.manage"), t("performance.view_all")], sensitive: true },
  { id: "users", label: "Users: invite and manage", description: "Invite people, reset accounts, change the roles of ordinary users.", tabs: ["Users and roles"], grants: [t("user.read"), t("user.manage"), t("role.read")], sensitive: true },
  { id: "company_settings", label: "Company settings and approvals", description: "Company settings and the approval workflows.", tabs: ["Company settings", "Approval workflows"], grants: [t("tenant.read"), t("tenant.manage"), t("workflow.manage")], sensitive: true },
  { id: "integrations", label: "Integrations", description: "Connect other systems and webhooks.", tabs: ["Integrations"], grants: [t("integration.manage")], sensitive: true },
  { id: "privacy", label: "Privacy requests", description: "Handle data-subject requests and consent records (no erasing).", tabs: ["Privacy"], grants: [t("privacy.read"), t("privacy.manage")], sensitive: true },
];

const BY_ID = new Map(ACCESS_AREAS.map((a) => [a.id, a]));
export const areaById = (id: string): AccessArea | undefined => BY_ID.get(id);

/** Checks a chosen list of area ids and returns them in catalog order. Unknown ids and a missing required area are refused. */
export function resolveAreas(ids: readonly string[]): { ok: true; areas: AccessArea[] } | { ok: false; message: string } {
  const set = new Set(ids);
  for (const id of set) if (!BY_ID.has(id)) return { ok: false, message: `Unknown access area "${id}".` };
  for (const id of set) {
    const need = BY_ID.get(id)!.requires;
    if (need && !set.has(need)) return { ok: false, message: `"${BY_ID.get(id)!.label}" also needs "${BY_ID.get(need)!.label}".` };
  }
  return { ok: true, areas: ACCESS_AREAS.filter((a) => set.has(a.id)) };
}

/** Which areas a role's grants add up to: every area whose grants are all present. */
export function areasOfGrants(grants: readonly Grant[]): string[] {
  const have = new Set(grants.map((g) => `${g.permission}|${g.scope}`));
  return ACCESS_AREAS.filter((a) => a.grants.every((g) => have.has(`${g.permission}|${g.scope}`))).map((a) => a.id);
}
