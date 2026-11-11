import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { fakeBody, fakeManifest, platformSetup, type PlatformSetup } from "./rules-helpers";

// The Country Pack framework (BRS C6, 9.1): statutory rules are data, installed by the platform, never editable by a tenant,
// unverified until a specialist verifies them, and kept out of production until then (A8). All data here is synthetic.
let ctx: TestContext;
let P: PlatformSetup;
let n = 0;

const rules = () => ctx.services.rules;
const packs = () => ctx.services.countryPacks;
async function freshTenant(): Promise<{ T: TestTenant; S: Staff }> {
  const T = await ctx.newTenant(`pack${++n}`);
  return { T, S: await staff(ctx, T) };
}
const versionsOf = async (tenantId: string) =>
  (await ctx.admin.query(`SELECT v.id, s.key, v.status, v.verification, v.version, s.origin, v.pack_version FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id=$1 ORDER BY s.key, v.version`, [tenantId])).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  P = await platformSetup(ctx);
});
afterAll(() => ctx.close());

describe("installing a country pack", () => {
  it("is done by the platform, creates every rule version as a draft, unverified, with its citation", async () => {
    const { T } = await freshTenant();
    const r = await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    expect(r).toMatchObject({ packKey: "ph", packVersion: "v1", rules: 2, versions: 2 });
    const rows = await versionsOf(T.tenantId);
    expect(rows).toHaveLength(2);
    for (const v of rows) expect(v).toMatchObject({ status: "draft", verification: "unverified", origin: "platform_pack", pack_version: "v1" });
    const cite = (await ctx.admin.query(`SELECT source_ref FROM rule_version WHERE tenant_id=$1`, [T.tenantId])).rows.map((x) => x.source_ref);
    expect(cite.every((c) => /SYNTHETIC/.test(c))).toBe(true);
    expect(await packs().installed(T.tenantId)).toEqual([expect.objectContaining({ packKey: "ph", packVersion: "v1", countryCode: "PH" })]);
  });

  it("is refused for a tenant's own people, however senior", async () => {
    const { T, S } = await freshTenant();
    await expect(packs().install(T.tenantId, S.owner.principal, fakeManifest())).rejects.toMatchObject({ status: 403 });
    expect(await versionsOf(T.tenantId)).toEqual([]);
  });

  it("installing the same pack version twice is refused, and a later pack version adds new versions to the same rules", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await expect(packs().install(T.tenantId, P.admin1.principal, fakeManifest())).rejects.toMatchObject({ status: 409, code: "pack_already_installed" });
    const v2 = fakeManifest({ packVersion: "v2" });
    (v2["rules"] as any[])[0].versions[0].effectiveFrom = "2026-01-01";
    (v2["rules"] as any[])[1].versions[0].effectiveFrom = "2026-01-01";
    await packs().install(T.tenantId, P.admin1.principal, v2);
    const rows = await versionsOf(T.tenantId);
    expect(rows.map((r) => [r.key, r.version, r.pack_version])).toEqual([["ph.test_contribution", 1, "v1"], ["ph.test_contribution", 2, "v2"], ["ph.test_multiplier", 1, "v1"], ["ph.test_multiplier", 2, "v2"]]);
  });

  const broken: Array<[string, (m: any) => void]> = [
    ["a rule key outside the pack's own prefix", (m) => (m.rules[0].key = "other.test_contribution")],
    ["a version with no citation", (m) => delete m.rules[0].versions[0].sourceRef],
    ["a version with an empty citation", (m) => (m.rules[0].versions[0].sourceRef = "  ")],
    ["a body that does not validate", (m) => (m.rules[0].versions[0].body.expression = "salary + nope")],
    ["a duplicate rule key", (m) => (m.rules[1].key = m.rules[0].key)],
    ["an unknown rule type", (m) => (m.rules[0].ruleType = "magic")],
    ["a bad effective date", (m) => (m.rules[0].versions[0].effectiveFrom = "soon")],
    ["a bad pack version", (m) => (m.packVersion = "latest")],
    ["a bad pack key", (m) => (m.packKey = "PH!")],
    ["two versions starting the same day", (m) => m.rules[0].versions.push({ ...m.rules[0].versions[0] })],
    ["no rules at all", (m) => (m.rules = [])],
    ["an unknown field", (m) => (m.run = "rm -rf /")],
  ];
  for (const [name, mutate] of broken) {
    it(`rejects a manifest with ${name}, and installs nothing`, async () => {
      const { T } = await freshTenant();
      const m = JSON.parse(JSON.stringify(fakeManifest()));
      mutate(m);
      await expect(packs().install(T.tenantId, P.admin1.principal, m)).rejects.toMatchObject({ status: 400, code: "invalid_pack" });
      expect(await versionsOf(T.tenantId)).toEqual([]);
      expect(await packs().installed(T.tenantId)).toEqual([]);
    });
  }
});

describe("tenants cannot alter statutory rules", () => {
  it("not by creating versions, editing drafts, publishing, retiring or verifying, even as owner", async () => {
    const { T, S } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    const sets = await rules().listSets(T.tenantId, S.owner.principal);
    const statutory = sets.find((s) => s.key === "ph.test_contribution")!;
    expect(statutory.origin).toBe("platform_pack");
    const [draft] = (await versionsOf(T.tenantId)).filter((v) => v.key === "ph.test_contribution");
    await expect(rules().createVersion(T.tenantId, S.owner.principal, statutory.id, { effectiveFrom: "2025-06-01", body: fakeBody() })).rejects.toMatchObject({ status: 403 });
    await expect(rules().updateDraft(T.tenantId, S.owner.principal, draft!.id, { effectiveFrom: "2025-02-01" })).rejects.toMatchObject({ status: 403 });
    await expect(rules().publish(T.tenantId, S.approver.principal, draft!.id)).rejects.toMatchObject({ status: 403 });
    await expect(rules().verify(T.tenantId, S.owner.principal, draft!.id, { note: "x" })).rejects.toMatchObject({ status: 403 });
    // they can read it
    expect((await rules().getVersion(T.tenantId, S.hr.principal, draft!.id)).formula).toContain("lookup(");
  });

  it("a published statutory version cannot be retired by a tenant either", async () => {
    const { T, S } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1");
    const [v] = (await versionsOf(T.tenantId)).filter((x) => x.key === "ph.test_multiplier");
    await expect(rules().retire(T.tenantId, S.approver.principal, v!.id)).rejects.toMatchObject({ status: 403 });
    await expect(rules().retire(T.tenantId, S.owner.principal, v!.id)).rejects.toMatchObject({ status: 403 });
  });

  it("a tenant policy rule can sit beside the statutory ones without touching them", async () => {
    const { T, S } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "ph.test_contribution", ruleType: "other", name: "override attempt" })).rejects.toMatchObject({ status: 400 });
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.extra", ruleType: "other", name: "mine" })).resolves.toBeTruthy();
  });
});

describe("publishing a pack needs a second person", () => {
  it("the installer cannot publish; a different platform administrator can; and what is published is immutable", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await expect(packs().publish(T.tenantId, P.admin1.principal, "ph", "v1")).rejects.toMatchObject({ status: 403, code: "second_person_required" });
    expect(await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1")).toMatchObject({ published: 2 });
    for (const v of await versionsOf(T.tenantId)) expect(v.status).toBe("published");
    await expect(ctx.admin.query(`UPDATE rule_version SET body='{}' WHERE tenant_id=$1`, [T.tenantId])).rejects.toThrow(/immutable/i);
  });

  it("is all or nothing: a pack with one failing example publishes none of it", async () => {
    const { T } = await freshTenant();
    const m = JSON.parse(JSON.stringify(fakeManifest()));
    await packs().install(T.tenantId, P.admin1.principal, m);
    // break one draft after installing (a draft may be edited by the platform)
    const [d] = (await versionsOf(T.tenantId)).filter((x) => x.key === "ph.test_multiplier");
    await rules().updateDraft(T.tenantId, P.admin1.principal, d!.id, { body: { variables: [{ name: "hours", type: "number" }], parameters: { mult: "1.7" }, expression: "round(hours * param.mult, 2)", examples: [{ inputs: { hours: "10" }, expected: "999" }] } });
    await expect(packs().publish(T.tenantId, P.admin2.principal, "ph", "v1")).rejects.toMatchObject({ status: 422, code: "example_failed" });
    for (const v of await versionsOf(T.tenantId)) expect(v.status).toBe("draft");
  });

  it("only the platform can publish, and an unknown pack is a 404", async () => {
    const { T } = await freshTenant();
    await expect(packs().publish(T.tenantId, P.specialist.principal, "ph", "v1")).rejects.toMatchObject({ status: 403 }); // a verifier, not a publisher
    await expect(packs().publish(T.tenantId, P.admin2.principal, "ph", "v1")).rejects.toMatchObject({ status: 404 });
  });
});

describe("verification by a payroll specialist", () => {
  async function published(): Promise<{ T: TestTenant; S: Staff; ids: string[] }> {
    const f = await freshTenant();
    await packs().install(f.T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(f.T.tenantId, P.admin2.principal, "ph", "v1");
    return { ...f, ids: (await versionsOf(f.T.tenantId)).map((v) => v.id) };
  }

  it("only a specialist can verify statutory rules, and the verifier is recorded", async () => {
    const { T, ids } = await published();
    await expect(rules().verify(T.tenantId, P.admin1.principal, ids[0]!, { note: "I am the platform admin" })).rejects.toMatchObject({ status: 403 });
    const v = await rules().verify(T.tenantId, P.specialist.principal, ids[0]!, { note: "Checked against the (synthetic) source" });
    expect(v).toMatchObject({ verification: "verified", verifiedBy: P.specialist.userId });
    expect((await versionsOf(T.tenantId)).find((x) => x.id === ids[0])!.verification).toBe("verified");
    await expect(rules().verify(T.tenantId, P.specialist.principal, ids[0]!, { note: "" })).rejects.toMatchObject({ status: 400 });
  });

  it("only statutory rules are verified; a tenant's own policy rules are the tenant's responsibility", async () => {
    const { T, S } = await freshTenant();
    const set = await rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.mine", ruleType: "other", name: "mine" });
    const v = await rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-01-01", body: fakeBody() });
    await expect(rules().verify(T.tenantId, P.specialist.principal, v.id, { note: "x" })).rejects.toMatchObject({ status: 400, code: "not_statutory" });
  });

  it("editing a draft takes its verification away", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    const [d] = await versionsOf(T.tenantId);
    await rules().verify(T.tenantId, P.specialist.principal, d!.id, { note: "ok" });
    expect((await versionsOf(T.tenantId)).find((x) => x.id === d!.id)!.verification).toBe("verified");
    await rules().updateDraft(T.tenantId, P.admin1.principal, d!.id, { effectiveFrom: "2025-01-02" });
    const after = (await ctx.admin.query(`SELECT verification, verified_by FROM rule_version WHERE id=$1`, [d!.id])).rows[0];
    expect(after).toEqual({ verification: "unverified", verified_by: null });
  });
});

describe("no production use until the rules are verified (A8)", () => {
  const prod = (T: TestTenant, who: PlatformSetup["admin1"], enabled: boolean) => rules().setProductionMode(T.tenantId, who.principal, enabled);

  it("works on unverified rules while the tenant is not in production mode", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1");
    const e = await rules().evaluate(T.tenantId, "ph.test_contribution", "2025-06-01", { salary: "1500" });
    expect(e).toMatchObject({ value: "40.45", origin: "platform_pack", verification: "unverified" });
  });

  it("production mode cannot be switched on while published statutory rules are unverified, and then can", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1");
    await expect(prod(T, P.admin1, true)).rejects.toMatchObject({ status: 409, code: "unverified_rules", message: expect.stringMatching(/ph\.test_contribution/) });
    for (const v of await versionsOf(T.tenantId)) await rules().verify(T.tenantId, P.specialist.principal, v.id, { note: "verified (synthetic)" });
    await expect(prod(T, P.admin1, true)).resolves.toMatchObject({ productionMode: true });
    expect((await ctx.admin.query(`SELECT production_mode FROM tenant WHERE id=$1`, [T.tenantId])).rows[0].production_mode).toBe(true);
    expect((await rules().evaluate(T.tenantId, "ph.test_contribution", "2025-06-01", { salary: "1500" })).value).toBe("40.45");
    await expect(prod(T, P.admin1, false)).resolves.toMatchObject({ productionMode: false });
  });

  it("only the platform can change it", async () => {
    const { T, S } = await freshTenant();
    await expect(rules().setProductionMode(T.tenantId, S.owner.principal, true)).rejects.toMatchObject({ status: 403 });
    await expect(rules().setProductionMode(T.tenantId, P.specialist.principal, true)).rejects.toMatchObject({ status: 403 });
  });

  it("in production an unverified version is refused, with no quiet fallback to an older verified one", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1");
    for (const v of await versionsOf(T.tenantId)) await rules().verify(T.tenantId, P.specialist.principal, v.id, { note: "ok" });
    await prod(T, P.admin1, true);

    const next = fakeManifest({ packVersion: "v2" });
    (next["rules"] as any[])[0].versions[0].effectiveFrom = "2026-01-01";
    (next["rules"] as any[])[1].versions[0].effectiveFrom = "2026-01-01";
    await packs().install(T.tenantId, P.admin1.principal, next);
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v2");
    expect((await rules().evaluate(T.tenantId, "ph.test_contribution", "2025-06-01", { salary: "1500" })).value).toBe("40.45"); // v1 still fine
    await expect(rules().evaluate(T.tenantId, "ph.test_contribution", "2026-06-01", { salary: "1500" })).rejects.toMatchObject({ status: 409, code: "unverified_rule" });
    // a tenant's own policy rule is not held to that
    const { S } = { S: await staff(ctx, T) };
    const set = await rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.in_prod", ruleType: "other", name: "mine" });
    const v = await rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-01-01", body: fakeBody() });
    await rules().publish(T.tenantId, S.approver.principal, v.id);
    await expect(rules().evaluate(T.tenantId, "policy.in_prod", "2025-06-01", { salary: "1500" })).resolves.toMatchObject({ value: "40.45" });
  });

  it("a caller can also insist on production rules explicitly", async () => {
    const { T } = await freshTenant();
    await packs().install(T.tenantId, P.admin1.principal, fakeManifest());
    await packs().publish(T.tenantId, P.admin2.principal, "ph", "v1");
    await expect(rules().evaluate(T.tenantId, "ph.test_contribution", "2025-06-01", { salary: "1500" }, { production: true })).rejects.toMatchObject({ code: "unverified_rule" });
  });
});

describe("the role sync knows about new system roles", () => {
  it("recreates a missing payroll_specialist role, with its grant, in an existing platform tenant", async () => {
    const Q = await platformSetup(ctx);
    await ctx.admin.query(`DELETE FROM user_role WHERE tenant_id=$1 AND role_id IN (SELECT id FROM role WHERE tenant_id=$1 AND key='payroll_specialist')`, [Q.tenantId]);
    await ctx.admin.query(`DELETE FROM role_permission WHERE tenant_id=$1 AND role_id IN (SELECT id FROM role WHERE tenant_id=$1 AND key='payroll_specialist')`, [Q.tenantId]);
    await ctx.admin.query(`DELETE FROM role WHERE tenant_id=$1 AND key='payroll_specialist'`, [Q.tenantId]);
    const added = await ctx.services.roles.syncDefaults(Q.tenantId);
    expect(added).toBeGreaterThanOrEqual(2);
    const grant = (await ctx.admin.query(`SELECT rp.permission, rp.scope FROM role_permission rp JOIN role r ON r.id=rp.role_id WHERE rp.tenant_id=$1 AND r.key='payroll_specialist'`, [Q.tenantId])).rows;
    expect(grant).toEqual(expect.arrayContaining([{ permission: "rules.verify", scope: "platform" }]));
    expect(await ctx.services.roles.syncDefaults(Q.tenantId)).toBe(0);
  });
});
