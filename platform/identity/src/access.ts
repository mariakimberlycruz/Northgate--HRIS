import { DomainError } from "@northgate/validation";
import { type Clock, type Db } from "@northgate/platform-db";
import type { Principal } from "./rbac.js";
import type { AccessClaims, SessionScope } from "./tokens.js";

export interface Access {
  principal: Principal;
  sessionId: string;
  /** Effective scope: full only if BOTH the token and the stored session say so. */
  scope: SessionScope;
}

/**
 * Turns verified token claims into a Principal. The tenant comes from the signed token, never from the request.
 * The session is checked on every request, so revocation and disabling take effect immediately.
 */
export class AccessService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    /** Checks a support session (D345): its grant is read on every request, so ending the grant ends the session at once. */
    private readonly support?: { resolveSession(claims: AccessClaims): Promise<Access> },
  ) {}

  /** The principal for a user as the API would resolve it (roles, grants, field rules from the database). For services and tests. */
  async loadPrincipal(tenantId: string, userId: string): Promise<Principal> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.query(`SELECT kind FROM tenant WHERE id = $1`, [tenantId]);
      const roleRows = await tx.query(
        `SELECT DISTINCT r.key FROM user_role ur JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
          WHERE ur.user_id = $1 AND ur.deleted_at IS NULL AND r.deleted_at IS NULL ORDER BY r.key`,
        [userId],
      );
      const roles = roleRows.map((r) => r["key"] as string);
      const grants = await tx.query(
        `SELECT DISTINCT rp.permission, rp.scope FROM role_permission rp JOIN role r ON r.id = rp.role_id AND r.tenant_id = rp.tenant_id
          WHERE r.key = ANY($1::text[]) AND rp.deleted_at IS NULL AND r.deleted_at IS NULL`,
        [roles],
      );
      const rules = await tx.query(
        `SELECT DISTINCT f.field_key, f.effect FROM role_field_rule f JOIN role r ON r.id = f.role_id AND r.tenant_id = f.tenant_id
          WHERE r.key = ANY($1::text[]) AND f.deleted_at IS NULL AND r.deleted_at IS NULL`,
        [roles],
      );
      return {
        userId,
        tenantId,
        tenantKind: (t?.["kind"] ?? "customer") as "customer" | "platform",
        roles,
        grants: grants.map((g) => ({ permission: g["permission"], scope: g["scope"] })),
        fieldRules: rules.map((f) => ({ fieldKey: f["field_key"], effect: f["effect"] })),
      };
    });
  }

  async resolve(claims: AccessClaims): Promise<Access> {
    if (!claims.tid || !claims.sid) {
      throw new DomainError(403, "tenant_context_missing", "The token carries no tenant context.");
    }
    if (claims.sup) {
      if (!this.support) throw new DomainError(401, "invalid_session", "The support access has ended.");
      return this.support.resolveSession(claims);
    }
    const tenantId = claims.tid;
    const sessionId = claims.sid;
    return this.db.withTenant(tenantId, async (tx) => {
      const s = await tx.query(
        `SELECT s.scope FROM auth_session s JOIN app_user u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
          WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > $3
            AND u.status = 'active' AND u.deleted_at IS NULL`,
        [sessionId, claims.sub, this.clock.now()],
      );
      if (!s[0]) throw new DomainError(401, "invalid_session", "The session has ended. Sign in again.");

      const grants = await tx.query(
        `SELECT DISTINCT rp.permission, rp.scope FROM role_permission rp
           JOIN role r ON r.id = rp.role_id AND r.tenant_id = rp.tenant_id
          WHERE r.key = ANY($1::text[]) AND rp.deleted_at IS NULL AND r.deleted_at IS NULL`,
        [claims.roles],
      );
      const rules = await tx.query(
        `SELECT DISTINCT f.field_key, f.effect FROM role_field_rule f
           JOIN role r ON r.id = f.role_id AND r.tenant_id = f.tenant_id
          WHERE r.key = ANY($1::text[]) AND f.deleted_at IS NULL AND r.deleted_at IS NULL`,
        [claims.roles],
      );
      return {
        sessionId,
        // full only when both say so; a starting-password session stays limited to changing it (D239), whichever of the two says so
        scope: s[0]["scope"] === "full" && claims.scope === "full" ? "full" : s[0]["scope"] === "password_change" || claims.scope === "password_change" ? "password_change" : "mfa_enrollment",
        principal: {
          userId: claims.sub,
          tenantId,
          tenantKind: claims.tk,
          roles: claims.roles,
          grants: grants.map((g) => ({ permission: g["permission"], scope: g["scope"] })),
          fieldRules: rules.map((f) => ({ fieldKey: f["field_key"], effect: f["effect"] })),
        },
      };
    });
  }
}
