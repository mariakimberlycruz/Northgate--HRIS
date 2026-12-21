import { DomainError, forbidden, notFound } from "@northgate/validation";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { SUPPORT_LEVELS, SUPPORT_SESSION_ROLE, supportGrants, type Principal, type SupportLevel } from "./rbac.js";
import type { Access } from "./access.js";
import type { AccessClaims, TokenService } from "./tokens.js";

// Break-glass support access (D345; BRS 4 and 13.1: ticketed, time-boxed and visible to the company).
//
//   support engineer  --request (ticket, reason, level, minutes)-->  company Owner  --approve (may shorten or narrow)--> live grant
//   live grant        --session--> a read-only token for that one company, ending with the grant
//   Owner (or the engineer) can end it at any moment; every request made in the session is written to the company's audit log.
//
// Nobody gets standing access: a platform user has no grant in any company, the vendor's Super Admin cannot approve for the company, and
// the grants a session carries are fixed in code (supportGrants), not rows a company or an engineer could edit.

export const REQUEST_WAIT_HOURS = 24;
export const MIN_MINUTES = 15;
export const MAX_MINUTES = 480;
const TICKET = /^[A-Za-z0-9._#/-]{3,60}$/;

const U = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CONFIG_PATHS: RegExp[] = [
  /^\/v1\/users$/, new RegExp(`^/v1/users/${U}$`), /^\/v1\/roles$/, /^\/v1\/roles\/areas$/, new RegExp(`^/v1/roles/${U}$`),
  /^\/v1\/tenant$/, /^\/v1\/tenant\/seats$/,
  /^\/v1\/org\/(chart|companies|branches|departments|cost-centers|job-grades|positions)$/,
  // the statutory rules in force (their definitions), never the uploaded source documents or sign-off
  /^\/v1\/rules\/sets$/, new RegExp(`^/v1/rules/(sets|versions)/${U}$`),
  /^\/v1\/support\/session$/,
];
const RECORD_PATHS: RegExp[] = [
  // the person's record and employment, never pay (compensation), reveal, documents or the bulk exports
  /^\/v1\/employees$/, new RegExp(`^/v1/employees/${U}(/employment)?$`),
  /^\/v1\/leave\/(types|policies|holidays|rest-days|calendar|requests)$/, new RegExp(`^/v1/leave/requests/${U}$`), new RegExp(`^/v1/leave/employees/${U}/(balance|ledger)$`),
  /^\/v1\/attendance\/(settings|shifts|schedule-changes|days|overtime|corrections)$/, new RegExp(`^/v1/attendance/employees/${U}/(assignments|schedule|punches|time-entries|days)$`),
];
/**
 * What a support session may call, besides having the permission: a second lock at the HTTP edge, so a permission a session needs for one
 * thing (listing users) cannot open another (the audit log is read by anyone who may read users). Everything not listed is refused, which
 * keeps any endpoint added later closed to support until someone decides otherwise. Pay, payslips, documents, files, exports, the audit and
 * access logs, privacy cases, integrations and time clocks are never listed.
 */
export function supportMayRead(path: string, level: SupportLevel): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return CONFIG_PATHS.some((re) => re.test(p)) || (level === "records" && RECORD_PATHS.some((re) => re.test(p)));
}

export type GrantStatus = "requested" | "approved" | "denied" | "cancelled" | "revoked" | "expired";
export interface SupportGrantView {
  id: string;
  tenantId: string;
  requestedBy: string;
  requesterName: string;
  ticketRef: string;
  reason: string;
  level: SupportLevel;
  durationMinutes: number;
  status: GrantStatus;
  /** What the Owner actually opened, which may be less than was asked. */
  grantedLevel: SupportLevel | null;
  grantedMinutes: number | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  createdAt: string;
  /** True only while the access can be used right now. */
  live: boolean;
}
export interface SupportRequestInput {
  ticketRef: string;
  reason: string;
  level: SupportLevel;
  minutes: number;
}
export interface SupportSession {
  accessToken: string;
  expiresIn: number;
  expiresAt: string;
  tenantId: string;
  level: SupportLevel;
  grantId: string;
}

const bad = (m: string) => new DomainError(400, "validation_error", `Invalid request: ${m}`);
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? new Date(v).toISOString() : null);

const SELECT = `SELECT g.*, d.display_name AS decided_by_name FROM support_access_grant g LEFT JOIN app_user d ON d.id = g.decided_by AND d.tenant_id = g.tenant_id`;

export interface SupportNotifier {
  /** Tells the company's Owners that access was asked for. Called inside the request's transaction (an outbox row), so it commits with it. */
  requested(tx: Tx, tenantId: string, grant: { id: string; ticketRef: string; requesterName: string; level: SupportLevel; minutes: number }): Promise<void>;
}

export class SupportAccessService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly notifier: SupportNotifier | null = null,
  ) {}

  private view(r: Record<string, any>, now: Date): SupportGrantView {
    const status = this.effective(r, now);
    return {
      id: r["id"], tenantId: r["tenant_id"], requestedBy: r["requested_by"], requesterName: r["requester_name"], ticketRef: r["ticket_ref"], reason: r["reason"],
      level: r["level"], durationMinutes: r["duration_minutes"], status,
      grantedLevel: r["granted_level"] ?? null, grantedMinutes: r["granted_minutes"] ?? null,
      decidedBy: r["decided_by"] ?? null, decidedByName: r["decided_by_name"] ?? null, decidedAt: iso(r["decided_at"]), decisionNote: r["decision_note"] ?? null,
      startsAt: iso(r["starts_at"]), expiresAt: iso(r["expires_at"]), endedAt: iso(r["ended_at"]), createdAt: iso(r["created_at"])!,
      live: status === "approved",
    };
  }

  /** A row still saying "requested" or "approved" may have run out; what the person sees is always the truth, whether or not it was tidied yet. */
  private effective(r: Record<string, any>, now: Date): GrantStatus {
    if (r["status"] === "requested" && new Date(r["created_at"]).getTime() + REQUEST_WAIT_HOURS * 3_600_000 <= now.getTime()) return "expired";
    if (r["status"] === "approved" && new Date(r["expires_at"]).getTime() <= now.getTime()) return "expired";
    return r["status"];
  }

  /** Marks what has run out as expired. Allowed moves only (the table's trigger enforces it); called before anything that depends on the state. */
  private async tidy(tx: Tx, tenantId: string): Promise<void> {
    const now = this.clock.now();
    await tx.query(
      `UPDATE support_access_grant SET status = 'expired', ended_at = $2
        WHERE tenant_id = $1 AND ((status = 'requested' AND created_at + make_interval(hours => $3) <= $2) OR (status = 'approved' AND expires_at <= $2))`,
      [tenantId, now, REQUEST_WAIT_HOURS],
    );
  }

  private parse(b: unknown): SupportRequestInput {
    if (!b || typeof b !== "object") throw bad("a body is required");
    const o = b as Record<string, unknown>;
    const ticketRef = typeof o["ticketRef"] === "string" ? o["ticketRef"].trim() : "";
    if (!TICKET.test(ticketRef)) throw bad("ticketRef must be the support ticket number, 3 to 60 letters, digits or . _ # / -");
    const reason = typeof o["reason"] === "string" ? o["reason"].trim() : "";
    if (reason.length < 10 || reason.length > 500) throw bad("reason must say why access is needed, 10 to 500 characters");
    const level = o["level"];
    if (typeof level !== "string" || !SUPPORT_LEVELS.includes(level as SupportLevel)) throw bad("level must be config or records");
    const minutes = o["minutes"];
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES) throw bad(`minutes must be a whole number from ${MIN_MINUTES} to ${MAX_MINUTES}`);
    return { ticketRef, reason, level: level as SupportLevel, minutes };
  }

  /** The engineer asks a company's Owner for access. */
  async request(actor: Principal, tenantId: string, body: unknown, ip: string | null): Promise<SupportGrantView> {
    const input = this.parse(body);
    if (!isUuid(tenantId)) throw notFound("Company");
    if (actor.tenantKind !== "platform") throw forbidden();
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.query(`SELECT kind, status FROM tenant WHERE id = $1`, [tenantId]);
      if (!t || t["kind"] !== "customer") throw notFound("Company");
      if (t["status"] !== "active") throw new DomainError(409, "tenant_not_active", "That company is not active.");
      const name = await this.platformUserName(actor);
      await this.tidy(tx, tenantId);
      const id = newId();
      try {
        await tx.query(
          `INSERT INTO support_access_grant (id, tenant_id, requested_by, requester_name, ticket_ref, reason, level, duration_minutes, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'requested',$9)`,
          [id, tenantId, actor.userId, name, input.ticketRef, input.reason, input.level, input.minutes, now],
        );
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw new DomainError(409, "support_request_open", "You already have an open request or live access for this company. End or wait for it first.");
        throw err;
      }
      await recordAudit(tx, {
        tenantId, action: "support.access.requested", entity: "support_access", entityId: id, actorUserId: actor.userId, actorRole: "platform_support",
        after: { ticketRef: input.ticketRef, level: input.level, minutes: input.minutes, requester: name }, reason: input.reason, ip, occurredAt: now,
      });
      await this.notifier?.requested(tx, tenantId, { id, ticketRef: input.ticketRef, requesterName: name, level: input.level, minutes: input.minutes });
      return this.view((await tx.query(`${SELECT} WHERE g.id = $1`, [id]))[0]!, now);
    });
  }

  /** The vendor-side name of the person asking, as the company's Owner will read it. Platform users live in the platform tenant. */
  private async platformUserName(actor: Principal): Promise<string> {
    const rows = await this.db.withTenant(actor.tenantId, (tx) => tx.query(`SELECT display_name, email FROM app_user WHERE id = $1`, [actor.userId]));
    const r = rows[0];
    if (!r) throw forbidden();
    return String(r["display_name"] || r["email"]).slice(0, 120);
  }

  /** What the company sees: every request and grant, newest first. */
  async listForCompany(tenantId: string): Promise<SupportGrantView[]> {
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      await this.tidy(tx, tenantId);
      return (await tx.query(`${SELECT} ORDER BY g.created_at DESC LIMIT 200`)).map((r) => this.view(r, now));
    });
  }

  /** What an engineer sees about one company: their own requests only. */
  async listMine(actor: Principal, tenantId: string): Promise<SupportGrantView[]> {
    if (!isUuid(tenantId)) throw notFound("Company");
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.query(`SELECT kind FROM tenant WHERE id = $1`, [tenantId]);
      if (!t || t["kind"] !== "customer") throw notFound("Company");
      await this.tidy(tx, tenantId);
      return (await tx.query(`${SELECT} WHERE g.requested_by = $1 ORDER BY g.created_at DESC LIMIT 50`, [actor.userId])).map((r) => this.view(r, now));
    });
  }

  private async lock(tx: Tx, id: string): Promise<Record<string, any>> {
    if (!isUuid(id)) throw notFound("Support request");
    const [g] = await tx.query(`SELECT * FROM support_access_grant WHERE id = $1 FOR UPDATE`, [id]);
    if (!g) throw notFound("Support request");
    return g;
  }

  private note(v: unknown): string | null {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v !== "string" || v.length > 500) throw bad("note must be text of at most 500 characters");
    return v.trim() || null;
  }

  /** The company's Owner opens access. They may give less than was asked (a lower level, fewer minutes), never more. The clock starts now. */
  async approve(actor: Principal, tenantId: string, id: string, body: unknown, ip: string | null): Promise<SupportGrantView> {
    const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const note = this.note(o["note"]);
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      await this.tidy(tx, tenantId);
      const g = await this.lock(tx, id);
      if (g["status"] !== "requested") throw new DomainError(409, "not_pending", `That request is ${g["status"]}, so it cannot be approved.`);
      let level: SupportLevel = g["level"];
      if (o["level"] !== undefined) {
        if (typeof o["level"] !== "string" || !SUPPORT_LEVELS.includes(o["level"] as SupportLevel)) throw bad("level must be config or records");
        if (o["level"] === "records" && g["level"] === "config") throw bad("you can give less than was asked, not more");
        level = o["level"] as SupportLevel;
      }
      let minutes: number = g["duration_minutes"];
      if (o["minutes"] !== undefined) {
        const m = o["minutes"];
        if (typeof m !== "number" || !Number.isInteger(m) || m < MIN_MINUTES) throw bad(`minutes must be a whole number of at least ${MIN_MINUTES}`);
        if (m > g["duration_minutes"]) throw bad("you can give less time than was asked, not more");
        minutes = m;
      }
      const expires = new Date(now.getTime() + minutes * 60_000);
      await tx.query(
        `UPDATE support_access_grant SET status = 'approved', granted_level = $2, granted_minutes = $3, decided_by = $4, decided_at = $5, decision_note = $6, starts_at = $5, expires_at = $7 WHERE id = $1`,
        [id, level, minutes, actor.userId, now, note, expires],
      );
      await recordAudit(tx, {
        tenantId, action: "support.access.approved", entity: "support_access", entityId: id, actorUserId: actor.userId, actorRole: "owner",
        before: { level: g["level"], minutes: g["duration_minutes"] }, after: { ticketRef: g["ticket_ref"], level, minutes, expiresAt: expires.toISOString(), requestedBy: g["requested_by"] }, reason: note, ip, occurredAt: now,
      });
      return this.view((await tx.query(`${SELECT} WHERE g.id = $1`, [id]))[0]!, now);
    });
  }

  async deny(actor: Principal, tenantId: string, id: string, body: unknown, ip: string | null): Promise<SupportGrantView> {
    const note = this.note((body as Record<string, unknown> | null)?.["note"]);
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      await this.tidy(tx, tenantId);
      const g = await this.lock(tx, id);
      if (g["status"] !== "requested") throw new DomainError(409, "not_pending", `That request is ${g["status"]}, so it cannot be declined.`);
      await tx.query(`UPDATE support_access_grant SET status = 'denied', decided_by = $2, decided_at = $3, decision_note = $4, ended_at = $3 WHERE id = $1`, [id, actor.userId, now, note]);
      await recordAudit(tx, {
        tenantId, action: "support.access.denied", entity: "support_access", entityId: id, actorUserId: actor.userId, actorRole: "owner",
        after: { ticketRef: g["ticket_ref"], requestedBy: g["requested_by"] }, reason: note, ip, occurredAt: now,
      });
      return this.view((await tx.query(`${SELECT} WHERE g.id = $1`, [id]))[0]!, now);
    });
  }

  /**
   * Ends access at once. The Owner can end any live grant; the engineer can withdraw their own request, or end their own access when
   * the work is done. The session stops working on its very next request, because every request re-reads the grant.
   */
  async end(actor: Principal, tenantId: string, id: string, by: "owner" | "support", body: unknown, ip: string | null): Promise<SupportGrantView> {
    const note = this.note((body as Record<string, unknown> | null)?.["note"]);
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      await this.tidy(tx, tenantId);
      const g = await this.lock(tx, id);
      if (by === "support" && g["requested_by"] !== actor.userId) throw notFound("Support request");
      if (g["status"] === "requested") {
        if (by !== "support") throw new DomainError(409, "not_live", "That request has not been approved. Decline it instead.");
        await tx.query(`UPDATE support_access_grant SET status = 'cancelled', ended_at = $2 WHERE id = $1`, [id, now]);
        await recordAudit(tx, { tenantId, action: "support.access.cancelled", entity: "support_access", entityId: id, actorUserId: actor.userId, actorRole: "platform_support", after: { ticketRef: g["ticket_ref"] }, reason: note, ip, occurredAt: now });
      } else if (g["status"] === "approved") {
        await tx.query(`UPDATE support_access_grant SET status = 'revoked', ended_at = $2, expires_at = LEAST(expires_at, $2), decision_note = COALESCE($3, decision_note) WHERE id = $1`, [id, now, note]);
        await recordAudit(tx, {
          tenantId, action: "support.access.revoked", entity: "support_access", entityId: id, actorUserId: actor.userId, actorRole: by === "owner" ? "owner" : "platform_support",
          after: { ticketRef: g["ticket_ref"], requestedBy: g["requested_by"], endedBy: by }, reason: note, ip, occurredAt: now,
        });
      } else {
        throw new DomainError(409, "not_live", `That access is already ${g["status"]}.`);
      }
      return this.view((await tx.query(`${SELECT} WHERE g.id = $1`, [id]))[0]!, now);
    });
  }

  /**
   * Gives the engineer a read-only token for one company, for as long as the grant lasts (and no longer than a normal access token).
   * Asks again after that: each time is another audit entry in the company's log.
   */
  async startSession(actor: Principal, platformSessionId: string, tenantId: string, grantId: string, tokens: TokenService, ip: string | null): Promise<SupportSession> {
    if (!isUuid(tenantId)) throw notFound("Company");
    const now = this.clock.now();
    const grant = await this.db.withTenant(tenantId, async (tx) => {
      await this.tidy(tx, tenantId);
      const g = await this.lock(tx, grantId);
      if (g["requested_by"] !== actor.userId) throw notFound("Support request");
      if (g["status"] !== "approved") throw new DomainError(409, "not_live", g["status"] === "requested" ? "The company's Owner has not approved this yet." : `That access is ${g["status"]}.`);
      await recordAudit(tx, {
        tenantId, action: "support.access.session_started", entity: "support_access", entityId: grantId, actorUserId: actor.userId, actorRole: "platform_support",
        after: { ticketRef: g["ticket_ref"], level: g["granted_level"], expiresAt: iso(g["expires_at"]) }, ip, occurredAt: now,
      });
      return g;
    });
    const remaining = Math.floor((new Date(grant["expires_at"]).getTime() - now.getTime()) / 1000);
    const { token, expiresIn } = await tokens.signAccess({
      userId: actor.userId, tenantId, sessionId: grantId, roles: [SUPPORT_SESSION_ROLE], scope: "full", tenantKind: "customer",
      support: { ttlSeconds: remaining, platformTenantId: actor.tenantId, platformSessionId },
    });
    return { accessToken: token, expiresIn, expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(), tenantId, level: grant["granted_level"], grantId };
  }

  /**
   * The check behind every request in a support session: the grant is live and is this engineer's, and the engineer's own sign-in is still
   * good. The principal is built from code, never from the company's role tables.
   */
  async resolveSession(claims: AccessClaims): Promise<Access> {
    const deny = () => new DomainError(401, "invalid_session", "The support access has ended.");
    if (!claims.tid || !claims.sid || !claims.pt || !claims.ps) throw deny();
    const now = this.clock.now();
    const level = await this.db.withTenant(claims.tid, async (tx) => {
      const [g] = await tx.query(
        `SELECT granted_level FROM support_access_grant WHERE id = $1 AND requested_by = $2 AND status = 'approved' AND starts_at <= $3 AND expires_at > $3`,
        [claims.sid, claims.sub, now],
      );
      return g ? (g["granted_level"] as SupportLevel) : null;
    });
    if (!level) throw deny();
    const signedIn = await this.db.withTenant(claims.pt, async (tx) => {
      const rows = await tx.query(
        `SELECT 1 FROM auth_session s JOIN app_user u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
          WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > $3 AND s.scope = 'full' AND u.status = 'active' AND u.deleted_at IS NULL`,
        [claims.ps, claims.sub, now],
      );
      return rows.length > 0;
    });
    if (!signedIn) throw deny();
    return {
      sessionId: claims.sid,
      scope: "full",
      principal: { userId: claims.sub, tenantId: claims.tid, tenantKind: "customer", roles: [SUPPORT_SESSION_ROLE], grants: supportGrants(level), fieldRules: [] },
    };
  }

  /** One audit entry per request made in a support session: who, which grant, what was asked for. Never the answer, never the query values. */
  async recordUse(tenantId: string, grantId: string, userId: string, method: string, path: string, ip: string | null): Promise<void> {
    const now = this.clock.now();
    await this.db.withTenant(tenantId, (tx) =>
      recordAudit(tx, { tenantId, action: "support.access.request", entity: "support_access", entityId: grantId, actorUserId: userId, actorRole: "platform_support", after: { method, path: path.slice(0, 200) }, ip, occurredAt: now }),
    );
  }

  /** What the screen shows at the top of a support session: whose access it is, for what ticket, and until when. */
  async sessionInfo(claims: AccessClaims): Promise<{ tenantId: string; grantId: string; ticketRef: string; level: SupportLevel; requesterName: string; startsAt: string; expiresAt: string }> {
    if (!claims.sup || !claims.tid || !claims.sid) throw notFound("Support session");
    const rows = await this.db.withTenant(claims.tid, (tx) => tx.query(`SELECT * FROM support_access_grant WHERE id = $1 AND requested_by = $2`, [claims.sid, claims.sub]));
    const g = rows[0];
    if (!g || g["status"] !== "approved") throw notFound("Support session");
    return { tenantId: claims.tid, grantId: g["id"], ticketRef: g["ticket_ref"], level: g["granted_level"], requesterName: g["requester_name"], startsAt: iso(g["starts_at"])!, expiresAt: iso(g["expires_at"])! };
  }

  /** The vendor's support engineers: who holds the role in the platform tenant. For the Super Admin's page. */
  async listEngineers(platformTenantId: string): Promise<Array<{ id: string; email: string; displayName: string; status: string }>> {
    const rows = await this.db.withTenant(platformTenantId, (tx) =>
      tx.query(
        `SELECT DISTINCT u.id, u.email, u.display_name, u.status FROM app_user u
           JOIN user_role ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id AND ur.deleted_at IS NULL
           JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id AND r.key = 'platform_support' AND r.deleted_at IS NULL
          WHERE u.deleted_at IS NULL ORDER BY u.display_name`,
      ),
    );
    return rows.map((r) => ({ id: r["id"], email: r["email"], displayName: r["display_name"], status: r["status"] }));
  }
}
