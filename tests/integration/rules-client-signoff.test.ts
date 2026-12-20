import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { fakeManifest, platformSetup } from "./rules-helpers";

// D336: on a deployment in the client's own cloud the operator switches CLIENT_RULE_SIGNOFF on, and the company's payroll head (role
// payroll_rule_signoff) signs off each statutory rule against the official issuance. Off (the shared service), only the vendor's
// payroll specialist can. Synthetic pack data only.
const setup = async (ctx: TestContext, label: string) => {
  const P = await platformSetup(ctx);
  const T = await ctx.newTenant(label);
  await ctx.services.countryPacks.install(T.tenantId, P.admin1.principal, fakeManifest());
  await ctx.services.countryPacks.publish(T.tenantId, P.admin2.principal, "ph", "v1");
  const signoff = await ctx.addUser(T, "payroll_rule_signoff");
  const principal = await ctx.services.access.loadPrincipal(T.tenantId, signoff.userId);
  const [v] = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id = $1 AND s.key = 'ph.test_contribution'`, [T.tenantId])).rows;
  return { P, T, principal, versionId: v.id as string };
};

describe("client sign-off switched on", () => {
  let ctx: TestContext;
  let T: TestTenant;
  let S: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    ctx = await createTestContext({ clientRuleSignoff: true });
    S = await setup(ctx, "signon");
    T = S.T;
  });
  afterAll(() => ctx.close());

  it("the company's payroll head signs off a statutory rule, with a note, and the audit says it was the client", async () => {
    await expect(ctx.services.rules.verify(T.tenantId, S.principal, S.versionId, {})).rejects.toMatchObject({ status: 400 }); // a note is required
    const v = await ctx.services.rules.verify(T.tenantId, S.principal, S.versionId, { note: "Checked against the circular's table, rows 1 to 3 (test)" });
    expect(v.verification).toBe("verified");
    const [a] = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'rule_version.verify' ORDER BY occurred_at DESC LIMIT 1`, [T.tenantId])).rows;
    expect(a.after).toMatchObject({ key: "ph.test_contribution", by: "client_signoff" });
  });

  it("nobody else in the company can: not the owner, not payroll", async () => {
    const owner = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id);
    const officer = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.addUser(T, "payroll_officer")).userId);
    const [other] = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id = $1 AND s.key = 'ph.test_multiplier'`, [T.tenantId])).rows;
    for (const p of [owner, officer]) await expect(ctx.services.rules.verify(T.tenantId, p, other.id, { note: "should be refused (test)" })).rejects.toMatchObject({ status: 403 });
  });

  it("the sign-off list shows each statutory version with its source and state, and says the role may sign off", async () => {
    const r = await ctx.services.rules.signoffList(T.tenantId, S.principal);
    expect(r).toMatchObject({ enabled: true, canSignOff: true });
    expect(r.versions.map((v) => v["key"]).sort()).toEqual(["ph.test_contribution", "ph.test_multiplier"]);
    expect(r.versions.find((v) => v["key"] === "ph.test_contribution")).toMatchObject({ verification: "verified", sourceRef: expect.stringContaining("SYNTHETIC") });
    const employee = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.addUser(T, "employee")).userId);
    await expect(ctx.services.rules.signoffList(T.tenantId, employee)).rejects.toMatchObject({ status: 403 });
  });

  it("only the owner can give the role", async () => {
    const { OWNER_ONLY_ROLES } = await import("@northgate/platform-identity");
    expect(OWNER_ONLY_ROLES.has("payroll_rule_signoff")).toBe(true);
  });
});

describe("client sign-off switched off (the shared service)", () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it("the same role is refused, and the vendor's specialist still verifies", async () => {
    const S = await setup(ctx, "signoff");
    await expect(ctx.services.rules.verify(S.T.tenantId, S.principal, S.versionId, { note: "should be refused (test)" })).rejects.toMatchObject({ status: 403 });
    expect(await ctx.services.rules.signoffList(S.T.tenantId, S.principal)).toMatchObject({ enabled: false, canSignOff: false });
    const v = await ctx.services.rules.verify(S.T.tenantId, S.P.specialist.principal, S.versionId, { note: "Checked by the vendor's specialist (test)" });
    expect(v.verification).toBe("verified");
  });
});
