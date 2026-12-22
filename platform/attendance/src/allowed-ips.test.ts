import { describe, expect, it } from "vitest";
import { allowedIpProblem, ipOnList } from "./pull-config.js";

describe("device IP allow-list", () => {
  it("accepts an address or a range of /8 to /32 and refuses anything else", () => {
    for (const e of ["203.0.113.7", "192.168.1.0/24", "10.0.0.0/8", "1.2.3.4/32"]) expect(allowedIpProblem(e), e).toBeNull();
    for (const e of ["", "0.0.0.0/0", "10.0.0.0/7", "1.2.3.4/33", "example.com", "1.2.3", "::1", "1.2.3.4/24/1", "010.0.0.1"]) expect(allowedIpProblem(e), e).not.toBeNull();
  });
  it("an empty list allows everyone; a set list allows only what is on it", () => {
    expect(ipOnList([], "8.8.8.8")).toBe(true);
    const list = ["203.0.113.7", "192.168.1.0/24"];
    expect(ipOnList(list, "203.0.113.7")).toBe(true);
    expect(ipOnList(list, "192.168.1.99")).toBe(true);
    expect(ipOnList(list, "::ffff:192.168.1.99")).toBe(true);
    expect(ipOnList(list, "203.0.113.8")).toBe(false);
    expect(ipOnList(list, "192.168.2.1")).toBe(false);
    expect(ipOnList(list, "2001:db8::1")).toBe(false);
    expect(ipOnList(list, "")).toBe(false);
  });
});
