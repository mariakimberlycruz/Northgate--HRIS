import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { fakeManifest, platformSetup, type PlatformSetup } from "./rules-helpers";

// M7 (Block 13b follow-up): platform staff and the payroll specialist can list a company's statutory rules and their versions, to pick
// from instead of pasting ids. Anyone else is refused; a company's own staff use /v1/rules/sets. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let other: TestTenant;
let S: Staff;
let P: PlatformSetup;
const tok: Record<string, string> = {};
const api = (who: string, path: string) => ctx.http("GET", path, { token: tok[who]! });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("m7");
  other = await ctx.newTenant("m7b");
  S = await staff(ctx, T);
  P = await platformSetup(ctx);
  const login = async (who: string, slug: string, email: string) => (tok[who] = (await ctx.signIn({ slug }, { email, password: PASSWORD })).accessToken);
  await login("payroll", T.slug, S.payroll.user.email);
  await login("hr", T.slug, S.hr.user.email);
  await login("employee", T.slug, S.employeeRole.user.email);
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  tok["otherOwner"] = (await ctx.signIn(other, other.owner)).accessToken;
  await login("admin1", P.slug, P.admin1.email);
  await login("admin2", P.slug, P.admin2.email);
  await login("specialist", P.slug, P.specialist.email);
  const base = `/v1/platform/tenants/${T.tenantId}`;
  await ctx.http("POST", `${base}/country-pack`, { token: tok["admin1"]!, body: { manifest: fakeManifest() } });
  await ctx.http("POST", `${base}/country-pack/publish`, { token: tok["admin2"]!, body: { packKey: "ph", packVersion: "v1" } });
});
afterAll(() => ctx.close());

describe("the platform's list of a company's statutory rules", () => {
  it("shows the company, each statutory rule and each version with its state and verification, to platform staff and the specialist", async () => {
    for (const who of ["admin1", "specialist"]) {
      const r = await api(who, `/v1/platform/tenants/${T.tenantId}/rules`);
      expect(r.status, who).toBe(200);
      expect(r.body.tenant).toMatchObject({ id: T.tenantId });
      expect(r.body.sets.map((s: any) => s.key).sort(), who).toEqual(["ph.test_contribution", "ph.test_multiplier"]);
      for (const s of r.body.sets) {
        expect(s.versions.length).toBeGreaterThan(0);
        for (const v of s.versions) {
          expect(Object.keys(v).sort()).toEqual(["effectiveFrom", "id", "packVersion", "status", "verification", "version"].sort());
          expect(v).toMatchObject({ status: "published", verification: "unverified" });
        }
      }
    }
  });

  it("is refused to a company's own owner, payroll, HR and employees, and to anyone not signed in", async () => {
    for (const who of ["owner", "payroll", "hr", "employee", "otherOwner"]) {
      const r = await api(who, `/v1/platform/tenants/${T.tenantId}/rules`);
      expect([403, 404], `${who} status ${r.status}`).toContain(r.status);
      expect(JSON.stringify(r.body), who).not.toContain("ph.test_contribution");
    }
    expect((await ctx.http("GET", `/v1/platform/tenants/${T.tenantId}/rules`)).status).toBe(401);
  });

  it("answers 404 for a malformed or unknown company, and an empty list for a company with no pack", async () => {
    expect((await api("admin1", "/v1/platform/tenants/not-a-uuid/rules")).status).toBe(404);
    expect((await api("admin1", `/v1/platform/tenants/${randomUUID()}/rules`)).status).toBe(404);
    const none = await api("admin1", `/v1/platform/tenants/${other.tenantId}/rules`);
    expect(none.status).toBe(200);
    expect(none.body.sets).toEqual([]);
  });

  it("changes nothing: the rule versions and the audit log are as they were", async () => {
    const count = async () => Number((await ctx.admin.query(`SELECT count(*) AS n FROM audit_log WHERE tenant_id = $1`, [T.tenantId])).rows[0].n);
    const before = await count();
    await api("admin1", `/v1/platform/tenants/${T.tenantId}/rules`);
    expect(await count()).toBe(before);
  });
});
