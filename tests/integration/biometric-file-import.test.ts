import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// A time clock with no network: HR uploads the file exported to a USB stick (D325). Layout detection is covered by
// platform/attendance/src/punchfile.test.ts; here the file goes through the real service and database. IDs and times are made up, and the
// layout is a plausible one, not a real Nideka X639U export (none has been seen yet).
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
let deviceId = "";
const punches = async (empId: string) =>
  (await ctx.admin.query(`SELECT direction, source, device_id, punched_at FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), empId])).rows;
const iso = (r: { punched_at: unknown }) => (r.punched_at as Date).toISOString();

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "bfi");
  other = await attWorld(ctx, "bfi2");
  const d = await B().create(T(), W.hr, { serialNo: `USB${Date.now().toString(36).toUpperCase()}`, name: "Ward 3 (USB)", protocol: "file", directionMode: "alternate" });
  deviceId = d.id;
  await B().assignPin(T(), W.hr, { pin: "101", employeeId: W.emp.empId });
});
afterAll(() => ctx.close());

// the device shows YY/MM/DD; the 3rd shift (10 PM to 6 AM) crosses midnight
const FILE = ["No\tDate\tTime", "101\t26/11/05\t21:58:10", "101\t26/11/06\t06:03:00", "777\t26/11/05\t22:00:00"].join("\n");

describe("a USB file import", () => {
  it("a USB-only device can be registered; it has no token", async () => {
    const [d] = (await B().list(T(), W.hr)).items.filter((x) => x.id === deviceId);
    expect(d).toMatchObject({ protocol: "file", directionMode: "alternate", active: true });
    await expect(B().rotateToken(T(), W.hr, deviceId)).rejects.toMatchObject({ status: 409 });
  });

  it("an ambiguous date order is not guessed: nothing is stored until HR chooses", async () => {
    const r = await B().importFile(T(), W.hr, deviceId, { text: FILE });
    expect(r.ready).toBe(false);
    expect(r.dateOrderChoices).toEqual(expect.arrayContaining(["ymd", "dmy"]));
    expect(r.needs.join(" ")).toMatch(/more than one order/);
    expect(r.counts).toBeNull();
    expect(await punches(W.emp.empId)).toHaveLength(0);
  });

  it("a dry run reports the exact counts and stores nothing (not even the audit entry or the recompute)", async () => {
    const r = await B().importFile(T(), W.hr, deviceId, { text: FILE, dryRun: true, options: { dateOrder: "ymd" } });
    expect(r).toMatchObject({ ready: true, dryRun: true, counts: { received: 3, stored: 2, held: 1, duplicates: 0 } });
    expect(r.first).toBe("2026-11-05T13:58:10.000Z");
    expect(r.last).toBe("2026-11-05T22:03:00.000Z");
    expect(await punches(W.emp.empId)).toHaveLength(0);
    const audit = await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'time_log.device_file_import'`, [T()]);
    expect(audit.rows).toHaveLength(0);
    const held = await ctx.admin.query(`SELECT 1 FROM biometric_held_punch WHERE tenant_id = $1`, [T()]);
    expect(held.rows).toHaveLength(0);
  });

  it("the import stores the punches on the device's clock (Manila), pairs night-shift scans in and out, holds an unknown ID, and audits who did it", async () => {
    const r = await B().importFile(T(), W.hr, deviceId, { text: FILE, options: { dateOrder: "ymd" } });
    expect(r.counts).toMatchObject({ stored: 2, held: 1 });
    const rows = await punches(W.emp.empId);
    expect(rows.map((p) => [p.direction, p.source, iso(p)])).toEqual([
      ["in", "device", "2026-11-05T13:58:10.000Z"],
      ["out", "device", "2026-11-05T22:03:00.000Z"],
    ]);
    const [a] = (await ctx.admin.query(`SELECT actor_user_id, after FROM audit_log WHERE tenant_id = $1 AND action = 'time_log.device_file_import'`, [T()])).rows;
    expect(a.actor_user_id).toBe(W.hr.userId);
    expect(JSON.stringify(a.after)).not.toMatch(/101|777/);
    const [d] = (await B().list(T(), W.hr)).items.filter((x) => x.id === deviceId);
    expect(d!.unmatched).toEqual([expect.objectContaining({ pin: "777", count: 1 })]);
  });

  it("importing the same file again, or a longer export that overlaps it, never doubles a punch", async () => {
    const again = await B().importFile(T(), W.hr, deviceId, { text: FILE, options: { dateOrder: "ymd" } });
    expect(again.counts).toMatchObject({ stored: 0, duplicates: 3 });
    const longer = `${FILE}\n101\t26/11/07\t22:01:00`;
    const r = await B().importFile(T(), W.hr, deviceId, { text: longer, options: { dateOrder: "ymd" } });
    expect(r.counts).toMatchObject({ stored: 1, duplicates: 3 });
    expect(await punches(W.emp.empId)).toHaveLength(3);
  });

  it("giving the waiting ID to a person turns its imported scan into their punch", async () => {
    await B().assignPin(T(), W.hr, { pin: "777", employeeId: W.emp2.empId });
    expect((await punches(W.emp2.empId)).map((p) => [p.direction, iso(p)])).toEqual([["in", "2026-11-05T14:00:00.000Z"]]);
  });

  it("only HR may import; another company's device is not found; a switched-off device refuses", async () => {
    await expect(B().importFile(T(), W.emp.principal, deviceId, { text: FILE })).rejects.toMatchObject({ status: 403 });
    await expect(B().importFile(other.T.tenantId, other.hr, deviceId, { text: FILE })).rejects.toMatchObject({ status: 404 });
    await expect(B().importFile(T(), W.hr, "not-an-id", { text: FILE })).rejects.toMatchObject({ status: 404 });
    await B().update(T(), W.hr, deviceId, { active: false });
    await expect(B().importFile(T(), W.hr, deviceId, { text: FILE, options: { dateOrder: "ymd" } })).rejects.toMatchObject({ status: 409 });
    await B().update(T(), W.hr, deviceId, { active: true });
  });

  it("a forgotten punch-out does not turn the next morning's arrival into an out", async () => {
    const third = await W.person("employee");
    await B().assignPin(T(), W.hr, { pin: "555", employeeId: third.empId });
    await B().importFile(T(), W.hr, deviceId, { text: "555\t2026-11-10\t08:00:00\n555\t2026-11-10\t17:00:00\n555\t2026-11-11\t08:00:00\n555\t2026-11-11\t17:00:00", options: { dateOrder: "ymd" } });
    expect((await punches(third.empId)).map((p) => p.direction)).toEqual(["in", "out", "in", "out"]);
    await B().importFile(T(), W.hr, deviceId, { text: "555\t2026-11-12\t08:00:00\n555\t2026-11-13\t08:00:00\n555\t2026-11-13\t17:00:00", options: { dateOrder: "ymd" } });
    expect((await punches(third.empId)).slice(4).map((p) => p.direction)).toEqual(["in", "in", "out"]);
  });

  it("rejects a malformed request without storing anything", async () => {
    await expect(B().importFile(T(), W.hr, deviceId, { text: 5 })).rejects.toMatchObject({ status: 400 });
    await expect(B().importFile(T(), W.hr, deviceId, { text: FILE, options: { dateOrder: "xyz" } })).rejects.toMatchObject({ status: 400 });
    const empty = await B().importFile(T(), W.hr, deviceId, { text: "" });
    expect(empty).toMatchObject({ ready: false, needs: ["The file is empty."] });
  });
});
