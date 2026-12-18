import { afterEach, describe, expect, it } from "vitest";
import { startZkSim } from "../../../tests/integration/zk-sim";
import { parseZkAttendance, readZkAttendance, zkChecksum, zkTime } from "./zk.js";

// The network time-clock reader (D326), against a simulated device written from the same protocol description. Not a real device.
let stop: (() => Promise<void>) | null = null;
afterEach(async () => {
  await stop?.();
  stop = null;
});
const RECS = [
  { pin: "101", time: "2026-11-27 06:01:12", punch: 0 },
  { pin: "101", time: "2026-11-27 14:02:00", punch: 1 },
  { pin: "20007", time: "2026-12-01 22:00:05", punch: 4 },
];

describe("zk time and checksum", () => {
  it("decodes the packed time", () => {
    // 2026-11-27 06:01:12 as the device packs it
    expect(zkTime(((26 * 12 * 31) + (10 * 31) + 26) * 86400 + 6 * 3600 + 60 + 12)).toBe("2026-11-27 06:01:12");
  });
  it("checksums the connect command as published (e8 03 17 fc 00 00 fe ff)", () => {
    expect(zkChecksum(Buffer.from([0xe8, 0x03, 0, 0, 0, 0, 0xfe, 0xff]))).toBe(0xfc17);
  });
});

describe("readZkAttendance", () => {
  it("reads 40-byte records, joined from several packets", async () => {
    const sim = await startZkSim({ records: RECS });
    stop = sim.close;
    expect(await readZkAttendance({ host: "127.0.0.1", port: sim.port, timeoutMs: 3000 })).toEqual(RECS.map((r) => ({ ...r })));
  });
  it("reads 8-byte records (user number only)", async () => {
    const recs = RECS.map((r) => ({ ...r, pin: r.pin === "20007" ? "7" : r.pin }));
    const sim = await startZkSim({ records: recs, format: 8 });
    stop = sim.close;
    expect(await readZkAttendance({ host: "127.0.0.1", port: sim.port, timeoutMs: 3000 })).toEqual(recs);
  });
  it("an empty log is an empty list", async () => {
    const sim = await startZkSim({ records: [] });
    stop = sim.close;
    expect(await readZkAttendance({ host: "127.0.0.1", port: sim.port, timeoutMs: 3000 })).toEqual([]);
  });
  it("says so plainly when the device wants a communication key", async () => {
    const sim = await startZkSim({ records: RECS, unauth: true });
    stop = sim.close;
    await expect(readZkAttendance({ host: "127.0.0.1", port: sim.port, timeoutMs: 3000 })).rejects.toThrow(/communication key/);
  });
  it("says so plainly when nothing listens", async () => {
    const sim = await startZkSim({ records: RECS });
    const port = sim.port;
    await sim.close();
    await expect(readZkAttendance({ host: "127.0.0.1", port, timeoutMs: 1500 })).rejects.toThrow(/Could not connect/);
  });
  it("refuses a record size it does not know instead of guessing", () => {
    const b = Buffer.alloc(4 + 30);
    b.writeUInt32LE(30, 0);
    expect(() => parseZkAttendance(b, 1)).toThrow(/Unrecognised/);
  });
});
