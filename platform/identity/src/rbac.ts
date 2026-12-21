export type Scope = "own" | "team" | "department" | "company" | "tenant" | "platform";
export interface Grant {
  permission: string;
  scope: Scope;
}
export interface FieldRule {
  fieldKey: string;
  effect: "allow" | "deny";
}
export interface Principal {
  userId: string;
  tenantId: string;
  tenantKind: "customer" | "platform";
  roles: string[];
  grants: Grant[];
  fieldRules: FieldRule[];
}
export interface Resource {
  tenantId: string;
  ownerUserId?: string;
  /** Id of the thing being accessed (an employee id), for team and department membership. */
  subjectId?: string;
  /** Company the thing belongs to, for company scope. */
  companyId?: string;
}
export interface ScopeResolver {
  isInTeam?(p: Principal, r: Resource): boolean;
  isInDepartment?(p: Principal, r: Resource): boolean;
  isInCompany?(p: Principal, r: Resource): boolean;
}
export interface Decision {
  allowed: boolean;
  reason?: string;
}

export const PERMISSIONS = [
  "user.read",
  "user.manage",
  "role.read",
  // create and change the company's own roles (D327); owner only by default
  "role.manage",
  "tenant.read",
  "tenant.manage",
  "platform.tenant.manage",
  // break-glass support access (D345): the vendor's support engineer asks (platform); the company's Owner approves and ends it (tenant)
  "support.request",
  "support.grant",
  "workflow.manage",
  "employee.read",
  "employee.manage",
  "compensation.manage",
  "org.read",
  "org.manage",
  "rules.read",
  "rules.manage",
  "rules.publish",
  "rules.verify",
  // D336: a company's own payroll head signs off statutory rules on a deployment the company runs itself (CLIENT_RULE_SIGNOFF)
  "rules.signoff",
  "leave.read",
  "leave.request",
  "leave.manage",
  "attendance.read",
  "attendance.punch",
  "attendance.request",
  "attendance.manage",
  // time clocks: add, connect, import and pull from them, and give people their IDs on them (D325, D326, D327); narrower than attendance.manage
  "device.manage",
  // payroll: read the time clocks and import their files before a run, without any right to set the devices up (D329)
  "timeclock.collect",
  "payroll.read",
  "payroll.prepare",
  "payroll.approve",
  "payroll.manage",
  "payslip.read",
  "report.read",
  "report.manage",
  "directory.read",
  "announcement.manage",
  "integration.manage",
  "privacy.read",
  "privacy.manage",
  "privacy.purge",
  // certificates of employment and document settings (D182, D180)
  "coe.request",
  "coe.manage",
  "document.manage",
  // KPI scorecards (D304-D311)
  "performance.manage",
  "performance.view_all",
  "performance.review",
  "performance.self",
] as const;
const KNOWN = new Set<string>(PERMISSIONS);
// rules.verify belongs to the platform: the vendor's payroll specialist verifies statutory rules for every tenant
const PLATFORM_PERMISSIONS = new Set(["platform.tenant.manage", "rules.verify", "support.request"]);

/** Fields hidden unless explicitly granted (BRS section 4). */
export const SENSITIVE_FIELDS = new Set([
  "salary", "basic_rate", "sss_no", "philhealth_no", "pagibig_no", "tin", "bank_account", "medical",
]);

export interface RoleDefinition {
  name: string;
  grants: Grant[];
  /** MFA is mandatory (BRS 7.5). */
  privileged: boolean;
  /** Sensitive fields this role may see (BRS 4: salary visibility is granted separately). Seeded as allow rules. */
  fieldRules?: readonly string[];
  platformOnly?: boolean;
}

/**
 * Default role matrix seeded into every tenant (owner review pending, see decisions.md D20).
 * Company scope equals the whole tenant until the org structure exists (Block 6).
 */
/** What anyone who works has: their own time, leave, payslips and KPI scorecard, and the company directory. */
export const OWN_WORK: readonly Grant[] = [
  { permission: "performance.self", scope: "own" },
  { permission: "attendance.read", scope: "own" },
  { permission: "attendance.punch", scope: "own" },
  { permission: "attendance.request", scope: "own" },
  { permission: "leave.read", scope: "own" },
  { permission: "leave.request", scope: "own" },
  { permission: "payslip.read", scope: "own" },
  { permission: "coe.request", scope: "own" },
  { permission: "user.read", scope: "own" },
  { permission: "employee.read", scope: "own" },
  { permission: "org.read", scope: "tenant" },
  { permission: "directory.read", scope: "tenant" },
];

export const DEFAULT_ROLE_DEFINITIONS: Record<string, RoleDefinition> = {
  owner: {
    name: "Tenant Owner",
    privileged: true,
    fieldRules: ["salary", "bank_account", "sss_no", "philhealth_no", "pagibig_no", "tin"],
    grants: [
      { permission: "performance.self", scope: "own" },
      { permission: "performance.manage", scope: "tenant" },
      { permission: "performance.view_all", scope: "tenant" },
      // their own time, leave and payslips, like any worker (D194); the employee record decides whether they clock in and out
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "coe.manage", scope: "tenant" },
      { permission: "document.manage", scope: "tenant" },
      { permission: "user.read", scope: "tenant" },
      { permission: "user.manage", scope: "tenant" },
      { permission: "role.read", scope: "tenant" },
      { permission: "role.manage", scope: "tenant" },
      { permission: "device.manage", scope: "tenant" },
      { permission: "tenant.read", scope: "tenant" },
      { permission: "tenant.manage", scope: "tenant" },
      { permission: "support.grant", scope: "tenant" },
      { permission: "workflow.manage", scope: "tenant" },
      { permission: "employee.read", scope: "tenant" },
      { permission: "employee.manage", scope: "tenant" },
      { permission: "compensation.manage", scope: "tenant" },
      { permission: "org.read", scope: "tenant" },
      { permission: "org.manage", scope: "tenant" },
      { permission: "rules.read", scope: "tenant" },
      { permission: "rules.manage", scope: "tenant" },
      { permission: "rules.publish", scope: "tenant" },
      { permission: "leave.read", scope: "tenant" },
      { permission: "leave.manage", scope: "tenant" },
      { permission: "attendance.read", scope: "tenant" },
      { permission: "attendance.manage", scope: "tenant" },
      { permission: "payroll.read", scope: "tenant" },
      { permission: "payroll.manage", scope: "tenant" },
      { permission: "report.read", scope: "tenant" },
      { permission: "report.manage", scope: "tenant" },
      { permission: "directory.read", scope: "tenant" },
      { permission: "announcement.manage", scope: "tenant" },
      { permission: "integration.manage", scope: "tenant" },
      { permission: "privacy.read", scope: "tenant" },
      { permission: "privacy.manage", scope: "tenant" },
      { permission: "privacy.purge", scope: "tenant" },
    ],
  },
  hr_admin: {
    name: "HR Admin",
    privileged: true,
    // salary and bank account are granted separately (BRS 4); government IDs are needed for HR records
    fieldRules: ["sss_no", "philhealth_no", "pagibig_no", "tin"],
    grants: [
      { permission: "performance.self", scope: "own" },
      { permission: "performance.manage", scope: "company" },
      { permission: "performance.view_all", scope: "company" },
      // their own time, leave and payslips, like any worker (D194); the employee record decides whether they clock in and out
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "coe.manage", scope: "tenant" },
      { permission: "document.manage", scope: "tenant" },
      { permission: "user.read", scope: "company" },
      { permission: "user.manage", scope: "company" },
      { permission: "role.read", scope: "company" },
      { permission: "tenant.read", scope: "company" },
      { permission: "workflow.manage", scope: "company" },
      { permission: "employee.read", scope: "company" },
      { permission: "employee.manage", scope: "company" },
      { permission: "org.read", scope: "company" },
      { permission: "org.manage", scope: "company" },
      { permission: "rules.read", scope: "company" },
      { permission: "rules.manage", scope: "company" },
      { permission: "leave.read", scope: "company" },
      { permission: "leave.manage", scope: "company" },
      { permission: "attendance.read", scope: "company" },
      { permission: "attendance.manage", scope: "company" },
      { permission: "device.manage", scope: "tenant" },
      { permission: "report.read", scope: "company" },
      { permission: "report.manage", scope: "company" },
      { permission: "directory.read", scope: "tenant" },
      { permission: "announcement.manage", scope: "company" },
      // HR handles requests and records consent; erasing and purging need the owner or the data protection officer
      { permission: "privacy.read", scope: "tenant" },
      { permission: "privacy.manage", scope: "tenant" },
    ],
  },
  // The person who looks after the time clocks (D327): adds them, connects them by USB file, push or IP address, and imports or pulls their logs.
  // Nothing about pay, people records, leave or other attendance administration. Two-step sign-in is required because a device decides who is
  // recorded as present. Only the owner may give this role.
  it_device_admin: {
    name: "IT / Device Admin",
    privileged: true,
    grants: [
      ...OWN_WORK,
      { permission: "device.manage", scope: "tenant" },
    ],
  },
  // D336: for a deployment in the client's own cloud, the client's payroll head confirms each statutory rule against the official
  // issuance. Works only where the operator switched CLIENT_RULE_SIGNOFF on; on the shared service the vendor's specialist verifies.
  payroll_rule_signoff: {
    name: "Payroll Rules Sign-off",
    privileged: true,
    grants: [
      ...OWN_WORK,
      { permission: "rules.read", scope: "tenant" },
      { permission: "rules.signoff", scope: "tenant" },
    ],
  },
  payroll_officer: {
    name: "Payroll Officer",
    privileged: true,
    fieldRules: ["salary", "bank_account", "sss_no", "philhealth_no", "pagibig_no", "tin"],
    grants: [
      { permission: "performance.self", scope: "own" },
      // their own time, leave and payslips, like any worker (D194); the employee record decides whether they clock in and out
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "timeclock.collect", scope: "tenant" },
      { permission: "coe.manage", scope: "tenant" },
      { permission: "user.read", scope: "own" },
      { permission: "employee.read", scope: "company" },
      { permission: "compensation.manage", scope: "company" },
      { permission: "org.read", scope: "company" },
      { permission: "rules.read", scope: "company" },
      { permission: "rules.manage", scope: "company" },
      { permission: "leave.read", scope: "company" },
      { permission: "attendance.read", scope: "company" },
      { permission: "payroll.read", scope: "company" },
      { permission: "payroll.prepare", scope: "company" },
      { permission: "payroll.manage", scope: "company" },
      { permission: "report.read", scope: "company" },
      { permission: "report.manage", scope: "company" },
      { permission: "directory.read", scope: "tenant" },
    ],
  },
  payroll_approver: {
    name: "Payroll Approver",
    privileged: true,
    fieldRules: ["salary"],
    grants: [
      { permission: "performance.self", scope: "own" },
      // their own time, leave and payslips, like any worker (D194); the employee record decides whether they clock in and out
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "user.read", scope: "own" },
      { permission: "employee.read", scope: "company" },
      { permission: "org.read", scope: "company" },
      { permission: "rules.read", scope: "company" },
      { permission: "rules.publish", scope: "company" },
      { permission: "payroll.read", scope: "company" },
      { permission: "payroll.approve", scope: "company" },
      { permission: "report.read", scope: "company" },
      { permission: "directory.read", scope: "tenant" },
    ],
  },
  manager: {
    name: "Manager",
    privileged: false,
    grants: [
      { permission: "performance.self", scope: "own" },
      { permission: "performance.review", scope: "team" },
      { permission: "coe.request", scope: "own" },
      { permission: "user.read", scope: "team" },
      { permission: "user.read", scope: "own" },
      { permission: "employee.read", scope: "team" },
      { permission: "employee.read", scope: "own" },
      { permission: "org.read", scope: "tenant" },
      { permission: "leave.read", scope: "team" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "attendance.read", scope: "team" },
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "report.read", scope: "team" },
      { permission: "directory.read", scope: "tenant" },
    ],
  },
  employee: {
    name: "Employee",
    privileged: false,
    // their own salary and IDs: the record-level scope (own) is what limits this to themselves
    fieldRules: ["salary", "bank_account", "sss_no", "philhealth_no", "pagibig_no", "tin"],
    grants: [
      { permission: "performance.self", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "user.read", scope: "own" },
      { permission: "employee.read", scope: "own" },
      { permission: "org.read", scope: "tenant" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "directory.read", scope: "tenant" },
    ],
  },
  auditor: {
    name: "Auditor / Read-only",
    privileged: false,
    grants: [
      { permission: "performance.self", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "user.read", scope: "tenant" },
      { permission: "role.read", scope: "tenant" },
      { permission: "employee.read", scope: "company" },
      { permission: "org.read", scope: "company" },
      { permission: "rules.read", scope: "company" },
      { permission: "leave.read", scope: "company" },
      { permission: "attendance.read", scope: "company" },
      { permission: "report.read", scope: "company" },
      { permission: "directory.read", scope: "tenant" },
      { permission: "privacy.read", scope: "tenant" },
    ],
  },
  data_protection_officer: {
    name: "Data Protection Officer",
    privileged: true,
    // no field rules: the officer never reads a government number, bank account or salary (an export for a request shows only that they are on file)
    grants: [
      // their own KPI scorecard, like every staff role (D316); no one else's scorecards or ratings
      { permission: "performance.self", scope: "own" },
      // their own time, leave and payslips, like any worker (D194); the employee record decides whether they clock in and out
      { permission: "attendance.read", scope: "own" },
      { permission: "attendance.punch", scope: "own" },
      { permission: "attendance.request", scope: "own" },
      { permission: "leave.read", scope: "own" },
      { permission: "leave.request", scope: "own" },
      { permission: "payslip.read", scope: "own" },
      { permission: "coe.request", scope: "own" },
      { permission: "user.read", scope: "own" },
      { permission: "directory.read", scope: "tenant" },
      { permission: "privacy.read", scope: "tenant" },
      { permission: "privacy.manage", scope: "tenant" },
      { permission: "privacy.purge", scope: "tenant" },
    ],
  },
  integration_client: { name: "Integration Client", privileged: false, grants: [] },
  payroll_specialist: {
    name: "Payroll Specialist (verifier)",
    privileged: true,
    platformOnly: true,
    grants: [{ permission: "rules.verify", scope: "platform" }],
  },
  platform_super_admin: {
    name: "Platform Super Admin",
    privileged: true,
    platformOnly: true,
    grants: [{ permission: "platform.tenant.manage", scope: "platform" }],
  },
  platform_support: {
    name: "Platform Support Engineer",
    privileged: true,
    platformOnly: true,
    // No standing access to any company: this only lets them ask a company's Owner for time-boxed, read-only access (D345).
    grants: [{ permission: "support.request", scope: "platform" }],
  },
};

/** What a company's Owner can open to a support engineer (D345). Read-only; the HTTP edge also refuses anything but GET in a support session. */
export type SupportLevel = "config" | "records";
export const SUPPORT_LEVELS: readonly SupportLevel[] = ["config", "records"];
/** Role key carried in a support session's token. It is not a database role: the grants below are fixed in code, so no company can widen them. */
export const SUPPORT_SESSION_ROLE = "support_session";
const SUPPORT_CONFIG: readonly Grant[] = [
  { permission: "user.read", scope: "tenant" },
  { permission: "role.read", scope: "tenant" },
  { permission: "tenant.read", scope: "tenant" },
  { permission: "org.read", scope: "tenant" },
  { permission: "rules.read", scope: "tenant" },
  { permission: "directory.read", scope: "tenant" },
];
/**
 * `config`: company settings, people accounts, roles, the structure and the statutory rules in force.
 * `records`: also employee records, leave and attendance. Never: pay runs, payslips, pay components, privacy requests, integration keys or
 * time-clock setup; and the sensitive fields (salary, bank, government IDs) stay hidden because a support session carries no field rules.
 */
export const supportGrants = (level: SupportLevel): Grant[] =>
  level === "records"
    ? [...SUPPORT_CONFIG, { permission: "employee.read", scope: "tenant" }, { permission: "leave.read", scope: "tenant" }, { permission: "attendance.read", scope: "tenant" }]
    : [...SUPPORT_CONFIG];

export const MFA_REQUIRED_ROLES = new Set(
  Object.entries(DEFAULT_ROLE_DEFINITIONS).filter(([, d]) => d.privileged).map(([k]) => k),
);
/** Roles only an owner may grant, so HR Admin cannot escalate. */
export const OWNER_ONLY_ROLES = new Set(["owner", "hr_admin", "payroll_officer", "payroll_approver", "payroll_specialist", "data_protection_officer", "it_device_admin", "payroll_rule_signoff"]);

/**
 * A role the company made itself (D327) has a key starting `custom_` (ordinary access) or `custompriv_` (it holds an area that needs two-step
 * sign-in). The prefix is what the sign-in checks read, so a role's key changes when an edit moves it between the two.
 */
export const CUSTOM_ROLE_PREFIX = "custom_";
export const CUSTOM_PRIVILEGED_PREFIX = "custompriv_";
export const isCustomRoleKey = (k: string): boolean => k.startsWith(CUSTOM_ROLE_PREFIX) || k.startsWith(CUSTOM_PRIVILEGED_PREFIX);
/** Whether holding this role makes two-step sign-in mandatory. */
export const roleNeedsMfa = (k: string): boolean => MFA_REQUIRED_ROLES.has(k) || k.startsWith(CUSTOM_PRIVILEGED_PREFIX);
/** Whether only an owner may give this role to someone, or manage someone who holds it. */
export const roleIsOwnerOnly = (k: string): boolean => OWNER_ONLY_ROLES.has(k) || k.startsWith(CUSTOM_PRIVILEGED_PREFIX);

export function principalFromDefaults(
  userId: string,
  tenantId: string,
  tenantKind: "customer" | "platform",
  roles: string[],
): Principal {
  return {
    userId,
    tenantId,
    tenantKind,
    roles,
    grants: roles.flatMap((r) => DEFAULT_ROLE_DEFINITIONS[r]?.grants ?? []),
    fieldRules: [],
  };
}

const defaultResolver: Required<Pick<ScopeResolver, "isInCompany">> & ScopeResolver = {
  isInCompany: (p, r) => p.tenantId === r.tenantId,
};

export function authorize(p: Principal, permission: string, resource: Resource, resolver: ScopeResolver = {}): Decision {
  if (!KNOWN.has(permission)) return { allowed: false, reason: "unknown_permission" };
  const grants = p.grants.filter((g) => g.permission === permission);
  if (grants.length === 0) return { allowed: false, reason: "no_grant" };

  if (PLATFORM_PERMISSIONS.has(permission)) {
    const ok = p.tenantKind === "platform" && grants.some((g) => g.scope === "platform");
    return ok ? { allowed: true } : { allowed: false, reason: "platform_only" };
  }
  if (resource.tenantId !== p.tenantId) return { allowed: false, reason: "cross_tenant" };

  const r = { ...defaultResolver, ...resolver };
  for (const g of grants) {
    switch (g.scope) {
      case "tenant":
        return { allowed: true };
      case "company":
        if (r.isInCompany(p, resource)) return { allowed: true };
        break;
      case "department":
        if (r.isInDepartment?.(p, resource)) return { allowed: true };
        break;
      case "team":
        if (r.isInTeam?.(p, resource)) return { allowed: true };
        break;
      case "own":
        if (resource.ownerUserId !== undefined && resource.ownerUserId === p.userId) return { allowed: true };
        break;
      default:
        break;
    }
  }
  return { allowed: false, reason: "out_of_scope" };
}

/** Deny wins over allow; sensitive fields default to hidden, everything else to visible. */
export function fieldVisible(p: Principal, fieldKey: string): boolean {
  const rules = p.fieldRules.filter((r) => r.fieldKey === fieldKey);
  if (rules.some((r) => r.effect === "deny")) return false;
  if (rules.some((r) => r.effect === "allow")) return true;
  return !SENSITIVE_FIELDS.has(fieldKey);
}
