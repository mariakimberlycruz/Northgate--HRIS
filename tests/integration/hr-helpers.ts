import type { Principal } from "@northgate/platform-identity";
import type { TestContext, TestTenant, TestUser } from "./harness";

let n = 0;
const uniq = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

/** A real principal as the API would resolve it: roles, grants and field rules loaded from the database. */
export function principalOf(ctx: TestContext, t: TestTenant, userId: string): Promise<Principal> {
  return ctx.services.access.loadPrincipal(t.tenantId, userId);
}

export const principalOfOwner = async (ctx: TestContext, t: TestTenant): Promise<Principal> => {
  const r = await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 AND lower(email)=lower($2)`, [t.tenantId, t.owner.email]);
  return principalOf(ctx, t, r.rows[0].id);
};

export interface Staff {
  hr: { user: TestUser; principal: Principal };
  payroll: { user: TestUser; principal: Principal };
  approver: { user: TestUser; principal: Principal };
  auditor: { user: TestUser; principal: Principal };
  employeeRole: { user: TestUser; principal: Principal };
  owner: { principal: Principal };
}

/** One user per role in the tenant, with principals ready to pass to the services. */
export async function staff(ctx: TestContext, t: TestTenant): Promise<Staff> {
  const mk = async (role: string) => {
    const user = await ctx.addUser(t, role);
    return { user, principal: await principalOf(ctx, t, user.userId) };
  };
  return {
    hr: await mk("hr_admin"),
    payroll: await mk("payroll_officer"),
    approver: await mk("payroll_approver"),
    auditor: await mk("auditor"),
    employeeRole: await mk("employee"),
    owner: { principal: await principalOfOwner(ctx, t) },
  };
}

export const SSS = "33-1234567-8";
export const TIN = "123-456-789";
export const PHILHEALTH = "12-345678901-2";
export const PAGIBIG = "1234-5678-9012";
export const BANK = "0123456789012";
export const SALARY = "30000.50";

export function employeeInput(over: Record<string, unknown> = {}): Record<string, unknown> {
  const id = uniq();
  return {
    firstName: "Ana",
    lastName: `Reyes ${id}`,
    birthDate: "1992-03-04",
    sex: "F",
    emailWork: `ana.${id}@example.test`,
    dateHired: "2024-02-01",
    employmentType: "regular",
    ...over,
  };
}

export const compensationInput = (over: Record<string, unknown> = {}) => ({
  effectiveFrom: "2024-02-01",
  payBasis: "monthly",
  basicRate: SALARY,
  dailyRateFactor: 261,
  isMinimumWageEarner: false,
  bankAccount: BANK,
  reason: "Initial compensation",
  ...over,
});
