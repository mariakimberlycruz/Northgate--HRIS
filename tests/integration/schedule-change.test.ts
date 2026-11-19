import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDate } from "@northgate/platform-hr";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// D225: a person's schedule (time in, time out, rest days) comes from their shift. HR sets it on the hire import (shift_code), in bulk for
// people already on file, or one at a time; an employee asks for a change (their regular shift from a date, or particular days: another
// shift or a day off), their manager (or named approver) and then HR approve it, and the approved change is applied by itself.
let ctx: TestContext;
let W: AttWorld;
let day: string;
let mid: string;
let today: string;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
/** The first date on or after `d` that falls on `wd` (0 = Sunday). */
const nextWeekday = (d: string, wd: number) => plus(d, (wd - weekdayOf(d) + 7) % 7);
const approveAll = async (instanceId: string) => {
  await ctx.services.workflow.approve(T(), W.mgr.userId, instanceId);
  await W.dispatch();
  await ctx.services.workflow.approve(T(), W.hr.userId, instanceId);
  await W.dispatch();
};
const scheduleOn = async (empId: string, date: string) => (await A().schedule(T(), W.hr, empId, { from: date, to: date })).days[0]!;
const rosterRows = async (empId: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM roster_entry WHERE tenant_id = $1 AND employee_id = $2 AND deleted_at IS NULL`, [T(), empId])).rows[0].n as number;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "sched");
  today = businessDate(ctx.clock.now());
  day = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  mid = (await A().createShift(T(), W.hr, { code: "MID", name: "Mid", kind: "fixed", start: "10:00", end: "19:00", breakMinutes: 60, restDays: [0, 3] })).id;
  for (const p of [W.emp, W.emp2]) await A().assignShift(T(), W.hr, p.empId, { shiftId: day, effectiveFrom: "2025-01-01" });
});
afterAll(() => ctx.close());

describe("the approval", () => {
  it("is set up with the others: the direct manager (or named approver) first, then HR", async () => {
    const defs = await ctx.services.workflow.listDefinitions(T(), "schedule_change");
    const pub = defs.find((d) => d.status === "published");
    expect(pub).toBeTruthy();
    const full = await ctx.services.workflow.getDefinition(T(), pub!.id);
    expect(full.definition.steps.map((s) => s.approver)).toEqual([{ type: "direct_manager" }, { type: "role", role: "hr_admin" }]);
  });
});

describe("a person's schedule", () => {
  it("shows each day's shift, time in and out, and rest days, from the assignment or the company default", async () => {
    const sat = nextWeekday(plus(today, 1), 6);
    const mon = plus(sat, 2);
    const r = await A().schedule(T(), W.emp.principal, W.emp.empId, { from: sat, to: mon });
    expect(r.days.map((d) => [d.date, d.restDay, d.start, d.end, d.source])).toEqual([
      [sat, true, null, null, "assignment"],
      [plus(sat, 1), true, null, null, "assignment"],
      [mon, false, "08:00", "17:00", "assignment"],
    ]);
    // a colleague's schedule is not theirs to see
    await expect(A().schedule(T(), W.emp2.principal, W.emp.empId, { from: sat, to: mon })).rejects.toMatchObject({ status: 403 });
  });
});

describe("asking to change particular days", () => {
  it("waits for the manager and HR, then applies: another shift on one day, a day off on another", async () => {
    const d1 = nextWeekday(plus(today, 3), 2); // a Tuesday: work the mid shift
    const d2 = plus(d1, 1); // the Wednesday: a day off
    const r = await A().requestScheduleChange(T(), W.emp.principal, { kind: "days", days: [{ date: d1, shiftId: mid }, { date: d2, shiftId: null }], reason: "Swap with Ana" });
    expect(r).toMatchObject({ status: "pending", kind: "days", employeeId: W.emp.empId });
    expect(r.days).toEqual([{ date: d1, shiftId: mid, shiftCode: "MID" }, { date: d2, shiftId: null, shiftCode: null }]);
    expect((await scheduleOn(W.emp.empId, d1)).shiftCode).toBe("DAY"); // nothing changes while it waits

    await ctx.services.workflow.approve(T(), W.mgr.userId, r.workflowInstanceId);
    await W.dispatch();
    expect((await A().listScheduleChanges(T(), W.emp.principal, {})).items.find((x) => x.id === r.id)).toMatchObject({ status: "pending" }); // HR still to decide
    expect((await scheduleOn(W.emp.empId, d1)).shiftCode).toBe("DAY");

    await ctx.services.workflow.approve(T(), W.hr.userId, r.workflowInstanceId);
    await W.dispatch();
    const done = (await A().listScheduleChanges(T(), W.emp.principal, {})).items.find((x) => x.id === r.id)!;
    expect(done.status).toBe("approved");
    expect(done.appliedAt).not.toBeNull();
    expect(await scheduleOn(W.emp.empId, d1)).toMatchObject({ shiftCode: "MID", start: "10:00", end: "19:00", restDay: false, source: "roster" });
    expect(await scheduleOn(W.emp.empId, d2)).toMatchObject({ shiftCode: null, restDay: true, source: "roster" });

    // delivering the outcome again changes nothing more
    const before = await rosterRows(W.emp.empId);
    await W.dispatch();
    expect(await rosterRows(W.emp.empId)).toBe(before);
  });

  it("a declined request changes nothing", async () => {
    const d = nextWeekday(plus(today, 20), 4);
    const before = await rosterRows(W.emp2.empId);
    const r = await A().requestScheduleChange(T(), W.emp2.principal, { kind: "days", days: [{ date: d, shiftId: null }], reason: "Family day" });
    await ctx.services.workflow.reject(T(), W.mgr.userId, r.workflowInstanceId, "We are short that day");
    await W.dispatch();
    expect((await A().listScheduleChanges(T(), W.emp2.principal, {})).items.find((x) => x.id === r.id)).toMatchObject({ status: "rejected", appliedAt: null });
    expect(await rosterRows(W.emp2.empId)).toBe(before);
  });
});

describe("asking to change the regular shift", () => {
  it("from a date: the old shift ends the day before, the new one runs on, with its own rest days", async () => {
    const from = plus(today, 10);
    const r = await A().requestScheduleChange(T(), W.emp2.principal, { kind: "regular", shiftId: mid, effectiveFrom: from, reason: "Moving to the mid team" });
    expect(r).toMatchObject({ status: "pending", kind: "regular", shiftId: mid, shiftCode: "MID", effectiveFrom: from });
    await approveAll(r.workflowInstanceId);
    const a = (await A().listAssignments(T(), W.hr, W.emp2.empId)).items;
    expect(a.map((x) => [x.shiftId, x.effectiveFrom, x.effectiveTo])).toEqual([[day, "2025-01-01", plus(from, -1)], [mid, from, null]]);
    const wed = nextWeekday(from, 3);
    expect(await scheduleOn(W.emp2.empId, wed)).toMatchObject({ restDay: true }); // the mid shift rests on Wednesday
    expect(await scheduleOn(W.emp2.empId, nextWeekday(from, 6))).toMatchObject({ restDay: false, shiftCode: "MID" });
  });

  it("is refused when HR has already planned a change from a later date", async () => {
    const p = await W.person("employee", { managerEmployeeId: W.mgr.empId });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: day, effectiveFrom: "2025-01-01" });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: mid, effectiveFrom: plus(today, 30) });
    await expect(A().requestScheduleChange(T(), p.principal, { kind: "regular", shiftId: mid, effectiveFrom: plus(today, 5), reason: "x" })).rejects.toMatchObject({ status: 409, code: "schedule_planned" });
  });
});

describe("checks", () => {
  it("refuses what cannot be right", async () => {
    const d = plus(today, 5);
    const ask = (body: unknown) => A().requestScheduleChange(T(), W.emp.principal, body);
    await expect(ask({ kind: "days", days: [{ date: d, shiftId: null }], reason: " " })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: [], reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: [{ date: d, shiftId: null }, { date: d, shiftId: mid }], reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: Array.from({ length: 32 }, (_, i) => ({ date: plus(today, i + 1), shiftId: null })), reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: [{ date: plus(today, 120), shiftId: null }], reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: [{ date: plus(today, -30), shiftId: null }], reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "days", days: [{ date: d, shiftId: "00000000-0000-4000-8000-000000000000" }], reason: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(ask({ kind: "regular", shiftId: mid, effectiveFrom: plus(today, -1), reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ kind: "regular", shiftId: day, effectiveFrom: plus(today, 3), reason: "x" })).rejects.toMatchObject({ status: 409, code: "same_schedule" });
    await expect(ask({ kind: "weekly", reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestScheduleChange(T(), W.hr, { kind: "days", days: [{ date: d, shiftId: null }], reason: "x" })).rejects.toMatchObject({ status: 403 }); // HR has no record of their own
  });

  it("refuses a second request for a day that already waits", async () => {
    const d = nextWeekday(plus(today, 40), 1);
    await A().requestScheduleChange(T(), W.emp.principal, { kind: "days", days: [{ date: d, shiftId: null }], reason: "x" });
    await expect(A().requestScheduleChange(T(), W.emp.principal, { kind: "days", days: [{ date: d, shiftId: mid }], reason: "y" })).rejects.toMatchObject({ status: 409, code: "already_requested" });
  });

  it("can be cancelled while waiting by its owner or HR, not by a colleague", async () => {
    const d = nextWeekday(plus(today, 50), 1);
    const r = await A().requestScheduleChange(T(), W.emp.principal, { kind: "days", days: [{ date: d, shiftId: null }], reason: "x" });
    await expect(A().cancelScheduleChange(T(), W.emp2.principal, r.id)).rejects.toMatchObject({ status: 403 });
    expect(await A().cancelScheduleChange(T(), W.emp.principal, r.id)).toMatchObject({ status: "cancelled" });
    await expect(A().cancelScheduleChange(T(), W.emp.principal, r.id)).rejects.toMatchObject({ status: 409 });
  });

  it("the manager sees their team's requests, a colleague sees none of them", async () => {
    const mine = (await A().listScheduleChanges(T(), W.emp2.principal, {})).items;
    expect(mine.every((x) => x.employeeId === W.emp2.empId)).toBe(true);
    const team = (await A().listScheduleChanges(T(), W.mgr.principal, {})).items;
    expect(new Set(team.map((x) => x.employeeId))).toEqual(new Set([W.emp.empId, W.emp2.empId]));
  });
});

describe("HR sets shifts in bulk", () => {
  it("checks the file first, then assigns: employee_no, shift_code, effective_from", async () => {
    const p = await W.person("employee");
    const no = await W.empNo(p);
    const from = plus(today, 2);
    const csv = `employee_no,shift_code,effective_from\n${no},MID,${from}\nNOPE-1,MID,${from}\n${no},XX,${from}\n`;
    const dry = await A().importAssignments(T(), W.hr, { csv, dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, total: 3, imported: 1, rejected: 2 });
    expect(dry.rows.map((r) => r.errors[0])).toEqual(['employee_no: no employee has the number "NOPE-1"', 'shift_code: unknown shift "XX"']);
    expect((await A().listAssignments(T(), W.hr, p.empId)).items).toEqual([]);

    const ok = `employee_no,shift_code,effective_from\n${no},mid,${from}\n`;
    expect(await A().importAssignments(T(), W.hr, { csv: ok, dryRun: false })).toMatchObject({ imported: 1, rejected: 0 });
    expect((await A().listAssignments(T(), W.hr, p.empId)).items.map((x) => [x.shiftId, x.effectiveFrom])).toEqual([[mid, from]]);
    await expect(A().importAssignments(T(), W.emp.principal, { csv: ok, dryRun: true })).rejects.toMatchObject({ status: 403 });
  });

  it("the hire import takes shift_code (from the hire date unless shift_effective_from says otherwise)", async () => {
    const header = "employee_no,first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,shift_code,shift_effective_from";
    const tag = `S${Date.now().toString(36)}`;
    const csv = [
      header,
      `${tag}-1,Ana,Reyes,1990-01-02,F,ana.${tag}@example.test,2025-02-03,regular,MID,`,
      `${tag}-2,Ben,Cruz,1991-03-04,M,ben.${tag}@example.test,2025-02-03,regular,day,2025-03-01`,
      `${tag}-3,Cy,Lim,1992-05-06,M,cy.${tag}@example.test,2025-02-03,regular,NIGHTX,`,
    ].join("\n");
    const r = await ctx.services.imports.run(T(), W.hr, csv, { dryRun: false });
    expect(r).toMatchObject({ imported: 2, rejected: 1 });
    expect(r.rows[0]!.errors).toEqual(['shift_code: unknown shift "NIGHTX"']);
    const idOf = async (no: string) => (await ctx.admin.query(`SELECT id FROM employee WHERE tenant_id = $1 AND employee_no = $2`, [T(), no])).rows[0].id as string;
    expect((await A().listAssignments(T(), W.hr, await idOf(`${tag}-1`))).items.map((x) => [x.shiftId, x.effectiveFrom])).toEqual([[mid, "2025-02-03"]]);
    expect((await A().listAssignments(T(), W.hr, await idOf(`${tag}-2`))).items.map((x) => [x.shiftId, x.effectiveFrom])).toEqual([[day, "2025-03-01"]]);
  });
});
