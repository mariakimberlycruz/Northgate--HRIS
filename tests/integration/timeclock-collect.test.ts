import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/identity";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { startZkSim } from "./zk-sim";

// "Get time clock data" on the pay run screen (D329): a payroll officer reads the clocks and imports a USB file before a run, with the
// permission timeclock.collect, and still cannot set a device up. The network clock is a simulator on this computer (see biometric-pull).
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
let sim: Awaited<ReturnType<typeof startZkSim>>;
let officer: Principal;
let outsider: Principal;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
let usbId = "";
let ipId = "";
const day = () => new Date(ctx.clock.now().getTime() - 2 * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10);
const punches = async (empId: string) => (await ctx.admin.query(`SELECT 1 FROM time_log WHERE tenant_id = $1 AND employee_id = $2`, [T(), empId])).rows.length;

beforeAll(async () => {
  process.env["DEVICE_PULL_ENABLED"] = "true";
  process.env["DEVICE_PULL_ALLOWED_CIDRS"] = "127.0.0.0/8";
  ctx = await createTestContext();
  W = await attWorld(ctx, "tcc");
  other = await attWorld(ctx, "tcc2");
  officer = await ctx.services.access.loadPrincipal(T(), (await ctx.addUser(W.T, "payroll_officer")).userId);
  outsider = await ctx.services.access.loadPrincipal(other.T.tenantId, (await ctx.addUser(other.T, "payroll_officer")).userId);
  await B().assignPin(T(), W.hr, { pin: "101", employeeId: W.emp.empId });
  sim = await startZkSim({ records: [{ pin: "101", time: `${day()} 06:01:00`, punch: 0 }, { pin: "101", time: `${day()} 14:02:00`, punch: 1 }, { pin: "999", time: `${day()} 06:05:00`, punch: 0 }] });
  const s = Date.now().toString(36).toUpperCase();
  usbId = (await B().create(T(), W.hr, { serialNo: `TCU${s}`, name: "Ward 3 (USB)", protocol: "file", directionMode: "alternate" })).id;
  ipId = (await B().create(T(), W.hr, { serialNo: `TCI${s}`, name: "Ward 1 clock", protocol: "pull", host: "127.0.0.1", port: sim.port, directionMode: "status" })).id;
});
afterAll(async () => {
  await sim?.close();
  await ctx.close();
  delete process.env["DEVICE_PULL_ENABLED"];
  delete process.env["DEVICE_PULL_ALLOWED_CIDRS"];
});

describe("who may collect", () => {
  it("a payroll officer holds timeclock.collect but not device.manage", () => {
    const has = (p: Principal, perm: string) => p.grants.some((g) => g.permission === perm);
    expect(has(officer, "timeclock.collect")).toBe(true);
    expect(has(officer, "device.manage")).toBe(false);
  });

  it("an ordinary employee cannot see the status or collect", async () => {
    await expect(B().clockStatus(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
    await expect(B().collect(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
  });

  it("the officer still cannot list, add or change devices", async () => {
    await expect(B().list(T(), officer)).rejects.toMatchObject({ status: 403 });
    await expect(B().create(T(), officer, { serialNo: "NOPE0001", name: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(B().update(T(), officer, ipId, { name: "renamed" })).rejects.toMatchObject({ status: 403 });
    await expect(B().assignPin(T(), officer, { pin: "5", employeeId: W.emp.empId })).rejects.toMatchObject({ status: 403 });
  });
});

describe("the status", () => {
  it("lists the devices that are on, with no address, and how many scans wait for a person", async () => {
    const s = await B().clockStatus(T(), officer);
    expect(s.pullEnabled).toBe(true);
    expect(s.devices.map((d) => d.name).sort()).toEqual(["Ward 1 clock", "Ward 3 (USB)"]);
    expect(JSON.stringify(s)).not.toContain("127.0.0.1");
    expect(s.waitingForAPerson).toBe(0);
  });
});

describe("Get time clock data", () => {
  it("reads the network clock, lists the USB one as needing a file, and stores the scans", async () => {
    const r = await B().collect(T(), officer);
    const ip = r.results.find((x) => x.id === ipId)!;
    const usb = r.results.find((x) => x.id === usbId)!;
    expect(ip).toMatchObject({ outcome: "read", read: 3, added: 2 });
    expect(usb).toMatchObject({ outcome: "needs_file", read: 0 });
    expect(await punches(W.emp.empId)).toBe(2);
    const s = await B().clockStatus(T(), officer);
    expect(s.waitingForAPerson).toBe(1);
    expect(s.devices.find((d) => d.id === ipId)).toMatchObject({ lastStatus: "ok", lastError: null });
    const [a] = (await ctx.admin.query(`SELECT actor_user_id FROM audit_log WHERE tenant_id = $1 AND action = 'time_log.device_pull' ORDER BY occurred_at DESC LIMIT 1`, [T()])).rows;
    expect(a.actor_user_id).toBe(officer.userId);
  });

  it("pressing it again adds nothing", async () => {
    const r = await B().collect(T(), officer);
    expect(r.results.find((x) => x.id === ipId)).toMatchObject({ outcome: "read", added: 0 });
    expect(await punches(W.emp.empId)).toBe(2);
  });

  it("one clock that cannot be reached does not stop the others", async () => {
    const bad = await B().create(T(), W.hr, { serialNo: `TCB${Date.now().toString(36).toUpperCase()}`, name: "Ward 9 (unplugged)", protocol: "pull", host: "127.0.0.1", port: 9, directionMode: "status" });
    const r = await B().collect(T(), officer);
    expect(r.results.find((x) => x.id === bad.id)).toMatchObject({ outcome: "error", read: 0 });
    expect(r.results.find((x) => x.id === bad.id)!.message).toBeTruthy();
    expect(r.results.find((x) => x.id === ipId)).toMatchObject({ outcome: "read" });
  });

  it("the officer can import a USB file for a USB clock", async () => {
    const text = ["No\tDate\tTime", "101\t2026-11-05\t21:58:10"].join("\n");
    const r = await B().importFile(T(), officer, usbId, { text, options: { dateOrder: "ymd" } });
    expect(r).toMatchObject({ ready: true, counts: { stored: 1 } });
  });
});

describe("another company", () => {
  it("cannot read or import this company's clocks", async () => {
    const r = await B().collect(other.T.tenantId, outsider);
    expect(r.results).toEqual([]);
    await expect(B().pullNow(other.T.tenantId, outsider, ipId, {})).rejects.toMatchObject({ status: 404 });
    await expect(B().importFile(other.T.tenantId, outsider, usbId, { text: "x" })).rejects.toMatchObject({ status: 404 });
    expect((await B().clockStatus(other.T.tenantId, outsider)).devices).toEqual([]);
  });
});
