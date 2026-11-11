import { DomainError, notFound } from "@northgate/validation";
import { newId, recordSecurityEvent, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { OWNER_ONLY_ROLES } from "./rbac.js";
import { randomToken, sha256Hex } from "./tokens.js";

export interface UserView {
  id: string;
  email: string;
  displayName: string;
  status: "invited" | "active" | "disabled";
  roles: string[];
  mfaEnrolled: boolean;
}

export interface Actor {
  userId: string;
  roles: string[];
}

const INVITE_TTL_MS = 7 * 24 * 3600_000;

export async function roleKeysForUsers(tx: Tx, userIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (userIds.length === 0) return map;
  const rows = await tx.query(
    `SELECT ur.user_id, r.key FROM user_role ur JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
      WHERE ur.user_id = ANY($1::uuid[]) AND ur.deleted_at IS NULL AND r.deleted_at IS NULL ORDER BY r.key`,
    [userIds],
  );
  for (const r of rows) map.set(r["user_id"], [...(map.get(r["user_id"]) ?? []), r["key"]]);
  return map;
}

const toView = (r: Record<string, any>, roles: string[]): UserView => ({
  id: r["id"],
  email: r["email"],
  displayName: r["display_name"],
  status: r["status"],
  roles,
  mfaEnrolled: r["mfa_enrolled_at"] != null,
});

const USER_COLUMNS = `id, email, display_name, status, mfa_enrolled_at`;

export class UserService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(tenantId: string): Promise<UserView[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT ${USER_COLUMNS} FROM app_user WHERE deleted_at IS NULL ORDER BY email`);
      const roles = await roleKeysForUsers(tx, rows.map((r) => r["id"]));
      return rows.map((r) => toView(r, roles.get(r["id"]) ?? []));
    });
  }

  async get(tenantId: string, userId: string): Promise<UserView> {
    return this.db.withTenant(tenantId, (tx) => this.getIn(tx, userId));
  }

  private async getIn(tx: Tx, userId: string): Promise<UserView> {
    const rows = await tx.query(`SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [userId]);
    if (!rows[0]) throw notFound("User");
    const roles = await roleKeysForUsers(tx, [userId]);
    return toView(rows[0], roles.get(userId) ?? []);
  }

  private async resolveRoles(tx: Tx, roleKeys: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(roleKeys)];
    const rows = await tx.query(`SELECT id, key FROM role WHERE key = ANY($1::text[]) AND deleted_at IS NULL`, [unique]);
    const found = new Map<string, string>(rows.map((r) => [r["key"] as string, r["id"] as string]));
    const missing = unique.filter((k) => !found.has(k));
    if (missing.length) throw new DomainError(400, "unknown_role", `Unknown role: ${missing.join(", ")}`);
    return found;
  }

  private assertCanGrant(actor: Actor | undefined, roleKeys: string[]): void {
    if (!actor) return; // system action (provisioning)
    if (roleKeys.some((k) => OWNER_ONLY_ROLES.has(k)) && !actor.roles.includes("owner")) {
      throw new DomainError(403, "role_escalation", "Only a tenant owner can grant privileged roles.");
    }
  }

  /** Creates an invited user and returns the one-time activation token. Runs in the caller's transaction. */
  async inviteInTx(
    tx: Tx,
    tenantId: string,
    input: { email: string; displayName: string; roleKeys: string[] },
    actor?: Actor,
  ): Promise<{ userId: string; inviteToken: string }> {
    this.assertCanGrant(actor, input.roleKeys);
    const roles = await this.resolveRoles(tx, input.roleKeys);
    const userId = newId();
    const inviteToken = randomToken(32);
    const now = this.clock.now();
    try {
      await tx.query(
        `INSERT INTO app_user (id, tenant_id, email, display_name, status, invite_token_hash, invite_expires_at, created_by)
         VALUES ($1,$2,$3,$4,'invited',$5,$6,$7)`,
        [userId, tenantId, input.email, input.displayName, sha256Hex(inviteToken), new Date(now.getTime() + INVITE_TTL_MS), actor?.userId ?? null],
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new DomainError(409, "email_taken", "A user with that email already exists.");
      throw err;
    }
    for (const roleId of roles.values()) {
      await tx.query(`INSERT INTO user_role (id, tenant_id, user_id, role_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [
        newId(), tenantId, userId, roleId, actor?.userId ?? null,
      ]);
    }
    await recordSecurityEvent(tx, {
      tenantId, eventType: "user.invited", occurredAt: now, actorUserId: actor?.userId ?? null,
      entity: "app_user", entityId: userId, details: { roles: input.roleKeys },
    });
    return { userId, inviteToken };
  }

  async invite(tenantId: string, input: { email: string; displayName: string; roleKeys: string[] }, actor: Actor) {
    return this.db.withTenant(tenantId, (tx) => this.inviteInTx(tx, tenantId, input, actor));
  }

  /** System-level invite with no acting user (provisioning, tests). */
  async inviteDirect(tenantId: string, input: { email: string; displayName: string; roleKeys: string[] }) {
    return this.db.withTenant(tenantId, (tx) => this.inviteInTx(tx, tenantId, input));
  }

  async setRoles(tenantId: string, userId: string, roleKeys: string[], actor: Actor): Promise<UserView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const exists = await tx.query(`SELECT id FROM app_user WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [userId]);
      if (!exists[0]) throw notFound("User");
      this.assertCanGrant(actor, roleKeys);
      const wanted = await this.resolveRoles(tx, roleKeys);
      const before = (await roleKeysForUsers(tx, [userId])).get(userId) ?? [];

      if (before.includes("owner") && !wanted.has("owner")) {
        const others = await tx.query(
          `SELECT count(*)::int AS n FROM user_role ur JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
             JOIN app_user u ON u.id = ur.user_id
            WHERE r.key = 'owner' AND ur.deleted_at IS NULL AND ur.user_id <> $1 AND u.deleted_at IS NULL AND u.status <> 'disabled'`,
          [userId],
        );
        if (others[0]!["n"] === 0) throw new DomainError(409, "last_owner", "A tenant must keep at least one owner.");
      }

      await tx.query(
        `UPDATE user_role SET deleted_at = $3, updated_by = $4
          WHERE user_id = $1 AND deleted_at IS NULL AND role_id <> ALL($2::uuid[])`,
        [userId, [...wanted.values()], this.clock.now(), actor.userId],
      );
      for (const [key, roleId] of wanted) {
        if (before.includes(key)) continue;
        await tx.query(`INSERT INTO user_role (id, tenant_id, user_id, role_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [
          newId(), tenantId, userId, roleId, actor.userId,
        ]);
      }
      const view = await this.getIn(tx, userId);
      await recordSecurityEvent(tx, {
        tenantId, eventType: "user.roles_changed", occurredAt: this.clock.now(), actorUserId: actor.userId,
        entity: "app_user", entityId: userId, details: { before, after: view.roles },
      });
      return view;
    });
  }

  /** Disabling a user revokes all of their sessions at once. */
  async setStatus(tenantId: string, userId: string, status: "active" | "disabled"): Promise<string> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `UPDATE app_user SET status = $2 WHERE id = $1 AND deleted_at IS NULL AND status <> 'invited' RETURNING status`,
        [userId, status],
      );
      if (!rows[0]) throw notFound("User");
      if (status === "disabled") {
        await tx.query(`UPDATE auth_session SET revoked_at = $2, revoked_reason = 'user_disabled' WHERE user_id = $1 AND revoked_at IS NULL`, [
          userId, this.clock.now(),
        ]);
        await tx.query(
          `UPDATE refresh_token SET revoked_at = $2 WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM auth_session WHERE user_id = $1)`,
          [userId, this.clock.now()],
        );
      }
      await recordSecurityEvent(tx, {
        tenantId, eventType: `user.${status}`, occurredAt: this.clock.now(), entity: "app_user", entityId: userId,
      });
      return rows[0]["status"] as string;
    });
  }
}
