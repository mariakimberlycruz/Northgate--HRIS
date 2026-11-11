import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, iso, type AttWorld } from "./attendance-helpers";

// Raw punches: the web clock, imports with dedupe and a dry run, the append-only rule, and who can see them.
let ctx: TestContext;
let W: AttWorld;
const A = () => ctx.services.attendance;
const T = () => W.T.tenantId;
const stored = async (empId: string) => (await ctx.admin.query(`SELECT direction, source, punched_at FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at, direction`, [T(), empId])).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "punch");
});
afterAll(() => ctx.close());

describe("the web clock", () => {
  it("records the server's time, alternates in and out, and ignores an accidental double click", async () => {
    const a = await A().punch(T(), W.emp.principal, {});
    expect(a).toMatchObject({ direction: "in", duplicate: false });
    expect(new Date(a.punchedAt).getTime()).toBeLessThanOrEqual(ctx.clock.now().getTime());
    const again = await A().punch(T(), W.emp.principal, {});
    expect(again).toMatchObject({ duplicate: true, id: a.id });
    ctx.clock.advance(5 * 60_000);
    const b = await A().punch(T(), W.emp.principal, {});
    expect(b).toMatchObject({ direction: "out", duplicate: false });
    ctx.clock.advance(5 * 60_000);
    const c = await A().punch(T(), W.emp.principal, { direction: "out" }); // explicit, and the same as the last: a second out is kept (it will show as incomplete)
    expect(c).toMatchObject({ direction: "out", duplicate: false });
    const rows = await stored(W.emp.empId);
    expect(rows.map((r) => [r.direction, r.source])).toEqual([["in", "web"], ["out", "web"], ["out", "web"]]);
  });

  it("only a person with an employee record may punch, and only their own", async () => {
    await expect(A().punch(T(), W.hr, {})).rejects.toMatchObject({ status: 403 });
    await expect(A().punch(T(), W.emp.principal, { direction: "sideways" as any })).rejects.toMatchObject({ status: 400 });
    await expect(A().punch(T(), W.emp.principal, { employeeId: W.emp2.empId } as any)).rejects.toMatchObject({ status: 400 });
  });

});

describe("imports", () => {
  it("a dry run reports what would happen and stores nothing", async () => {
    const no = await W.empNo(W.emp2);
    const rows = [
      { employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in" },
      { employeeNo: no, punchedAt: iso("2025-03-03", "17:00"), direction: "out" },
      { employeeNo: "EMP-999999", punchedAt: iso("2025-03-03", "08:00"), direction: "in" },
      { employeeNo: no, punchedAt: "yesterday", direction: "in" },
      { employeeNo: no, punchedAt: iso("2025-03-03", "09:00"), direction: "sideways" },
    ];
    const r = await A().importPunches(T(), W.hr, { rows, dryRun: true });
    expect(r).toMatchObject({ dryRun: true, total: 5, imported: 2, duplicates: 0 });
    expect(r.errors.map((e) => e.row)).toEqual([3, 4, 5]);
    expect(r.errors[0]!.message).toMatch(/employee/i);
    expect(await stored(W.emp2.empId)).toHaveLength(0);
  });

  it("stores the good rows and reports the bad ones without stopping", async () => {
    const no = await W.empNo(W.emp2);
    const far = new Date(ctx.clock.now().getTime() + 25 * 3600_000).toISOString();
    const rows = [
      { employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in", deviceId: "gate-1" },
      { employeeNo: no, punchedAt: iso("2025-03-03", "17:00"), direction: "out", deviceId: "gate-1" },
      { employeeNo: no, punchedAt: far, direction: "in" },
      { employeeNo: "EMP-999999", punchedAt: iso("2025-03-04", "08:00"), direction: "in" },
    ];
    const r = await A().importPunches(T(), W.hr, { rows });
    expect(r).toMatchObject({ dryRun: false, total: 4, imported: 2, duplicates: 0 });
    expect(r.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(r.errors[0]!.message).toMatch(/future/i);
    expect((await stored(W.emp2.empId)).map((x) => [x.direction, x.source])).toEqual([["in", "import"], ["out", "import"]]);
  });

  it("the same punch imported twice is stored once", async () => {
    const no = await W.empNo(W.emp2);
    const rows = [
      { employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in", deviceId: "gate-1" },
      { employeeNo: no, punchedAt: iso("2025-03-03", "17:00"), direction: "out", deviceId: "gate-1" },
      { employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in", deviceId: "gate-1" },
    ];
    const r = await A().importPunches(T(), W.hr, { rows });
    expect(r).toMatchObject({ imported: 0, duplicates: 3, errors: [] });
    expect(await stored(W.emp2.empId)).toHaveLength(2);
  });

  it("is limited to the people who manage attendance, and in size", async () => {
    await expect(A().importPunches(T(), W.emp.principal, { rows: [] })).rejects.toMatchObject({ status: 403 });
    await expect(A().importPunches(T(), W.mgr.principal, { rows: [] })).rejects.toMatchObject({ status: 403 });
    await expect(A().importPunches(T(), W.hr, { rows: "nope" as any })).rejects.toMatchObject({ status: 400 });
    const many = Array.from({ length: 5001 }, () => ({ employeeNo: "EMP-1", punchedAt: iso("2025-03-03", "08:00"), direction: "in" }));
    await expect(A().importPunches(T(), W.hr, { rows: many })).rejects.toMatchObject({ status: 400 });
  });

  it("queues a recompute for the days it touched, which the daily job then does", async () => {
    const pending = await ctx.admin.query(`SELECT count(*)::int AS n FROM attendance_recompute_request WHERE tenant_id = $1 AND employee_id = $2 AND status = 'pending'`, [T(), W.emp2.empId]);
    expect(pending.rows[0].n).toBeGreaterThan(0);
    await A().assignShift(T(), W.hr, W.emp2.empId, { shiftId: (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id, effectiveFrom: "2025-01-01" });
    const r = await A().runDaily(T(), "2025-06-01");
    expect(r.requests).toBeGreaterThan(0);
    const after = await ctx.admin.query(`SELECT count(*)::int AS n FROM attendance_recompute_request WHERE tenant_id = $1 AND employee_id = $2 AND status = 'pending'`, [T(), W.emp2.empId]);
    expect(after.rows[0].n).toBe(0);
    expect(await W.day(W.emp2, "2025-03-03")).toMatchObject({ status: "present", workedMinutes: 480 });
  });
});

describe("raw punches are never edited", () => {
  it("the database refuses update, delete and truncate for every role", async () => {
    const id = (await ctx.admin.query(`SELECT id FROM time_log WHERE tenant_id = $1 LIMIT 1`, [T()])).rows[0].id;
    await expect(ctx.admin.query(`UPDATE time_log SET direction = 'out' WHERE id = $1`, [id])).rejects.toThrow();
    await expect(ctx.admin.query(`DELETE FROM time_log WHERE id = $1`, [id])).rejects.toThrow();
    await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(`UPDATE time_log SET direction = 'out' WHERE id = $1`, [id]))).rejects.toThrow();
    await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(`DELETE FROM time_log WHERE id = $1`, [id]))).rejects.toThrow();
    await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(`TRUNCATE time_log`))).rejects.toThrow();
  });
});

describe("who sees the punches", () => {
  it("a person sees their own, a manager their team's, HR everyone's, and others are refused", async () => {
    await expect(A().listPunches(T(), W.emp.principal, W.emp.empId, { from: "2025-03-01", to: "2025-03-31" })).resolves.toHaveProperty("punches");
    await expect(A().listPunches(T(), W.emp.principal, W.emp2.empId, { from: "2025-03-01", to: "2025-03-31" })).rejects.toMatchObject({ status: 403 });
    const p = await A().listPunches(T(), W.mgr.principal, W.emp2.empId, { from: "2025-03-01", to: "2025-03-31" });
    expect(p.punches.map((x) => [x.direction, x.source])).toEqual([["in", "import"], ["out", "import"]]);
    await A().listPunches(T(), W.hr, W.emp2.empId, { from: "2025-03-01", to: "2025-03-31" });
    await A().listPunches(T(), W.S.auditor.principal, W.emp2.empId, { from: "2025-03-01", to: "2025-03-31" });
    const outsider = await W.person("employee");
    await expect(A().listPunches(T(), W.mgr.principal, outsider.empId, { from: "2025-03-01", to: "2025-03-31" })).rejects.toMatchObject({ status: 403 });
    await expect(A().listPunches(T(), W.hr, W.emp2.empId, { from: "2025-03-31", to: "2025-03-01" })).rejects.toMatchObject({ status: 400 });
    await expect(A().listPunches(T(), W.hr, "not-a-uuid", { from: "2025-03-01", to: "2025-03-31" })).rejects.toMatchObject({ status: 404 });
  });

  it("another tenant sees nothing of them", async () => {
    const other = await attWorld(ctx, "punchother");
    await expect(A().listPunches(other.T.tenantId, other.hr, W.emp2.empId, { from: "2025-03-01", to: "2025-03-31" })).rejects.toMatchObject({ status: 404 });
  });
});
