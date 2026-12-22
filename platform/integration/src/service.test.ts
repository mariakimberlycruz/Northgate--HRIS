import { describe, expect, it } from "vitest";
import { checkTarget, RETRY_SECONDS, SCOPES } from "./service.js";

// What a webhook may point at, in production (local targets off), and a few constants the rest of the system leans on.
describe("webhook targets", () => {
  const refused = (u: string, local = false) => expect(() => checkTarget(u, local), u).toThrowError(/webhook URL/);
  it("accepts a public https URL", () => {
    expect(checkTarget("https://hooks.example.com/northgate?x=1", false).hostname).toBe("hooks.example.com");
    expect(checkTarget("https://8.8.8.8:8443/h", false).port).toBe("8443");
  });
  it("refuses http, credentials, private, loopback, link-local and internal names", () => {
    for (const u of [
      "http://hooks.example.com/h", "ftp://example.com/h", "https://user:pw@example.com/h", "not a url",
      "https://localhost/h", "https://127.0.0.1/h", "https://127.1.2.3/h", "https://[::1]/h", "https://0.0.0.0/h", "https://10.1.2.3/h", "https://172.16.0.1/h", "https://172.31.255.255/h",
      "https://192.168.0.10/h", "https://169.254.169.254/latest/meta-data", "https://100.64.0.1/h", "https://[fd00::1]/h", "https://[fe80::1]/h", "https://[::ffff:10.0.0.1]/h",
      "https://intranet/h", "https://db.internal/h", "https://printer.local/h", "https://app.localhost/h",
    ]) refused(u);
    // just outside the private ranges
    expect(() => checkTarget("https://172.32.0.1/h", false)).not.toThrow();
    expect(() => checkTarget("https://172.15.0.1/h", false)).not.toThrow();
    expect(() => checkTarget("https://11.0.0.1/h", false)).not.toThrow();
  });
  it("local targets are only allowed when the service says so, and only local ones over http", () => {
    expect(checkTarget("http://localhost:9999/h", true).hostname).toBe("localhost");
    expect(checkTarget("http://[::1]:9999/h", true).hostname).toBe("[::1]");
    refused("http://example.com/h", true);
    refused("https://10.0.0.1/h", true);
  });
});

describe("constants", () => {
  it("six tries in all: a first attempt and five waits that grow", () => {
    expect(RETRY_SECONDS).toEqual([60, 300, 1800, 7200, 21600]);
  });
  it("no scope grants a sensitive field or a payroll permission", () => {
    const all = Object.values(SCOPES).flat().map(([p]) => p);
    for (const p of all) expect(p).toMatch(/^(employee|attendance|leave)\./);
    expect(Object.keys(SCOPES).sort()).toEqual(["attendance:read", "attendance:write", "employees:read", "employees:write", "leave:read"]);
  });
});

describe("resolved-address guard (SSRF)", () => {
  it("treats private, loopback, link-local and mapped addresses as private", async () => {
    const { isPrivateAddress } = await import("./service.js");
    for (const a of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });
  it("refuses a https target given as a private literal", async () => {
    const { assertPublicResolution } = await import("./service.js");
    await expect(assertPublicResolution("https://169.254.169.254/latest")).rejects.toThrow();
  });
});
