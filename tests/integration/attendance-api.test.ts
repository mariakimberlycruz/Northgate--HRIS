import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "./harness";
import { attWorld, iso, type AttWorld } from "./attendance-helpers";

// The attendance HTTP surface, end to end.
let ctx: TestContext;
let W: AttWorld;
let shiftId: string;
const tok: Record<string, string> = {};
const api = (method: string, path: string, who: string | null, body?: unknown) =>
  ctx.http(method, path, { ...(who ? { token: tok[who]! } : {}), ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "attapi");
  const login = async (who: string, email: string) => (tok[who] = (await ctx.signIn(W.T, { email, password: PASSWORD })).accessToken);
  await login("hr", W.S.hr.user.email);
  await login("emp", W.emp.email);
  await login("emp2", W.emp2.email);
  await login("mgr", W.mgr.email);
});
afterAll(() => ctx.close());

describe("attendance over HTTP", () => {
  it("HR sets up shifts and assignments; nobody else may; bodies are checked", async () => {
    expect((await api("POST", "/v1/attendance/shifts", null, {})).status).toBe(401);
    expect((await api("POST", "/v1/attendance/shifts", "emp", { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00" })).status).toBe(403);
    expect((await api("POST", "/v1/attendance/shifts", "hr", { code: "DAY", name: "Day", kind: "fixed", start: "8", end: "17:00" })).status).toBe(400);
    expect((await api("POST", "/v1/attendance/shifts", "hr", { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60, graceMinutes: 5, surprise: 1 })).status).toBe(400);
    const s = await api("POST", "/v1/attendance/shifts", "hr", { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60, graceMinutes: 5 });
    expect(s.status).toBe(201);
    shiftId = s.body.id;
    expect((await api("GET", "/v1/attendance/shifts", "emp")).body.items).toHaveLength(1);
    const a = await api("POST", `/v1/attendance/employees/${W.emp.empId}/assignments`, "hr", { shiftId, effectiveFrom: "2025-01-01" });
    expect(a.status).toBe(201);
    expect((await api("POST", `/v1/attendance/employees/${W.emp.empId}/assignments`, "emp", { shiftId, effectiveFrom: "2025-01-01" })).status).toBe(403);
    expect((await api("GET", `/v1/attendance/employees/${W.emp.empId}/assignments`, "emp")).body.items).toHaveLength(1);
    expect((await api("GET", `/v1/attendance/employees/${W.emp.empId}/assignments`, "emp2")).status).toBe(403);
    expect((await api("PUT", `/v1/attendance/employees/${W.emp.empId}/roster`, "hr", { workDate: "2025-03-12", shiftId: null })).status).toBe(200);
    expect((await api("PUT", `/v1/attendance/employees/${W.emp.empId}/roster`, "hr", { workDate: "2025-03-12" })).status).toBe(400);
    expect((await api("GET", "/v1/attendance/settings", "hr")).body).toMatchObject({ ndStart: "22:00", ndEnd: "06:00" });
    expect((await api("PUT", "/v1/attendance/settings", "emp", { ndStart: "22:00", ndEnd: "06:00" })).status).toBe(403);
    expect((await api("PUT", "/v1/attendance/settings", "hr", { ndStart: "22:00", ndEnd: "06:00" })).status).toBe(200);
  });

  it("an employee punches, an import adds device punches, and the day is computed", async () => {
    const noLoc = await api("POST", "/v1/attendance/punches", "emp", {});
    expect(noLoc.status).toBe(400);
    expect(noLoc.body).toMatchObject({ code: "location_required" });
    const p = await api("POST", "/v1/attendance/punches", "emp", { location: { latitude: 14.5995, longitude: 120.9842, accuracyM: 10 } });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ direction: "in", duplicate: false });
    expect((await api("POST", "/v1/attendance/punches", "emp", { direction: "x", location: { latitude: 14.5995, longitude: 120.9842 } })).status).toBe(400);

    const no = await W.empNo(W.emp);
    const dry = await api("POST", "/v1/attendance/punches/import", "hr", { dryRun: true, rows: [{ employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in" }, { employeeNo: "NOPE", punchedAt: iso("2025-03-03", "09:00"), direction: "in" }] });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ dryRun: true, total: 2, imported: 1 });
    expect(dry.body.errors).toHaveLength(1);
    const real = await api("POST", "/v1/attendance/punches/import", "hr", { rows: [{ employeeNo: no, punchedAt: iso("2025-03-03", "08:00"), direction: "in" }, { employeeNo: no, punchedAt: iso("2025-03-03", "17:00"), direction: "out" }] });
    expect(real.body).toMatchObject({ imported: 2, duplicates: 0, errors: [] });
    expect((await api("POST", "/v1/attendance/punches/import", "emp", { rows: [] })).status).toBe(403);

    const rec = await api("POST", `/v1/attendance/employees/${W.emp.empId}/recompute`, "hr", { from: "2025-03-03", to: "2025-03-03" });
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ days: 1, changed: 1 });
    const days = await api("GET", `/v1/attendance/employees/${W.emp.empId}/days?from=2025-03-03&to=2025-03-03`, "emp");
    expect(days.body.days[0]).toMatchObject({ workDate: "2025-03-03", status: "present", workedMinutes: 480, dayType: "ordinary" });
    expect((await api("GET", `/v1/attendance/employees/${W.emp.empId}/days?from=2025-03-03&to=2025-03-03`, "emp2")).status).toBe(403);
    expect((await api("GET", `/v1/attendance/employees/${W.emp.empId}/days?from=2025-03-03`, "emp")).status).toBe(400);
    expect((await api("POST", `/v1/attendance/employees/${W.emp.empId}/recompute`, "emp", { from: "2025-03-03", to: "2025-03-03" })).status).toBe(403);
    const punches = await api("GET", `/v1/attendance/employees/${W.emp.empId}/punches?from=2025-03-03&to=2025-03-03`, "mgr");
    expect(punches.body.punches.map((x: any) => x.direction)).toEqual(["in", "out"]);
    const on = await api("GET", "/v1/attendance/days?date=2025-03-03", "mgr");
    expect(on.body.days.map((x: any) => x.employeeId)).toEqual([W.emp.empId]);
    expect((await api("GET", "/v1/attendance/days?date=2025-03-03", "emp")).body.days).toHaveLength(1);
    expect((await api("GET", "/v1/attendance/days?date=03-03-2025", "hr")).status).toBe(400);
  });

  it("overtime and corrections are requested, decided in the workflow, and applied", async () => {
    const ot = await api("POST", "/v1/attendance/overtime", "emp", { workDate: "2025-03-03", minutes: 60, reason: "Deadline" });
    expect(ot.status).toBe(201);
    expect((await api("POST", "/v1/attendance/overtime", "emp", { workDate: "2025-03-03", minutes: -5 })).status).toBe(400);
    expect((await api("GET", "/v1/attendance/overtime?status=pending", "mgr")).body.items.map((x: any) => x.id)).toContain(ot.body.id);
    expect((await api("POST", `/v1/attendance/overtime/${ot.body.id}/cancel`, "emp2", {})).status).toBe(403);
    expect((await api("POST", `/v1/attendance/overtime/${ot.body.id}/cancel`, "emp", {})).body.status).toBe("cancelled");

    const c = await api("POST", "/v1/attendance/corrections", "emp", { workDate: "2025-03-04", direction: "in", correctedAt: iso("2025-03-04", "08:00"), reason: "Device was down" });
    expect(c.status).toBe(201);
    expect((await api("POST", "/v1/attendance/corrections", "emp", { workDate: "2025-03-04", direction: "in", correctedAt: iso("2025-03-04", "08:00") })).status).toBe(400);
    expect((await api("POST", `/v1/workflows/instances/${c.body.workflowInstanceId}/approve`, "mgr", {})).status).toBe(200);
    await W.dispatch();
    expect((await api("GET", "/v1/attendance/corrections", "emp")).body.items.find((x: any) => x.id === c.body.id).status).toBe("approved");
    expect((await api("POST", `/v1/attendance/corrections/${c.body.id}/cancel`, "emp", {})).body.code).toBe("not_cancellable");
    expect((await api("GET", "/v1/attendance/corrections", "emp2")).body.items).toHaveLength(0);
  });
});
