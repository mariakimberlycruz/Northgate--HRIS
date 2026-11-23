import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { ledgerRows, sumLedger } from "./leave-helpers";

// Leave in hours and offset earned from overtime (D270): a leave type counted in hours, filed as whole days or a time window; one offset
// type per company credited by approved overtime taken as offset (per employee: paid, offset or their choice); a type switched between
// days and hours with its balances converted; part-day leave excusing late / undertime in attendance and kept out of paid overtime.
let ctx: TestContext;
let W: AttWorld;
let dayShift: string;
let slh: string; // sick leave in hours
let ofs: string; // offset, earned from overtime
const L = () => ctx.services.leave;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
// 2025-03-03 is a Monday
const MON = "2025-03-03";
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date(ctx.clock.now().getTime() + 8 * 3600_000).toISOString().slice(0, 10);

async function approveLeave(id: string) {
  const r = await L().getRequest(T(), W.hr, id);
  await ctx.services.workflow.approve(T(), W.mgr.userId, r.workflowInstanceId);
  await W.dispatch();
}

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "lhrs");
  dayShift = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of [W.emp, W.emp2]) await A().assignShift(T(), W.hr, p.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
  slh = (await L().createType(T(), W.hr, { code: "SLH", name: "Sick (hours)", dayCount: "working", unit: "hours", allowHalfDay: true })).id;
  await L().createPolicy(T(), W.hr, { leaveTypeId: slh, name: "slh", schedule: "front_loaded", daysPerPeriod: "40", accrueFrom: "2025-01-01" });
  ofs = (await L().createType(T(), W.hr, { code: "OFS", name: "Offset", dayCount: "working", unit: "hours", earnedFromOvertime: true })).id;
  await L().runDaily(T(), "2025-01-02");
});
afterAll(() => ctx.close());

describe("leave counted in hours", () => {
  it("lists the unit and the offset type", async () => {
    const types = (await L().listTypes(T(), W.emp.principal)).items;
    expect(types.find((t) => t["id"] === slh)).toMatchObject({ unit: "hours", earnedFromOvertime: false });
    expect(types.find((t) => t["id"] === ofs)).toMatchObject({ unit: "hours", earnedFromOvertime: true });
  });

  it("a whole day is the shift's paid hours; a half day half of them; a time window its own hours", async () => {
    const full = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: MON, endDate: addDays(MON, 1) });
    expect(full).toMatchObject({ days: "16.00", unit: "hours", startTime: null });
    const half = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: addDays(MON, 2), endDate: addDays(MON, 2), dayPart: "am" });
    expect(half).toMatchObject({ days: "4.00" });
    const win = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: addDays(MON, 3), endDate: addDays(MON, 3), startTime: "08:00", endTime: "10:30" });
    expect(win).toMatchObject({ days: "2.50", startTime: "08:00", endTime: "10:30" });
    // the whole shift with its lunch is capped at the paid hours
    const all = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: addDays(MON, 4), endDate: addDays(MON, 4), startTime: "08:00", endTime: "17:00" });
    expect(all.days).toBe("8.00");
    for (const r of [full, half, win, all]) await L().cancel(T(), W.emp.principal, r.id).catch(() => L().cancel(T(), W.hr, r.id));
  });

  it("two windows on one day may sit side by side but not overlap", async () => {
    const d = addDays(MON, 7);
    const a = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "08:00", endTime: "12:00" });
    const b = await L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "13:00", endTime: "15:00" });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "11:00", endTime: "14:00" })).rejects.toMatchObject({ status: 409, code: "overlapping_leave" });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d })).rejects.toMatchObject({ status: 409 });
    for (const r of [a, b]) await L().cancel(T(), W.hr, r.id);
  });

  it("refuses windows outside the shift, windows on a days type, and more hours than are left", async () => {
    const d = addDays(MON, 8);
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "06:00", endTime: "09:00" })).rejects.toMatchObject({ status: 400, code: "outside_shift" });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: addDays(d, 1), startTime: "08:00", endTime: "09:00" })).rejects.toMatchObject({ status: 400 });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "08:00" })).rejects.toMatchObject({ status: 400 });
    const vl = (await L().createType(T(), W.hr, { code: "VLD", name: "Vacation (days)", dayCount: "working" })).id;
    await L().createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2025-01-01" });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: vl, startDate: d, endDate: d, startTime: "08:00", endTime: "09:00" })).rejects.toMatchObject({ status: 400 });
    // 40 hours a year: six whole days (48 hours) is too much, and the message speaks in hours
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: slh, startDate: addDays(MON, 14), endDate: addDays(MON, 21) })).rejects.toMatchObject({
      status: 422, code: "insufficient_balance", message: expect.stringContaining("hours available"),
    });
  });

  it("whole days need a shift or a pay group to know how long a day is", async () => {
    const p = await W.person("employee", { managerEmployeeId: W.mgr.empId });
    await L().runDaily(T(), "2025-01-02");
    await expect(L().request(T(), p.principal, { leaveTypeId: slh, startDate: MON, endDate: MON })).rejects.toMatchObject({ status: 422, code: "day_length_unknown" });
    // a window needs no day length
    const r = await L().request(T(), p.principal, { leaveTypeId: slh, startDate: MON, endDate: MON, startTime: "09:00", endTime: "11:00" });
    expect(r.days).toBe("2.00");
    await L().cancel(T(), W.hr, r.id);
  });

  it("balances carry the unit", async () => {
    const b = (await L().balance(T(), W.emp.principal, W.emp.empId)).balances.find((x) => x.leaveTypeId === slh);
    expect(b).toMatchObject({ unit: "hours", earnedFromOvertime: false, available: "40.00" });
  });
});

describe("offset earned from overtime", () => {
  it("only one offset type per company", async () => {
    await expect(L().createType(T(), W.hr, { code: "CTO", name: "Comp time", dayCount: "working", unit: "hours", earnedFromOvertime: true })).rejects.toMatchObject({ status: 409, code: "offset_type_exists" });
  });

  it("someone whose overtime is paid cannot take it as offset; their overtime is filed as pay", async () => {
    await expect(A().requestOvertime(T(), W.emp2.principal, { workDate: "2025-03-11", minutes: 60, creditAs: "offset" })).rejects.toMatchObject({ status: 422, code: "credit_not_allowed" });
    const ot = await A().requestOvertime(T(), W.emp2.principal, { workDate: "2025-03-11", minutes: 60 });
    expect(ot.creditAs).toBe("pay");
    await A().cancelOvertime(T(), W.emp2.principal, ot.id);
  });

  it("an offset-only employee's approved overtime becomes offset hours, once, and is never paid", async () => {
    const e = await ctx.services.employees.update(T(), W.hr, W.emp.empId, { overtimeHandling: "offset" });
    expect(e["overtimeHandling"]).toBe("offset");
    // before any is earned, the offset type already shows with nothing left, and filing it is refused
    expect((await L().balance(T(), W.emp.principal, W.emp.empId)).balances.find((x) => x.leaveTypeId === ofs)).toMatchObject({ available: "0.00" });
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: ofs, startDate: "2025-03-20", endDate: "2025-03-20", startTime: "08:00", endTime: "09:00" })).rejects.toMatchObject({ status: 422, code: "insufficient_balance" });

    await expect(A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-12", minutes: 90, creditAs: "pay" })).rejects.toMatchObject({ status: 422 });
    const ot = await A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-12", minutes: 90 });
    expect(ot.creditAs).toBe("offset");
    await W.punches(W.emp, [["2025-03-12", "08:00", "in"], ["2025-03-12", "18:30", "out"]]);
    await ctx.services.workflow.approve(T(), W.mgr.userId, ot.workflowInstanceId);
    await W.dispatch();
    await W.dispatch();
    const earned = (await ledgerRows(ctx, W.T, W.emp.empId, ofs)).filter((r) => r.entry_type === "earned");
    expect(earned).toEqual([expect.objectContaining({ days: "1.50", ref_type: "overtime_request", ref_id: ot.id, eff: "2025-03-12" })]);
    // worked 90 minutes past the shift, but none of it is paid overtime
    expect(await W.day(W.emp, "2025-03-12")).toMatchObject({ otMinutesAvailable: 90, otMinutesApproved: 0 });

    // offset is filed in hours, up to what was earned
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: ofs, startDate: "2025-03-20", endDate: "2025-03-20", startTime: "08:00", endTime: "10:00" })).rejects.toMatchObject({ status: 422 });
    const use = await L().request(T(), W.emp.principal, { leaveTypeId: ofs, startDate: "2025-03-20", endDate: "2025-03-20", startTime: "08:00", endTime: "09:30" });
    expect(use).toMatchObject({ days: "1.50", unit: "hours" });
    await L().cancel(T(), W.hr, use.id);
  });

  it("someone with a choice picks pay or offset per request; pay is the default", async () => {
    await ctx.services.employees.update(T(), W.hr, W.emp2.empId, { overtimeHandling: "choice" });
    const a = await A().requestOvertime(T(), W.emp2.principal, { workDate: "2025-03-13", minutes: 30 });
    const b = await A().requestOvertime(T(), W.emp2.principal, { workDate: "2025-03-14", minutes: 45, creditAs: "offset" });
    expect([a.creditAs, b.creditAs]).toEqual(["pay", "offset"]);
    await ctx.services.workflow.approve(T(), W.mgr.userId, b.workflowInstanceId);
    await W.dispatch();
    expect(await sumLedger(ctx, W.T, W.emp2.empId, ofs)).toBe("0.75");
    await A().cancelOvertime(T(), W.emp2.principal, a.id);
  });

  it("changing an approval to declined takes the offset hours back", async () => {
    const d = addDays(today(), 5);
    const ot = await A().requestOvertime(T(), W.emp2.principal, { workDate: d, minutes: 120, creditAs: "offset" });
    await ctx.services.workflow.approve(T(), W.mgr.userId, ot.workflowInstanceId);
    await W.dispatch();
    expect(await sumLedger(ctx, W.T, W.emp2.empId, ofs)).toBe("2.75");
    await A().changeOvertimeDecision(T(), W.mgr.principal, ot.id, { to: "rejected", reason: "Not needed after all" });
    expect(await sumLedger(ctx, W.T, W.emp2.empId, ofs)).toBe("0.75");
    await expect(A().changeOvertimeDecision(T(), W.mgr.principal, ot.id, { to: "approved", reason: "Needed again" })).rejects.toMatchObject({ status: 409, code: "already_changed" });
  });

  it("overtime cannot be taken as offset when the company has no offset type", async () => {
    expect(await L().updateType(T(), W.hr, ofs, { earnedFromOvertime: false })).toMatchObject({ earnedFromOvertime: false });
    await expect(A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-17", minutes: 30 })).rejects.toMatchObject({ status: 409, code: "no_offset_type" });
    await L().updateType(T(), W.hr, ofs, { earnedFromOvertime: true });
  });

  it("only HR edits leave types", async () => {
    await expect(L().updateType(T(), W.emp.principal, ofs, { name: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(L().changeUnit(T(), W.emp.principal, ofs, { unit: "days", hoursPerDay: "8", reason: "x" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("switching a type between days and hours", () => {
  it("converts every balance, the policy, waiting requests and leave booked ahead", async () => {
    const sl = (await L().createType(T(), W.hr, { code: "SLD", name: "Sick (days)", dayCount: "working" })).id;
    await L().createPolicy(T(), W.hr, { leaveTypeId: sl, name: "sld", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2025-01-01", maxNegativeDays: "1" });
    await L().runDaily(T(), "2025-01-02");
    const used = await L().request(T(), W.emp.principal, { leaveTypeId: sl, startDate: "2025-02-03", endDate: "2025-02-03" });
    await approveLeave(used.id);
    expect(await sumLedger(ctx, W.T, W.emp.empId, sl)).toBe("4.00");

    // emp2: a day waiting, and an approved day booked after today
    const waiting = await L().request(T(), W.emp2.principal, { leaveTypeId: sl, startDate: "2025-02-04", endDate: "2025-02-04" });
    let ahead = addDays(today(), 10);
    while ([0, 6].includes(new Date(`${ahead}T00:00:00Z`).getUTCDay())) ahead = addDays(ahead, 1);
    const booked = await L().request(T(), W.emp2.principal, { leaveTypeId: sl, startDate: ahead, endDate: ahead });
    await approveLeave(booked.id);
    expect(await sumLedger(ctx, W.T, W.emp2.empId, sl, today())).toBe("5.00");

    const r = await L().changeUnit(T(), W.hr, sl, { unit: "hours", hoursPerDay: "8", reason: "Sick leave in hours" });
    expect(r.unit).toBe("hours");
    expect(await sumLedger(ctx, W.T, W.emp.empId, sl)).toBe("32.00");
    // right today and after the booked day
    expect(await sumLedger(ctx, W.T, W.emp2.empId, sl, today())).toBe("40.00");
    expect(await sumLedger(ctx, W.T, W.emp2.empId, sl)).toBe("32.00");
    expect((await L().getRequest(T(), W.hr, waiting.id))).toMatchObject({ status: "pending", days: "8.00" });
    const bal = (await L().balance(T(), W.emp2.principal, W.emp2.empId)).balances.find((b) => b.leaveTypeId === sl)!;
    expect(bal).toMatchObject({ unit: "hours", balance: "40.00", pending: "8.00", available: "24.00" });
    await L().cancel(T(), W.hr, waiting.id);
    await L().cancel(T(), W.hr, booked.id);
    expect(await sumLedger(ctx, W.T, W.emp2.empId, sl)).toBe("40.00");
    const pol = (await L().listPolicies(T(), W.hr)).items.find((p) => p["leaveTypeId"] === sl)!;
    expect(pol).toMatchObject({ daysPerPeriod: "40.00", maxNegativeDays: "8.00" });
    expect((await L().getRequest(T(), W.hr, used.id)).days).toBe("8.00");
    expect((await L().listTypes(T(), W.hr)).items.find((t) => t["id"] === sl)).toMatchObject({ unit: "hours" });
    const audit = await ctx.admin.query(`SELECT action, reason FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'leave_type.change_unit'`, [T(), sl]);
    expect(audit.rows).toEqual([{ action: "leave_type.change_unit", reason: "Sick leave in hours" }]);

    // cancelling the already approved day now gives back 8 hours, not 8 days
    await L().cancel(T(), W.hr, used.id);
    expect(await sumLedger(ctx, W.T, W.emp.empId, sl)).toBe("40.00");
    await expect(L().changeUnit(T(), W.hr, sl, { unit: "hours", hoursPerDay: "8", reason: "again" })).rejects.toMatchObject({ status: 409, code: "same_unit" });
  });
});

describe("part-day leave in attendance", () => {
  it("leave hours at the start of the day are not late, and the minutes are recorded as paid leave", async () => {
    const d = "2025-03-18";
    const r = await L().request(T(), W.emp2.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "08:00", endTime: "10:00" });
    await approveLeave(r.id);
    await W.punches(W.emp2, [[d, "10:00", "in"], [d, "17:00", "out"]]);
    await A().recompute(T(), W.hr, W.emp2.empId, { from: d, to: d });
    expect(await W.day(W.emp2, d)).toMatchObject({ status: "present", lateMinutes: 0, undertimeMinutes: 0, leaveMinutes: 120 });
  });

  it("a half day in the afternoon is not undertime", async () => {
    const d = "2025-03-19";
    const r = await L().request(T(), W.emp2.principal, { leaveTypeId: slh, startDate: d, endDate: d, dayPart: "pm" });
    await approveLeave(r.id);
    await W.punches(W.emp2, [[d, "08:00", "in"], [d, "12:30", "out"]]);
    await A().recompute(T(), W.hr, W.emp2.empId, { from: d, to: d });
    expect(await W.day(W.emp2, d)).toMatchObject({ status: "present", undertimeMinutes: 0, leaveMinutes: 240 });
  });

  it("hours of leave with nothing worked: a leave day, short by what the leave does not cover", async () => {
    const d = "2025-03-21";
    const r = await L().request(T(), W.emp2.principal, { leaveTypeId: slh, startDate: d, endDate: d, startTime: "08:00", endTime: "11:00" });
    await approveLeave(r.id);
    await A().recompute(T(), W.hr, W.emp2.empId, { from: d, to: d });
    expect(await W.day(W.emp2, d)).toMatchObject({ status: "leave", leaveMinutes: 180, undertimeMinutes: 300 });
  });
});
