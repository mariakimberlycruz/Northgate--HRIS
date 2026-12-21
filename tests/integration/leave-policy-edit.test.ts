import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// D342: leave policies can be changed and retired. Every number is a made-up test value.
let ctx: TestContext;
let W: LeaveWorld;
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "pol-edit");
});
afterAll(() => ctx.close());

const type = async (code: string) => (await L().createType(T(), W.hr, { code, name: `${code} (test)`, dayCount: "working" })).id;
const policy = async (leaveTypeId: string, over: Record<string, unknown> = {}) =>
  (await L().createPolicy(T(), W.hr, { leaveTypeId, name: "Test policy", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", ...over })).id;
const find = async (id: string) => (await L().listPolicies(T(), W.hr)).items.find((p) => p["id"] === id);

describe("changing a policy", () => {
  it("changes settings, clears optional ones with null, and writes the audit", async () => {
    const id = await policy(await type("PE1"), { carryOverMaxDays: "3", carryOverExpiryMonths: 3, minUseDays: "5", minUseAction: "forfeit", employmentTypes: ["regular"] });
    await L().updatePolicy(T(), W.hr, id, { name: "Renamed", daysPerPeriod: "12", priority: 5, sexes: ["F"], convertMaxDays: "2", convertMode: "on_request" });
    expect(await find(id)).toMatchObject({ name: "Renamed", daysPerPeriod: "12.00", priority: 5, sexes: ["F"], employmentTypes: ["regular"], convertMaxDays: "2.00", convertMode: "on_request", minUseDays: "5.00" });
    await L().updatePolicy(T(), W.hr, id, { employmentTypes: null, sexes: null, minUseDays: null, minUseAction: "remind", carryOverMaxDays: null, carryOverExpiryMonths: null });
    expect(await find(id)).toMatchObject({ employmentTypes: null, sexes: null, minUseDays: null, minUseAction: "remind", carryOverMaxDays: null, carryOverExpiryMonths: null });
    const rows = await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'leave_policy.update' AND entity_id = $2`, [T(), id]);
    expect(rows.rows.length).toBe(2);
  });

  it("judges the rules on the policy as it will be, not on the edit alone", async () => {
    const id = await policy(await type("PE2"), { minUseDays: "5", minUseAction: "forfeit", convertMaxDays: "2", convertMode: "on_request", carryOverMaxDays: "3", carryOverExpiryMonths: 2 });
    await expect(L().updatePolicy(T(), W.hr, id, { minUseDays: null })).rejects.toMatchObject({ status: 400 }); // forfeit needs a number
    await expect(L().updatePolicy(T(), W.hr, id, { convertMaxDays: null })).rejects.toMatchObject({ status: 400 }); // on request needs a limit
    await expect(L().updatePolicy(T(), W.hr, id, { carryOverMaxDays: null })).rejects.toMatchObject({ status: 400 }); // expiry needs a limit
    await expect(L().updatePolicy(T(), W.hr, id, { daysRuleKey: "no.such.rule" })).rejects.toMatchObject({ status: 400 });
    await expect(L().updatePolicy(T(), W.hr, id, { daysPerPeriod: "ten" })).rejects.toMatchObject({ status: 400 });
    await expect(L().updatePolicy(T(), W.hr, id, { accrueFrom: "2030-02-31" })).rejects.toMatchObject({ status: 400 });
    await expect(L().updatePolicy(T(), W.hr, id, { leaveTypeId: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(L().updatePolicy(T(), W.hr, id, {})).rejects.toMatchObject({ status: 400 });
    expect(await find(id)).toMatchObject({ minUseDays: "5.00", convertMaxDays: "2.00", carryOverMaxDays: "3.00" }); // nothing half-applied
  });

  it("is for leave managers, for a policy that exists", async () => {
    const id = await policy(await type("PE3"));
    await expect(L().updatePolicy(T(), W.emp.principal, id, { name: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(L().removePolicy(T(), W.emp.principal, id)).rejects.toMatchObject({ status: 403 });
    await expect(L().updatePolicy(T(), W.hr, "00000000-0000-4000-8000-000000000999", { name: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(L().updatePolicy(T(), W.hr, "not-an-id", { name: "x" })).rejects.toMatchObject({ status: 404 });
  });

  it("applies to periods not yet earned; what was posted stays", async () => {
    const t = await type("PE4");
    const id = await policy(t, { daysPerPeriod: "10" });
    await L().runDaily(T(), "2030-01-02");
    const posted = async () => (await ctx.admin.query(`SELECT days FROM leave_ledger WHERE tenant_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND entry_type = 'accrual' ORDER BY effective_date`, [T(), W.emp.empId, t])).rows.map((r) => Number(r.days));
    expect(await posted()).toEqual([10]);
    await L().updatePolicy(T(), W.hr, id, { daysPerPeriod: "15" });
    await L().runDaily(T(), "2030-01-03");
    expect(await posted()).toEqual([10]); // the year already posted is not redone
    await L().runDaily(T(), "2031-01-02");
    expect(await posted()).toEqual([10, 15]);
  });
});

describe("removing a policy", () => {
  it("retires it: gone from the list, no more accruals, the ledger stays, and it is audited", async () => {
    const t = await type("PE5");
    const id = await policy(t);
    await L().runDaily(T(), "2030-01-02");
    await L().removePolicy(T(), W.hr, id);
    expect(await find(id)).toBeUndefined();
    await L().runDaily(T(), "2031-01-02");
    const r = await ctx.admin.query(`SELECT days FROM leave_ledger WHERE tenant_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND entry_type = 'accrual'`, [T(), W.emp.empId, t]);
    expect(r.rows.map((x) => Number(x.days))).toEqual([10]);
    await expect(L().removePolicy(T(), W.hr, id)).rejects.toMatchObject({ status: 404 });
    await expect(L().updatePolicy(T(), W.hr, id, { name: "x" })).rejects.toMatchObject({ status: 404 });
    const a = await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'leave_policy.remove' AND entity_id = $2`, [T(), id]);
    expect(a.rows.length).toBe(1);
  });
});
