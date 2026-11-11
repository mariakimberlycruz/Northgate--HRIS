import { describe, expect, it } from "vitest";
import { HealthController } from "./health.controller.js";

describe("HealthController", () => {
  it("reports ok for the api role", () => {
    expect(new HealthController().check()).toEqual({ status: "ok", role: "api" });
  });
});
