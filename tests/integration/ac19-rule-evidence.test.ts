import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { fakeBody } from "./rules-helpers";

// AC-19: open any payroll line -> it shows the rule_version_id and the formula. Payroll lines arrive in Block 9; what they
// will store is the Evaluation returned here, so that is what is proven: it names the exact version and carries the formula,
// the inputs and the parameters, all as exact strings.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let versionId: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("ac19");
  S = await staff(ctx, T);
  const set = await ctx.services.rules.createSet(T.tenantId, S.payroll.principal, { key: "policy.test_evidence", ruleType: "other", name: "Evidence test (synthetic)" });
  const v = await ctx.services.rules.createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-01-01", sourceRef: "Internal policy memo 2025-01 (synthetic)", body: fakeBody() });
  await ctx.services.rules.publish(T.tenantId, S.approver.principal, v.id);
  versionId = v.id;
});
afterAll(() => ctx.close());

describe("AC-19 every evaluation names its rule version and shows its formula", () => {
  it("carries the version id, the version number, the formula, the inputs and the parameters", async () => {
    const e = await ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", { salary: 1500 });
    expect(e).toMatchObject({
      ruleKey: "policy.test_evidence",
      ruleVersionId: versionId,
      version: 1,
      effectiveFrom: "2025-01-01",
      formulaRef: "policy.test_evidence@v1",
      formula: "lookup('test_table', salary, 'a') + round(salary * param.rate, 2)",
      inputs: { salary: "1500" },
      parameters: { rate: "0.0123" },
      tablesUsed: ["test_table"],
      value: "40.45",
      origin: "tenant_policy",
      sourceRef: "Internal policy memo 2025-01 (synthetic)",
    });
  });

  it("is plain data with exact decimals: it survives JSON unchanged and holds no floating-point numbers", async () => {
    const e = await ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", { salary: "1500" });
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
    const numbers: string[] = [];
    const walk = (v: unknown, path: string): void => {
      if (typeof v === "number") numbers.push(path);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(e, "e");
    expect(numbers).toEqual(["e.version"]); // the version number is the only number
  });

  it("the stored version shows the same formula to anyone who may read it", async () => {
    const v = await ctx.services.rules.getVersion(T.tenantId, S.auditor.principal, versionId);
    expect(v).toMatchObject({ id: versionId, status: "published", formula: "lookup('test_table', salary, 'a') + round(salary * param.rate, 2)", sourceRef: "Internal policy memo 2025-01 (synthetic)" });
    expect(v.body).toMatchObject({ parameters: { rate: "0.0123" } });
    await expect(ctx.services.rules.getVersion(T.tenantId, S.employeeRole.principal, versionId)).rejects.toMatchObject({ status: 403 });
  });

  it("two evaluations with the same inputs give the same record (so a line can be re-checked later)", async () => {
    const a = await ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", { salary: "700" });
    const b = await ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", { salary: "700" }, { versionId });
    expect(a).toEqual(b);
  });

  it("a failure names the rule and the version so it can go to the exception queue for that one employee", async () => {
    await expect(ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", { salary: "-5" })).rejects.toMatchObject({
      status: 422,
      code: "rule_error",
      details: { ruleKey: "policy.test_evidence", ruleVersionId: versionId, version: 1 },
    });
  });

  it("inputs must match the declared variables exactly", async () => {
    const ev = (vars: Record<string, unknown>) => ctx.services.rules.evaluate(T.tenantId, "policy.test_evidence", "2025-06-30", vars);
    await expect(ev({})).rejects.toMatchObject({ status: 400, code: "bad_inputs", message: expect.stringMatching(/salary/) });
    await expect(ev({ salary: "1", bonus: "2" })).rejects.toMatchObject({ status: 400, code: "bad_inputs", message: expect.stringMatching(/bonus/) });
    await expect(ev({ salary: "abc" })).rejects.toMatchObject({ status: 400, code: "bad_inputs" });
  });
});
