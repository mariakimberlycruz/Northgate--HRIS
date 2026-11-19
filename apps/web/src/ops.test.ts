import { describe, expect, it } from "vitest";
import { clock12, exceptionsOf, flagsOf, headcountSeries, linePoints, pctChange, pesoCompact, pipelineIndex, runCode, streamStamp, summarise, sumMoney, type Day } from "./ops";

// The Operations overview's figures. All data is made up.
const day = (o: Partial<Day>): Day => ({ employeeId: "e", workDate: "2026-11-17", status: "present", dayType: "regular", restDay: false, scheduledMinutes: 480, workedMinutes: 480, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 0, otMinutesApproved: 0, ndMinutes: 0, locked: false, ...o });

describe("overview figures", () => {
  it("sums money exactly and shows it compactly", () => {
    expect(sumMoney(["0.10", "0.20", "1000.005", "-0.30"])).toBe("1000.00");
    expect(pesoCompact("514300.25")).toBe("₱514.3k");
    expect(pctChange("102.30", "100.00")).toBe("+2.3%");
    expect(pctChange("1", "0")).toBeNull();
  });
  it("counts attendance and lists exceptions, most serious first", () => {
    const days = [day({ lateMinutes: 47 }), day({ status: "absent", workedMinutes: 0 }), day({ status: "leave", workedMinutes: 0 }), day({ status: "incomplete" }), day({ otMinutesAvailable: 180 }), day({})];
    expect(flagsOf(days[0]!)).toEqual(["Late 47 min"]);
    expect(summarise(days)).toEqual({ present: 4, late: 1, onLeave: 1, absent: 1, incomplete: 1, flagged: 4 });
    expect(exceptionsOf(days).map((e) => e.kind)).toEqual(["ABSENT", "MISSING PUNCH", "LATE", "OVERTIME"]);
  });
  it("works out headcount by month from hire and separation dates", () => {
    const s = headcountSeries([{ dateHired: "2026-01-10" }, { dateHired: "2026-06-01", separatedOn: "2026-09-01" }, { dateHired: "2025-01-01" }, { dateHired: "2026-12-01", status: "pre_hire" }], "2026-11-17", 12);
    expect(s.map((x) => x.count)).toEqual([1, 2, 2, 2, 2, 2, 3, 3, 3, 2, 2, 2]);
    expect(s[0]).toMatchObject({ month: "2025-12", label: "D" });
  });
  it("places a run on the pipeline and names it", () => {
    expect(pipelineIndex("computed")).toBe(1);
    expect(pipelineIndex("paid")).toBe(4);
    expect(pipelineIndex("voided")).toBe(-1);
    expect(runCode("2026-11-01", "semi_monthly")).toBe("PR-2026-21");
    expect(runCode("2026-11-01", "monthly")).toBe("PR-2026-11");
  });
  it("stamps events and draws a line inside its box", () => {
    const now = new Date("2026-11-17T02:00:00Z"); // 10:00 in Manila
    expect(streamStamp("2026-11-17T01:42:00Z", now)).toBe("9:42 AM");
    expect(streamStamp("2026-11-16T05:00:00Z", now)).toBe("Yesterday");
    expect(streamStamp("2026-11-15T05:00:00Z", now)).toBe("Nov 15");
    const p = linePoints([1, 2, 3], 100, 50);
    expect(p[0]!.x).toBe(6);
    expect(p[2]!.x).toBe(94);
    expect(Math.min(...p.map((q) => q.y))).toBeGreaterThanOrEqual(6);
  });
});

describe("clock12: a shift's 24-hour time shown 12-hour", () => {
  it("reads morning, noon, evening and midnight", () => {
    expect(["08:00", "12:00", "17:30", "00:15", "23:59", ""].map(clock12)).toEqual(["8:00 AM", "12:00 PM", "5:30 PM", "12:15 AM", "11:59 PM", ""]);
  });
});
