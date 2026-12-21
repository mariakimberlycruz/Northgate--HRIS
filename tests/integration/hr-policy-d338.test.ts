import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDate } from "@northgate/platform-hr";
import { OutboxService } from "@northgate/platform-jobs";
import { createTestContext, type TestContext } from "./harness";
import { employeeInput } from "./hr-helpers";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";
import { payrollWorld } from "./payroll-helpers";

// D338: the CGH items made to work without the client's answers: every value is a company setting with a working default. Probation reminders,
// rest between shifts, late-filed leave, OJT trainees and their rendered hours, components limited to employment types. Synthetic data only.
let ctx: TestContext;
let W: LeaveWorld;
const H = () => ctx.services.hrPolicy;
const T = () => W.T.tenantId;
const day = (offset: number) => new Date(Date.parse(`${businessDate(ctx.clock.now())}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
/** The nearest weekday on or before the date. */
const weekdayOnOrBefore = (d: string) => {
  let t = Date.parse(`${d}T00:00:00Z`);
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "d338");
});
afterAll(() => ctx.close());

describe("company HR policy settings", () => {
  it("start from working defaults, and HR changes them; an employee cannot", async () => {
    expect(await H().getPolicy(T(), W.hr)).toEqual({ probationMonths: 6, probationReminderDays: 30, minRestHours: "8.00", leaveLateAfterDays: 0, leaveMinUseReminderDays: 60, leaveCashWaitDays: 45, correctionHrTypes: ["ojt"], hrPunchEntry: true, hrPunchMaxDaysBack: 62 });
    await expect(H().updatePolicy(T(), W.emp.principal, { probationMonths: 5 })).rejects.toMatchObject({ status: 403 });
    await expect(H().updatePolicy(T(), W.hr, { minRestHours: "25" })).rejects.toMatchObject({ status: 400 });
    expect(await H().updatePolicy(T(), W.hr, { probationReminderDays: 15, minRestHours: "10.5" })).toEqual({ probationMonths: 6, probationReminderDays: 15, minRestHours: "10.50", leaveLateAfterDays: 0, leaveMinUseReminderDays: 60, leaveCashWaitDays: 45, correctionHrTypes: ["ojt"], hrPunchEntry: true, hrPunchMaxDaysBack: 62 });
    await H().updatePolicy(T(), W.hr, { probationReminderDays: 30, minRestHours: 8 });
  });
});

describe("probation reminder", () => {
  it("lists probationers with the end from the hire date and the company's length, and tells HR and the manager once in the window", async () => {
    // hired six months ago less 10 days: probation ends in about 10 days, inside the 30-day window
    const hired = new Date(Date.parse(`${day(10)}T00:00:00Z`));
    hired.setUTCMonth(hired.getUTCMonth() - 6);
    const p = await W.person("employee", { employmentType: "probationary", dateHired: hired.toISOString().slice(0, 10), managerEmployeeId: W.mgr.empId });
    const later = await W.person("employee", { employmentType: "probationary", dateHired: day(-10) });
    const list = await H().probationList(T(), W.hr);
    const mine = list.items.find((x) => x.employeeId === p.empId)!;
    expect(mine.daysLeft).toBeGreaterThan(0);
    expect(mine.daysLeft).toBeLessThanOrEqual(30);
    expect(list.items.find((x) => x.employeeId === later.empId)!.daysLeft).toBeGreaterThan(30);
    expect(await H().sweepProbation(T())).toBe(1);
    expect(await H().sweepProbation(T())).toBe(0);
    const [m] = (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id = $1 AND topic = 'employee.probation_ending'`, [T()])).rows;
    expect(m.payload).toMatchObject({ employeeId: p.empId, managerEmployeeId: W.mgr.empId });
    // routed: the HR admin and the manager get the notice
    const outbox = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "employee.", tenantId: T() });
    ctx.services.notifications.register(outbox);
    await outbox.dispatchBatch(50);
    const to = (await ctx.admin.query(`SELECT user_id FROM notification WHERE tenant_id = $1 AND template_key = 'employee.probation_ending'`, [T()])).rows.map((r) => r.user_id);
    expect(to).toEqual(expect.arrayContaining([W.S.hr.user.userId, W.mgr.userId]));
  });

  it("is switched off with 0 days", async () => {
    await H().updatePolicy(T(), W.hr, { probationReminderDays: 0 });
    await W.person("employee", { employmentType: "probationary", dateHired: day(-175) });
    expect(await H().sweepProbation(T())).toBe(0);
    await H().updatePolicy(T(), W.hr, { probationReminderDays: 30 });
  });
});

describe("rest between shifts", () => {
  it("warns when the next shift starts before the minimum rest, or overlaps", async () => {
    const A = ctx.services.attendance;
    const night = (await A.createShift(T(), W.hr, { code: "NIGHT", name: "Night", kind: "fixed", start: "22:00", end: "06:00", breakMinutes: 60 })).id;
    const dayShift = (await A.createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
    const long = (await A.createShift(T(), W.hr, { code: "LONG", name: "Long", kind: "fixed", start: "20:00", end: "10:00", breakMinutes: 60 })).id;
    const p = await W.person("employee");
    // Mon 1 to Wed 3 March 2027: NIGHT on Monday (ends 06:00 Tue), DAY on Tuesday 08:00 (2 hours' rest); LONG on Wednesday ends 10:00 Thursday, DAY Thursday 08:00 overlaps
    await A.assignShift(T(), W.hr, p.empId, { shiftId: dayShift, effectiveFrom: "2027-03-01" });
    for (const [d, s] of [["2027-03-01", night], ["2027-03-03", long]] as const) {
      await ctx.admin.query(`INSERT INTO roster_entry (id, tenant_id, employee_id, work_date, shift_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)`, [T(), p.empId, d, s]);
    }
    const r = await H().restWarnings(T(), W.hr, { from: "2027-03-01", to: "2027-03-05" });
    const mine = r.items.filter((x) => x.employeeId === p.empId).map((x) => [x.firstDate, x.firstShift, x.secondDate, x.secondShift, x.kind, x.restMinutes]);
    expect(mine).toEqual([["2027-03-01", "NIGHT", "2027-03-02", "DAY", "short_rest", 120], ["2027-03-03", "LONG", "2027-03-04", "DAY", "overlap", -120]]);
    await expect(H().restWarnings(T(), W.emp.principal, {})).rejects.toMatchObject({ status: 403 });
    await expect(H().restWarnings(T(), W.hr, { from: "2027-01-01", to: "2027-06-01" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("late-filed leave", () => {
  let type: string;
  beforeAll(async () => {
    type = (await ctx.services.leave.createType(T(), W.hr, { code: "LATE", name: "Leave with limits", dayCount: "working", lateAfterDays: 2, lateMaxDays: 20 })).id;
    await ctx.services.leave.createPolicy(T(), W.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "30", accrueFrom: "2020-01-01" });
    await ctx.services.leave.runDaily(T(), day(0));
  });
  const file = (start: string) => ctx.services.leave.request(T(), W.emp2.principal, { leaveTypeId: type, startDate: start, endDate: start });

  it("is marked, with how many days after the leave began, past the type's threshold; within it, or ahead, it is not", async () => {
    const lateDay = weekdayOnOrBefore(day(-5));
    const late = await file(lateDay);
    expect(late.filedLate).toBe(true);
    expect(late.lateDays).toBeGreaterThanOrEqual(5);
    const ahead = await file(weekdayOnOrBefore(day(30)));
    expect(ahead).toMatchObject({ filedLate: false, lateDays: null });
  });

  it("is refused past the type's limit", async () => {
    await expect(file(weekdayOnOrBefore(day(-25)))).rejects.toMatchObject({ status: 422, code: "filed_too_late" });
  });

  it("the type shows its limits", async () => {
    const t = (await ctx.services.leave.listTypes(T(), W.hr)).items.find((x) => x["id"] === type);
    expect(t).toMatchObject({ lateAfterDays: 2, lateMaxDays: 20 });
  });
});

describe("OJT trainees and components by employment type", () => {
  it("an OJT trainee has a profile and the hours rendered come from attendance", async () => {
    const P = await payrollWorld(ctx, "d338ojt");
    const t = P.T.tenantId;
    const trainee = await ctx.services.employees.create(t, P.hr, employeeInput({ employmentType: "ojt", dateHired: "2025-01-06" }));
    await expect(ctx.services.hrPolicy.saveOjt(t, P.emp.principal, { employeeId: trainee.id, requiredHours: 300, startDate: "2025-03-01" })).rejects.toMatchObject({ status: 403 });
    await ctx.services.hrPolicy.saveOjt(t, P.hr, { employeeId: trainee.id, school: "Test State University", course: "BS Nursing", requiredHours: 300, startDate: "2025-03-01", endDate: "2025-05-31", supervisorEmployeeId: P.mgr.empId });
    // the monthly person's punches give attendance days: use them as a second trainee to read rendered hours
    await ctx.services.hrPolicy.saveOjt(t, P.hr, { employeeId: P.emp.empId, requiredHours: "40", startDate: "2025-03-01", endDate: "2025-03-15" });
    const days = await P.days(P.emp, "2025-03-01", "2025-03-15");
    const worked = days.reduce((n, d) => n + Number(d["workedMinutes"] ?? 0), 0) / 60;
    const list = (await ctx.services.hrPolicy.listOjt(t, P.hr)).items;
    expect(list.find((x) => x["employeeId"] === trainee.id)).toMatchObject({ school: "Test State University", requiredHours: "300.00", renderedHours: "0.00", complete: false });
    expect(list.find((x) => x["employeeId"] === P.emp.empId)).toMatchObject({ renderedHours: worked.toFixed(2), complete: worked >= 40 });
  });

  it("a component limited to employment types applies only to people of those types", async () => {
    const P = await payrollWorld(ctx, "d338types");
    const t = P.T.tenantId;
    await ctx.services.payroll.createComponent(t, P.owner, { code: "REGONLY", name: "Regular-only allowance", kind: "earning", source: "allowance", employmentTypes: ["regular"] });
    await ctx.services.payroll.createComponent(t, P.owner, { code: "OJTONLY", name: "OJT-only allowance", kind: "earning", source: "allowance", employmentTypes: ["ojt"] });
    await expect(ctx.services.payroll.createComponent(t, P.owner, { code: "BAD", name: "x", kind: "earning", source: "allowance", employmentTypes: ["intern"] })).rejects.toMatchObject({ status: 400 });
    const comp = { effectiveFrom: "2024-02-01", payBasis: "monthly", basicRate: "26100", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "allowances", allowances: [{ component: "RICE", amount: "1500" }, { component: "REGONLY", amount: "1000" }, { component: "OJTONLY", amount: "500" }] };
    await ctx.admin.query(`UPDATE employee_compensation SET deleted_at = now() WHERE employee_id = $1`, [P.emp.empId]);
    await ctx.services.employees.setCompensation(t, P.officer, P.emp.empId, comp);
    const run = (await ctx.services.payroll.createRun(t, P.officer, { payGroupId: P.groupId, periodStart: P.period.start, periodEnd: P.period.end, payDate: P.period.pay })).id;
    await ctx.services.payroll.compute(t, P.officer, run, {});
    const codes = (await ctx.services.payroll.listLines(t, P.officer, run, { employeeId: P.emp.empId })).lines.map((l) => l.componentCode);
    expect(codes).toContain("REGONLY");
    expect(codes).not.toContain("OJTONLY");
    expect((await ctx.services.payroll.listComponents(t, P.owner)).items.find((c) => c["code"] === "OJTONLY")).toMatchObject({ employmentTypes: ["ojt"] });
  });
});
