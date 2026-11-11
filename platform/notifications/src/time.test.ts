import { describe, expect, it } from "vitest";
import { inQuietHours, isValidHm, isValidTimeZone, nextAllowed, nextLocalTime } from "./time.js";

const MNL = "Asia/Manila"; // UTC+8, no daylight saving
const NIGHT = { start: "22:00", end: "07:00" };
const at = (iso: string) => new Date(iso);

describe("quiet hours", () => {
  it("covers a window that crosses midnight, start inclusive, end exclusive", () => {
    expect(inQuietHours(at("2026-11-10T15:30:00Z"), NIGHT, MNL)).toBe(true); // 23:30 Manila
    expect(inQuietHours(at("2026-11-10T14:00:00Z"), NIGHT, MNL)).toBe(true); // 22:00 exactly
    expect(inQuietHours(at("2026-11-10T20:00:00Z"), NIGHT, MNL)).toBe(true); // 04:00 next day
    expect(inQuietHours(at("2026-11-10T23:00:00Z"), NIGHT, MNL)).toBe(false); // 07:00 exactly: over
    expect(inQuietHours(at("2026-11-10T00:00:00Z"), NIGHT, MNL)).toBe(false); // 08:00
    expect(inQuietHours(at("2026-11-10T13:59:00Z"), NIGHT, MNL)).toBe(false); // 21:59
  });

  it("covers a same-day window", () => {
    const lunch = { start: "12:00", end: "13:00" };
    expect(inQuietHours(at("2026-11-10T04:30:00Z"), lunch, MNL)).toBe(true);
    expect(inQuietHours(at("2026-11-10T05:00:00Z"), lunch, MNL)).toBe(false);
  });

  it("no quiet hours means never quiet", () => {
    expect(inQuietHours(at("2026-11-10T15:30:00Z"), null, MNL)).toBe(false);
  });

  it("defers to the end of the window, in the user's own time zone", () => {
    expect(nextAllowed(at("2026-11-10T15:30:00Z"), NIGHT, MNL)).toEqual(at("2026-11-10T23:00:00Z")); // 07:00 Manila tomorrow
    expect(nextAllowed(at("2026-11-10T20:00:00Z"), NIGHT, MNL)).toEqual(at("2026-11-10T23:00:00Z")); // 07:00 Manila the same morning
    expect(nextAllowed(at("2026-11-10T04:30:00Z"), { start: "12:00", end: "13:00" }, MNL)).toEqual(at("2026-11-10T05:00:00Z"));
    // New York in November is UTC-5: 23:30 local is 04:30 UTC, the window ends at 07:00 local = 12:00 UTC
    expect(nextAllowed(at("2026-11-11T04:30:00Z"), NIGHT, "America/New_York")).toEqual(at("2026-11-11T12:00:00Z"));
  });

  it("does not delay anything outside the window or without one", () => {
    const t = at("2026-11-10T03:00:00Z"); // 11:00 Manila
    expect(nextAllowed(t, NIGHT, MNL)).toEqual(t);
    expect(nextAllowed(t, null, MNL)).toEqual(t);
  });
});

describe("nextLocalTime", () => {
  it("is the next occurrence strictly after now", () => {
    expect(nextLocalTime(at("2026-11-10T15:30:00Z"), "08:00", MNL)).toEqual(at("2026-11-11T00:00:00Z"));
    expect(nextLocalTime(at("2026-11-10T00:00:00Z"), "08:00", MNL)).toEqual(at("2026-11-11T00:00:00Z")); // exactly 08:00 now
    expect(nextLocalTime(at("2026-11-09T23:59:00Z"), "08:00", MNL)).toEqual(at("2026-11-10T00:00:00Z"));
  });
});

describe("validation helpers", () => {
  it("accepts real time zones and clock times only", () => {
    expect(isValidTimeZone("Asia/Manila")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    for (const ok of ["00:00", "07:05", "23:59"]) expect(isValidHm(ok), ok).toBe(true);
    for (const bad of ["24:00", "7:00", "07:60", "07:00:00", "noon", ""]) expect(isValidHm(bad), bad).toBe(false);
  });
});
