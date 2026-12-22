import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// The Time entries check (D333): every in and out of a person, with the time in and time out the hours come from. Made-up people only.
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
const A = () => ctx.services.attendance;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
let deviceId = "";
const manila = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Manila", hour12: false, hour: "2-digit", minute: "2-digit" });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "tent");
  other = await attWorld(ctx, "tent2");
  deviceId = (await B().create(T(), W.hr, { serialNo: `TEN${Date.now().toString(36).toUpperCase()}`, name: "Ward 4 (USB)", protocol: "file", directionMode: "alternate" })).id;
  await B().assignPin(T(), W.hr, { pin: "401", employeeId: W.emp.empId });
  await B().assignPin(T(), W.hr, { pin: "402", employeeId: W.emp2.empId });
  const day = await A().createShift(T(), W.hr, { code: "DAYX", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 });
  await A().assignShift(T(), W.hr, W.emp.empId, { shiftId: day.id, effectiveFrom: "2026-01-01" });
  const night = await A().createShift(T(), W.hr, { code: "NGT", name: "Night", kind: "fixed", start: "22:00", end: "06:00", breakMinutes: 0 });
  await A().assignShift(T(), W.hr, W.emp2.empId, { shiftId: night.id, effectiveFrom: "2026-01-01" });
});
afterAll(() => ctx.close());

const entries = (p: { empId: string }, from: string, to: string) => A().timeEntries(T(), W.hr, p.empId, { from, to });
const recompute = (p: { empId: string }, from: string, to: string) => A().recompute(T(), W.hr, p.empId, { from, to });

describe("time entries", () => {
  it("carries where a web or phone punch was made, or why there is no location (D355)", async () => {
    const day = ctx.clock.now().toISOString().slice(0, 10);
    const lo = new Date(ctx.clock.now().getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
    const hi = new Date(ctx.clock.now().getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(day).toBeTruthy();
    await A().punch(T(), W.emp.principal, { direction: "in", location: { latitude: 10.3157, longitude: 123.8854, accuracyM: 20 } });
    ctx.clock.advance(60 * 60_000);
    await A().punch(T(), W.emp.principal, { direction: "out", location: { latitude: 10.3161, longitude: 123.8859, accuracyM: 8 } });
    const live = (await entries(W.emp, lo, hi)).days.flatMap((d) => d.punches).filter((p) => p.source === "web");
    expect(live.map((p) => [p.direction, p.location, p.locationStatus])).toEqual([
      ["in", { latitude: 10.3157, longitude: 123.8854, accuracyM: 20 }, "captured"],
      ["out", { latitude: 10.3161, longitude: 123.8859, accuracyM: 8 }, "captured"],
    ]);
  });

  it("shows the web and the clock for the same arrival as one time in, the other marked as merged", async () => {
    await W.punches(W.emp, [["2026-03-10", "08:05", "in"], ["2026-03-10", "17:00", "out"]]);
    await B().importFile(T(), W.hr, deviceId, { text: "No\tDate\tTime\n401\t2026-03-10\t07:55:00\n401\t2026-03-10\t17:10:00\n", options: {} });
    await recompute(W.emp, "2026-03-10", "2026-03-10");
    const r = await entries(W.emp, "2026-03-10", "2026-03-10");
    const d = r.days.find((x) => x.date === "2026-03-10")!;
    expect(manila(d.timeIn!)).toBe("07:55");
    expect(manila(d.timeOut!)).toBe("17:10");
    expect(d.punches).toHaveLength(4);
    expect(d.punches.filter((p) => !p.used).map((p) => `${p.source}:${manila(p.at)}`)).toEqual(["import:08:05", "import:17:00"]);
    expect(d.punches.find((p) => p.source === "device")).toMatchObject({ device: "Ward 4 (USB)", used: true, note: null });
    expect(d.punches.find((p) => !p.used)!.note).toMatch(/Same arrival|Same departure/);
    expect(d.problems).toEqual([]);
    // the hours on the day are the ones worked out from that same time in and out
    expect(d.workedMinutes).toBe(555 - 60);
    expect(d.shift).toEqual({ code: "DAYX", start: "08:00", end: "17:00" });
  });

  it("says in words when a time out is missing or a time in is missing", async () => {
    await W.punches(W.emp, [["2026-03-11", "08:00", "in"], ["2026-03-12", "17:00", "out"]]);
    await recompute(W.emp, "2026-03-11", "2026-03-12");
    const r = await entries(W.emp, "2026-03-11", "2026-03-12");
    const a = r.days.find((x) => x.date === "2026-03-11")!;
    const b = r.days.find((x) => x.date === "2026-03-12")!;
    expect(a.problems).toEqual(["Missing time out"]);
    expect(a.status).toBe("incomplete");
    expect(a.punches[0]!.note).toMatch(/No time out/);
    expect(b.problems).toEqual(["Missing time in"]);
  });

  it("keeps a night shift on the day it started, with its time out on the next calendar day", async () => {
    await B().importFile(T(), W.hr, deviceId, { text: "No\tDate\tTime\n402\t2026-03-10\t21:58:00\n402\t2026-03-11\t06:04:00\n", options: {} });
    await recompute(W.emp2, "2026-03-10", "2026-03-11");
    const r = await entries(W.emp2, "2026-03-10", "2026-03-11");
    const d = r.days.find((x) => x.date === "2026-03-10")!;
    expect(manila(d.timeIn!)).toBe("21:58");
    expect(manila(d.timeOut!)).toBe("06:04");
    expect(d.punches).toHaveLength(2);
    expect(r.days.find((x) => x.date === "2026-03-11")?.punches ?? []).toHaveLength(0);
  });

  it("counts scans waiting for an ID, limits the period, and keeps people and companies apart", async () => {
    await B().importFile(T(), W.hr, deviceId, { text: "No\tDate\tTime\n888\t2026-03-10\t08:00:00\n", options: {} });
    expect((await entries(W.emp, "2026-03-10", "2026-03-10")).waitingForAPerson).toBe(1);
    await expect(entries(W.emp, "2026-01-01", "2026-06-30")).rejects.toMatchObject({ status: 400 });
    await expect(A().timeEntries(other.T.tenantId, other.hr, W.emp.empId, { from: "2026-03-10", to: "2026-03-10" })).rejects.toMatchObject({ status: 404 });
    // an employee reads their own entries but not a colleague's
    await expect(A().timeEntries(T(), W.emp.principal, W.emp.empId, { from: "2026-03-10", to: "2026-03-10" })).resolves.toBeTruthy();
    await expect(A().timeEntries(T(), W.emp.principal, W.emp2.empId, { from: "2026-03-10", to: "2026-03-10" })).rejects.toMatchObject({ status: 403 });
  });
});
