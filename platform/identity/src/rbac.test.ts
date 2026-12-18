import { describe, expect, it } from "vitest";
import { authorize, DEFAULT_ROLE_DEFINITIONS, fieldVisible, principalFromDefaults, type Principal } from "./rbac.js";

describe("own KPI scorecard", () => {
  it("every staff role, the data protection officer included, may keep its own KPI scorecard and nobody else's", () => {
    for (const key of ["owner", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee", "auditor", "data_protection_officer"]) {
      const self = DEFAULT_ROLE_DEFINITIONS[key]!.grants.filter((g) => g.permission === "performance.self");
      expect(self.map((g) => g.scope), key).toEqual(["own"]);
    }
    // the officer gets only their own: no one else's scorecards or ratings
    const dpo = DEFAULT_ROLE_DEFINITIONS["data_protection_officer"]!.grants.map((g) => g.permission);
    for (const p of ["performance.manage", "performance.view_all", "performance.review"]) expect(dpo).not.toContain(p);
  });
});

const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const U1 = "10000000-0000-7000-8000-000000000001";
const U2 = "10000000-0000-7000-8000-000000000002";

const p = (roles: string[], extra: Partial<Principal> = {}): Principal => ({
  ...principalFromDefaults(U1, T1, "customer", roles),
  ...extra,
});

describe("RBAC scopes", () => {
  it("employee can read only their own user record", () => {
    const emp = p(["employee"]);
    expect(authorize(emp, "user.read", { tenantId: T1, ownerUserId: U1 }).allowed).toBe(true);
    expect(authorize(emp, "user.read", { tenantId: T1, ownerUserId: U2 }).allowed).toBe(false);
  });

  it("nobody crosses tenants, not even a tenant owner", () => {
    expect(authorize(p(["owner"]), "user.read", { tenantId: T2, ownerUserId: U2 }).allowed).toBe(false);
  });

  it("manager team scope allows team members and fails closed without a resolver", () => {
    const mgr = p(["manager"]);
    const resolver = { isInTeam: (_p: Principal, r: { ownerUserId?: string }) => r.ownerUserId === U2 };
    expect(authorize(mgr, "user.read", { tenantId: T1, ownerUserId: U2 }, resolver).allowed).toBe(true);
    expect(authorize(mgr, "user.read", { tenantId: T1, ownerUserId: "someone-else" }, resolver).allowed).toBe(false);
    expect(authorize(mgr, "user.read", { tenantId: T1, ownerUserId: U2 }).allowed).toBe(false);
  });

  it("hr_admin company scope covers the tenant until org structure exists (Block 6)", () => {
    expect(authorize(p(["hr_admin"]), "user.read", { tenantId: T1, ownerUserId: U2 }).allowed).toBe(true);
  });

  it("a user with several roles gets the union", () => {
    expect(authorize(p(["employee", "hr_admin"]), "user.manage", { tenantId: T1, ownerUserId: U2 }).allowed).toBe(true);
    expect(authorize(p(["employee"]), "user.manage", { tenantId: T1, ownerUserId: U2 }).allowed).toBe(false);
  });

  it("platform permissions work only for a platform-tenant principal and never read tenant HR data", () => {
    const platform = principalFromDefaults(U1, T1, "platform", ["platform_super_admin"]);
    expect(authorize(platform, "platform.tenant.manage", { tenantId: T2 }).allowed).toBe(true);
    expect(authorize(platform, "user.read", { tenantId: T2, ownerUserId: U2 }).allowed).toBe(false);
    const fake = principalFromDefaults(U1, T1, "customer", ["platform_super_admin"]);
    expect(authorize(fake, "platform.tenant.manage", { tenantId: T2 }).allowed).toBe(false);
  });

  it("unknown permissions are denied", () => {
    expect(authorize(p(["owner"]), "does.not.exist", { tenantId: T1 }).allowed).toBe(false);
  });
});

describe("field-level masks", () => {
  it("sensitive fields are hidden by default, even from hr_admin", () => {
    expect(fieldVisible(p(["hr_admin"]), "salary")).toBe(false);
    expect(fieldVisible(p(["hr_admin"]), "sss_no")).toBe(false);
  });

  it("an explicit allow grants visibility", () => {
    const granted = p(["hr_admin"], { fieldRules: [{ fieldKey: "salary", effect: "allow" }] });
    expect(fieldVisible(granted, "salary")).toBe(true);
  });

  it("deny wins over allow", () => {
    const rules = [
      { fieldKey: "salary", effect: "allow" as const },
      { fieldKey: "salary", effect: "deny" as const },
    ];
    expect(fieldVisible(p(["hr_admin"], { fieldRules: rules }), "salary")).toBe(false);
  });

  it("non-sensitive fields are visible by default", () => {
    expect(fieldVisible(p(["employee"]), "display_name")).toBe(true);
  });
});

describe("roles the company makes (D327)", () => {
  it("the prefix of a role's key decides two-step sign-in and who may give it", async () => {
    const { roleNeedsMfa, roleIsOwnerOnly } = await import("./rbac.js");
    expect(roleNeedsMfa("custompriv_x_1")).toBe(true);
    expect(roleNeedsMfa("custom_x_1")).toBe(false);
    expect(roleNeedsMfa("it_device_admin")).toBe(true);
    expect(roleNeedsMfa("employee")).toBe(false);
    expect(roleIsOwnerOnly("custompriv_x_1")).toBe(true);
    expect(roleIsOwnerOnly("custom_x_1")).toBe(false);
    expect(roleIsOwnerOnly("it_device_admin")).toBe(true);
  });
  it("IT / Device Admin holds the device permission and nothing that touches pay, people or other attendance work", () => {
    const perms = DEFAULT_ROLE_DEFINITIONS["it_device_admin"]!.grants.map((g) => g.permission);
    expect(perms).toContain("device.manage");
    for (const no of ["attendance.manage", "payroll.read", "employee.manage", "user.manage", "role.manage", "leave.manage", "compensation.manage"]) expect(perms).not.toContain(no);
  });
  it("no access area reaches a platform permission or a sensitive field", async () => {
    const { ACCESS_AREAS, resolveAreas } = await import("./areas.js");
    const all = ACCESS_AREAS.flatMap((a) => a.grants.map((g) => g.permission));
    for (const no of ["platform.tenant.manage", "rules.verify", "payroll.manage", "payroll.approve", "payroll.prepare", "compensation.manage", "privacy.purge", "role.manage", "rules.publish"]) expect(all).not.toContain(no);
    expect(ACCESS_AREAS.every((a) => a.grants.every((g) => g.scope === "tenant"))).toBe(true);
    expect(resolveAreas(["people_manage"]).ok).toBe(false);
    expect(resolveAreas(["people_view", "people_manage"]).ok).toBe(true);
  });
});
