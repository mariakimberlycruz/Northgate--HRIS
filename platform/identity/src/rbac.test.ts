import { describe, expect, it } from "vitest";
import { authorize, fieldVisible, principalFromDefaults, type Principal } from "./rbac.js";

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
