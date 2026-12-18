import { describe, expect, it } from "vitest";
import { parsePunchFile } from "./punchfile.js";

// The USB export reader (D325). Made-up IDs and times only. No real Nideka export has been seen yet, so these cover the shapes such files
// commonly take and, above all, that an ambiguous file is never guessed.
describe("parsePunchFile", () => {
  it("reads a tab-separated file with no header (ZKTeco-style .dat)", () => {
    const r = parsePunchFile("101\t2026-11-27 06:01:12\t1\t0\t1\t0\n102\t2026-11-27 06:03:40\t1\t0\t1\t0\n");
    expect(r.needs).toEqual([]);
    expect(r.hasHeader).toBe(false);
    expect(r.delimiter).toBe("\t");
    expect(r.columns).toMatchObject({ pin: 0, datetime: 1 });
    expect(r.scans.map((s) => [s.pin, s.time, s.direction])).toEqual([
      ["101", "2026-11-27 06:01:12", null],
      ["102", "2026-11-27 06:03:40", null],
    ]);
  });

  it("reads a CSV with a header and separate date and time columns", () => {
    const r = parsePunchFile("Employee ID,Date,Time,Status\n101,2026-11-27,06:01,In\n101,2026-11-27,14:02,Out\n");
    expect(r.hasHeader).toBe(true);
    expect(r.needs).toEqual([]);
    expect(r.columns).toMatchObject({ pin: 0, date: 1, time: 2, direction: 3 });
    expect(r.scans.map((s) => [s.time, s.direction])).toEqual([
      ["2026-11-27 06:01:00", "in"],
      ["2026-11-27 14:02:00", "out"],
    ]);
  });

  it("reads the device's YY/MM/DD dates once the order is chosen, and refuses to guess before", () => {
    const text = "7;26/11/05;22:00:10\n7;26/11/06;06:02:00\n";
    const guess = parsePunchFile(text);
    expect(guess.dateOrder).toBeNull();
    expect(guess.dateOrderChoices).toEqual(expect.arrayContaining(["ymd", "dmy"]));
    expect(guess.scans).toEqual([]);
    expect(guess.needs.join(" ")).toMatch(/more than one order/);
    const set = parsePunchFile(text, { dateOrder: "ymd" });
    expect(set.needs).toEqual([]);
    expect(set.scans.map((s) => s.time)).toEqual(["2026-11-05 22:00:10", "2026-11-06 06:02:00"]);
  });

  it("works out the order itself when the data allows only one", () => {
    const r = parsePunchFile("7;27/11/2026;08:00:00\n7;28/11/2026;08:00:00\n");
    expect(r.dateOrder).toBe("dmy");
    expect(r.scans[0]?.time).toBe("2026-11-27 08:00:00");
    const us = parsePunchFile("7;11/27/2026;08:00:00\n");
    expect(us.dateOrder).toBe("mdy");
  });

  it("reads 12-hour times and midnight", () => {
    const r = parsePunchFile("id,datetime\n5,2026-11-27 12:05 AM\n5,2026-11-27 10:00 PM\n5,2026-11-27 12:30 PM\n");
    expect(r.scans.map((s) => s.time)).toEqual(["2026-11-27 00:05:00", "2026-11-27 22:00:00", "2026-11-27 12:30:00"]);
  });

  it("never reads numeric status codes as in/out unless HR picks that column", () => {
    const text = "101\t2026-11-27 06:00:00\t0\n101\t2026-11-27 14:00:00\t1\n";
    expect(parsePunchFile(text).scans.map((s) => s.direction)).toEqual([null, null]);
    const chosen = parsePunchFile(text, { columns: { direction: 2 } });
    expect(chosen.scans.map((s) => s.direction)).toEqual(["in", "out"]);
  });

  it("lets HR override a wrong column guess", () => {
    const text = "2026-11-27 08:00:00\t55\t101\n";
    const r = parsePunchFile(text, { columns: { pin: 2, datetime: 0 } });
    expect(r.scans[0]?.pin).toBe("101");
  });

  it("strips a byte-order mark, reads quoted cells and skips blank lines", () => {
    const r = parsePunchFile('﻿"ID","Time"\r\n\r\n"101","2026-11-27 08:00:00"\r\n');
    expect(r.hasHeader).toBe(true);
    expect(r.scans).toHaveLength(1);
    expect(r.scans[0]?.pin).toBe("101");
  });

  it("reports the bad lines and keeps the good ones", () => {
    const good = Array.from({ length: 40 }, (_, i) => `104,2026-11-27 ${String(6 + (i % 10)).padStart(2, "0")}:${String(i).padStart(2, "0")}:00`);
    const r = parsePunchFile(["101,2026-11-27 08:00:00", ",2026-11-27 09:00:00", "102,2026-02-30 09:00:00", "103,2026-11-27 25:00:00", ...good].join("\n"));
    expect(r.needs).toEqual([]);
    expect(r.scans).toHaveLength(41);
    expect(r.scans[0]?.pin).toBe("101");
    expect(r.problems.map((p) => p.line)).toEqual([2, 3, 4]);
  });

  it("does not guess when most of the dates cannot be read", () => {
    const r = parsePunchFile("1,not a date 08:00:00\n1,2026-02-30 08:00:00\n");
    expect(r.scans).toEqual([]);
    expect(r.needs.length).toBeGreaterThan(0);
  });

  it("asks for a choice when it cannot find the ID or the time", () => {
    const r = parsePunchFile("hello,world\nfoo,bar\n");
    expect(r.scans).toEqual([]);
    expect(r.needs.length).toBeGreaterThan(0);
    expect(parsePunchFile("").needs).toEqual(["The file is empty."]);
  });

  it("reads compact date-times", () => {
    const r = parsePunchFile("101,20261127080000\n");
    expect(r.scans[0]?.time).toBe("2026-11-27 08:00:00");
  });
});
