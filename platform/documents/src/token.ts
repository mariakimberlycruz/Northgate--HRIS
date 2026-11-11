import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const DOWNLOAD_TTL_MS = 5 * 60_000;

export class DownloadTokenError extends Error {
  constructor(
    readonly code: "invalid" | "expired",
    message: string,
  ) {
    super(message);
    this.name = "DownloadTokenError";
  }
}

export interface DownloadClaims {
  tenantId: string;
  documentId: string;
  version: number;
  userId: string;
  roles: string;
  /** Why the person asked for the file; recorded in the access log when the link is used. */
  reason?: string;
}

export interface VerifiedDownload extends DownloadClaims {
  exp: number;
  nonce: string;
}

/** A key of its own, derived from the signing secret, so an access token can never be replayed as a download link. */
const key = (secret: string): Buffer => Buffer.from(hkdfSync("sha256", secret, "northgate", "document-download-v1", 32));

const b64 = (b: Buffer | string): string => Buffer.from(b).toString("base64url");

/** A short-lived signed link (BRS C7: 5 minutes). Not a JWT; the body is signed with HMAC-SHA256. */
export function signDownloadToken(secret: string, claims: DownloadClaims, now: Date): string {
  const body = b64(JSON.stringify({ ...claims, exp: now.getTime() + DOWNLOAD_TTL_MS, nonce: randomBytes(9).toString("base64url") }));
  return `${body}.${b64(createHmac("sha256", key(secret)).update(body).digest())}`;
}

export function verifyDownloadToken(secret: string, token: string, now: Date): VerifiedDownload {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new DownloadTokenError("invalid", "The link is not valid.");
  const expected = createHmac("sha256", key(secret)).update(parts[0]).digest();
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new DownloadTokenError("invalid", "The link is not valid.");
  let claims: VerifiedDownload;
  try {
    claims = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as VerifiedDownload;
  } catch {
    throw new DownloadTokenError("invalid", "The link is not valid.");
  }
  if (typeof claims.exp !== "number" || typeof claims.tenantId !== "string" || typeof claims.documentId !== "string" || typeof claims.userId !== "string") {
    throw new DownloadTokenError("invalid", "The link is not valid.");
  }
  if (now.getTime() > claims.exp) throw new DownloadTokenError("expired", "The link has expired. Ask for a new one.");
  return claims;
}
