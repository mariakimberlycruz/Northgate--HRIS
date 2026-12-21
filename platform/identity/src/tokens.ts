import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { DomainError } from "@northgate/validation";
import { isUuid, type Clock } from "@northgate/platform-db";

/** full: everything the roles allow; mfa_enrollment: only enrolling two-step; password_change: only replacing a starting password (D239). */
export type SessionScope = "full" | "mfa_enrollment" | "password_change";

export interface AccessClaims {
  sub: string;
  /** Optional on purpose: a token without tenant context must be refused by the guard with a 403. */
  tid?: string;
  sid?: string;
  roles: string[];
  scope: SessionScope;
  tk: "customer" | "platform";
  /** Set only on a support session (D345): the sid is then the support grant, not an auth_session. */
  sup?: boolean;
  /** Support session only: the engineer's own platform tenant and sign-in session, so ending or disabling that sign-in ends this at once. */
  pt?: string;
  ps?: string;
  iat: number;
  exp: number;
}

const ISSUER = "northgate-hris";
const AUDIENCE = "northgate-api";

export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export class TokenService {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    private readonly clock: Clock,
    private readonly accessTtlSeconds = 15 * 60,
  ) {
    if (secret.length < 32) throw new Error("JWT signing secret must be at least 32 characters");
    this.key = new TextEncoder().encode(secret);
  }

  async signAccess(c: {
    userId: string;
    tenantId: string;
    sessionId: string;
    roles: string[];
    scope: SessionScope;
    tenantKind: "customer" | "platform";
    /** A support session (D345): ends no later than `ttlSeconds` from now, which the caller keeps inside the grant. */
    support?: { ttlSeconds: number; platformTenantId: string; platformSessionId: string };
  }): Promise<{ token: string; expiresIn: number }> {
    const iat = Math.floor(this.clock.now().getTime() / 1000);
    const ttl = c.support ? Math.max(1, Math.min(this.accessTtlSeconds, Math.floor(c.support.ttlSeconds))) : this.accessTtlSeconds;
    const token = await new SignJWT({ tid: c.tenantId, sid: c.sessionId, roles: c.roles, scope: c.scope, tk: c.tenantKind, ...(c.support ? { sup: true, pt: c.support.platformTenantId, ps: c.support.platformSessionId } : {}) })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(c.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ttl)
      .sign(this.key);
    return { token, expiresIn: ttl };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: AUDIENCE,
        currentDate: this.clock.now(),
      });
      if (typeof payload.sub !== "string") throw new Error("no subject");
      const scope = payload["scope"] === "mfa_enrollment" || payload["scope"] === "password_change" || payload["scope"] === "full" ? (payload["scope"] as SessionScope) : null;
      if (!scope) throw new Error("bad scope");
      return {
        sub: payload.sub,
        ...(typeof payload["tid"] === "string" ? { tid: payload["tid"] } : {}),
        ...(typeof payload["sid"] === "string" ? { sid: payload["sid"] } : {}),
        roles: Array.isArray(payload["roles"]) ? (payload["roles"] as unknown[]).map(String) : [],
        scope,
        tk: payload["tk"] === "platform" ? "platform" : "customer",
        ...(payload["sup"] === true && typeof payload["pt"] === "string" && typeof payload["ps"] === "string" ? { sup: true, pt: payload["pt"], ps: payload["ps"] } : {}),
        iat: payload.iat ?? 0,
        exp: payload.exp ?? 0,
      };
    } catch {
      throw new DomainError(401, "invalid_token", "The access token is missing, invalid or expired.");
    }
  }

  /** Refresh tokens carry their tenant so the lookup can run under RLS: rt.<tenantId>.<secret>. */
  newRefreshToken(tenantId: string): { token: string; hash: string } {
    const token = `rt.${tenantId}.${randomToken(32)}`;
    return { token, hash: sha256Hex(token) };
  }

  parseRefreshToken(token: string): { tenantId: string; hash: string } | null {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "rt" || !isUuid(parts[1])) return null;
    return { tenantId: parts[1], hash: sha256Hex(token) };
  }
}
