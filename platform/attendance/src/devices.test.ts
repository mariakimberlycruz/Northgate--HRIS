import { describe, expect, it } from "vitest";
import { scanInstant } from "./devices.js";

// The times the vendor-neutral endpoint accepts (D319). Pure function; made-up times.
describe("scanInstant", () => {
  it("honours an offset or Z in the time itself", () => {
    expect(scanInstant("2026-11-27T08:00:00+08:00", 0)?.toISOString()).toBe("2026-11-27T00:00:00.000Z");
    expect(scanInstant("2026-11-27 08:00:00+0800", 0)?.toISOString()).toBe("2026-11-27T00:00:00.000Z");
    expect(scanInstant("2026-11-27T08:00:00Z", 480)?.toISOString()).toBe("2026-11-27T08:00:00.000Z");
  });
  it("reads a time with no offset as the device's local time", () => {
    expect(scanInstant("2026-11-27 08:00:00", 480)?.toISOString()).toBe("2026-11-27T00:00:00.000Z");
    expect(scanInstant("2026-11-27T08:00:00.250", 480)?.toISOString()).toBe("2026-11-27T00:00:00.000Z");
  });
  it("rejects times that do not exist", () => {
    expect(scanInstant("2026-02-30 08:00:00", 480)).toBeNull();
    expect(scanInstant("2026-13-01T08:00:00Z", 0)).toBeNull();
  });
});
