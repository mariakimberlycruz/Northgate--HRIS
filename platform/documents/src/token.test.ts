import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DOWNLOAD_TTL_MS, DownloadTokenError, signDownloadToken, verifyDownloadToken } from "./token.js";

const SECRET = "a-test-secret-that-is-long-enough-0123456789";
const payload = { tenantId: "t1", documentId: "d1", version: 2, userId: "u1", roles: "hr_admin" };
const T0 = new Date("2026-11-11T00:00:00Z");

describe("document download tokens", () => {
  it("round-trips and expires after five minutes", () => {
    expect(DOWNLOAD_TTL_MS).toBe(5 * 60_000);
    const token = signDownloadToken(SECRET, payload, T0);
    expect(verifyDownloadToken(SECRET, token, new Date(T0.getTime() + 4 * 60_000 + 59_000))).toMatchObject(payload);
    expect(() => verifyDownloadToken(SECRET, token, new Date(T0.getTime() + 5 * 60_000 + 1))).toThrowError(expect.objectContaining({ code: "expired" }));
  });

  it("rejects a token signed with another secret, a tampered payload, and garbage", () => {
    const token = signDownloadToken(SECRET, payload, T0);
    expect(() => verifyDownloadToken("another-secret-another-secret-another-secret", token, T0)).toThrowError(DownloadTokenError);
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), documentId: "d2" })).toString("base64url");
    expect(() => verifyDownloadToken(SECRET, `${forged}.${sig}`, T0)).toThrowError(expect.objectContaining({ code: "invalid" }));
    for (const g of ["", "abc", "a.b.c", "....", `${body}.`, `.${sig}`]) {
      expect(() => verifyDownloadToken(SECRET, g, T0), g).toThrowError(DownloadTokenError);
    }
  });

  it("each token is unique, so a link can be told apart from another", () => {
    expect(signDownloadToken(SECRET, payload, T0)).not.toBe(signDownloadToken(SECRET, payload, T0));
  });

  it("is not a JWT, and the access-token secret itself cannot be used to forge one", () => {
    const token = signDownloadToken(SECRET, payload, T0);
    const [body] = token.split(".");
    expect(token.split(".")).toHaveLength(2); // a JWT has three parts
    // signing the same body directly with the raw secret (as an access token would be) does not verify: the key is derived
    const forged = `${body}.${createHmac("sha256", SECRET).update(body!).digest("base64url")}`;
    expect(() => verifyDownloadToken(SECRET, forged, T0)).toThrowError(expect.objectContaining({ code: "invalid" }));
  });
});
