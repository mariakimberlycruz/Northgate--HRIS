import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { ledgerRows, leaveWorld, type LeaveWorld } from "./leave-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// D344: leave cash taxability and the year-end wait are settings, and a holiday can be changed. Every figure is a made-up test value.
let ctx: TestContext;
let W: LeaveWorld;
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());

describe("whether leave paid in cash is taxable", () => {
  beforeAll(async () => {
    W = await leaveWorld(ctx, "cash-set");
  });

  it("is a setting of the leave type: taxable unless set otherwise, and it can be changed", async () => {
    const a = await L().createType(T(), W.hr, { code: "CTA", name: "Taxable (test)", dayCount: "working" });
    const b = await L().createType(T(), W.hr, { code: "CTB", name: "Not taxable (test)", dayCount: "working", convertTaxable: false });
    const items = (await L().listTypes(T(), W.hr)).items;
    expect(items.find((t) => t["id"] === a.id)).toMatchObject({ convertTaxable: true });
    expect(items.find((t) => t["id"] === b.id)).toMatchObject({ convertTaxable: false });
    expect(await L().updateType(T(), W.hr, a.id, { convertTaxable: false })).toMatchObject({ convertTaxable: false });
    await expect(L().updateType(T(), W.emp.principal, a.id, { convertTaxable: true })).rejects.toMatchObject({ status: 403 });
    await expect(L().updateType(T(), W.hr, a.id, { convertTaxable: "no" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("the wait before the year-end expiry", () => {
  beforeAll(async () => {
    W = await leaveWorld(ctx, "cash-wait");
  });

  it("is the company's setting: 45 days unless changed, and 0 does not wait", async () => {
    expect((await ctx.services.hrPolicy.getPolicy(T(), W.hr)).leaveCashWaitDays).toBe(45);
    await expect(ctx.services.hrPolicy.updatePolicy(T(), W.hr, { leaveCashWaitDays: 366 })).rejects.toMatchObject({ status: 400 });
    const t = (await L().createType(T(), W.hr, { code: "WT0", name: "Wait (test)", dayCount: "working" })).id;
    await L().createPolicy(T(), W.hr, { leaveTypeId: t, name: "Cash", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2040-01-01", carryOverMaxDays: "2", convertMaxDays: "3" });
    await L().runDaily(T(), "2040-01-02");
    await L().runDaily(T(), "2041-01-02"); // nothing closed 2040 and the wait is on: not yet
    expect((await ledgerRows(ctx, W.T, W.emp.empId, t)).filter((r) => r.entry_type === "expiry")).toEqual([]);
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { leaveCashWaitDays: 0 });
    await L().runDaily(T(), "2041-01-03"); // no waiting now
    expect((await ledgerRows(ctx, W.T, W.emp.empId, t)).filter((r) => r.entry_type === "expiry").map((r) => r.days)).toEqual(["-8.00"]);
  });

  it("a longer wait holds the expiry for longer", async () => {
    const w = await leaveWorld(ctx, "cash-wait2");
    await ctx.services.hrPolicy.updatePolicy(w.T.tenantId, w.hr, { leaveCashWaitDays: 90 });
    const t = (await L().createType(w.T.tenantId, w.hr, { code: "WT9", name: "Wait 90 (test)", dayCount: "working" })).id;
    await L().createPolicy(w.T.tenantId, w.hr, { leaveTypeId: t, name: "Cash", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2050-01-01", carryOverMaxDays: "2", convertMaxDays: "3" });
    await L().runDaily(w.T.tenantId, "2050-01-02");
    await L().runDaily(w.T.tenantId, "2051-03-01"); // 59 days after 1 January: still waiting
    expect((await ledgerRows(ctx, w.T, w.emp.empId, t)).filter((r) => r.entry_type === "expiry")).toEqual([]);
    await L().runDaily(w.T.tenantId, "2051-04-05"); // 94 days
    expect((await ledgerRows(ctx, w.T, w.emp.empId, t)).filter((r) => r.entry_type === "expiry").length).toBe(1);
  });
});

describe("changing a holiday", () => {
  beforeAll(async () => {
    W = await leaveWorld(ctx, "hol-edit");
  });

  it("changes the date, name, kind and source, refuses a taken date, and is audited", async () => {
    const a = (await L().addHoliday(T(), W.hr, { date: "2031-06-12", name: "Independence Day (test)", dayType: "regular_holiday" })).id;
    const b = (await L().addHoliday(T(), W.hr, { date: "2031-08-21", name: "Another (test)", dayType: "special_nonworking", source: "Proclamation (test)" })).id;
    await L().updateHoliday(T(), W.hr, a, { name: "Renamed (test)", date: "2031-06-13", dayType: "special_working", source: "Notice (test)" });
    const items = (await L().listHolidays(T(), W.hr, 2031)).items;
    expect(items.find((h) => h["id"] === a)).toMatchObject({ date: "2031-06-13", name: "Renamed (test)", dayType: "special_working", source: "Notice (test)" });
    await L().updateHoliday(T(), W.hr, b, { source: null });
    expect((await L().listHolidays(T(), W.hr, 2031)).items.find((h) => h["id"] === b)).toMatchObject({ source: null });
    await expect(L().updateHoliday(T(), W.hr, a, { date: "2031-08-21" })).rejects.toMatchObject({ status: 409 });
    await expect(L().updateHoliday(T(), W.hr, a, { date: "2031-02-30" })).rejects.toMatchObject({ status: 400 });
    await expect(L().updateHoliday(T(), W.hr, a, {})).rejects.toMatchObject({ status: 400 });
    await expect(L().updateHoliday(T(), W.hr, a, { dayType: "feast" })).rejects.toMatchObject({ status: 400 });
    await L().updateHoliday(T(), W.hr, a, { date: "2031-06-13" }); // its own date is not "taken"
    await expect(L().updateHoliday(T(), W.emp.principal, a, { name: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(L().updateHoliday(T(), W.hr, "00000000-0000-4000-8000-000000000999", { name: "x" })).rejects.toMatchObject({ status: 404 });
    const au = await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'holiday.update' AND entity_id = $2`, [T(), a]);
    expect(au.rows.length).toBe(2);
  });
});

describe("the cash in a payroll run follows the type's setting", () => {
  let P: PayrollWorld;
  let typeId: string;
  let runId: string;
  const lines = async (id: string, employeeId: string) => (await ctx.services.payroll.listLines(P.T.tenantId, P.officer, id, { employeeId })).lines;
  beforeAll(async () => {
    P = await payrollWorld(ctx, "cash-pay");
    const t = P.T.tenantId;
    typeId = (await ctx.services.leave.createType(t, P.hr, { code: "SLN", name: "Sick leave (test)", dayCount: "working", convertTaxable: false })).id;
    await ctx.services.leave.createPolicy(t, P.hr, { leaveTypeId: typeId, name: "Sick", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2025-01-01", convertMaxDays: "3" });
    await ctx.services.leave.adjust(t, P.hr, P.emp.empId, { leaveTypeId: typeId, days: "5", reason: "Opening balance (test)", effectiveDate: "2025-01-01" });
  });

  it("a type set not taxable pays the cash as a not-taxable earning", async () => {
    runId = (await ctx.services.payroll.createRun(P.T.tenantId, P.officer, { payGroupId: P.groupId, periodStart: "2025-12-16", periodEnd: "2025-12-31", payDate: "2025-12-31" })).id;
    await ctx.services.payroll.compute(P.T.tenantId, P.officer, runId, {});
    expect((await lines(runId, P.emp.empId)).find((x) => x.componentCode === "LEAVECONV")).toMatchObject({ amount: "3600.00", taxable: false });
  });

  it("the run keeps the setting it was computed with: changing the type later does not break verification", async () => {
    for (const who of [P.emp2, P.emp3]) await ctx.services.payroll.excludeEmployee(P.T.tenantId, P.officer, runId, { employeeId: who.empId, reason: "Not part of this test" });
    await ctx.services.payroll.review(P.T.tenantId, P.officer, runId, { comment: "Checked (test)" });
    await ctx.services.payroll.approve(P.T.tenantId, P.approver, runId);
    await ctx.services.payroll.lock(P.T.tenantId, P.approver, runId);
    await ctx.services.leave.updateType(P.T.tenantId, P.hr, typeId, { convertTaxable: true });
    expect((await ctx.services.payroll.verifyLocked(P.T.tenantId, P.officer, runId)).mismatches).toEqual([]);
    expect((await lines(runId, P.emp.empId)).find((x) => x.componentCode === "LEAVECONV")).toMatchObject({ taxable: false });
  });
});
