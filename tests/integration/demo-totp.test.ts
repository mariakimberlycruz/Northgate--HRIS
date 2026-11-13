import { describe, expect, it } from "vitest";
import { generateTotpSecret, verifyTotp } from "@northgate/platform-identity";

// The demo's two-factor helper (scripts/demo-totp.mjs) is an authenticator app in a script: it turns the setup key shown on the enrollment page
// into the current six-digit code. It does not change or bypass the check: the server's own verifier is what must accept the code. Fake data only.
const helper = (await import("../../scripts/demo-totp.mjs")) as { totpNow(key: string, at?: Date): string; secondsLeft(at?: Date): number };

describe("scripts/demo-totp.mjs", () => {
  it("makes a code that the server's own verifier accepts for the same key, now and at other times", () => {
    for (let i = 0; i < 20; i++) {
      const secret = generateTotpSecret();
      const at = new Date(Date.UTC(2026, 10, 13, 12, 0, 0) + i * 7_919_000);
      const code = helper.totpNow(secret, at);
      expect(code).toMatch(/^\d{6}$/);
      expect(verifyTotp(secret, code, null, at), `key ${i}`).toMatchObject({ ok: true });
    }
  });

  it("reads the key as the page shows it (groups of four, spaces, lower case) and gives the same code", () => {
    const secret = generateTotpSecret();
    const at = new Date("2026-11-13T12:00:10Z");
    const shown = secret.replace(/(.{4})/g, "$1 ").trim().toLowerCase();
    expect(helper.totpNow(shown, at)).toBe(helper.totpNow(secret, at));
  });

  it("makes a different code for a different key, and a different code in the next 30 seconds", () => {
    const [a, b] = [generateTotpSecret(), generateTotpSecret()];
    const at = new Date("2026-11-13T12:00:10Z");
    expect(helper.totpNow(a, at)).not.toBe(helper.totpNow(b, at));
    expect(helper.totpNow(a, at)).not.toBe(helper.totpNow(a, new Date(at.getTime() + 30_000)));
  });

  it("refuses a key that is not a key, instead of printing a code that cannot work", () => {
    for (const bad of ["", "not a key!", "1111 1111", "ABC"]) expect(() => helper.totpNow(bad), JSON.stringify(bad)).toThrow(/setup key/i);
  });

  it("says how many seconds the current code has left", () => {
    expect(helper.secondsLeft(new Date("2026-11-13T12:00:00Z"))).toBe(30);
    expect(helper.secondsLeft(new Date("2026-11-13T12:00:29Z"))).toBe(1);
    expect(helper.secondsLeft(new Date("2026-11-13T12:00:30Z"))).toBe(30);
  });
});
