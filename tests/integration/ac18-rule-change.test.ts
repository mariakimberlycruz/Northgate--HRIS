import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { fakeBody, fakeBodyV2 } from "./rules-helpers";
import { staff, type Staff } from "./hr-helpers";

// AC-18: publish a new contribution table version effective next period -> the next run uses it, prior runs are unchanged.
// There is no payroll yet (Block 9 onwards), so "a run" here is an evaluation of the rule as of a date, and the evidence
// each run keeps is the Evaluation record it returns (what payroll lines will store). Re-verify with real runs in Blocks 11/12.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let setId: string;

const rules = () => ctx.services.rules;
const evaluate = (asOf: string, salary: string, versionId?: string) =>
  rules().evaluate(T.tenantId, "policy.test_contribution", asOf, { salary }, versionId ? { versionId } : {});

async function newVersion(effectiveFrom: string, body: Record<string, unknown>, publish = true) {
  const v = await rules().createVersion(T.tenantId, S.payroll.principal, setId, { effectiveFrom, body });
  if (publish) await rules().publish(T.tenantId, S.approver.principal, v.id);
  return v;
}

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("ac18");
  S = await staff(ctx, T);
  const set = await rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.test_contribution", ruleType: "contribution_table", name: "Test contribution (synthetic)" });
  setId = set.id;
});
afterAll(() => ctx.close());

describe("AC-18 a rule changes without a deploy", () => {
  let v1: { id: string };
  let v2: { id: string };
  let janRun: unknown;

  it("version 1 is used for periods it covers", async () => {
    v1 = await newVersion("2025-01-01", fakeBody());
    const e = await evaluate("2025-01-15", "1500");
    expect(e.value).toBe("40.45");
    expect(e.ruleVersionId).toBe(v1.id);
    janRun = e;
  });

  it("publishing version 2 effective next period changes the next period only; the earlier period and the earlier run are untouched", async () => {
    v2 = await newVersion("2025-02-01", fakeBodyV2());
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-01-31")).id).toBe(v1.id);
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-02-01")).id).toBe(v2.id);

    const feb = await evaluate("2025-02-15", "1500");
    expect(feb).toMatchObject({ value: "252", ruleVersionId: v2.id });

    // the January run, evaluated again for the same date, is exactly what it was
    expect(await evaluate("2025-01-15", "1500")).toEqual(janRun);
  });

  it("a past computation is never silently recomputed with newer rules: pinning the version reproduces it exactly", async () => {
    const pinned = await evaluate("2030-01-01", "1500", v1.id); // asked "today", but pinned to the version it used
    expect(pinned.ruleVersionId).toBe(v1.id);
    expect(pinned.value).toBe("40.45");
    expect(pinned.inputs).toEqual((janRun as { inputs: unknown }).inputs);
  });

  it("the new version really is data: nothing but the service calls above changed", async () => {
    const stored = (await ctx.admin.query(`SELECT body->'parameters'->>'rate' AS rate, status FROM rule_version WHERE id=$1`, [v2.id])).rows[0];
    expect(stored).toEqual({ rate: "0.0200", status: "published" });
  });

  it("a version slotted between two others is picked by the effective date, not by when it was published", async () => {
    await newVersion("2025-03-01", fakeBody({ parameters: { rate: "0.0300" } , examples: [] }));
    const mid = await newVersion("2025-02-15", fakeBody({ parameters: { rate: "0.0400" }, examples: [] }));
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-02-20")).id).toBe(mid.id);
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-02-14")).id).toBe(v2.id);
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-03-01")).effectiveFrom).toBe("2025-03-01");
  });

  it("two published versions cannot start on the same day", async () => {
    const dup = await rules().createVersion(T.tenantId, S.payroll.principal, setId, { effectiveFrom: "2025-02-01", body: fakeBody({ examples: [] }) });
    await expect(rules().publish(T.tenantId, S.approver.principal, dup.id)).rejects.toMatchObject({ status: 409, code: "duplicate_effective_from" });
  });

  it("a retired version is skipped from then on, and earlier runs can still be reproduced by pinning it", async () => {
    await rules().retire(T.tenantId, S.approver.principal, v2.id);
    expect((await rules().resolve(T.tenantId, "policy.test_contribution", "2025-02-05")).id).toBe(v1.id);
    expect((await evaluate("2025-02-05", "1500", v2.id)).value).toBe("252");
  });

  it("nothing is effective before the first version starts, and drafts are never used", async () => {
    await expect(rules().resolve(T.tenantId, "policy.test_contribution", "2024-12-31")).rejects.toMatchObject({ status: 404, code: "no_effective_version" });
    await rules().createVersion(T.tenantId, S.payroll.principal, setId, { effectiveFrom: "2024-06-01", body: fakeBody() }); // left as a draft
    await expect(rules().resolve(T.tenantId, "policy.test_contribution", "2024-12-31")).rejects.toMatchObject({ code: "no_effective_version" });
  });

  it("an unknown rule is a 404 and a malformed date is a 400", async () => {
    await expect(rules().resolve(T.tenantId, "policy.nope", "2025-01-01")).rejects.toMatchObject({ status: 404 });
    await expect(rules().resolve(T.tenantId, "policy.test_contribution", "yesterday")).rejects.toMatchObject({ status: 400 });
  });
});
