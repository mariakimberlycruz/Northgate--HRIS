import type { Principal } from "@northgate/platform-identity";
import { PASSWORD, type TestContext } from "./harness";

let n = 0;
const uniq = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

// Every number in this file is a made-up test value. None of them is, or stands for, a statutory rate, bracket or ceiling.
export const FAKE_TABLE = {
  type: "brackets",
  columns: ["a", "b"],
  rows: [
    { from: "0", to: "1000", values: { a: "11", b: "1" } },
    { from: "1000", to: "2000", values: { a: "22", b: "2" } },
    { from: "2000", to: null, values: { a: "33", b: "3" } },
  ],
};

export const fakeBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  description: "Synthetic test rule",
  variables: [{ name: "salary", type: "number" }],
  parameters: { rate: "0.0123" },
  tables: { test_table: FAKE_TABLE },
  rounding: "half_up",
  expression: "lookup('test_table', salary, 'a') + round(salary * param.rate, 2)",
  examples: [{ name: "mid bracket", inputs: { salary: "1500" }, expected: "40.45" }],
  ...over,
});

/** The same rule with different made-up numbers, as a "next version". */
export const fakeBodyV2 = (): Record<string, unknown> =>
  fakeBody({
    parameters: { rate: "0.0200" },
    tables: {
      test_table: {
        ...FAKE_TABLE,
        rows: [
          { from: "0", to: "1000", values: { a: "111", b: "1" } },
          { from: "1000", to: "2000", values: { a: "222", b: "2" } },
          { from: "2000", to: null, values: { a: "333", b: "3" } },
        ],
      },
    },
    examples: [{ name: "mid bracket", inputs: { salary: "1500" }, expected: "252" }],
  });

export interface PlatformSetup {
  tenantId: string;
  slug: string;
  admin1: { principal: Principal; email: string; userId: string };
  admin2: { principal: Principal; email: string; userId: string };
  specialist: { principal: Principal; email: string; userId: string };
}

/** A platform tenant with two Super Admins and a Payroll Specialist (the verifier). */
export async function platformSetup(ctx: TestContext): Promise<PlatformSetup> {
  const slug = `plat-${uniq()}`;
  const email1 = `root1@${slug}.test`;
  const { tenantId, inviteToken } = await ctx.services.provisioning.bootstrapPlatform({ slug, adminEmail: email1, adminName: "Root One" });
  await ctx.services.auth.activate({ tenantSlug: slug, token: inviteToken, password: PASSWORD });
  const idOf = async (email: string) => (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 AND lower(email)=lower($2)`, [tenantId, email])).rows[0].id as string;
  const add = async (prefix: string, role: string) => {
    const email = `${prefix}@${slug}.test`;
    const inv = await ctx.services.users.inviteDirect(tenantId, { email, displayName: prefix, roleKeys: [role] });
    await ctx.services.auth.activate({ tenantSlug: slug, token: inv.inviteToken, password: PASSWORD });
    const userId = await idOf(email);
    return { email, userId, principal: await ctx.services.access.loadPrincipal(tenantId, userId) };
  };
  const u1 = await idOf(email1);
  return {
    tenantId,
    slug,
    admin1: { email: email1, userId: u1, principal: await ctx.services.access.loadPrincipal(tenantId, u1) },
    admin2: await add("root2", "platform_super_admin"),
    specialist: await add("specialist", "payroll_specialist"),
  };
}

/** A country pack manifest made of synthetic data only. */
export const fakeManifest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  packKey: "ph",
  packVersion: "v1",
  countryCode: "PH",
  rules: [
    {
      key: "ph.test_contribution",
      ruleType: "contribution_table",
      name: "Synthetic contribution table (test data, not an official issuance)",
      versions: [{ effectiveFrom: "2025-01-01", sourceRef: "SYNTHETIC TEST DATA: not from any agency", body: fakeBody() }],
    },
    {
      key: "ph.test_multiplier",
      ruleType: "overtime",
      name: "Synthetic multiplier (test data)",
      versions: [
        {
          effectiveFrom: "2025-01-01",
          sourceRef: "SYNTHETIC TEST DATA: not from any agency",
          body: { variables: [{ name: "hours", type: "number" }], parameters: { mult: "1.7" }, expression: "round(hours * param.mult, 2)", examples: [{ inputs: { hours: "10" }, expected: "17" }] },
        },
      ],
    },
  ],
  ...over,
});
