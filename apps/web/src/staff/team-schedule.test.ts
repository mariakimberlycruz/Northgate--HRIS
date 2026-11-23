import { describe, expect, it } from "vitest";
import { fillWith, monthDays } from "./team-schedule";

// D276: the month list (day 1 to the last day) and "Fill every day with" a shift.
describe("the month list", () => {
  it("has every day of the month, leap years included", () => {
    expect(monthDays("2026-12")).toHaveLength(31);
    expect(monthDays("2026-12")[0]).toBe("2026-12-01");
    expect(monthDays("2026-11").at(-1)).toBe("2026-11-30");
    expect(monthDays("2028-02")).toHaveLength(29);
    expect(monthDays("")).toEqual([]);
  });

  it("fills with a shift; the shift's own rest days become days off", () => {
    const night = { id: "n", code: "NIGHT", name: "Night", start: "22:00", end: "06:00", restDays: [0, 6], active: true };
    const f = fillWith(monthDays("2026-12"), night);
    expect(f["2026-12-01"]).toBe("n"); // Tuesday
    expect(f["2026-12-05"]).toBe("off"); // Saturday
    expect(f["2026-12-06"]).toBe("off"); // Sunday
    // a shift with no rest days of its own fills every day
    expect(Object.values(fillWith(monthDays("2026-12"), { ...night, restDays: null })).every((v) => v === "n")).toBe(true);
  });
});
