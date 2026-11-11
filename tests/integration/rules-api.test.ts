import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { fakeBody, fakeBodyV2, fakeManifest, platformSetup, type PlatformSetup } from "./rules-helpers";

// The rules HTTP surface: tenant policy rules, evaluation, and the platform's country-pack operations.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let P: PlatformSetup;
const tok: Record<string, string> = {};

const api = (method: string, path: string, who: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("rapi");
  S = await staff(ctx, T);
  P = await platformSetup(ctx);
  const login = async (who: string, slug: string, email: string) => (tok[who] = (await ctx.signIn({ slug }, { email, password: PASSWORD })).accessToken);
  await login("payroll", T.slug, S.payroll.user.email);
  await login("approver", T.slug, S.approver.user.email);
  await login("hr", T.slug, S.hr.user.email);
  await login("employee", T.slug, S.employeeRole.user.email);
  await login("auditor", T.slug, S.auditor.user.email);
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  await login("admin1", P.slug, P.admin1.email);
  await login("admin2", P.slug, P.admin2.email);
  await login("specialist", P.slug, P.specialist.email);
});
afterAll(() => ctx.close());

describe("tenant policy rules over HTTP", () => {
  let setId: string;
  let versionId: string;

  it("creates a rule, a draft version, edits the draft, and refuses what is not allowed", async () => {
    expect((await api("POST", "/v1/rules/sets", "employee", { key: "policy.api_rule", ruleType: "other", name: "x" })).status).toBe(403);
    const set = await api("POST", "/v1/rules/sets", "payroll", { key: "policy.api_rule", ruleType: "contribution_table", name: "API rule (synthetic)" });
    expect(set.status).toBe(201);
    setId = set.body.id;
    expect((await api("POST", "/v1/rules/sets", "payroll", { key: "policy.api_rule", ruleType: "other", name: "dup" })).status).toBe(409);

    const bad = await api("POST", `/v1/rules/sets/${setId}/versions`, "payroll", { effectiveFrom: "2025-01-01", body: fakeBody({ expression: "salary + nope" }) });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("invalid_rule");

    const v = await api("POST", `/v1/rules/sets/${setId}/versions`, "payroll", { effectiveFrom: "2025-01-01", body: fakeBodyV2(), sourceRef: "Memo (synthetic)" });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ version: 1, status: "draft" });
    versionId = v.body.id;
    const put = await api("PUT", `/v1/rules/versions/${versionId}`, "payroll", { body: fakeBody() });
    expect(put.status).toBe(200);
    expect(put.body.formula).toContain("lookup(");
    expect((await api("PUT", `/v1/rules/versions/${versionId}`, "employee", { body: fakeBody() })).status).toBe(403);
  });

  it("is published by a second person with the permission, and then cannot be edited", async () => {
    expect((await api("POST", `/v1/rules/versions/${versionId}/publish`, "payroll")).status).toBe(403);
    expect((await api("POST", `/v1/rules/versions/${versionId}/publish`, "approver")).status).toBe(200);
    expect((await api("POST", `/v1/rules/versions/${versionId}/publish`, "approver")).status).toBe(409);
    expect((await api("PUT", `/v1/rules/versions/${versionId}`, "payroll", { effectiveFrom: "2025-02-01" })).body.code).toBe("version_not_draft");

    const own = await api("POST", "/v1/rules/sets", "owner", { key: "policy.owner_api", ruleType: "other", name: "owner" });
    const ov = await api("POST", `/v1/rules/sets/${own.body.id}/versions`, "owner", { effectiveFrom: "2025-01-01", body: fakeBody() });
    const self = await api("POST", `/v1/rules/versions/${ov.body.id}/publish`, "owner");
    expect(self.status).toBe(403);
    expect(self.body.code).toBe("second_person_required");
  });

  it("is read by those who may, with the formula and the version shown", async () => {
    const list = await api("GET", "/v1/rules/sets", "auditor");
    expect(list.status).toBe(200);
    expect(list.body.sets.some((s: any) => s.key === "policy.api_rule")).toBe(true);
    const one = await api("GET", `/v1/rules/sets/${setId}`, "hr");
    expect(one.body.versions[0]).toMatchObject({ id: versionId, status: "published", version: 1 });
    const v = await api("GET", `/v1/rules/versions/${versionId}`, "auditor");
    expect(v.body).toMatchObject({ formula: expect.stringContaining("lookup("), status: "published" });
    expect((await api("GET", "/v1/rules/sets", "employee")).status).toBe(403);
    expect((await api("GET", `/v1/rules/versions/${versionId}`, "employee")).status).toBe(403);
  });

  it("evaluates, returning the record that names the version and the formula", async () => {
    const r = await api("POST", "/v1/rules/evaluate", "payroll", { key: "policy.api_rule", asOf: "2025-06-30", variables: { salary: "1500" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ value: "40.45", ruleVersionId: versionId, formulaRef: "policy.api_rule@v1", inputs: { salary: "1500" } });
    expect((await api("POST", "/v1/rules/evaluate", "payroll", { key: "policy.api_rule", asOf: "2025-06-30", variables: {} })).body.code).toBe("bad_inputs");
    expect((await api("POST", "/v1/rules/evaluate", "payroll", { key: "policy.api_rule", asOf: "2025-06-30", variables: { salary: "-1" } })).status).toBe(422);
    expect((await api("POST", "/v1/rules/evaluate", "payroll", { key: "policy.api_rule", asOf: "2020-01-01", variables: { salary: "1" } })).status).toBe(404);
    expect((await api("POST", "/v1/rules/evaluate", "employee", { key: "policy.api_rule", asOf: "2025-06-30", variables: { salary: "1" } })).status).toBe(403);
    expect((await api("POST", "/v1/rules/evaluate", "payroll", { key: 5, asOf: "x" })).status).toBe(400);
  });

  it("retires a published version", async () => {
    expect((await api("POST", `/v1/rules/versions/${versionId}/retire`, "payroll")).status).toBe(403);
    expect((await api("POST", `/v1/rules/versions/${versionId}/retire`, "approver")).body.status).toBe("retired");
  });

  it("malformed and unknown ids are 404, and a signed-in user is needed", async () => {
    expect((await api("GET", "/v1/rules/versions/not-a-uuid", "payroll")).status).toBe(404);
    expect((await api("GET", `/v1/rules/versions/${randomUUID()}`, "payroll")).status).toBe(404);
    expect((await ctx.http("GET", "/v1/rules/sets")).status).toBe(401);
  });
});

describe("country packs over HTTP, from install to production", () => {
  it("install, publish by a second administrator, verify by the specialist, then production mode and evaluation", async () => {
    const base = `/v1/platform/tenants/${T.tenantId}`;
    expect((await api("POST", `${base}/country-pack`, "owner", { manifest: fakeManifest() })).status).toBe(403); // a tenant's owner is not the platform
    const inst = await api("POST", `${base}/country-pack`, "admin1", { manifest: fakeManifest() });
    expect(inst.status, JSON.stringify(inst.body)).toBe(201);
    expect(inst.body).toMatchObject({ packKey: "ph", packVersion: "v1", versions: 2 });
    expect((await api("POST", `${base}/country-pack`, "admin1", { manifest: fakeManifest() })).body.code).toBe("pack_already_installed");
    expect((await api("POST", `${base}/country-pack`, "admin1", { manifest: { packKey: "ph" } })).body.code).toBe("invalid_pack");

    expect((await api("POST", `${base}/country-pack/publish`, "admin1", { packKey: "ph", packVersion: "v1" })).body.code).toBe("second_person_required");
    expect((await api("POST", `${base}/country-pack/publish`, "admin2", { packKey: "ph", packVersion: "v1" })).body).toMatchObject({ published: 2 });

    expect((await api("PATCH", `${base}/production-mode`, "admin1", { enabled: true })).body.code).toBe("unverified_rules");
    const sets = (await api("GET", "/v1/rules/sets", "owner")).body.sets.filter((s: any) => s.origin === "platform_pack");
    expect(sets.map((s: any) => s.key).sort()).toEqual(["ph.test_contribution", "ph.test_multiplier"]);
    for (const s of sets) {
      const detail = await api("GET", `/v1/rules/sets/${s.id}`, "owner");
      for (const v of detail.body.versions) {
        expect((await api("POST", `${base}/rule-versions/${v.id}/verify`, "admin1", { note: "no" })).status).toBe(403);
        const ok = await api("POST", `${base}/rule-versions/${v.id}/verify`, "specialist", { note: "Verified against the synthetic source" });
        expect(ok.status, JSON.stringify(ok.body)).toBe(200);
        expect(ok.body.verification).toBe("verified");
      }
    }
    expect((await api("PATCH", `${base}/production-mode`, "owner", { enabled: true })).status).toBe(403);
    expect((await api("PATCH", `${base}/production-mode`, "admin1", { enabled: true })).body).toMatchObject({ productionMode: true });
    const e = await api("POST", "/v1/rules/evaluate", "payroll", { key: "ph.test_contribution", asOf: "2025-06-01", variables: { salary: "1500" } });
    expect(e.body).toMatchObject({ value: "40.45", origin: "platform_pack", verification: "verified", sourceRef: expect.stringMatching(/SYNTHETIC/) });
    expect((await api("PATCH", `${base}/production-mode`, "admin1", { enabled: "yes" })).status).toBe(400);
  });
});
