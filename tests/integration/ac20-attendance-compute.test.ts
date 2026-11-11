import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { MON } from "./leave-helpers";

// AC-20 end to end: raw punches go in, the day's worked, late, undertime, overtime and night-differential minutes come out.
// The pure arithmetic is covered by platform/attendance/src/compute.test.ts; this proves it through the database: schedules, a
// roster, approvals, recompute and the lock. Synthetic times only; Monday 3 March 2025 is the first day.
let ctx: TestContext;
let W: AttWorld;
let dayShift: string;
let nightShift: string;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "ac20");
  dayShift = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60, graceMinutes: 5 })).id;
  nightShift = (await A().createShift(T(), W.hr, { code: "NIGHT", name: "Night", kind: "fixed", start: "22:00", end: "06:00" })).id;
  await A().assignShift(T(), W.hr, W.emp.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
  await A().assignShift(T(), W.hr, W.emp2.empId, { shiftId: nightShift, effectiveFrom: "2025-01-01" });
});
afterAll(() => ctx.close());

describe("AC-20 daily computation from raw punches", () => {
  it("a week of golden punches gives the expected minutes, with absences and rest days filled in", async () => {
    await W.punches(W.emp, [
      ["2025-03-03", "07:55", "in"], ["2025-03-03", "17:02", "out"], // on time
      ["2025-03-04", "08:20", "in"], ["2025-03-04", "17:00", "out"], // late 20
      ["2025-03-05", "08:00", "in"], // no out-punch
      ["2025-03-07", "08:00", "in"], ["2025-03-07", "12:00", "out"], ["2025-03-07", "13:00", "in"], ["2025-03-07", "16:30", "out"], // lunch punched, 30 short
    ]);
    const r = await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-03", to: "2025-03-10" });
    expect(r.days).toBe(8);
    const d = await W.days(W.emp, "2025-03-03", "2025-03-10");
    const by = (date: string) => d.find((x) => x.workDate === date)!;
    expect(by("2025-03-03")).toMatchObject({ status: "present", scheduledMinutes: 480, workedMinutes: 487, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 2, otMinutesApproved: 0, ndMinutes: 0, dayType: "ordinary", shiftId: dayShift });
    expect(by("2025-03-04")).toMatchObject({ status: "present", workedMinutes: 460, lateMinutes: 20, undertimeMinutes: 0 });
    expect(by("2025-03-05")).toMatchObject({ status: "incomplete", workedMinutes: 0 });
    expect(by("2025-03-06")).toMatchObject({ status: "absent", scheduledMinutes: 480, workedMinutes: 0 });
    expect(by("2025-03-07")).toMatchObject({ status: "present", workedMinutes: 450, undertimeMinutes: 30 });
    expect(by("2025-03-08")).toMatchObject({ status: "restday", dayType: "rest_day", restDay: true });
    expect(by("2025-03-09")).toMatchObject({ status: "restday", restDay: true });
    expect(by("2025-03-10")).toMatchObject({ status: "absent" });
  });

  it("a night shift that crosses midnight belongs to the date it started", async () => {
    await W.punches(W.emp2, [["2025-03-03", "21:58", "in"], ["2025-03-04", "06:04", "out"], ["2025-03-04", "22:30", "in"], ["2025-03-05", "06:00", "out"]]);
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-03-03", to: "2025-03-05" });
    const d = await W.days(W.emp2, "2025-03-03", "2025-03-05");
    expect(d.find((x) => x.workDate === "2025-03-03")).toMatchObject({ status: "present", scheduledMinutes: 480, workedMinutes: 486, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 4, ndMinutes: 480 });
    expect(d.find((x) => x.workDate === "2025-03-04")).toMatchObject({ status: "present", workedMinutes: 450, lateMinutes: 30, ndMinutes: 450 });
    // the morning of the 4th is the end of the 3rd's shift: it is not counted on the 4th, and 5th morning is the end of the 4th's
    expect(d.find((x) => x.workDate === "2025-03-05")).toMatchObject({ status: "absent", workedMinutes: 0 });
  });

  it("the night window is the tenant's setting, and a change shows in the recomputed day and its settings version", async () => {
    const before = await W.day(W.emp2, "2025-03-03");
    expect(await A().getSettings(T(), W.hr)).toMatchObject({ ndStart: "22:00", ndEnd: "06:00" });
    await A().setSettings(T(), W.hr, { ndStart: "23:00", ndEnd: "05:00" });
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-03-03", to: "2025-03-03" });
    const after = await W.day(W.emp2, "2025-03-03");
    expect(after.ndMinutes).toBe(360);
    expect(after.settingsVersion).toBeGreaterThan(before.settingsVersion);
    await expect(A().setSettings(T(), W.hr, { ndStart: "25:00", ndEnd: "05:00" })).rejects.toMatchObject({ status: 400 });
    await expect(A().setSettings(T(), W.emp.principal, { ndStart: "22:00", ndEnd: "06:00" })).rejects.toMatchObject({ status: 403 });
    await A().setSettings(T(), W.hr, { ndStart: "22:00", ndEnd: "06:00" });
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-03-03", to: "2025-03-03" });
    expect((await W.day(W.emp2, "2025-03-03")).ndMinutes).toBe(480);
  });

  it("only approved overtime counts, and never more than was worked", async () => {
    await W.punches(W.emp, [["2025-03-11", "08:00", "in"], ["2025-03-11", "19:30", "out"]]);
    await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-11", to: "2025-03-11" });
    expect(await W.day(W.emp, "2025-03-11")).toMatchObject({ otMinutesAvailable: 150, otMinutesApproved: 0, workedMinutes: 630 });
    const ot = await A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-11", minutes: 240, reason: "Month-end close" });
    expect(ot).toMatchObject({ status: "pending", minutes: 240 });
    await ctx.services.workflow.approve(T(), W.mgr.userId, ot.workflowInstanceId);
    await W.dispatch();
    expect((await A().listOvertime(T(), W.hr, { employeeId: W.emp.empId })).items.find((x) => x.id === ot.id)!.status).toBe("approved");
    // approval recomputes the day on its own
    expect(await W.day(W.emp, "2025-03-11")).toMatchObject({ otMinutesAvailable: 150, otMinutesApproved: 150 });
  });

  it("a rotating roster overrides the assignment for a day, and a day off turns the day into a rest day", async () => {
    await A().setRoster(T(), W.hr, W.emp2.empId, { workDate: "2025-03-12", shiftId: dayShift }); // the night worker does a day shift
    await A().setRoster(T(), W.hr, W.emp2.empId, { workDate: "2025-03-13", shiftId: null }); // a day off on a weekday
    await W.punches(W.emp2, [["2025-03-12", "08:00", "in"], ["2025-03-12", "17:00", "out"], ["2025-03-13", "09:00", "in"], ["2025-03-13", "12:00", "out"]]);
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-03-12", to: "2025-03-13" });
    expect(await W.day(W.emp2, "2025-03-12")).toMatchObject({ status: "present", shiftId: dayShift, scheduledMinutes: 480, workedMinutes: 480, lateMinutes: 0 });
    expect(await W.day(W.emp2, "2025-03-13")).toMatchObject({ status: "present", restDay: true, dayType: "rest_day", scheduledMinutes: 0, workedMinutes: 180, otMinutesAvailable: 0 });
    // a flexible shift needs only its required minutes, inside its window
    const flex = (await A().createShift(T(), W.hr, { code: "FLEX", name: "Flexible", kind: "flexible", start: "07:00", end: "19:00", requiredMinutes: 480 })).id;
    await A().setRoster(T(), W.hr, W.emp.empId, { workDate: "2025-03-14", shiftId: flex });
    await W.punches(W.emp, [["2025-03-14", "09:00", "in"], ["2025-03-14", "16:00", "out"]]);
    await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-14", to: "2025-03-14" });
    expect(await W.day(W.emp, "2025-03-14")).toMatchObject({ scheduledMinutes: 480, workedMinutes: 420, undertimeMinutes: 60, lateMinutes: 0 });
  });

  it("approved leave makes a day with no punches a leave day", async () => {
    const t = await attWorld(ctx, "ac20leave");
    const L = ctx.services.leave;
    const vl = (await L.createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L.createPolicy(t.T.tenantId, t.hr, { leaveTypeId: vl, name: "p", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2025-01-01" });
    await L.runDaily(t.T.tenantId, "2025-01-02");
    const shift = (await ctx.services.attendance.createShift(t.T.tenantId, t.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
    await ctx.services.attendance.assignShift(t.T.tenantId, t.hr, t.emp.empId, { shiftId: shift, effectiveFrom: "2025-01-01" });
    const req = await L.request(t.T.tenantId, t.emp.principal, { leaveTypeId: vl, startDate: "2025-03-10", endDate: "2025-03-11" });
    await ctx.services.workflow.approve(t.T.tenantId, t.mgr.userId, req.workflowInstanceId);
    await t.dispatch();
    await t.punches(t.emp, [["2025-03-11", "08:00", "in"], ["2025-03-11", "17:00", "out"]]);
    await ctx.services.attendance.recompute(t.T.tenantId, t.hr, t.emp.empId, { from: "2025-03-10", to: "2025-03-12" });
    const d = await t.days(t.emp, "2025-03-10", "2025-03-12");
    expect(d.map((x) => [x.workDate, x.status])).toEqual([["2025-03-10", "leave"], ["2025-03-11", "present"], ["2025-03-12", "absent"]]);
  });
});

describe("recompute", () => {
  it("is idempotent: the same inputs change nothing, a new punch changes only that day", async () => {
    const again = await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-03", to: "2025-03-10" });
    expect(again.changed).toBe(0);
    await W.punches(W.emp, [["2025-03-05", "17:00", "out"]]); // the missing out-punch arrives (an import, not an edit)
    const r = await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-03", to: "2025-03-10" });
    expect(r.changed).toBe(1);
    expect(await W.day(W.emp, "2025-03-05")).toMatchObject({ status: "present", workedMinutes: 480 });
  });

  it("never touches a day payroll has locked, and the database refuses to change one", async () => {
    await ctx.admin.query(`UPDATE attendance_day SET locked_at = now() WHERE tenant_id = $1 AND employee_id = $2 AND work_date = '2025-03-04'`, [T(), W.emp.empId]);
    await W.punches(W.emp, [["2025-03-04", "17:30", "out"]]);
    const r = await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-04", to: "2025-03-04" });
    expect(r).toMatchObject({ changed: 0, locked: 1 });
    expect(await W.day(W.emp, "2025-03-04")).toMatchObject({ locked: true, workedMinutes: 460 });
    await expect(ctx.admin.query(`UPDATE attendance_day SET worked_minutes = 1 WHERE tenant_id = $1 AND employee_id = $2 AND work_date = '2025-03-04'`, [T(), W.emp.empId])).rejects.toThrow(/locked/);
  });

  it("is limited by who may ask, and by sensible ranges", async () => {
    await expect(A().recompute(T(), W.emp.principal, W.emp.empId, { from: "2025-03-03", to: "2025-03-03" })).rejects.toMatchObject({ status: 403 });
    await expect(A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-10", to: "2025-03-03" })).rejects.toMatchObject({ status: 400 });
    await expect(A().recompute(T(), W.hr, W.emp.empId, { from: "2025-01-01", to: "2026-03-03" })).rejects.toMatchObject({ status: 400 });
    await expect(A().recompute(T(), W.hr, "not-a-uuid", { from: "2025-03-03", to: "2025-03-03" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("shifts and assignments", () => {
  it("validate their times and refuse overlaps; a new assignment closes the one it replaces", async () => {
    await expect(A().createShift(T(), W.hr, { code: "BAD", name: "x", kind: "fixed", start: "08:00", end: "08:00" })).rejects.toMatchObject({ status: 400 });
    await expect(A().createShift(T(), W.hr, { code: "BAD", name: "x", kind: "fixed", start: "8am", end: "17:00" })).rejects.toMatchObject({ status: 400 });
    await expect(A().createShift(T(), W.hr, { code: "BAD", name: "x", kind: "flexible", start: "07:00", end: "19:00" })).rejects.toMatchObject({ status: 400 });
    await expect(A().createShift(T(), W.hr, { code: "DAY", name: "again", kind: "fixed", start: "08:00", end: "17:00" })).rejects.toMatchObject({ status: 409 });
    await expect(A().createShift(T(), W.emp.principal, { code: "X1", name: "x", kind: "fixed", start: "08:00", end: "17:00" })).rejects.toMatchObject({ status: 403 });
    const second = (await A().createShift(T(), W.hr, { code: "MID", name: "Mid", kind: "fixed", start: "10:00", end: "19:00", breakMinutes: 60 })).id;
    await A().assignShift(T(), W.hr, W.mgr.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
    await A().assignShift(T(), W.hr, W.mgr.empId, { shiftId: second, effectiveFrom: "2025-06-01" });
    const list = (await A().listAssignments(T(), W.hr, W.mgr.empId)).items;
    expect(list.map((x) => [x.shiftId, x.effectiveFrom, x.effectiveTo])).toEqual([[dayShift, "2025-01-01", "2025-05-31"], [second, "2025-06-01", null]]);
    await expect(A().assignShift(T(), W.hr, W.mgr.empId, { shiftId: dayShift, effectiveFrom: "2025-05-01" })).rejects.toMatchObject({ status: 409 });
    await expect(A().assignShift(T(), W.hr, W.mgr.empId, { shiftId: "00000000-0000-4000-8000-000000000000", effectiveFrom: "2025-07-01" })).rejects.toMatchObject({ status: 404 });
    void MON;
  });
});
