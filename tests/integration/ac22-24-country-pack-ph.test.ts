import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { platformSetup, type PlatformSetup } from "./rules-helpers";
import { loadManifest } from "../golden/ph/pack";

// AC-22 to AC-24 (the rules side): the Philippine Country Pack v1 installs as DRAFT and UNVERIFIED with a citation on every
// version, runs through the real rules service, and stays out of production use until a payroll specialist has verified it (A8).
// ALL PAYROLL OUTPUT FROM THIS PACK IS DEVELOPMENT ONLY. The golden figures are in tests/golden/ph/.
//
// Two tenants only, used in sequence: the daily attendance job walks every customer tenant in the database, so a test that
// creates tenants it does not need slows that job down for the whole suite.
let ctx: TestContext;
let P: PlatformSetup;
let A: TestTenant; // installed and published, never verified
let B: TestTenant; // installed, published and fully verified
const manifest = loadManifest();
const totalVersions = manifest.rules.reduce((s, r) => s + r.versions.length, 0);

const rules = () => ctx.services.rules;
const packs = () => ctx.services.countryPacks;
const rows = async (tenantId: string) =>
  (await ctx.admin.query(`SELECT v.id, s.key, v.status, v.verification, v.version, s.origin, v.pack_version, v.source_ref FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id=$1 ORDER BY s.key, v.version`, [tenantId])).rows;
const prod = (T: TestTenant, enabled: boolean) => rules().setProductionMode(T.tenantId, P.admin1.principal, enabled);

beforeAll(async () => {
  ctx = await createTestContext();
  P = await platformSetup(ctx);
  A = await ctx.newTenant("phpackA");
  B = await ctx.newTenant("phpackB");
});
afterAll(() => ctx.close());

describe("AC-22 to AC-24: the Philippine Country Pack installs as unverified data with a source on every rule", () => {
  it("covers every area asked for: SSS, PhilHealth, BIR withholding and year-end, 13th month, holiday, overtime, night differential, leave, calendar", () => {
    const keys = manifest.rules.map((r) => r.key);
    for (const k of [
      "ph.sss_employee", "ph.sss_employer", "ph.sss_ec", "ph.philhealth_premium", "ph.philhealth_employee", "ph.philhealth_employer",
      "ph.bir_withholding_monthly", "ph.bir_withholding_semi_monthly", "ph.bir_annual_tax_due", "ph.bir_year_end_adjustment",
      "ph.thirteenth_month_pay", "ph.thirteenth_month_taxable_excess", "ph.regular_holiday_pay_unworked", "ph.holiday_work_premium", "ph.rest_day_holiday_pay",
      "ph.overtime_pay", "ph.night_differential", "ph.statutory_leave_days", "ph.statutory_leave_months", "ph.statutory_leave_eligible", "ph.holiday_type",
    ]) expect(keys, k).toContain(k);
  });

  it("installs every rule and version as a draft, unverified, platform-owned, each with its citation", async () => {
    const r = await packs().install(A.tenantId, P.admin1.principal, manifest);
    expect(r).toMatchObject({ packKey: "ph", packVersion: "v1", rules: manifest.rules.length, versions: totalVersions });
    const v = await rows(A.tenantId);
    expect(v).toHaveLength(totalVersions);
    for (const x of v) {
      expect(x).toMatchObject({ status: "draft", verification: "unverified", origin: "platform_pack", pack_version: "v1" });
      expect(x.source_ref).toMatch(/^inputs\/\S+ \| .+ \| effective \d{4}-\d{2}-\d{2}/);
    }
  });

  it("is published by a second platform person, and every example in every body passes at publication", async () => {
    await expect(packs().publish(A.tenantId, P.admin1.principal, "ph", "v1")).rejects.toMatchObject({ status: 403, code: "second_person_required" });
    await expect(packs().publish(A.tenantId, P.admin2.principal, "ph", "v1")).resolves.toMatchObject({ published: totalVersions });
    for (const x of await rows(A.tenantId)) expect(x).toMatchObject({ status: "published", verification: "unverified" });
  });

  it("a published rule evaluates through the real service, naming its origin and that it is unverified", async () => {
    const e = await rules().evaluate(A.tenantId, "ph.sss_employee", "2026-06-15", { monthly_compensation: "27300" });
    expect(e).toMatchObject({ value: "1375", origin: "platform_pack", verification: "unverified" });
    expect(e.sourceRef).toMatch(/Cir-2024-006/);
    const t = await rules().evaluate(A.tenantId, "ph.bir_withholding_monthly", "2026-06-15", { taxable_income: "50000", is_minimum_wage_earner: false });
    expect(t.value).toBe("5208.4");
  });

  it("resolves a version by the date asked: the 2027 calendar is not in force for a 2026 date, and 2026 data is not lost", async () => {
    expect((await rules().evaluate(A.tenantId, "ph.holiday_type", "2026-06-15", { date: "2026-12-25" })).value).toBe("1");
    expect((await rules().evaluate(A.tenantId, "ph.holiday_type", "2027-06-15", { date: "2027-12-25" })).value).toBe("1");
    await expect(rules().evaluate(A.tenantId, "ph.holiday_type", "2026-06-15", { date: "2027-12-25" })).rejects.toMatchObject({ code: "rule_error" });
  });
});

describe("A8: nothing in the Philippine pack can be used for real pay until a payroll specialist verifies it", () => {
  it("production mode is refused while any published rule is unverified, and the refusal names the rules", async () => {
    await expect(prod(A, true)).rejects.toMatchObject({ status: 409, code: "unverified_rules", message: expect.stringMatching(/ph\.sss_employee/) });
    expect((await ctx.admin.query(`SELECT production_mode FROM tenant WHERE id=$1`, [A.tenantId])).rows[0].production_mode).toBe(false);
  });

  it("verifying all but one rule is still not enough", async () => {
    const all = await rows(A.tenantId);
    for (const v of all.slice(1)) await rules().verify(A.tenantId, P.specialist.principal, v.id, { note: "test tenant only: simulates a specialist" });
    await expect(prod(A, true)).rejects.toMatchObject({ status: 409, code: "unverified_rules" });
  });

  it("a caller that insists on production rules is refused the unverified one, with no quiet fallback", async () => {
    const first = (await rows(A.tenantId))[0]!;
    await expect(rules().evaluate(A.tenantId, first.key, "2026-06-15", {}, { production: true })).rejects.toMatchObject({ status: 409, code: "unverified_rule" });
  });

  it("only after a specialist has verified every version can production mode be switched on, and then the rules run", async () => {
    await packs().install(B.tenantId, P.admin1.principal, manifest);
    await packs().publish(B.tenantId, P.admin2.principal, "ph", "v1");
    for (const v of await rows(B.tenantId)) await rules().verify(B.tenantId, P.specialist.principal, v.id, { note: "test tenant only: simulates a specialist" });
    await expect(prod(B, true)).resolves.toMatchObject({ productionMode: true });
    expect((await rules().evaluate(B.tenantId, "ph.sss_employee", "2026-06-15", { monthly_compensation: "27300" })).value).toBe("1375");
  });

  it("the pack itself ships nothing verified: no verification field or flag in the manifest can pre-verify a rule", () => {
    expect(JSON.stringify(manifest)).not.toMatch(/"verification"|"verified"/);
  });
});
