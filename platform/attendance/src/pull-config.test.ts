import { describe, expect, it } from "vitest";
import { inCidr, ipv4ToInt, pullConfigFromEnv, pullHostProblem, DEFAULT_PULL_CIDRS } from "./pull-config.js";

describe("which addresses the server may pull from", () => {
  const cfg = { enabled: true, cidrs: DEFAULT_PULL_CIDRS };
  it("allows the private LAN ranges and nothing else by default", () => {
    for (const ip of ["192.168.1.50", "10.20.30.40", "172.16.0.9", "172.31.255.254"]) expect(pullHostProblem(ip, cfg)).toBeNull();
    for (const ip of ["127.0.0.1", "169.254.169.254", "8.8.8.8", "172.32.0.1", "0.0.0.0", "100.64.0.1"]) expect(pullHostProblem(ip, cfg)).toMatch(/outside/);
  });
  it("accepts only IPv4 addresses, never names or odd spellings", () => {
    for (const h of ["localhost", "device.example.com", "192.168.1", "192.168.1.256", "192.168.001.5", "::1", "192.168.1.5:4370", "0x7f.0.0.1", ""]) expect(pullHostProblem(h, cfg)).toMatch(/IPv4/);
  });
  it("honours the operator's list", () => {
    expect(pullHostProblem("127.0.0.1", { enabled: true, cidrs: ["127.0.0.0/8"] })).toBeNull();
    expect(pullHostProblem("192.168.1.5", { enabled: true, cidrs: ["192.168.1.5"] })).toBeNull();
    expect(pullHostProblem("192.168.1.6", { enabled: true, cidrs: ["192.168.1.5"] })).toMatch(/outside/);
  });
  it("reads the settings from the environment; off unless switched on", () => {
    expect(pullConfigFromEnv({})).toEqual({ enabled: false, cidrs: DEFAULT_PULL_CIDRS });
    expect(pullConfigFromEnv({ DEVICE_PULL_ENABLED: "true", DEVICE_PULL_ALLOWED_CIDRS: "10.1.0.0/16, 192.168.5.0/24" })).toEqual({ enabled: true, cidrs: ["10.1.0.0/16", "192.168.5.0/24"] });
  });
  it("matches bit boundaries", () => {
    expect(inCidr("10.1.255.255", "10.1.0.0/16")).toBe(true);
    expect(inCidr("10.2.0.0", "10.1.0.0/16")).toBe(false);
    expect(inCidr("1.2.3.4", "0.0.0.0/0")).toBe(true);
    expect(ipv4ToInt("255.255.255.255")).toBe(4294967295);
  });
});
