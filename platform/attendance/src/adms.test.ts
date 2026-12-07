import { describe, expect, it } from "vitest";
import { admsHandshake, deviceLocalToInstant, directionFromStatus, parseAttlog } from "./adms.js";

// The ZKTeco "ADMS" push protocol, as biometric devices speak it (D317). Pure functions: no database, no network. All data is made up.

describe("reading a device's attendance log upload", () => {
  it("reads tab-separated lines: device ID, local date and time, status, verify method", () => {
    const body = "101\t2026-11-24 08:02:11\t0\t1\t0\t0\t0\n202\t2026-11-24 17:31:05\t1\t15\t\t\n";
    const r = parseAttlog(body);
    expect(r.bad).toEqual([]);
    expect(r.records).toEqual([
      { line: 1, pin: "101", local: "2026-11-24 08:02:11", status: 0, verify: 1 },
      { line: 2, pin: "202", local: "2026-11-24 17:31:05", status: 1, verify: 15 },
    ]);
  });

  it("also reads lines some firmware sends with spaces, and windows line ends; skips blank lines", () => {
    const r = parseAttlog("101 2026-11-24 08:02:11 0 1\r\n\r\n  \n303  2026-11-24 09:00:00\r\n");
    expect(r.records.map((x) => [x.pin, x.local, x.status])).toEqual([
      ["101", "2026-11-24 08:02:11", 0],
      ["303", "2026-11-24 09:00:00", null],
    ]);
    expect(r.bad).toEqual([]);
  });

  it("reports lines it cannot read by line number, without stopping", () => {
    const r = parseAttlog("101\t2026-11-24 08:02:11\t0\nhello\n<script>\t2026-11-24 08:00:00\n404\t2026-13-40 25:00:00\t0\n505\t2026-11-24 08:05:00\tx\n");
    expect(r.records.map((x) => x.pin)).toEqual(["101", "505"]);
    expect(r.records[1]!.status).toBeNull(); // a status that is not a number is treated as missing
    expect(r.bad).toEqual([2, 3, 4]);
  });

  it("never reads a fingerprint or face template, even if one arrives in the body", () => {
    // an operation log or user upload is not an attendance log; it carries no date in the second field
    const r = parseAttlog("FP PIN=101\tFID=6\tSize=1184\tValid=1\tTMP=SGVsbG8gV29ybGQ=\nUSER PIN=101\tName=Juan\n");
    expect(r.records).toEqual([]);
    expect(r.bad).toEqual([1, 2]);
  });
});

describe("the device's time", () => {
  it("is the device's local clock; the company's offset turns it into an instant", () => {
    expect(deviceLocalToInstant("2026-11-24 08:02:11", 480)!.toISOString()).toBe("2026-11-24T00:02:11.000Z");
    expect(deviceLocalToInstant("2026-11-24 00:30:00", 480)!.toISOString()).toBe("2026-11-23T16:30:00.000Z");
    expect(deviceLocalToInstant("2026-02-30 08:00:00", 480)).toBeNull();
  });
});

describe("in or out from the device's status key", () => {
  it("check-in, break-in and overtime-in are in; check-out, break-out and overtime-out are out; anything else is unknown", () => {
    expect([0, 3, 4].map(directionFromStatus)).toEqual(["in", "in", "in"]);
    expect([1, 2, 5].map(directionFromStatus)).toEqual(["out", "out", "out"]);
    expect([null, 6, 255].map(directionFromStatus)).toEqual([null, null, null]);
  });
});

describe("the reply to a device that says hello", () => {
  it("asks only for attendance logs (no users, fingerprints, faces or photos) and resumes from the last stamp", () => {
    const text = admsHandshake("CKJ8201760123", { utcOffsetMinutes: 480, attlogStamp: "9921" });
    const lines = text.split("\n");
    expect(lines[0]).toBe("GET OPTION FROM: CKJ8201760123");
    expect(lines).toContain("ATTLOGStamp=9921");
    expect(lines).toContain("TransFlag=TransData AttLog");
    expect(lines).toContain("TimeZone=8");
    expect(lines).toContain("Realtime=1");
    expect(text).not.toMatch(/EnrollFP|EnrollUser|ChgFP|UserPic|AttPhoto\b/);
    expect(admsHandshake("CKJ8201760123", { utcOffsetMinutes: 480, attlogStamp: null }).split("\n")).toContain("ATTLOGStamp=None");
  });
});
