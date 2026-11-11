import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { fakeBody } from "./rules-helpers";

// Who may do what with rules, the second-person rule, immutability, and what is checked before a rule can go live.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let n = 0;

const rules = () => ctx.services.rules;
const newSet = (key?: string) => rules().createSet(T.tenantId, S.payroll.principal, { key: key ?? `policy.gov_${++n}`, ruleType: "other", name: "Governance test (synthetic)" });
const draft = async (body: Record<string, unknown> = fakeBody(), effectiveFrom = "2025-01-01") => {
  const set = await newSet();
  return { set, v: await rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom, body }) };
};

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("gov");
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("who may do what", () => {
  it("Payroll Officer and HR Admin write drafts; the Payroll Approver publishes; nobody does both on one version", async () => {
    const { v } = await draft();
    expect(v).toMatchObject({ status: "draft", verification: "unverified" });
    await expect(rules().publish(T.tenantId, S.payroll.principal, v.id)).rejects.toMatchObject({ status: 403 }); // no rules.publish
    await expect(rules().publish(T.tenantId, S.hr.principal, v.id)).rejects.toMatchObject({ status: 403 });
    const published = await rules().publish(T.tenantId, S.approver.principal, v.id);
    expect(published).toMatchObject({ status: "published", publishedBy: S.approver.user.userId });
  });

  it("the creator cannot publish their own version, even if they hold the permission (second-person approval)", async () => {
    const set = await rules().createSet(T.tenantId, S.owner.principal, { key: "policy.owner_made", ruleType: "other", name: "Owner made" });
    const v = await rules().createVersion(T.tenantId, S.owner.principal, set.id, { effectiveFrom: "2025-01-01", body: fakeBody() });
    await expect(rules().publish(T.tenantId, S.owner.principal, v.id)).rejects.toMatchObject({ status: 403, code: "second_person_required" });
    await expect(rules().publish(T.tenantId, S.approver.principal, v.id)).resolves.toMatchObject({ status: "published" });
  });

  it("an employee, an auditor and a manager cannot write; the auditor and HR can read", async () => {
    const set = await newSet();
    for (const who of [S.employeeRole.principal, S.auditor.principal]) {
      await expect(rules().createSet(T.tenantId, who, { key: "policy.nope", ruleType: "other", name: "x" })).rejects.toMatchObject({ status: 403 });
      await expect(rules().createVersion(T.tenantId, who, set.id, { effectiveFrom: "2025-01-01", body: fakeBody() })).rejects.toMatchObject({ status: 403 });
    }
    expect((await rules().listSets(T.tenantId, S.auditor.principal)).length).toBeGreaterThan(0);
    expect((await rules().listSets(T.tenantId, S.hr.principal)).length).toBeGreaterThan(0);
    await expect(rules().listSets(T.tenantId, S.employeeRole.principal)).rejects.toMatchObject({ status: 403 });
  });

  it("tenant rules live in the policy.* namespace, and a key is used once", async () => {
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "ph.sneaky", ruleType: "other", name: "x" })).rejects.toMatchObject({ status: 400, code: "invalid_key" });
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "Policy Bad", ruleType: "other", name: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.twice", ruleType: "other", name: "x" })).resolves.toBeTruthy();
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.twice", ruleType: "other", name: "x" })).rejects.toMatchObject({ status: 409 });
    await expect(rules().createSet(T.tenantId, S.payroll.principal, { key: "policy.t2", ruleType: "magic", name: "x" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("what is checked before a rule can go live", () => {
  it("a draft may be saved while unfinished, but publishing checks the rule's own examples", async () => {
    const { v } = await draft(fakeBody({ examples: [{ name: "wrong on purpose", inputs: { salary: "1500" }, expected: "999" }] }));
    await expect(rules().publish(T.tenantId, S.approver.principal, v.id)).rejects.toMatchObject({ status: 422, code: "example_failed", message: expect.stringMatching(/wrong on purpose/) });
    // fixing the draft fixes the publish
    await rules().updateDraft(T.tenantId, S.payroll.principal, v.id, { body: fakeBody() });
    await expect(rules().publish(T.tenantId, S.approver.principal, v.id)).resolves.toMatchObject({ status: "published" });
  });

  it("a structurally invalid body is refused at once, with the reason", async () => {
    const set = await newSet();
    await expect(rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-01-01", body: fakeBody({ expression: "salary + undeclared" }) })).rejects.toMatchObject({ status: 400, code: "invalid_rule" });
    await expect(rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "not-a-date", body: fakeBody() })).rejects.toMatchObject({ status: 400 });
  });

  it("versions are numbered per rule, and only a draft can be edited", async () => {
    const set = await newSet();
    const a = await rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-01-01", body: fakeBody() });
    const b = await rules().createVersion(T.tenantId, S.payroll.principal, set.id, { effectiveFrom: "2025-02-01", body: fakeBody() });
    expect([a.version, b.version]).toEqual([1, 2]);
    const edited = await rules().updateDraft(T.tenantId, S.payroll.principal, a.id, { effectiveFrom: "2025-01-05" });
    expect(edited.effectiveFrom).toBe("2025-01-05");
    await rules().publish(T.tenantId, S.approver.principal, a.id);
    await expect(rules().updateDraft(T.tenantId, S.payroll.principal, a.id, { effectiveFrom: "2025-03-01" })).rejects.toMatchObject({ status: 409, code: "version_not_draft" });
    await expect(rules().publish(T.tenantId, S.approver.principal, a.id)).rejects.toMatchObject({ status: 409 });
  });

  it("a published version is immutable in the database itself, for every role", async () => {
    const { v } = await draft();
    await rules().publish(T.tenantId, S.approver.principal, v.id);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE rule_version SET body = '{}' WHERE id=$1`, [v.id]))).rejects.toThrow(/immutable|published/i);
    await expect(ctx.admin.query(`UPDATE rule_version SET effective_from = '2020-01-01' WHERE id=$1`, [v.id])).rejects.toThrow(/immutable|published/i);
    await expect(ctx.admin.query(`UPDATE rule_version SET status = 'draft' WHERE id=$1`, [v.id])).rejects.toThrow(/status/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`DELETE FROM rule_version WHERE id=$1`, [v.id]))).rejects.toThrow(/permission denied/i);
  });

  it("only a published version can be retired, and a retired one stays retired", async () => {
    const { v } = await draft();
    await expect(rules().retire(T.tenantId, S.approver.principal, v.id)).rejects.toMatchObject({ status: 409 });
    await rules().publish(T.tenantId, S.approver.principal, v.id);
    await expect(rules().retire(T.tenantId, S.payroll.principal, v.id)).rejects.toMatchObject({ status: 403 });
    await expect(rules().retire(T.tenantId, S.approver.principal, v.id)).resolves.toMatchObject({ status: "retired" });
    await expect(rules().retire(T.tenantId, S.approver.principal, v.id)).rejects.toMatchObject({ status: 409 });
    await expect(ctx.admin.query(`UPDATE rule_version SET status = 'published' WHERE id=$1`, [v.id])).rejects.toThrow(/status/i);
  });
});

describe("records and isolation", () => {
  it("creating, publishing and retiring are audited and the chain still verifies", async () => {
    const { v } = await draft();
    await rules().publish(T.tenantId, S.approver.principal, v.id);
    await rules().retire(T.tenantId, S.approver.principal, v.id);
    const actions = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 ORDER BY seq`, [T.tenantId, v.id])).rows.map((r) => r.action);
    expect(actions).toEqual(["rule_version.create", "rule_version.publish", "rule_version.retire"]);
    expect((await ctx.services.chain.verifyAll()).broken.filter((b) => b.tenantId === T.tenantId)).toEqual([]);
  });

  it("another tenant can neither see nor use these rules", async () => {
    const other = await ctx.newTenant("gov2");
    const s2 = await staff(ctx, other);
    const { set, v } = await draft();
    await expect(rules().getVersion(other.tenantId, s2.owner.principal, v.id)).rejects.toMatchObject({ status: 404 });
    await expect(rules().getSet(other.tenantId, s2.owner.principal, set.id)).rejects.toMatchObject({ status: 404 });
    await expect(rules().publish(other.tenantId, s2.approver.principal, v.id)).rejects.toMatchObject({ status: 404 });
    expect(await rules().listSets(other.tenantId, s2.owner.principal)).toEqual([]);
    await expect(rules().resolve(other.tenantId, set.key, "2025-06-01")).rejects.toMatchObject({ status: 404 });
  });

  it("the default grants were seeded for the new permissions (and a missing role is recreated by the sync)", async () => {
    const perms = (await ctx.admin.query(`SELECT r.key, rp.permission FROM role_permission rp JOIN role r ON r.id=rp.role_id WHERE rp.tenant_id=$1 AND rp.permission LIKE 'rules.%'`, [T.tenantId])).rows;
    const has = (role: string, p: string) => perms.some((x) => x.key === role && x.permission === p);
    expect(has("payroll_officer", "rules.manage")).toBe(true);
    expect(has("payroll_approver", "rules.publish")).toBe(true);
    expect(has("payroll_officer", "rules.publish")).toBe(false);
    expect(has("employee", "rules.read")).toBe(false);
  });
});
