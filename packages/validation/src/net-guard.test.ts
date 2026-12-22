import { describe, expect, it } from "vitest";
import { assertHostResolvesPublic, isPrivateAddress } from "./net-guard.js";

describe("net guard", () => {
  it("knows private addresses", () => {
    for (const a of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "2606:4700:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });
  it("refuses a private literal and a name that cannot be resolved", async () => {
    await expect(assertHostResolvesPublic("169.254.169.254", "x", "no")).rejects.toMatchObject({ status: 400, code: "x" });
    await expect(assertHostResolvesPublic("nonexistent.invalid", "x", "no")).rejects.toMatchObject({ code: "x" });
    await expect(assertHostResolvesPublic("localhost", "x", "no")).rejects.toMatchObject({ code: "x" });
  });
});
