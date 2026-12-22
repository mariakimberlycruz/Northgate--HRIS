import { randomBytes } from "node:crypto";
import { DomainError, invalidCredentials } from "@northgate/validation";
import { newId, recordSecurityEvent, type Clock, type Db, type Tx } from "@northgate/platform-db";
import type { FieldCipher, TenantService } from "@northgate/platform-tenant";
import { dummyVerify, hashPassword, verifyPassword } from "./password.js";
import { roleNeedsMfa } from "./rbac.js";
import { revokeSessionsInTx } from "./sessions.js";
import { sha256Hex, type AccessClaims, type SessionScope, type TokenService } from "./tokens.js";
import { generateTotpSecret, totpUri, verifyTotp } from "./totp.js";
import { roleKeysForUsers } from "./users.js";
import { ensureManagerRoleIn, manilaDate } from "./accounts.js";
import type { SsoIdentity } from "./sso.js";

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const REFRESH_MS = 7 * 24 * 3600_000;
const SESSION_MS = 30 * 24 * 3600_000;
const ENROLL_SESSION_MS = 30 * 60_000;
const RECOVERY_CODES = 10;

export interface TokenPair {
  accessToken: string;
  refreshToken?: string;
  scope: SessionScope;
  expiresIn: number;
}

interface IssueData {
  userId: string;
  tenantId: string;
  sessionId: string;
  roles: string[];
  scope: SessionScope;
  tenantKind: "customer" | "platform";
  refreshToken?: string;
}

type LoginOutcome =
  | { kind: "ok"; issue: IssueData }
  | { kind: "invalid" }
  | { kind: "locked" }
  | { kind: "mfa_required" }
  | { kind: "starting_expired" };

const totpAad = (userId: string) => `app_user.totp_secret:${userId}`;
const pendingTotpAad = (userId: string) => `app_user.totp_pending_secret:${userId}`;
const normaliseRecovery = (c: string) => c.trim().toLowerCase();

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly tenants: TenantService,
    private readonly tokens: TokenService,
    private readonly cipher: FieldCipher,
    private readonly clock: Clock,
  ) {}

  // ------------------------------------------------------------------------------------------------ login
  async login(input: {
    tenantSlug: string;
    email: string;
    password: string;
    totpCode?: string | undefined;
    recoveryCode?: string | undefined;
    ip?: string | undefined;
    userAgent?: string | undefined;
  }): Promise<TokenPair> {
    const tenant = await this.tenants.resolveBySlug(input.tenantSlug.trim());
    if (!tenant || tenant.status !== "active") {
      await dummyVerify(input.password);
      throw invalidCredentials();
    }
    if (!(await this.signInOptions(tenant.id)).password) {
      throw new DomainError(403, "password_login_disabled", "Your company signs in with Microsoft or Google. Use one of those buttons.");
    }

    // Failures must COMMIT (counter, lockout, audit) before we answer, so the outcome is returned, not thrown.
    const outcome = await this.db.withTenant(tenant.id, async (tx): Promise<LoginOutcome & { dummy?: boolean }> => {
      const now = this.clock.now();
      const rows = await tx.query(
        `SELECT id, password_hash, status, failed_login_count, locked_until, totp_secret_enc, totp_last_step, mfa_enrolled_at,
                must_change_password, starting_password_expires_at
           FROM app_user WHERE lower(email) = lower($1) AND deleted_at IS NULL FOR UPDATE`,
        [input.email.trim()],
      );
      const u = rows[0];
      if (!u || u["status"] !== "active" || !u["password_hash"]) return { kind: "invalid", dummy: true };
      if (u["locked_until"] && new Date(u["locked_until"]) > now) return { kind: "locked" };

      const startCount: number = u["locked_until"] ? 0 : u["failed_login_count"]; // an expired lock clears the counter
      const fail = (reason: string) => this.registerFailure(tx, tenant.id, u["id"], startCount, now, reason, input.ip);

      if (!(await verifyPassword(u["password_hash"], input.password))) return fail("bad_password");

      let step: number | null = null;
      if (u["mfa_enrolled_at"]) {
        if (!input.totpCode && !input.recoveryCode) return { kind: "mfa_required" };
        if (input.totpCode) {
          const secret = await this.cipher.decryptString(tenant.id, u["totp_secret_enc"], totpAad(u["id"]), tx);
          const last = u["totp_last_step"] === null ? null : Number(u["totp_last_step"]);
          const r = verifyTotp(secret, input.totpCode.trim(), last, now);
          if (!r.ok) return fail("bad_totp");
          step = r.step;
        } else if (!(await this.consumeRecoveryCode(tx, u["id"], input.recoveryCode!, now))) {
          return fail("bad_recovery_code");
        }
      }

      // a starting password (D239) works until it expires, and only to choose the person's own password
      if (u["must_change_password"] && u["starting_password_expires_at"] && new Date(u["starting_password_expires_at"]) <= now) {
        await recordSecurityEvent(tx, {
          tenantId: tenant.id, eventType: "auth.login_failed", occurredAt: now, actorUserId: u["id"], entity: "app_user", entityId: u["id"],
          ip: input.ip ?? null, details: { reason: "starting_password_expired" },
        });
        return { kind: "starting_expired" };
      }
      // someone who has people reporting to them gets the Manager role before their session starts (D240)
      const [own] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [u["id"]]);
      if (own) await ensureManagerRoleIn(tx, tenant.id, own["id"], null, manilaDate(now), now);
      const roles = (await roleKeysForUsers(tx, [u["id"]])).get(u["id"]) ?? [];
      const privileged = roles.some((r) => roleNeedsMfa(r));
      const scope: SessionScope = u["must_change_password"] ? "password_change" : privileged && !u["mfa_enrolled_at"] ? "mfa_enrollment" : "full";

      await tx.query(
        `UPDATE app_user SET failed_login_count = 0, locked_until = NULL, totp_last_step = COALESCE($2, totp_last_step) WHERE id = $1`,
        [u["id"], step],
      );
      const sessionId = await this.createSession(tx, tenant.id, u["id"], scope, now, input.ip, input.userAgent);
      const refreshToken = scope === "full" ? await this.issueRefresh(tx, tenant.id, sessionId, null, now, now.getTime() + SESSION_MS) : undefined;
      await recordSecurityEvent(tx, {
        tenantId: tenant.id, eventType: "auth.login", occurredAt: now, actorUserId: u["id"], entity: "auth_session",
        entityId: sessionId, ip: input.ip ?? null, details: { scope },
      });
      return {
        kind: "ok",
        issue: { userId: u["id"], tenantId: tenant.id, sessionId, roles, scope, tenantKind: tenant.kind, ...(refreshToken ? { refreshToken } : {}) },
      };
    });

    if (outcome.kind === "invalid") {
      if (outcome.dummy) await dummyVerify(input.password);
      throw invalidCredentials();
    }
    if (outcome.kind === "locked") throw new DomainError(423, "account_locked", "The account is temporarily locked. Try again later.");
    if (outcome.kind === "mfa_required") throw new DomainError(401, "mfa_required", "A verification code is required.");
    if (outcome.kind === "starting_expired") throw new DomainError(401, "starting_password_expired", "Your starting password has expired. Ask HR to give you a new one.");
    return this.issue(outcome.issue);
  }

  // ------------------------------------------------------------------------------------------------ sign in with Microsoft or Google (D324)
  private async signInOptions(tenantId: string): Promise<{ password: boolean; microsoft: boolean; google: boolean; microsoftDirectory: string | null; googleDomain: string | null }> {
    const r = (await this.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT password_login_enabled, sso_microsoft_enabled, sso_google_enabled, sso_microsoft_directory, sso_google_domain FROM tenant WHERE id = $1`, [tenantId]),
    ))[0]!;
    return { password: r["password_login_enabled"], microsoft: r["sso_microsoft_enabled"], google: r["sso_google_enabled"], microsoftDirectory: r["sso_microsoft_directory"], googleDomain: r["sso_google_domain"] };
  }

  /**
   * The provider has already proved who this is (SsoService). Here the company decides whether that person may enter: the provider must
   * be switched on for the company, the account must be from the company's directory / domain, and it must belong to someone the company
   * has set up. Nobody is created by signing in. Every refusal gives the same answer, so a stranger learns nothing about who works here.
   * The provider's own sign-in (with its two-step check) stands in for our authenticator code.
   */
  async loginWithIdentity(input: { tenantSlug: string; identity: SsoIdentity; ip?: string | undefined; userAgent?: string | undefined }): Promise<TokenPair> {
    const tenant = await this.tenants.resolveBySlug(input.tenantSlug.trim());
    if (!tenant || tenant.status !== "active") throw invalidCredentials();
    const id = input.identity;
    const opts = await this.signInOptions(tenant.id);
    const allowed =
      id.provider === "microsoft"
        ? opts.microsoft && !!opts.microsoftDirectory && id.directory === opts.microsoftDirectory.toLowerCase()
        : // RB-03: a company domain is required (a tenant switched on before this rule, with no domain, refuses Google until one is set)
          opts.google && !!opts.googleDomain && (id.directory === opts.googleDomain.toLowerCase() || id.email.endsWith(`@${opts.googleDomain.toLowerCase()}`));

    const outcome = await this.db.withTenant(tenant.id, async (tx): Promise<{ kind: "ok"; issue: IssueData } | { kind: "refused" }> => {
      const now = this.clock.now();
      const refuse = async (reason: string, userId: string | null) => {
        await recordSecurityEvent(tx, {
          tenantId: tenant.id, eventType: "auth.login_failed", occurredAt: now, actorUserId: userId, entity: "app_user", entityId: userId,
          ip: input.ip ?? null, details: { reason, provider: id.provider },
        });
        return { kind: "refused" as const };
      };
      if (!allowed) return refuse("sso_not_allowed", null);

      // already linked: the provider's own account id decides, whatever the e-mail address is now
      let link = (await tx.query(`SELECT id, user_id FROM user_identity WHERE provider = $1 AND issuer = $2 AND subject = $3`, [id.provider, id.issuer, id.subject]))[0];
      const byEmail = link
        ? null
        : (await tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1) AND deleted_at IS NULL`, [id.email]))[0] ?? null;
      const userId: string | undefined = link ? link["user_id"] : byEmail?.["id"];
      if (!userId) return refuse("sso_unknown_person", null);
      const u = (await tx.query(`SELECT id, status FROM app_user WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [userId]))[0];
      if (!u || (u["status"] !== "active" && u["status"] !== "invited")) return refuse("sso_account_not_active", userId);
      if (!link) {
        // the person already has a different Microsoft / Google account linked: not silently replaced
        const other = (await tx.query(`SELECT id FROM user_identity WHERE user_id = $1 AND provider = $2`, [userId, id.provider]))[0];
        if (other) return refuse("sso_other_account_linked", userId);
        await tx.query(`INSERT INTO user_identity (id, tenant_id, user_id, provider, issuer, subject, email) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), tenant.id, userId, id.provider, id.issuer, id.subject, id.email]);
        await recordSecurityEvent(tx, { tenantId: tenant.id, eventType: "auth.sso_linked", occurredAt: now, actorUserId: userId, entity: "app_user", entityId: userId, ip: input.ip ?? null, details: { provider: id.provider } });
        link = { user_id: userId };
      }
      if (u["status"] === "invited") {
        // proving control of the invited address through the provider is the same proof as the e-mailed link
        await tx.query(
          `UPDATE app_user SET status = 'active', invite_token_hash = NULL, invite_expires_at = NULL, must_change_password = false, starting_password_expires_at = NULL WHERE id = $1`,
          [userId],
        );
        await recordSecurityEvent(tx, { tenantId: tenant.id, eventType: "user.activated", occurredAt: now, actorUserId: userId, entity: "app_user", entityId: userId, details: { via: id.provider } });
      }
      await tx.query(`UPDATE user_identity SET last_login_at = $2, email = $3 WHERE tenant_id = $4 AND provider = $5 AND user_id = $1`, [userId, now, id.email, tenant.id, id.provider]);

      const [own] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [userId]);
      if (own) await ensureManagerRoleIn(tx, tenant.id, own["id"], null, manilaDate(now), now);
      const roles = (await roleKeysForUsers(tx, [userId])).get(userId) ?? [];
      await tx.query(`UPDATE app_user SET failed_login_count = 0, locked_until = NULL WHERE id = $1`, [userId]);
      const sessionId = await this.createSession(tx, tenant.id, userId, "full", now, input.ip, input.userAgent);
      await tx.query(`UPDATE auth_session SET via_sso = $2 WHERE id = $1`, [sessionId, id.provider]);
      const refreshToken = await this.issueRefresh(tx, tenant.id, sessionId, null, now, now.getTime() + SESSION_MS);
      await recordSecurityEvent(tx, { tenantId: tenant.id, eventType: "auth.login", occurredAt: now, actorUserId: userId, entity: "auth_session", entityId: sessionId, ip: input.ip ?? null, details: { scope: "full", via: id.provider } });
      return { kind: "ok", issue: { userId, tenantId: tenant.id, sessionId, roles, scope: "full", tenantKind: tenant.kind, refreshToken } };
    });
    if (outcome.kind === "refused") throw invalidCredentials();
    return this.issue(outcome.issue);
  }

  /**
   * The first sign-in with a starting password (D239): the person chooses their own password, and the session becomes a normal one (or a
   * two-step enrolment one for a role that needs it). The new password must follow the company's rules and differ from the starting one.
   */
  async changeStartingPassword(claims: AccessClaims, password: string): Promise<TokenPair> {
    if (claims.scope !== "password_change" || !claims.tid || !claims.sid) throw new DomainError(409, "no_password_change", "There is no starting password to change.");
    const tenantId = claims.tid;
    const issue = await this.db.withTenant(tenantId, async (tx): Promise<IssueData> => {
      const now = this.clock.now();
      const u = (await tx.query(
        `SELECT u.id, u.password_hash, u.must_change_password, u.mfa_enrolled_at FROM app_user u JOIN auth_session s ON s.user_id = u.id AND s.tenant_id = u.tenant_id
          WHERE u.id = $1 AND s.id = $2 AND s.scope = 'password_change' AND s.revoked_at IS NULL AND s.expires_at > $3 AND u.status = 'active' AND u.deleted_at IS NULL
          FOR UPDATE OF u`,
        [claims.sub, claims.sid, now],
      ))[0];
      if (!u || !u["must_change_password"]) throw new DomainError(401, "invalid_session", "The session has ended. Sign in again.");
      const min = (await tx.query(`SELECT password_min_length FROM tenant WHERE id = $1`, [tenantId]))[0]!["password_min_length"] as number;
      if (password.length < min) throw new DomainError(400, "weak_password", `The password must be at least ${min} characters.`);
      if (password.length > 128) throw new DomainError(400, "weak_password", "The password must be at most 128 characters.");
      if (await verifyPassword(u["password_hash"], password)) throw new DomainError(400, "same_as_starting", "Choose a password of your own, not the starting password.");
      await tx.query(
        `UPDATE app_user SET password_hash = $2, must_change_password = false, starting_password_expires_at = NULL, failed_login_count = 0, locked_until = NULL WHERE id = $1`,
        [u["id"], await hashPassword(password)],
      );
      const roles = (await roleKeysForUsers(tx, [u["id"]])).get(u["id"]) ?? [];
      const scope: SessionScope = roles.some((r) => roleNeedsMfa(r)) && !u["mfa_enrolled_at"] ? "mfa_enrollment" : "full";
      const sessionExpires = now.getTime() + (scope === "full" ? SESSION_MS : ENROLL_SESSION_MS);
      await tx.query(`UPDATE auth_session SET scope = $2, expires_at = $3 WHERE id = $1`, [claims.sid, scope, new Date(sessionExpires)]);
      const refreshToken = scope === "full" ? await this.issueRefresh(tx, tenantId, claims.sid!, null, now, sessionExpires) : undefined;
      await recordSecurityEvent(tx, { tenantId, eventType: "auth.starting_password_changed", occurredAt: now, actorUserId: u["id"], entity: "app_user", entityId: u["id"] });
      return { userId: u["id"], tenantId, sessionId: claims.sid!, roles, scope, tenantKind: claims.tk, ...(refreshToken ? { refreshToken } : {}) };
    });
    return this.issue(issue);
  }

  private async registerFailure(
    tx: Tx, tenantId: string, userId: string, startCount: number, now: Date, reason: string, ip?: string,
  ): Promise<LoginOutcome> {
    const count = startCount + 1;
    if (count >= MAX_FAILED) {
      await tx.query(`UPDATE app_user SET failed_login_count = 0, locked_until = $2 WHERE id = $1`, [userId, new Date(now.getTime() + LOCK_MS)]);
      await recordSecurityEvent(tx, {
        tenantId, eventType: "auth.lockout", occurredAt: now, actorUserId: userId, entity: "app_user", entityId: userId,
        ip: ip ?? null, details: { minutes: LOCK_MS / 60_000 },
      });
    } else {
      await tx.query(`UPDATE app_user SET failed_login_count = $2, locked_until = NULL WHERE id = $1`, [userId, count]);
    }
    await recordSecurityEvent(tx, {
      tenantId, eventType: "auth.login_failed", occurredAt: now, actorUserId: userId, entity: "app_user", entityId: userId,
      ip: ip ?? null, details: { reason },
    });
    return { kind: "invalid" };
  }

  private async consumeRecoveryCode(tx: Tx, userId: string, code: string, now: Date): Promise<boolean> {
    const rows = await tx.query(
      `UPDATE recovery_code SET used_at = $3 WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL AND deleted_at IS NULL RETURNING id`,
      [userId, sha256Hex(normaliseRecovery(code)), now],
    );
    return rows.length === 1;
  }

  // ------------------------------------------------------------------------------------------------ sessions and tokens
  private async createSession(
    tx: Tx, tenantId: string, userId: string, scope: SessionScope, now: Date, ip?: string, userAgent?: string,
  ): Promise<string> {
    const id = newId();
    const ttl = scope === "full" ? SESSION_MS : ENROLL_SESSION_MS;
    await tx.query(
      `INSERT INTO auth_session (id, tenant_id, user_id, scope, ip, user_agent, last_seen_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, tenantId, userId, scope, ip ?? null, userAgent?.slice(0, 300) ?? null, now, new Date(now.getTime() + ttl)],
    );
    return id;
  }

  private async issueRefresh(
    tx: Tx, tenantId: string, sessionId: string, parentId: string | null, now: Date, sessionExpiresMs: number,
  ): Promise<string> {
    const { token, hash } = this.tokens.newRefreshToken(tenantId);
    const expires = Math.min(now.getTime() + REFRESH_MS, sessionExpiresMs);
    await tx.query(
      `INSERT INTO refresh_token (id, tenant_id, session_id, token_hash, parent_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [newId(), tenantId, sessionId, hash, parentId, new Date(expires)],
    );
    return token;
  }

  private async issue(d: IssueData): Promise<TokenPair> {
    const { token, expiresIn } = await this.tokens.signAccess(d);
    return { accessToken: token, ...(d.refreshToken ? { refreshToken: d.refreshToken } : {}), scope: d.scope, expiresIn };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const parsed = this.tokens.parseRefreshToken(refreshToken);
    if (!parsed) throw new DomainError(401, "invalid_token", "The refresh token is invalid.");

    const outcome = await this.db.withTenant(parsed.tenantId, async (tx): Promise<{ kind: "ok"; issue: IssueData } | { kind: "invalid" } | { kind: "reuse" }> => {
      const now = this.clock.now();
      const rt = (await tx.query(
        `SELECT id, session_id, used_at, revoked_at, expires_at FROM refresh_token WHERE token_hash = $1 FOR UPDATE`, [parsed.hash],
      ))[0];
      if (!rt) return { kind: "invalid" };
      const s = (await tx.query(
        `SELECT s.id, s.user_id, s.scope, s.expires_at, s.revoked_at, s.via_sso, u.status, u.mfa_enrolled_at
           FROM auth_session s JOIN app_user u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
          WHERE s.id = $1 FOR UPDATE OF s`, [rt["session_id"]],
      ))[0];
      if (!s || s["revoked_at"] || s["scope"] !== "full") return { kind: "invalid" };

      if (rt["used_at"] || rt["revoked_at"]) {
        // A rotated token came back: assume theft, kill the whole family.
        await revokeSessionsInTx(tx, { sessionId: s["id"] }, "refresh_reuse", now);
        await recordSecurityEvent(tx, {
          tenantId: parsed.tenantId, eventType: "auth.refresh_reuse", occurredAt: now, actorUserId: s["user_id"],
          entity: "auth_session", entityId: s["id"],
        });
        return { kind: "reuse" };
      }
      if (new Date(rt["expires_at"]) <= now || new Date(s["expires_at"]) <= now || s["status"] !== "active") return { kind: "invalid" };

      const roles = (await roleKeysForUsers(tx, [s["user_id"]])).get(s["user_id"]) ?? [];
      // A role change that made the user privileged without MFA forces a fresh sign-in.
      if (!s["via_sso"] && roles.some((r) => roleNeedsMfa(r)) && !s["mfa_enrolled_at"]) return { kind: "invalid" };

      await tx.query(`UPDATE refresh_token SET used_at = $2 WHERE id = $1`, [rt["id"], now]);
      await tx.query(`UPDATE auth_session SET last_seen_at = $2 WHERE id = $1`, [s["id"], now]);
      const next = await this.issueRefresh(tx, parsed.tenantId, s["id"], rt["id"], now, new Date(s["expires_at"]).getTime());
      const kind = (await tx.query(`SELECT kind FROM tenant WHERE id = $1`, [parsed.tenantId]))[0]?.["kind"] ?? "customer";
      return {
        kind: "ok",
        issue: { userId: s["user_id"], tenantId: parsed.tenantId, sessionId: s["id"], roles, scope: "full", tenantKind: kind, refreshToken: next },
      };
    });

    if (outcome.kind === "reuse") throw new DomainError(401, "refresh_reuse_detected", "This refresh token was already used. The session has been revoked.");
    if (outcome.kind === "invalid") throw new DomainError(401, "invalid_token", "The refresh token is invalid.");
    return this.issue(outcome.issue);
  }

  async logout(claims: AccessClaims): Promise<void> {
    await this.db.withTenant(claims.tid!, async (tx) => {
      await revokeSessionsInTx(tx, { sessionId: claims.sid! }, "logout", this.clock.now());
      await recordSecurityEvent(tx, { tenantId: claims.tid!, eventType: "auth.logout", occurredAt: this.clock.now(), actorUserId: claims.sub, entity: "auth_session", entityId: claims.sid! });
    });
  }

  async revokeAll(claims: AccessClaims): Promise<void> {
    await this.db.withTenant(claims.tid!, async (tx) => {
      await revokeSessionsInTx(tx, { userId: claims.sub }, "revoke_all", this.clock.now());
      await recordSecurityEvent(tx, { tenantId: claims.tid!, eventType: "auth.revoke_all", occurredAt: this.clock.now(), actorUserId: claims.sub, entity: "app_user", entityId: claims.sub });
    });
  }

  // ------------------------------------------------------------------------------------------------ activation
  async activate(input: { tenantSlug: string; token: string; password: string }): Promise<void> {
    const invalid = () => new DomainError(400, "invalid_invite", "The invitation is invalid or has expired.");
    const tenant = await this.tenants.resolveBySlug(input.tenantSlug.trim());
    if (!tenant || tenant.status === "suspended") throw invalid();

    await this.db.withTenant(tenant.id, async (tx) => {
      const now = this.clock.now();
      const u = (await tx.query(
        `SELECT id, invite_expires_at FROM app_user WHERE invite_token_hash = $1 AND status = 'invited' AND deleted_at IS NULL FOR UPDATE`,
        [sha256Hex(input.token)],
      ))[0];
      if (!u || !u["invite_expires_at"] || new Date(u["invite_expires_at"]) <= now) throw invalid();

      const min = (await tx.query(`SELECT password_min_length FROM tenant WHERE id = $1`, [tenant.id]))[0]!["password_min_length"] as number;
      if (input.password.length < min) throw new DomainError(400, "weak_password", `The password must be at least ${min} characters.`);
      if (input.password.length > 128) throw new DomainError(400, "weak_password", "The password must be at most 128 characters.");

      await tx.query(
        // the person chose this password themselves, so any starting-password duty (D239) is over
        `UPDATE app_user SET password_hash = $2, status = 'active', invite_token_hash = NULL, invite_expires_at = NULL,
                must_change_password = false, starting_password_expires_at = NULL WHERE id = $1`,
        [u["id"], await hashPassword(input.password)],
      );
      await recordSecurityEvent(tx, { tenantId: tenant.id, eventType: "user.activated", occurredAt: now, actorUserId: u["id"], entity: "app_user", entityId: u["id"] });
    });
  }

  // ------------------------------------------------------------------------------------------------ MFA
  async enrollMfa(claims: AccessClaims): Promise<{ secret: string; otpauthUri: string }> {
    return this.db.withTenant(claims.tid!, async (tx) => {
      const u = (await tx.query(`SELECT id, email, mfa_enrolled_at FROM app_user WHERE id = $1 FOR UPDATE`, [claims.sub]))[0];
      if (!u) throw new DomainError(401, "invalid_session", "The session has ended. Sign in again.");
      if (u["mfa_enrolled_at"]) throw new DomainError(409, "mfa_already_enrolled", "MFA is already enrolled.");
      const secret = generateTotpSecret();
      const enc = await this.cipher.encrypt(claims.tid!, secret, pendingTotpAad(u["id"]), tx);
      await tx.query(`UPDATE app_user SET totp_pending_secret_enc = $2 WHERE id = $1`, [u["id"], Buffer.from(enc)]);
      return { secret, otpauthUri: totpUri(secret, u["email"]) };
    });
  }

  async verifyMfa(claims: AccessClaims, code: string): Promise<TokenPair & { recoveryCodes: string[] }> {
    const outcome = await this.db.withTenant(claims.tid!, async (tx) => {
      const now = this.clock.now();
      const tenantId = claims.tid!;
      const u = (await tx.query(`SELECT id, totp_pending_secret_enc, mfa_enrolled_at FROM app_user WHERE id = $1 FOR UPDATE`, [claims.sub]))[0];
      if (!u) throw new DomainError(401, "invalid_session", "The session has ended. Sign in again.");
      if (u["mfa_enrolled_at"]) throw new DomainError(409, "mfa_already_enrolled", "MFA is already enrolled.");
      if (!u["totp_pending_secret_enc"]) throw new DomainError(409, "mfa_not_started", "Start MFA enrollment first.");

      const secret = await this.cipher.decryptString(tenantId, u["totp_pending_secret_enc"], pendingTotpAad(u["id"]), tx);
      const r = verifyTotp(secret, code.trim(), null, now);
      if (!r.ok) return { kind: "invalid_code" as const };

      await tx.query(
        `UPDATE app_user SET totp_secret_enc = $2, totp_pending_secret_enc = NULL, mfa_enrolled_at = $3, totp_last_step = $4 WHERE id = $1`,
        [u["id"], Buffer.from(await this.cipher.encrypt(tenantId, secret, totpAad(u["id"]), tx)), now, r.step],
      );
      const codes = Array.from({ length: RECOVERY_CODES }, () => `${randomBytes(3).toString("hex")}-${randomBytes(3).toString("hex")}`);
      for (const c of codes) {
        await tx.query(`INSERT INTO recovery_code (id, tenant_id, user_id, code_hash) VALUES ($1,$2,$3,$4)`, [newId(), tenantId, u["id"], sha256Hex(c)]);
      }
      const sessionExpires = now.getTime() + SESSION_MS;
      await tx.query(`UPDATE auth_session SET scope = 'full', expires_at = $2 WHERE id = $1`, [claims.sid, new Date(sessionExpires)]);
      const refreshToken = await this.issueRefresh(tx, tenantId, claims.sid!, null, now, sessionExpires);
      const roles = (await roleKeysForUsers(tx, [u["id"]])).get(u["id"]) ?? [];
      await recordSecurityEvent(tx, { tenantId, eventType: "auth.mfa_enrolled", occurredAt: now, actorUserId: u["id"], entity: "app_user", entityId: u["id"] });
      return {
        kind: "ok" as const,
        codes,
        issue: { userId: u["id"], tenantId, sessionId: claims.sid!, roles, scope: "full" as const, tenantKind: claims.tk, refreshToken },
      };
    });
    if (outcome.kind === "invalid_code") throw new DomainError(401, "invalid_code", "The verification code is incorrect.");
    return { ...(await this.issue(outcome.issue)), recoveryCodes: outcome.codes };
  }
}
