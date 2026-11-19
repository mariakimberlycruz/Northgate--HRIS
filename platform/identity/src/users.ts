import { DomainError, notFound } from "@northgate/validation";
import { newId, recordSecurityEvent, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { revokeSessionsInTx } from "./sessions.js";
import { MFA_REQUIRED_ROLES, OWNER_ONLY_ROLES } from "./rbac.js";
import { randomToken, sha256Hex } from "./tokens.js";
import { STARTING_PASSWORD_DAYS } from "./accounts.js";

export interface UserView {
  id: string;
  email: string;
  displayName: string;
  status: "invited" | "active" | "disabled";
  roles: string[];
  mfaEnrolled: boolean;
  /** Signs in with the company's starting password and must choose their own first (D239). */
  startingPassword: boolean;
}

export interface Actor {
  userId: string;
  roles: string[];
}

export const INVITE_TTL_DAYS = 7;
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 3600_000;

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
  startingPassword: r["must_change_password"] === true,
});

const USER_COLUMNS = `id, email, display_name, status, mfa_enrolled_at, must_change_password`;

/** What re-enabling an account asks of the seat rules (SeatService supplies it; identity does not depend on the tenant package's counter). */
export interface ReEnableSeatGuard {
  assertRoomForReEnableIn(tx: Tx, tenantId: string): Promise<void>;
}

export class UserService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly seatGuard?: ReEnableSeatGuard,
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

  // ------------------------------------------------------------------------------------------------ administrator controls
  // For a compromised or departing user (security review O6). Each one locks the person's row, refuses the administrator's own account
  // (they have their own sign-out), refuses a person with a privileged role unless the administrator is an owner, ends the person's
  // sessions where the control makes the old ones unsafe, and commits the audit entry (ids and the action only, never a token) with the change.

  private async lockTarget(tx: Tx, userId: string, actor: Actor, allowed: ReadonlyArray<string>): Promise<{ status: string }> {
    const row = (await tx.query(`SELECT id, status FROM app_user WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [userId]))[0];
    if (!row) throw notFound("User");
    if (userId === actor.userId) throw new DomainError(409, "cannot_act_on_self", "Use your own sign-out and password settings for your own account.");
    const roles = (await roleKeysForUsers(tx, [userId])).get(userId) ?? [];
    if (roles.some((k) => OWNER_ONLY_ROLES.has(k)) && !actor.roles.includes("owner")) {
      throw new DomainError(403, "role_escalation", "Only a tenant owner can manage a person who holds a privileged role.");
    }
    if (!allowed.includes(row["status"])) throw new DomainError(409, "wrong_user_state", `This is not possible for a person who is ${row["status"]}.`);
    return { status: row["status"] as string };
  }

  private async audited(tx: Tx, tenantId: string, actor: Actor, action: string, userId: string, after: Record<string, unknown>): Promise<void> {
    const now = this.clock.now();
    // a security event IS an audit row (hash-chained); it carries ids and counts only
    await recordSecurityEvent(tx, { tenantId, eventType: action, occurredAt: now, actorUserId: actor.userId, entity: "app_user", entityId: userId, details: after });
  }

  /** Disables the account (a person who has left, or whose account is compromised). Every session ends now; sign-in is refused. */
  async disable(tenantId: string, userId: string, actor: Actor): Promise<{ status: "disabled"; revoked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const t = await this.lockTarget(tx, userId, actor, ["active", "disabled", "invited"]);
      const now = this.clock.now();
      if (t.status !== "disabled") await tx.query(`UPDATE app_user SET status = 'disabled', updated_by = $2 WHERE id = $1`, [userId, actor.userId]);
      const revoked = (await revokeSessionsInTx(tx, { userId }, "user_disabled", now)).length;
      await this.audited(tx, tenantId, actor, "user.disabled", userId, { status: "disabled", sessionsEnded: revoked });
      return { status: "disabled" as const, revoked };
    });
  }

  /** Ends every session of the person without touching the account (a lost phone, a shared computer). */
  async revokeSessions(tenantId: string, userId: string, actor: Actor): Promise<{ revoked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["active", "disabled", "invited"]);
      const revoked = (await revokeSessionsInTx(tx, { userId }, "admin_revoked", this.clock.now())).length;
      await this.audited(tx, tenantId, actor, "user.sessions_revoked", userId, { sessionsEnded: revoked });
      return { revoked };
    });
  }

  /** Removes the person's authenticator and recovery codes and ends their sessions. At the next sign-in they enrol again. */
  async resetMfa(tenantId: string, userId: string, actor: Actor): Promise<{ reset: true; revoked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["active"]);
      const now = this.clock.now();
      await tx.query(
        `UPDATE app_user SET totp_secret_enc = NULL, totp_pending_secret_enc = NULL, totp_last_step = NULL, mfa_enrolled_at = NULL, updated_by = $2 WHERE id = $1`,
        [userId, actor.userId],
      );
      await tx.query(`UPDATE recovery_code SET deleted_at = $2 WHERE user_id = $1 AND deleted_at IS NULL`, [userId, now]);
      const revoked = (await revokeSessionsInTx(tx, { userId }, "mfa_reset", now)).length;
      await this.audited(tx, tenantId, actor, "user.mfa_reset", userId, { sessionsEnded: revoked });
      return { reset: true as const, revoked };
    });
  }

  /**
   * A new one-time link for someone who has not activated: the old link stops working at once. For the person to be told it is e-mailed by the
   * caller; the token is returned here only to be put in that e-mail.
   */
  async reissueInvite(tenantId: string, userId: string, actor: Actor): Promise<{ inviteToken: string; email: string; displayName: string }> {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["invited"]);
      const now = this.clock.now();
      const token = randomToken(32);
      const row = (await tx.query(`UPDATE app_user SET invite_token_hash = $2, invite_expires_at = $3, updated_by = $4 WHERE id = $1 RETURNING email, display_name`, [userId, sha256Hex(token), new Date(now.getTime() + INVITE_TTL_MS), actor.userId]))[0]!;
      await this.audited(tx, tenantId, actor, "user.invitation_resent", userId, { linkExpires: new Date(now.getTime() + INVITE_TTL_MS).toISOString() });
      return { inviteToken: token, email: row["email"] as string, displayName: row["display_name"] as string };
    });
  }

  /**
   * Brings a disabled person back. Only an owner may (it undoes a security control), never for yourself, never for someone whose record was
   * erased (their account is closed for good). A person who had a password is active again; one who never activated is 'invited' and needs a
   * new invitation. Their old sessions stay ended.
   */
  async enable(tenantId: string, userId: string, actor: Actor): Promise<{ status: "active" | "invited" }> {
    if (!actor.roles.includes("owner")) throw new DomainError(403, "owner_only", "Only an owner can bring a disabled account back.");
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["disabled"]);
      if ((await tx.query(`SELECT 1 FROM employee WHERE user_id = $1 AND erased_at IS NOT NULL`, [userId])).length > 0) {
        throw new DomainError(409, "erased", "This person's record was erased, so their account cannot be brought back.");
      }
      await this.seatGuard?.assertRoomForReEnableIn(tx, tenantId);
      const [u] = await tx.query(`SELECT password_hash IS NOT NULL AS has_password FROM app_user WHERE id = $1`, [userId]);
      const status = u!["has_password"] ? ("active" as const) : ("invited" as const);
      await tx.query(`UPDATE app_user SET status = $2, failed_login_count = 0, locked_until = NULL, updated_by = $3 WHERE id = $1`, [userId, status, actor.userId]);
      await this.audited(tx, tenantId, actor, "user.enabled", userId, { status });
      return { status };
    });
  }

  /**
   * Removes the password, ends the sessions and returns a one-time link to choose a new one (the same kind of link as an invitation). The
   * caller e-mails it to the person (D162); the old password stops working at once.
   */
  async resetPassword(tenantId: string, userId: string, actor: Actor): Promise<{ inviteToken: string; expiresAt: Date; revoked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["active"]);
      const now = this.clock.now();
      const token = randomToken(32);
      const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
      await tx.query(
        `UPDATE app_user SET password_hash = NULL, status = 'invited', invite_token_hash = $2, invite_expires_at = $3,
                failed_login_count = 0, locked_until = NULL, updated_by = $4 WHERE id = $1`,
        [userId, sha256Hex(token), expiresAt, actor.userId],
      );
      const revoked = (await revokeSessionsInTx(tx, { userId }, "password_reset", now)).length;
      await this.audited(tx, tenantId, actor, "user.password_reset", userId, { sessionsEnded: revoked, linkExpires: expiresAt.toISOString() });
      return { inviteToken: token, expiresAt, revoked };
    });
  }

  /**
   * Gives the person the company's starting password again (D239), for someone with no e-mail who forgot theirs or let it expire: their
   * password is replaced by the starting one, which they must change at the next sign-in, and their sessions end. Not for a role that needs
   * two-step verification (use the e-mailed reset for staff).
   */
  async giveStartingPassword(tenantId: string, userId: string, actor: Actor): Promise<{ expiresAt: Date; revoked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.lockTarget(tx, userId, actor, ["active", "invited"]);
      const roles = (await roleKeysForUsers(tx, [userId])).get(userId) ?? [];
      if (roles.some((r) => MFA_REQUIRED_ROLES.has(r))) throw new DomainError(409, "staff_account", "Staff accounts use the e-mailed password reset, not the starting password.");
      const [cfg] = await tx.query(`SELECT starting_password_hash FROM account_setting WHERE deleted_at IS NULL`);
      if (!cfg?.["starting_password_hash"]) throw new DomainError(409, "starting_password_needed", "Set a starting password first.");
      const now = this.clock.now();
      const expiresAt = new Date(now.getTime() + STARTING_PASSWORD_DAYS * 24 * 3600_000);
      await tx.query(
        `UPDATE app_user SET password_hash = $2, status = 'active', must_change_password = true, starting_password_expires_at = $3, invite_token_hash = NULL,
                invite_expires_at = NULL, failed_login_count = 0, locked_until = NULL, updated_by = $4 WHERE id = $1`,
        [userId, cfg["starting_password_hash"], expiresAt, actor.userId],
      );
      const revoked = (await revokeSessionsInTx(tx, { userId }, "starting_password_given", now)).length;
      await this.audited(tx, tenantId, actor, "user.starting_password_given", userId, { sessionsEnded: revoked, expires: expiresAt.toISOString() });
      return { expiresAt, revoked };
    });
  }
}
