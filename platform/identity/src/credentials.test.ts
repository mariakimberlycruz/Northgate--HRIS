import { describe, expect, it } from "vitest";
import * as OTPAuth from "otpauth";
import { hashPassword, verifyPassword } from "./password.js";
import { generateTotpSecret, totpStep, verifyTotp } from "./totp.js";

describe("password hashing", () => {
  it("uses Argon2id and verifies only the right password", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "correct horse battery")).toBe(true);
    expect(await verifyPassword(hash, "wrong")).toBe(false);
  });

  it("returns false (not throw) for a malformed hash", async () => {
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
  });
});

describe("TOTP", () => {
  const secret = generateTotpSecret();
  const now = new Date("2026-11-10T00:00:00Z");
  const codeAt = (t: Date) =>
    new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 }).generate({
      timestamp: t.getTime(),
    });

  it("accepts the current code and reports its step", () => {
    expect(verifyTotp(secret, codeAt(now), null, now)).toEqual({ ok: true, step: totpStep(now) });
  });

  it("rejects replay of an already used step", () => {
    expect(verifyTotp(secret, codeAt(now), totpStep(now), now).ok).toBe(false);
  });

  it("accepts the previous step inside the +/-1 window but not two steps old", () => {
    expect(verifyTotp(secret, codeAt(new Date(now.getTime() - 30_000)), null, now).ok).toBe(true);
    expect(verifyTotp(secret, codeAt(new Date(now.getTime() - 90_000)), null, now).ok).toBe(false);
  });

  it("rejects malformed codes", () => {
    expect(verifyTotp(secret, "abc", null, now).ok).toBe(false);
    expect(verifyTotp(secret, "", null, now).ok).toBe(false);
  });
});
