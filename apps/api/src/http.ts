import {
  Catch,
  Inject,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExceptionFilter,
  type ArgumentsHost,
  type ExecutionContext,
} from "@nestjs/common";
import { HttpException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DomainError, forbidden } from "@northgate/validation";
import { logLine } from "@northgate/platform-audit";
import { authorize, supportMayRead, type AccessClaims, type Principal, type Resource, type SessionScope } from "@northgate/platform-identity";
import type { Services } from "./compose.js";

export const SERVICES = Symbol("SERVICES");
const PUBLIC = "northgate:public";
const ALLOW_ENROLLMENT = "northgate:allow-enrollment";
const ALLOW_PASSWORD_CHANGE = "northgate:allow-password-change";

/** Route needs no token (login, refresh, activation, health). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Route may be used by a session that still has to enroll in MFA. */
export const AllowEnrollment = () => SetMetadata(ALLOW_ENROLLMENT, true);
/** Route may be used by a session that signed in with a starting password and must replace it first (D239). */
export const AllowPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

export interface AuthContext {
  claims: AccessClaims;
  principal: Principal;
  sessionId: string;
  scope: SessionScope;
}
export interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  query: Record<string, unknown>;
  auth?: AuthContext;
}

export const authOf = (req: HttpRequest): AuthContext => {
  if (!req.auth) throw new DomainError(401, "unauthenticated", "Authentication is required.");
  return req.auth;
};

/** Throws 403 unless the principal holds the permission for this resource. */
export function requirePermission(p: Principal, permission: string, resource: Resource): void {
  const d = authorize(p, permission, resource);
  if (!d.allowed) throw forbidden();
}

/** True if the principal holds the permission at any scope (used to separate "no access" from "not this one"). */
export const hasGrant = (p: Principal, permission: string): boolean => p.grants.some((g) => g.permission === permission);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(SERVICES) private readonly s: Services,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<HttpRequest>();
    const header = req.headers["authorization"];
    const raw = Array.isArray(header) ? header[0] : header;
    const match = raw?.match(/^Bearer\s+(\S+)$/i);
    if (!match) throw new DomainError(401, "unauthenticated", "Authentication is required.");

    // an integration client: an API key or a token from the OAuth2 client-credentials grant, limited to the scopes it was given
    if (/^ng[kt]_/.test(match[1]!)) {
      const c = await this.s.integration.authenticate(match[1]!);
      req.auth = { claims: { sub: c.clientId, tenantId: c.tenantId } as unknown as AccessClaims, principal: c.principal, sessionId: c.clientId, scope: "full" };
      return true;
    }

    const claims = await this.s.tokens.verifyAccess(match[1]!);
    let access;
    try {
      access = await this.s.access.resolve(claims);
    } catch (err) {
      if (err instanceof DomainError && err.code === "tenant_context_missing") {
        // No tenant means no tenant-scoped audit row is possible, so this goes to the operational log.
        console.warn(logLine({ level: "warn", event: "security.tenant_context_missing", subject: claims.sub }));
      }
      throw err;
    }
    if (access.scope === "password_change") {
      // a starting-password session may only choose a new password, or sign out (D239); not even enrol two-step, which would end the limit
      if (!this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE, targets)) throw new DomainError(403, "password_change_required", "Choose your own password before using the system.");
    } else if (access.scope !== "full" && !this.reflector.getAllAndOverride<boolean>(ALLOW_ENROLLMENT, targets)) {
      throw new DomainError(403, "mfa_enrollment_required", "Enroll in multi-factor authentication before using the system.");
    }
    if (claims.sup) {
      // a support session (D345) only ever reads, and every request is written to the company's own audit log before it is answered
      const r = req as HttpRequest & { method?: string; path?: string; originalUrl?: string };
      const method = (r.method ?? "GET").toUpperCase();
      if (method !== "GET") throw new DomainError(403, "support_read_only", "A support session is read-only.");
      const path = (r.path ?? r.originalUrl ?? "").split("?")[0]!;
      await this.s.support.recordUse(claims.tid!, claims.sid!, claims.sub, method, path, req.ip ?? null);
      // only what a support session is meant to read (the allow-list), whatever the permissions say; the attempt is logged either way
      if (!supportMayRead(path, access.principal.grants.some((g) => g.permission === "employee.read") ? "records" : "config")) throw new DomainError(403, "support_scope", "A support session cannot open that.");
    }
    req.auth = { claims, principal: access.principal, sessionId: access.sessionId, scope: access.scope };
    return true;
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<{ status(n: number): { json(b: unknown): void } }>();
    if (exception instanceof DomainError) {
      res.status(exception.status).json({ code: exception.code, message: exception.message, ...(exception.details !== undefined ? { details: exception.details } : {}) });
    } else if (exception instanceof HttpException) {
      res.status(exception.getStatus()).json({ code: "http_error", message: exception.message });
    } else {
      // Never echo internals to the client; log the message only (no request bodies, no tokens).
      // RB-18: the message is redacted (a database error can quote the row: e-mail, government numbers)
      console.error(logLine({ level: "error", msg: exception instanceof Error ? exception.message : "unknown" }));
      res.status(500).json({ code: "internal_error", message: "Internal server error." });
    }
  }
}
