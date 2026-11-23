import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDate } from "@northgate/platform-hr";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import type { Person } from "./leave-helpers";

// D276: HR changes the schedule of a whole team at once (a department, a branch, or a manager's direct reports), with a check first.
//   from: a new regular shift from a date (as "Assign a shift", one per person; the shift before it ends the day before).
//   days: a list of days (a whole month, day 1 to day 31), each with a shift or a day off, written as one-day roster changes. After the
//         last day everyone is back on their usual shift. Days a person already has changed (an approved swap) are kept unless HR asks to
//         replace them.
let ctx: TestContext;
let W: AttWorld;
let day: string;
let night: string;
let today: string;
let dept: string;
let otherDept: string;
let ops1: Person;
let ops2: Person;
let ops3: Person;
let outsider: Person;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const on = async (empId: string, date: string) => (await A().schedule(T(), W.hr, empId, { from: date, to: date })).days[0]!;
const assignmentsOf = async (empId: string) => (await A().listAssignments(T(), W.hr, empId)).items.map((x) => [x.shiftId, x.effectiveFrom, x.effectiveTo]);

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "teamsched");
  today = businessDate(ctx.clock.now());
  dept = (await ctx.services.org.create(T(), W.S.owner.principal, "department", { code: "OPS", name: "Operations" })).id as string;
  otherDept = (await ctx.services.org.create(T(), W.S.owner.principal, "department", { code: "FIN", name: "Finance" })).id as string;
  day = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  night = (await A().createShift(T(), W.hr, { code: "NIGHT", name: "Night", kind: "fixed", start: "22:00", end: "06:00", breakMinutes: 60 })).id;
  ops1 = await W.person("employee", { departmentId: dept, managerEmployeeId: W.mgr.empId });
  ops2 = await W.person("employee", { departmentId: dept, managerEmployeeId: W.mgr.empId });
  ops3 = await W.person("employee", { departmentId: dept });
  outsider = await W.person("employee", { departmentId: otherDept });
  for (const p of [ops1, ops2, ops3, outsider]) await A().assignShift(T(), W.hr, p.empId, { shiftId: day, effectiveFrom: "2025-01-01" });
});
afterAll(() => ctx.close());

describe("who is in the team", () => {
  it("a department: its current people, and no one else", async () => {
    const r = await A().teamSchedule(T(), W.hr, { team: { by: "department", id: dept }, mode: "from", shiftId: night, effectiveFrom: plus(today, 40), dryRun: true });
    expect(r.people.map((p) => p.employeeId).sort()).toEqual([ops1.empId, ops2.empId, ops3.empId].sort());
    expect(r).toMatchObject({ dryRun: true, total: 3, changed: 3, skipped: 0 });
    // a check keeps nothing
    expect(await assignmentsOf(ops1.empId)).toEqual([[day, "2025-01-01", null]]);
  });

  it("a manager's direct reports", async () => {
    const r = await A().teamSchedule(T(), W.hr, { team: { by: "manager", id: W.mgr.empId }, mode: "from", shiftId: night, effectiveFrom: plus(today, 40), dryRun: true });
    expect(r.people.map((p) => p.employeeId).sort()).toEqual([W.emp.empId, W.emp2.empId, ops1.empId, ops2.empId].sort());
  });

  it("an unknown team is refused", async () => {
    await expect(A().teamSchedule(T(), W.hr, { team: { by: "department", id: "00000000-0000-4000-8000-000000000000" }, mode: "from", shiftId: night, effectiveFrom: plus(today, 40) })).rejects.toMatchObject({ status: 404 });
  });

  it("only someone who manages attendance may do it", async () => {
    await expect(A().teamSchedule(T(), ops1.principal, { team: { by: "department", id: dept }, mode: "from", shiftId: night, effectiveFrom: plus(today, 40) })).rejects.toMatchObject({ status: 403 });
  });
});

describe("a new regular shift for the team from a date", () => {
  it("each person's old shift ends the day before; people left out keep theirs", async () => {
    const from = plus(today, 14);
    const r = await A().teamSchedule(T(), W.hr, { team: { by: "department", id: dept }, mode: "from", shiftId: night, effectiveFrom: from, exclude: [ops3.empId] });
    expect(r).toMatchObject({ dryRun: false, total: 3, changed: 2, skipped: 1 });
    expect(r.people.find((p) => p.employeeId === ops3.empId)).toMatchObject({ outcome: "skipped", note: "left out" });
    for (const p of [ops1, ops2]) expect(await assignmentsOf(p.empId)).toEqual([[day, "2025-01-01", plus(from, -1)], [night, from, null]]);
    expect(await assignmentsOf(ops3.empId)).toEqual([[day, "2025-01-01", null]]);
    expect(await assignmentsOf(outsider.empId)).toEqual([[day, "2025-01-01", null]]);
    // the night shift runs past midnight
    expect(await on(ops1.empId, plus(from, 1))).toMatchObject({ shiftCode: "NIGHT", start: "22:00", end: "06:00" });
  });

  it("a person who already has a later change planned is skipped with the reason, the others still change", async () => {
    const p = await W.person("employee", { departmentId: otherDept });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: day, effectiveFrom: "2025-01-01" });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: night, effectiveFrom: plus(today, 60) });
    const r = await A().teamSchedule(T(), W.hr, { team: { by: "department", id: otherDept }, mode: "from", shiftId: night, effectiveFrom: plus(today, 30) });
    expect(r.people.find((x) => x.employeeId === p.empId)).toMatchObject({ outcome: "skipped" });
    expect(r.people.find((x) => x.employeeId === outsider.empId)).toMatchObject({ outcome: "changed" });
  });
});

describe("editing a shift (D277)", () => {
  it("changes its hours and rest days for everyone on it; the code stays; the change is audited", async () => {
    const s = await A().createShift(T(), W.hr, { code: "EVE", name: "Evening", kind: "fixed", start: "14:00", end: "23:00", breakMinutes: 60 });
    const p = await W.person("employee");
    await A().assignShift(T(), W.hr, p.empId, { shiftId: s.id, effectiveFrom: "2025-01-01" });
    const d = plus(today, 70);
    const r = await A().updateShift(T(), W.hr, s.id, { name: "Late evening", kind: "fixed", start: "15:00", end: "00:00", breakMinutes: 60, graceMinutes: 10, restDays: [] });
    expect(r).toEqual({ id: s.id, code: "EVE" });
    const listed = (await A().listShifts(T(), W.hr)).items.find((x) => x["id"] === s.id)!;
    expect(listed).toMatchObject({ code: "EVE", name: "Late evening", start: "15:00", end: "00:00", graceMinutes: 10, restDays: null, active: true });
    if (!(await on(p.empId, d)).restDay) expect(await on(p.empId, d)).toMatchObject({ start: "15:00", end: "00:00" });
    const audit = (await ctx.admin.query(`SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'shift.update' AND entity_id = $2`, [T(), s.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].before).toMatchObject({ name: "Evening", start: "14:00" });
  });

  it("can be switched off (out of the pickers), refuses bad hours, and only for someone who manages attendance", async () => {
    const s = await A().createShift(T(), W.hr, { code: "OLD", name: "Old", kind: "fixed", start: "07:00", end: "16:00", breakMinutes: 60 });
    const base = { name: "Old", kind: "fixed", start: "07:00", end: "16:00", breakMinutes: 60 };
    await A().updateShift(T(), W.hr, s.id, { ...base, active: false });
    expect((await A().listShifts(T(), W.hr)).items.find((x) => x["id"] === s.id)).toMatchObject({ active: false });
    await expect(A().updateShift(T(), W.hr, s.id, { ...base, end: "07:00" })).rejects.toMatchObject({ status: 400 });
    await expect(A().updateShift(T(), W.hr, s.id, { ...base, code: "NEW" })).rejects.toMatchObject({ status: 400 });
    await expect(A().updateShift(T(), ops1.principal, s.id, base)).rejects.toMatchObject({ status: 403 });
    await expect(A().updateShift(T(), W.hr, "00000000-0000-4000-8000-000000000000", base)).rejects.toMatchObject({ status: 404 });
  });
});

describe("a whole month, day by day", () => {
  const month = () => {
    // a 31-day list, starting 100 days from now: night on every day except every 7th (a day off)
    const first = plus(today, 100);
    return Array.from({ length: 31 }, (_, i) => ({ date: plus(first, i), shiftId: i % 7 === 6 ? null : night }));
  };

  it("each day gets its shift or day off, and after the last day everyone is back on their usual shift", async () => {
    const days = month();
    const team = await W.person("manager");
    const a = await W.person("employee", { managerEmployeeId: team.empId });
    const b = await W.person("employee", { managerEmployeeId: team.empId });
    for (const p of [a, b]) await A().assignShift(T(), W.hr, p.empId, { shiftId: day, effectiveFrom: "2025-01-01" });

    const check = await A().teamSchedule(T(), W.hr, { team: { by: "manager", id: team.empId }, mode: "days", days, dryRun: true });
    expect(check).toMatchObject({ dryRun: true, total: 2, changed: 2 });
    expect((await on(a.empId, days[0]!.date)).shiftCode).toBe("DAY");

    const r = await A().teamSchedule(T(), W.hr, { team: { by: "manager", id: team.empId }, mode: "days", days });
    expect(r).toMatchObject({ dryRun: false, total: 2, changed: 2, skipped: 0 });
    for (const p of [a, b]) {
      expect(await on(p.empId, days[0]!.date)).toMatchObject({ shiftCode: "NIGHT", restDay: false, source: "roster" });
      expect(await on(p.empId, days[6]!.date)).toMatchObject({ shiftCode: null, restDay: true, source: "roster" });
      expect(await on(p.empId, days[30]!.date)).toMatchObject({ shiftCode: "NIGHT", source: "roster" });
      expect(await on(p.empId, plus(days[30]!.date, 1))).toMatchObject({ source: "assignment" }); // back on the usual shift
      expect(await assignmentsOf(p.empId)).toEqual([[day, "2025-01-01", null]]); // the regular shift is untouched
    }
  });

  it("keeps a day a person already has changed, unless HR asks to replace it", async () => {
    const days = month();
    const team = await W.person("manager");
    const a = await W.person("employee", { managerEmployeeId: team.empId });
    await A().assignShift(T(), W.hr, a.empId, { shiftId: day, effectiveFrom: "2025-01-01" });
    await A().setRoster(T(), W.hr, a.empId, { workDate: days[2]!.date, shiftId: null }); // an approved day off

    const kept = await A().teamSchedule(T(), W.hr, { team: { by: "manager", id: team.empId }, mode: "days", days });
    expect(kept.people[0]).toMatchObject({ outcome: "changed", keptDays: [days[2]!.date] });
    expect(await on(a.empId, days[2]!.date)).toMatchObject({ restDay: true, source: "roster" });

    await A().teamSchedule(T(), W.hr, { team: { by: "manager", id: team.empId }, mode: "days", days, replaceExisting: true });
    expect(await on(a.empId, days[2]!.date)).toMatchObject({ shiftCode: "NIGHT", restDay: false });
  });

  it("refuses a list with the same day twice, more than 62 days, or an unknown shift", async () => {
    const t = { by: "department" as const, id: dept };
    const d = plus(today, 200);
    await expect(A().teamSchedule(T(), W.hr, { team: t, mode: "days", days: [{ date: d, shiftId: night }, { date: d, shiftId: null }] })).rejects.toMatchObject({ status: 400 });
    await expect(A().teamSchedule(T(), W.hr, { team: t, mode: "days", days: Array.from({ length: 63 }, (_, i) => ({ date: plus(d, i), shiftId: night })) })).rejects.toMatchObject({ status: 400 });
    await expect(A().teamSchedule(T(), W.hr, { team: t, mode: "days", days: [{ date: d, shiftId: "00000000-0000-4000-8000-000000000000" }] })).rejects.toMatchObject({ status: 404 });
  });

  it("writes one audit entry per person changed, in the same transaction", async () => {
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'roster_entry.team_set'`, [T()])).rows[0].n as number;
    const days = month().map((x) => ({ ...x, date: plus(x.date, 40) }));
    const r = await A().teamSchedule(T(), W.hr, { team: { by: "department", id: dept }, mode: "days", days });
    const after = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'roster_entry.team_set'`, [T()])).rows[0].n as number;
    expect(after - before).toBe(r.changed);
  });
});
