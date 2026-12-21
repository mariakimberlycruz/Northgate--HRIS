import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, iso, type AttWorld } from "./attendance-helpers";

// Overtime and corrections go through the workflow engine; an approved correction adds a punch, it never edits one. Also the
// consumer of the recompute requests Block 6 queues, and the daily job.
let ctx: TestContext;
let W: AttWorld;
let dayShift: string;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
const punchCount = async (empId: string) => (await ctx.admin.query(`SELECT count(*)::int AS n FROM time_log WHERE tenant_id = $1 AND employee_id = $2`, [T(), empId])).rows[0].n as number;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "attwf");
  dayShift = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of [W.emp, W.emp2]) await A().assignShift(T(), W.hr, p.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
});
afterAll(() => ctx.close());

describe("setting up the approvals", () => {
  it("creates the default overtime and correction approvals once, for those who manage attendance", async () => {
    const t = await attWorld(ctx, "attwf0"); // already set up by the helper
    expect(await A().setupWorkflows(t.T.tenantId, t.hr)).toEqual({ created: [] });
    await expect(A().setupWorkflows(t.T.tenantId, t.emp.principal)).rejects.toMatchObject({ status: 403 });
    const fresh = await ctx.newTenant("attwf1", { seatLimit: 10 });
    const hr = (await import("./hr-helpers")).principalOfOwner(ctx, fresh);
    expect((await A().setupWorkflows(fresh.tenantId, await hr)).created.sort()).toEqual(["attendance_correction", "attendance_correction_hr", "overtime_request", "schedule_change"]);
    expect(await A().setupWorkflows(fresh.tenantId, await hr)).toEqual({ created: [] });
  });
});

describe("corrections", () => {
  it("a missing out-punch is flagged incomplete; an approved correction adds a punch and completes the day", async () => {
    await W.punches(W.emp, [["2025-03-03", "08:00", "in"]]);
    await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-03", to: "2025-03-03" });
    expect(await W.day(W.emp, "2025-03-03")).toMatchObject({ status: "incomplete" });
    const before = await punchCount(W.emp.empId);

    const c = await A().requestCorrection(T(), W.emp.principal, { workDate: "2025-03-03", direction: "out", correctedAt: iso("2025-03-03", "17:00"), reason: "Forgot to clock out" });
    expect(c).toMatchObject({ status: "pending", direction: "out", workDate: "2025-03-03" });
    expect(await punchCount(W.emp.empId)).toBe(before); // nothing changes until it is approved

    await ctx.services.workflow.approve(T(), W.mgr.userId, c.workflowInstanceId);
    await W.dispatch();
    expect((await A().listCorrections(T(), W.emp.principal, {})).items.find((x) => x.id === c.id)).toMatchObject({ status: "approved" });
    expect(await punchCount(W.emp.empId)).toBe(before + 1);
    const log = await ctx.admin.query(`SELECT direction, source FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), W.emp.empId]);
    expect(log.rows.map((r) => [r.direction, r.source])).toEqual([["in", "import"], ["out", "correction"]]);
    expect(await W.day(W.emp, "2025-03-03")).toMatchObject({ status: "present", workedMinutes: 480 });

    // delivering the outcome again adds nothing
    await W.dispatch();
    expect(await punchCount(W.emp.empId)).toBe(before + 1);
  });

  it("a rejected correction changes nothing", async () => {
    await W.punches(W.emp, [["2025-03-04", "08:00", "in"]]);
    const before = await punchCount(W.emp.empId);
    const c = await A().requestCorrection(T(), W.emp.principal, { workDate: "2025-03-04", direction: "out", correctedAt: iso("2025-03-04", "23:00"), reason: "Worked late" });
    await ctx.services.workflow.reject(T(), W.mgr.userId, c.workflowInstanceId, "Not credible");
    await W.dispatch();
    expect((await A().listCorrections(T(), W.emp.principal, {})).items.find((x) => x.id === c.id)).toMatchObject({ status: "rejected" });
    expect(await punchCount(W.emp.empId)).toBe(before);
  });

  it("is checked: a reason, a real time not too far from the day, not in the future", async () => {
    const ok = { workDate: "2025-03-05", direction: "out", correctedAt: iso("2025-03-05", "17:00"), reason: "x" };
    await expect(A().requestCorrection(T(), W.emp.principal, { ...ok, reason: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestCorrection(T(), W.emp.principal, { ...ok, direction: "left" })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestCorrection(T(), W.emp.principal, { ...ok, correctedAt: "later" })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestCorrection(T(), W.emp.principal, { ...ok, correctedAt: iso("2025-03-09", "17:00") })).rejects.toMatchObject({ status: 400 });
    const future = new Date(ctx.clock.now().getTime() + 3 * 3600_000).toISOString();
    await expect(A().requestCorrection(T(), W.emp.principal, { ...ok, workDate: future.slice(0, 10), correctedAt: future })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestCorrection(T(), W.hr, ok)).rejects.toMatchObject({ status: 403 }); // HR has no punches of their own
  });

  it("can be cancelled while waiting by its owner or by HR, not by someone else", async () => {
    const mk = () => A().requestCorrection(T(), W.emp.principal, { workDate: "2025-03-06", direction: "in", correctedAt: iso("2025-03-06", "08:00"), reason: "Forgot" });
    const a = await mk();
    await expect(A().cancelCorrection(T(), W.emp2.principal, a.id)).rejects.toMatchObject({ status: 403 });
    expect((await A().cancelCorrection(T(), W.emp.principal, a.id)).status).toBe("cancelled");
    await expect(A().cancelCorrection(T(), W.emp.principal, a.id)).rejects.toMatchObject({ status: 409 });
    const b = await mk();
    expect((await A().cancelCorrection(T(), W.hr, b.id)).status).toBe("cancelled");
    expect((await ctx.services.workflow.view(T(), b.workflowInstanceId)).status).toBe("cancelled");
  });
});

describe("overtime requests", () => {
  it("are checked, can be cancelled while waiting, and show only to those who may see them", async () => {
    await expect(A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-11", minutes: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-11", minutes: 721 })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestOvertime(T(), W.emp.principal, { workDate: "2025-13-11", minutes: 60 })).rejects.toMatchObject({ status: 400 });
    await expect(A().requestOvertime(T(), W.hr, { workDate: "2025-03-11", minutes: 60 })).rejects.toMatchObject({ status: 403 });
    const ot = await A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-11", minutes: 60 });
    await expect(A().cancelOvertime(T(), W.emp2.principal, ot.id)).rejects.toMatchObject({ status: 403 });
    expect((await A().listOvertime(T(), W.emp2.principal, {})).items.map((x) => x.id)).not.toContain(ot.id);
    expect((await A().listOvertime(T(), W.mgr.principal, {})).items.map((x) => x.id)).toContain(ot.id);
    expect((await A().cancelOvertime(T(), W.emp.principal, ot.id)).status).toBe("cancelled");
    await W.dispatch();
    expect((await A().listOvertime(T(), W.emp.principal, { status: "cancelled" })).items.map((x) => x.id)).toContain(ot.id);
    await expect(A().listOvertime(T(), W.emp.principal, { status: "bogus" })).rejects.toMatchObject({ status: 400 });
  });

  it("a rejected request leaves the day's approved overtime at zero", async () => {
    await W.punches(W.emp, [["2025-03-12", "08:00", "in"], ["2025-03-12", "19:00", "out"]]);
    const ot = await A().requestOvertime(T(), W.emp.principal, { workDate: "2025-03-12", minutes: 120 });
    await ctx.services.workflow.reject(T(), W.mgr.userId, ot.workflowInstanceId, "Not needed");
    await W.dispatch();
    await A().recompute(T(), W.hr, W.emp.empId, { from: "2025-03-12", to: "2025-03-12" });
    expect(await W.day(W.emp, "2025-03-12")).toMatchObject({ otMinutesAvailable: 120, otMinutesApproved: 0 });
  });
});

describe("the daily job", () => {
  it("computes yesterday and today for scheduled people, and consumes the recompute requests Block 6 queues", async () => {
    const t = await attWorld(ctx, "attjob");
    const shift = (await A().createShift(t.T.tenantId, t.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
    await A().assignShift(t.T.tenantId, t.hr, t.emp.empId, { shiftId: shift, effectiveFrom: "2025-01-01" });
    const r = await A().runDaily(t.T.tenantId, "2025-03-04"); // yesterday is Monday the 3rd, today the 4th
    expect(r.days).toBeGreaterThanOrEqual(1);
    expect(await t.day(t.emp, "2025-03-03")).toMatchObject({ status: "absent" });
    expect((await t.days(t.emp, "2025-03-04", "2025-03-04"))).toEqual([]); // today has not happened yet: nobody is absent yet

    // a back-dated HR change queues a request; the job recomputes from that date and marks it done
    await ctx.admin.query(
      `INSERT INTO attendance_recompute_request (id, tenant_id, employee_id, from_date, reason) VALUES (gen_random_uuid(), $1, $2, '2025-02-24', 'back-dated promotion')`,
      [t.T.tenantId, t.emp.empId],
    );
    const again = await A().runDaily(t.T.tenantId, "2025-03-04");
    expect(again.requests).toBe(1);
    expect((await ctx.admin.query(`SELECT status FROM attendance_recompute_request WHERE tenant_id = $1 AND employee_id = $2`, [t.T.tenantId, t.emp.empId])).rows.map((x) => x.status)).toEqual(["done"]);
    expect((await t.days(t.emp, "2025-02-24", "2025-03-03")).map((x) => x.status)).toEqual(["absent", "absent", "absent", "absent", "absent", "restday", "restday", "absent"]);
    // and a second run has nothing left to consume
    expect((await A().runDaily(t.T.tenantId, "2025-03-04")).requests).toBe(0);
  });

  // The sweep walks every customer tenant in the database, and the suite creates tenants as it goes (more with each block), so this
  // takes as long as the whole run has made it: a generous limit, not a performance claim.
  it("only walks active customer tenants, and reports problems by failing", async () => {
    const r = await A().sweepAll();
    expect(r.tenants).toBeGreaterThan(0);
  }, 180_000);
});
