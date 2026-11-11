import * as OTPAuth from "otpauth";

const PERIOD = 30;
const DIGITS = 6;

export const totpStep = (at: Date): number => Math.floor(at.getTime() / 1000 / PERIOD);

export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function totpUri(secretBase32: string, accountLabel: string, issuer = "Northgate HRIS"): string {
  return new OTPAuth.TOTP({
    issuer,
    label: accountLabel,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
    digits: DIGITS,
    period: PERIOD,
  }).toString();
}

export type TotpResult = { ok: true; step: number } | { ok: false };

/**
 * Accepts the current step and one step either side. A step at or before `lastAcceptedStep` is a replay and is refused.
 */
export function verifyTotp(secretBase32: string, code: string, lastAcceptedStep: number | null, now: Date): TotpResult {
  if (!/^\d{6}$/.test(code)) return { ok: false };
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secretBase32), digits: DIGITS, period: PERIOD });
  const delta = totp.validate({ token: code, timestamp: now.getTime(), window: 1 });
  if (delta === null) return { ok: false };
  const step = totpStep(now) + delta;
  if (lastAcceptedStep !== null && step <= lastAcceptedStep) return { ok: false };
  return { ok: true, step };
}
