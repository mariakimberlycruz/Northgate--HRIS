import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDate } from "@northgate/platform-hr";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, iso, type AttWorld } from "./attendance-helpers";

// D343: punch corrections of chosen employment types (OJT trainees by default) go to HR, and HR can fix a time card directly (add punches, take
// wrong ones out of the hours). Both are company settings. Synthetic data only.
let ctx: TestContext;
let W: AttWorld;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
// a recent weekday: HR fixes only days within the company's limit
let day = "";
const weekdayOnOrBefore = (d: string) => {
  let t = Date.parse(`${d}T00:00:00Z`);
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

beforeAll(async () => {
  ctx = await createTestContext();
  day = weekdayOnOrBefore(new Date(Date.parse(`${businessDate(ctx.clock.now())}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10));
  W = await attWorld(ctx, "d342");
  const shift = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of [W.emp, W.emp2]) await A().assignShift(T(), W.hr, p.empId, { shiftId: shift, effectiveFrom: "2025-01-01" });
});
afterAll(() => ctx.close());

const ask = (p: typeof W.emp, d: string, dir: "in" | "out", time: string) => A().requestCorrection(T(), p.principal, { workDate: d, direction: dir, correctedAt: iso(d, time), reason: "Forgot to clock" });
const approverOf = async (instanceId: string) =>
  (await ctx.admin.query(`SELECT a.assignee_user_id FROM workflow_task a WHERE a.instance_id = $1 AND a.status = 'pending'`, [instanceId])).rows.map((r) => r.assignee_user_id as string);

describe("corrections routed to HR by employment type", () => {
  it("an OJT trainee's correction goes to HR, a regular employee's to the manager, and the setting changes it", async () => {
    const ojt = await W.person("employee", { employmentType: "ojt", managerEmployeeId: W.mgr.empId });
    const reg = await W.person("employee", { employmentType: "regular", managerEmployeeId: W.mgr.empId });
    const a = await ask(ojt, day, "in", "08:00");
    const b = await ask(reg, day, "in", "08:00");
    expect(await approverOf(a.workflowInstanceId)).toContain(W.S.hr.user.userId);
    expect(await approverOf(a.workflowInstanceId)).not.toContain(W.mgr.userId);
    expect(await approverOf(b.workflowInstanceId)).toEqual([W.mgr.userId]);
    expect((await ctx.admin.query(`SELECT definition_key FROM workflow_instance WHERE id = $1`, [a.workflowInstanceId])).rows[0].definition_key).toBe("attendance_correction_hr");

    // HR approves it and the punch lands, like any other correction
    await ctx.services.workflow.approve(T(), W.S.hr.user.userId, a.workflowInstanceId);
    await W.dispatch();
    expect((await A().listCorrections(T(), ojt.principal, {})).items.find((x) => x.id === a.id)).toMatchObject({ status: "approved" });

    // turned off for OJT: the usual approval; turned on for regular: HR
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { correctionHrTypes: ["regular"] });
    const c = await ask(ojt, "2025-03-04", "in", "08:00");
    const d = await ask(reg, "2025-03-04", "in", "08:00");
    expect(await approverOf(c.workflowInstanceId)).toEqual([W.mgr.userId]);
    expect(await approverOf(d.workflowInstanceId)).toContain(W.S.hr.user.userId);
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { correctionHrTypes: [] });
    const e = await ask(reg, "2025-03-05", "in", "08:00");
    expect(await approverOf(e.workflowInstanceId)).toEqual([W.mgr.userId]);
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { correctionHrTypes: ["ojt"] });
  });
});

describe("HR fixes a time card directly", () => {
  it("adds the missing out punch and the day completes; only HR may, a reason is required", async () => {
    const p = await W.person("employee", { employmentType: "ojt" });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: (await A().listShifts(T(), W.hr)).items[0]!.id, effectiveFrom: "2025-01-01" });
    await W.punches(p, [[day, "08:00", "in"]]);
    await A().recompute(T(), W.hr, p.empId, { from: day, to: day });
    expect(await W.day(p, day)).toMatchObject({ status: "incomplete" });

    await expect(A().fixPunches(T(), p.principal, p.empId, { reason: "mine", add: [{ direction: "out", punchedAt: iso(day, "17:00") }] })).rejects.toMatchObject({ status: 403 });
    await expect(A().fixPunches(T(), W.hr, p.empId, { add: [{ direction: "out", punchedAt: iso(day, "17:00") }] })).rejects.toMatchObject({ status: 400 });
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "nothing" })).rejects.toMatchObject({ status: 400 });

    const r = await A().fixPunches(T(), W.hr, p.empId, { reason: "Trainee forgot to scan out", add: [{ direction: "out", punchedAt: iso(day, "17:00") }] });
    expect(r.added).toHaveLength(1);
    expect(await W.day(p, day)).toMatchObject({ status: "present", workedMinutes: 480 });
    const log = await ctx.admin.query(`SELECT source FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND direction = 'out'`, [T(), p.empId]);
    expect(log.rows.map((x) => x.source)).toEqual(["manual"]);
    const audit = await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'time_log.hr_fix'`, [T()]);
    expect(audit.rows[0].after).toMatchObject({ reason: "Trainee forgot to scan out", added: 1, voided: 0 });
    // the same out again is refused, not stored twice
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "again", add: [{ direction: "out", punchedAt: iso(day, "17:00") }] })).rejects.toMatchObject({ status: 409, code: "duplicate_punch" });
  });

  it("takes a wrong punch out of the hours without deleting it, and shows it as removed", async () => {
    const p = await W.person("employee", { employmentType: "ojt" });
    await A().assignShift(T(), W.hr, p.empId, { shiftId: (await A().listShifts(T(), W.hr)).items[0]!.id, effectiveFrom: "2025-01-01" });
    await W.punches(p, [[day, "06:00", "in"], [day, "08:00", "in"], [day, "17:00", "out"]]); // a stray early scan
    await A().recompute(T(), W.hr, p.empId, { from: day, to: day });
    const entries = async () => (await A().timeEntries(T(), W.hr, p.empId, { from: day, to: day })).days.find((d) => d.date === day)!;
    expect((await entries()).timeIn).toBe(`${new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)}T22:00:00.000Z`); // the stray 06:00 counts as the time in
    const wrong = (await A().listPunches(T(), W.hr, p.empId, { from: day, to: day })).punches.find((x) => String(x["punchedAt"]).startsWith(`${new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)}T22:00`))!;
    await A().fixPunches(T(), W.hr, p.empId, { reason: "Scanned in by mistake while passing", void: [wrong["id"] as string] });
    expect((await entries()).timeIn).toBe(`${day}T00:00:00.000Z`); // now 08:00
    const listed = (await A().listPunches(T(), W.hr, p.empId, { from: day, to: day })).punches.find((x) => x["id"] === wrong["id"])!;
    expect(listed).toMatchObject({ voided: true, voidReason: "Scanned in by mistake while passing" });
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM time_log WHERE id = $1`, [wrong["id"]])).rows[0].n).toBe(1); // never deleted
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "twice", void: [wrong["id"] as string] })).rejects.toMatchObject({ status: 409, code: "already_removed" });
    // a punch of someone else cannot be removed through this person
    const other = (await A().listPunches(T(), W.hr, W.emp.empId, { from: "2025-01-01", to: "2025-12-31" })).punches[0];
    if (other) await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "not theirs", void: [other["id"] as string] })).rejects.toMatchObject({ status: 404 });
    // the database itself refuses a change to the void
    await expect(ctx.admin.query(`DELETE FROM time_log_void WHERE tenant_id = $1`, [T()])).rejects.toThrow(/append-only/);
  });

  it("follows the company settings: off, and how far back; and a locked day is refused", async () => {
    const p = await W.person("employee", { employmentType: "ojt" });
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { hrPunchEntry: false });
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "off", add: [{ direction: "in", punchedAt: iso(day, "08:00") }] })).rejects.toMatchObject({ status: 409, code: "hr_entry_off" });
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { hrPunchEntry: true });
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "old", add: [{ direction: "in", punchedAt: iso("2025-03-03", "08:00") }] })).rejects.toMatchObject({ status: 409, code: "too_old" });
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { hrPunchMaxDaysBack: 30 });
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "old", add: [{ direction: "in", punchedAt: iso(day, "08:00") }] })).resolves.toBeDefined(); // inside the new limit
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { hrPunchMaxDaysBack: 366 });
    // a day payroll has locked
    await W.punches(p, [[day, "08:00", "in"], [day, "17:00", "out"]]);
    await A().recompute(T(), W.hr, p.empId, { from: day, to: day });
    await ctx.admin.query(`UPDATE attendance_day SET locked_at = now() WHERE tenant_id = $1 AND employee_id = $2`, [T(), p.empId]);
    const manual = async () => (await ctx.admin.query(`SELECT count(*)::int AS n FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND source = 'manual'`, [T(), p.empId])).rows[0].n as number;
    const before = await manual();
    await expect(A().fixPunches(T(), W.hr, p.empId, { reason: "locked", add: [{ direction: "out", punchedAt: iso(day, "18:00") }] })).rejects.toMatchObject({ status: 409, code: "day_locked" });
    expect(await manual()).toBe(before); // rolled back
  });
});
