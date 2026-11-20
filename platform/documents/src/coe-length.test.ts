import { describe, expect, it } from "vitest";
import { serviceLength } from "./coe.js";

// Length of service on a certificate's details box (D258).
describe("serviceLength", () => {
  it("counts whole years and months", () => {
    expect(serviceLength("2022-03-02", "2026-11-19")).toBe("4 yrs, 8 mos");
    expect(serviceLength("2025-11-19", "2026-11-19")).toBe("1 yr");
    expect(serviceLength("2026-10-20", "2026-11-19")).toBe("Less than a month");
    expect(serviceLength("2026-09-19", "2026-11-19")).toBe("2 mos");
    expect(serviceLength(null, "2026-11-19")).toBe("");
  });
});
