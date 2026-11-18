import { describe, expect, it } from "vitest";
import { addDays, datesBetween, hourRange, isOffsetType, manilaDate, manilaMinutes, mondayOf, punchDays, teamDay } from "./mytime-data";

// Made-up punches. Manila is UTC+8, so 00:30Z is 08:30 the same day and 17:00Z is 01:00 the next day.
describe("my time helpers", () => {
  it("reads instants in Manila time", () => {
    expect(manilaDate("2026-11-16T00:30:00Z")).toBe("2026-11-16");
    expect(manilaMinutes("2026-11-16T00:30:00Z")).toBe(8 * 60 + 30);
    expect(manilaDate("2026-11-16T17:00:00Z")).toBe("2026-11-17");
  });

  it("makes one row per day: first time in and last time out", () => {
    const rows = punchDays(
      [
        { id: "1", direction: "in", punchedAt: "2026-11-16T00:30:00Z" },
        { id: "2", direction: "out", punchedAt: "2026-11-16T04:00:00Z" },
        { id: "3", direction: "in", punchedAt: "2026-11-16T05:00:00Z" },
        { id: "4", direction: "out", punchedAt: "2026-11-16T09:45:00Z" },
        { id: "5", direction: "in", punchedAt: "2026-11-18T01:00:00Z" },
      ],
      "2026-11-16",
      "2026-11-18",
    );
    expect(rows.map((r) => r.date)).toEqual(["2026-11-16", "2026-11-17", "2026-11-18"]);
    expect(rows[0]).toMatchObject({ inMin: 510, outMin: 17 * 60 + 45, punches: 4 });
    expect(rows[1]).toMatchObject({ timeIn: null, timeOut: null, punches: 0 });
    expect(rows[2]).toMatchObject({ inMin: 9 * 60, timeOut: null });
  });

  it("ignores a time out that comes before the first time in", () => {
    const [r] = punchDays([{ id: "1", direction: "out", punchedAt: "2026-11-16T00:10:00Z" }, { id: "2", direction: "in", punchedAt: "2026-11-16T00:30:00Z" }], "2026-11-16", "2026-11-16");
    expect(r).toMatchObject({ inMin: 510, timeOut: null });
  });

  it("picks a chart range around the punches, on even hours, at least 8 hours", () => {
    expect(hourRange([])).toEqual({ start: 6, end: 20 });
    const rows = punchDays([{ id: "1", direction: "in", punchedAt: "2026-11-16T00:30:00Z" }, { id: "2", direction: "out", punchedAt: "2026-11-16T09:45:00Z" }], "2026-11-16", "2026-11-16");
    expect(hourRange(rows)).toEqual({ start: 6, end: 20 });
    const short = punchDays([{ id: "1", direction: "in", punchedAt: "2026-11-16T02:00:00Z" }, { id: "2", direction: "out", punchedAt: "2026-11-16T03:00:00Z" }], "2026-11-16", "2026-11-16");
    const r = hourRange(short);
    expect(r.end - r.start).toBeGreaterThanOrEqual(8);
    expect(r.start % 2).toBe(0);
  });

  it("does date arithmetic", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(datesBetween("2026-11-16", "2026-11-18")).toHaveLength(3);
    expect(mondayOf("2026-11-18")).toBe("2026-11-16"); // a Wednesday
    expect(mondayOf("2026-11-22")).toBe("2026-11-16"); // a Sunday
    expect(mondayOf("2026-11-16")).toBe("2026-11-16");
  });

  it("recognises an offset leave type by name or code", () => {
    expect(isOffsetType({ name: "Offset" })).toBe(true);
    expect(isOffsetType({ name: "Time off", code: "CTO" })).toBe(true);
    expect(isOffsetType({ name: "Compensatory time off" })).toBe(true);
    expect(isOffsetType({ name: "Vacation leave", code: "VL" })).toBe(false);
  });

  it("works out a team member's day for the manager", () => {
    const p = (id: string, direction: string, t: string) => ({ id, direction, punchedAt: new Date(`2026-11-16T${t}:00+08:00`).toISOString() });
    expect(teamDay([], true)).toMatchObject({ state: "none", timeIn: null, timeOut: null, workedMin: null });
    const inNow = teamDay([p("1", "in", "08:05")], true);
    expect(inNow.state).toBe("in");
    expect(inNow.workedMin).toBeNull();
    expect(teamDay([p("1", "in", "08:05")], false).state).toBe("missing-out");
    const full = teamDay([p("4", "out", "17:10"), p("1", "in", "08:00"), p("2", "out", "12:00"), p("3", "in", "13:00")], true);
    expect(full.state).toBe("out");
    expect(full.punches.map((x) => x.id)).toEqual(["1", "2", "3", "4"]);
    expect(full.workedMin).toBe(9 * 60 + 10);
    expect(full.timeIn).toBe(p("1", "in", "08:00").punchedAt);
    expect(full.timeOut).toBe(p("4", "out", "17:10").punchedAt);
    expect(teamDay([p("1", "in", "08:00"), p("2", "out", "12:00"), p("3", "in", "13:00")], true).state).toBe("in");
  });
});
