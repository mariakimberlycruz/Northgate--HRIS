import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { startZkSim } from "./zk-sim";

// Pulling the attendance log from a network time clock by its IP address (D326). The "clock" is a simulator on this computer written from the
// protocol description, so this proves the wiring (rules, stored punches, no doubling, status, schedule), not that a real unit answers.
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
let sim: Awaited<ReturnType<typeof startZkSim>>;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
let deviceId = "";
const punches = async (empId: string) =>
  (await ctx.admin.query(`SELECT direction, source, punched_at FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), empId])).rows;
const view = async () => (await B().list(T(), W.hr)).items.find((d) => d.id === deviceId)!;
const day = () => {
  const d = new Date(ctx.clock.now().getTime() - 2 * 86400_000 + 8 * 3600_000);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  // this test's "server" may reach this computer only
  process.env["DEVICE_PULL_ENABLED"] = "true";
  process.env["DEVICE_PULL_ALLOWED_CIDRS"] = "127.0.0.0/8";
  ctx = await createTestContext();
  W = await attWorld(ctx, "pull");
  other = await attWorld(ctx, "pull2");
  await B().assignPin(T(), W.hr, { pin: "101", employeeId: W.emp.empId });
});
afterAll(async () => {
  await sim?.close();
  await ctx.close();
  delete process.env["DEVICE_PULL_ENABLED"];
  delete process.env["DEVICE_PULL_ALLOWED_CIDRS"];
});

describe("setting up a device to pull from", () => {
  it("needs an allowed IPv4 address", async () => {
    sim = await startZkSim({
      records: [
        { pin: "101", time: `${day()} 06:01:00`, punch: 0 },
        { pin: "101", time: `${day()} 14:02:00`, punch: 1 },
        { pin: "999", time: `${day()} 06:05:00`, punch: 0 },
      ],
    });
    const base = { serialNo: `PUL${Date.now().toString(36).toUpperCase()}`, name: "Ward 1 clock", protocol: "pull", port: sim.port };
    await expect(B().create(T(), W.hr, base)).rejects.toMatchObject({ status: 422, code: "host_required" });
    await expect(B().create(T(), W.hr, { ...base, serialNo: "PULBAD01", host: "8.8.8.8" })).rejects.toMatchObject({ status: 422, code: "host_not_allowed" });
    await expect(B().create(T(), W.hr, { ...base, serialNo: "PULBAD02", host: "clock.example.com" })).rejects.toMatchObject({ status: 422 });
    await expect(B().create(T(), W.hr, { serialNo: "PULBAD03", name: "x", protocol: "generic", host: "127.0.0.1" })).rejects.toMatchObject({ status: 422 });
    const d = await B().create(T(), W.hr, { ...base, host: "127.0.0.1", directionMode: "status" });
    deviceId = d.id;
    expect(d).toMatchObject({ protocol: "pull", host: "127.0.0.1", port: sim.port, pullEnabled: false, pullIntervalMinutes: 15, lastPullStatus: null });
    expect((await B().list(T(), W.hr)).pull).toEqual({ enabled: true, allowedRanges: ["127.0.0.0/8"] });
  });

  it("only HR may pull; another company cannot see or pull the device", async () => {
    await expect(B().pullNow(T(), W.emp.principal, deviceId, {})).rejects.toMatchObject({ status: 403 });
    await expect(B().pullNow(other.T.tenantId, other.hr, deviceId, {})).rejects.toMatchObject({ status: 404 });
  });
});

describe("pulling", () => {
  it("a dry run reads the device and says what would happen, storing nothing and leaving the status alone", async () => {
    const r = await B().pullNow(T(), W.hr, deviceId, { dryRun: true });
    expect(r).toMatchObject({ dryRun: true, read: 3, counts: { stored: 2, held: 1, duplicates: 0 } });
    expect(await punches(W.emp.empId)).toHaveLength(0);
    expect(await view()).toMatchObject({ lastPullAt: null, lastPullStatus: null });
  });

  it("Pull now stores the punches (the device's in/out state decides), holds an unknown ID, and records the result", async () => {
    const r = await B().pullNow(T(), W.hr, deviceId, {});
    expect(r.counts).toMatchObject({ stored: 2, held: 1 });
    expect((await punches(W.emp.empId)).map((p) => [p.direction, p.source])).toEqual([["in", "device"], ["out", "device"]]);
    expect(await view()).toMatchObject({ lastPullStatus: "ok", lastPullError: null, punchesReceived: 2, unmatched: [expect.objectContaining({ pin: "999" })] });
    const [a] = (await ctx.admin.query(`SELECT actor_user_id FROM audit_log WHERE tenant_id = $1 AND action = 'time_log.device_pull'`, [T()])).rows;
    expect(a.actor_user_id).toBe(W.hr.userId);
  });

  it("pulling again never doubles a punch", async () => {
    const r = await B().pullNow(T(), W.hr, deviceId, {});
    expect(r.counts).toMatchObject({ stored: 0, duplicates: 3 });
    expect(await punches(W.emp.empId)).toHaveLength(2);
  });

  it("an unreachable device is reported plainly and the failure is kept on the device", async () => {
    const dead = await startZkSim({ records: [] });
    const port = dead.port;
    await dead.close();
    const d = await B().create(T(), W.hr, { serialNo: `PULDEAD${Date.now().toString(36).toUpperCase()}`, name: "Off clock", protocol: "pull", host: "127.0.0.1", port });
    await expect(B().pullNow(T(), W.hr, d.id, {})).rejects.toMatchObject({ status: 502, code: "device_unreachable" });
    const v = (await B().list(T(), W.hr)).items.find((x) => x.id === d.id)!;
    expect(v).toMatchObject({ lastPullStatus: "error", lastPullOkAt: null });
    expect(v.lastPullError).toMatch(/Could not connect/);
  });

  it("a device that is not set to pull refuses", async () => {
    const g = await B().create(T(), W.hr, { serialNo: `PULGEN${Date.now().toString(36).toUpperCase()}`, name: "Pusher", protocol: "generic" });
    await expect(B().pullNow(T(), W.hr, g.id, {})).rejects.toMatchObject({ status: 409, code: "not_pull" });
  });
});

describe("the scheduled pull", () => {
  it("reads a device when it is due, on its own interval, and only when switched on", async () => {
    await B().update(T(), W.hr, deviceId, { pullEnabled: false });
    const idle = await B().sweepAll();
    expect(idle.pulled).toBe(0);

    await B().update(T(), W.hr, deviceId, { pullEnabled: true, pullIntervalMinutes: 15 });
    // a newly seen punch on the device since the last read
    await sim.close();
    sim = await startZkSim({ records: [{ pin: "101", time: `${day()} 22:00:00`, punch: 0 }] });
    await B().update(T(), W.hr, deviceId, { port: sim.port });
    // a manual read counts as a read: the schedule waits one interval after it
    expect((await B().sweepAll()).due).toBe(0);
    ctx.clock.advance(16 * 60_000);
    const first = await B().sweepAll();
    expect(first).toMatchObject({ pulled: 1, failed: 0 });
    expect((await punches(W.emp.empId)).map((p) => p.direction)).toEqual(["in", "out", "in"]);
    // not due again until its interval has passed
    expect((await B().sweepAll()).due).toBe(0);
    ctx.clock.advance(16 * 60_000);
    expect((await B().sweepAll()).due).toBe(1);
    expect(await view()).toMatchObject({ lastPullStatus: "ok" });
  });

  it("one device failing does not stop the others, and the failure is shown on it", async () => {
    await sim.close();
    ctx.clock.advance(16 * 60_000);
    const r = await B().sweepAll();
    expect(r).toMatchObject({ due: 1, pulled: 0, failed: 1 });
    expect(await view()).toMatchObject({ lastPullStatus: "error" });
  });
});

describe("pulling only certain dates and people (D331)", () => {
  let dev = "";
  let s2: Awaited<ReturnType<typeof startZkSim>>;
  const d1 = "2026-03-10";
  const d2 = "2026-03-11";
  const d3 = "2026-03-12";
  beforeAll(async () => {
    s2 = await startZkSim({
      records: [
        { pin: "101", time: `${d1} 06:00:00`, punch: 0 },
        { pin: "101", time: `${d2} 06:00:00`, punch: 0 },
        { pin: "101", time: `${d3} 06:00:00`, punch: 0 },
        { pin: "555", time: `${d2} 07:00:00`, punch: 0 },
      ],
    });
    dev = (await B().create(T(), W.hr, { serialNo: `PULRNG${Date.now().toString(36).toUpperCase()}`, name: "Range clock", protocol: "pull", host: "127.0.0.1", port: s2.port, directionMode: "status" })).id;
  });
  afterAll(async () => {
    await s2?.close();
  });

  it("a dry run with dates keeps only those days and says how many it left out", async () => {
    const r = await B().pullNow(T(), W.hr, dev, { dryRun: true, from: d2, to: d2 });
    expect(r).toMatchObject({ read: 4, leftOut: 2, counts: { stored: 1, held: 1 } });
  });

  it("choosing a person leaves the other IDs out, and the plain cursor is not used or moved", async () => {
    const r = await B().pullNow(T(), W.hr, dev, { from: d1, to: d2, employeeIds: [W.emp.empId] });
    expect(r).toMatchObject({ leftOut: 2, counts: { stored: 2, held: 0 } });
    expect((await B().list(T(), W.hr)).items.find((x) => x.id === dev)).toMatchObject({ lastPullStatus: "ok" });
    const [c] = (await ctx.admin.query(`SELECT pull_cursor_at FROM biometric_device WHERE id = $1`, [dev])).rows;
    expect(c.pull_cursor_at).toBeNull();
    // the rest can still be read afterwards: only the day not yet stored is new
    expect(await B().pullNow(T(), W.hr, dev, {})).toMatchObject({ counts: { stored: 1 } });
  });

  it("refuses an upside-down range, an empty choice of people, and people with no biometric ID", async () => {
    await expect(B().pullNow(T(), W.hr, dev, { from: d3, to: d1 })).rejects.toMatchObject({ status: 400 });
    await expect(B().pullNow(T(), W.hr, dev, { employeeIds: [] })).rejects.toMatchObject({ status: 400 });
    await expect(B().pullNow(T(), W.hr, dev, { from: "10/03/2026" })).rejects.toMatchObject({ status: 400 });
    await expect(B().pullNow(T(), W.hr, dev, { employeeIds: [W.hr.userId] })).rejects.toMatchObject({ status: 422, code: "no_biometric_id" });
  });
});

describe("Test connection on the device form", () => {
  const rec = () => [{ pin: "101", time: `${day()} 06:01:00`, punch: 0 }, { pin: "101", time: `${day()} 14:02:00`, punch: 1 }];
  const stored = async () => Number((await ctx.admin.query(`SELECT count(*) AS n FROM time_log WHERE tenant_id = $1`, [T()])).rows[0].n);

  it("says the device answered and how many records it holds, before anything is saved, and reads no scan", async () => {
    let reads = 0;
    const s = await startZkSim({ records: rec(), onRead: () => reads++ });
    const before = await stored();
    const r = await B().testConnection(T(), W.hr, { host: "127.0.0.1", port: s.port });
    expect(r).toMatchObject({ ok: true, records: 2 });
    expect(r.message).toMatch(/2 attendance records/);
    expect(reads).toBe(0);
    expect(await stored()).toBe(before);
    await s.close();
  });

  it("uses the saved address of a device when none is typed", async () => {
    const s = await startZkSim({ records: rec() });
    const d = await B().create(T(), W.hr, { serialNo: `TST${Date.now().toString(36).toUpperCase()}`, name: "Tested clock", protocol: "pull", host: "127.0.0.1", port: s.port });
    expect(await B().testConnection(T(), W.hr, { deviceId: d.id })).toMatchObject({ ok: true, records: 2 });
    await s.close();
  });

  it("a device that does not answer, or wants a key, is an answer in words, not an error", async () => {
    const s = await startZkSim({ records: [], unauth: true });
    expect(await B().testConnection(T(), W.hr, { host: "127.0.0.1", port: s.port })).toMatchObject({ ok: false, message: expect.stringMatching(/communication key/) });
    await s.close();
    expect(await B().testConnection(T(), W.hr, { host: "127.0.0.1", port: s.port })).toMatchObject({ ok: false, message: expect.stringMatching(/Could not connect/) });
  });

  it("is only for device managers, refuses addresses the server may not use, and another company's device", async () => {
    await expect(B().testConnection(T(), W.emp.principal, { host: "127.0.0.1", port: 4370 })).rejects.toMatchObject({ status: 403 });
    await expect(B().testConnection(T(), W.hr, { host: "8.8.8.8", port: 4370 })).rejects.toMatchObject({ status: 422, code: "host_not_allowed" });
    await expect(B().testConnection(T(), W.hr, { host: "clock.example.com" })).rejects.toMatchObject({ status: 422 });
    await expect(B().testConnection(T(), W.hr, {})).rejects.toMatchObject({ status: 422, code: "host_required" });
    await expect(B().testConnection(T(), W.hr, { host: "127.0.0.1", port: 99999 })).rejects.toMatchObject({ status: 400 });
    await expect(B().testConnection(other.T.tenantId, other.hr, { deviceId })).rejects.toMatchObject({ status: 404 });
  });
});
