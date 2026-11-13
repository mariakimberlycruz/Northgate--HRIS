import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate, CURRENT_EMPLOYMENT } from "@northgate/platform-hr";
import type { Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);

const announcementInput = z
  .object({ title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000), audience: z.enum(["all", "managers"]).optional(), publishAt: z.string().optional(), expiresAt: z.string().optional() })
  .strict();
const announcementPatch = announcementInput.partial().strict();
const when = (s: string | undefined, name: string): Date | undefined => {
  if (s === undefined) return undefined;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw fail(400, "validation_error", `Invalid request: ${name} must be a date and time.`);
  return d;
};

export interface PortalDeps {
  db: Db;
  clock: Clock;
}

/**
 * The self-service portal's own data (BRS C12): who the signed-in person is, announcements, and the directory. Leave, approvals,
 * payslips and notifications are served by their own modules; the screens put them together.
 */
export class PortalService {
  constructor(private readonly d: PortalDeps) {}

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private has(p: Principal, tenantId: string, permission: string): boolean {
    return p.tenantId === tenantId && p.grants.some((g) => g.permission === permission);
  }
  private need(p: Principal, tenantId: string, permission: string): void {
    if (!this.has(p, tenantId, permission)) throw forbidden();
  }

  /** The signed-in person: their account, roles, what they may do, and their employee record if they have one. */
  async me(tenantId: string, principal: Principal): Promise<Record<string, unknown>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [u] = await tx.query(`SELECT id, email, display_name FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [principal.userId]);
      const [e] = await tx.query(
        `SELECT e.id, e.employee_no, e.first_name, e.last_name, d.name AS department, p.title AS position
           FROM employee e
           LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")}
           LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id
          WHERE e.user_id = $1 AND e.deleted_at IS NULL`,
        [principal.userId, this.today()],
      );
      const [reports] = e ? await tx.query(`SELECT count(*)::int AS n FROM employment m WHERE m.manager_employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")}`, [e["id"], this.today()]) : [{ n: 0 }];
      return {
        userId: principal.userId, email: u?.["email"] ?? null, displayName: u?.["display_name"] ?? null, roles: principal.roles,
        permissions: [...new Set(principal.grants.map((g) => g.permission))].sort(),
        employee: e ? { id: e["id"], employeeNo: e["employee_no"], name: `${e["first_name"]} ${e["last_name"]}`, department: e["department"] ?? null, position: e["position"] ?? null } : null,
        isManager: (reports?.["n"] ?? 0) > 0,
      };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Announcements
  // -------------------------------------------------------------------------------------------------------------------

  private aview(r: Row): Record<string, unknown> {
    return { id: r["id"], title: r["title"], body: r["body"], audience: r["audience"], publishAt: (r["publish_at"] as Date).toISOString(), expiresAt: r["expires_at"] ? (r["expires_at"] as Date).toISOString() : null };
  }

  async createAnnouncement(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.need(principal, tenantId, "announcement.manage");
    const r = announcementInput.safeParse(input);
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const publish = when(r.data.publishAt, "publishAt") ?? this.d.clock.now();
    const expires = when(r.data.expiresAt, "expiresAt");
    if (expires && expires <= publish) throw fail(400, "validation_error", "Invalid request: expiresAt must be after publishAt.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const id = newId();
      await tx.query(`INSERT INTO announcement (id, tenant_id, title, body, audience, publish_at, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, tenantId, r.data.title, r.data.body, r.data.audience ?? "all", publish, expires ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "announcement.create", entity: "announcement", entityId: id, actorUserId: principal.userId, after: { title: r.data.title, audience: r.data.audience ?? "all" }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  private async isManager(tx: Tx, principal: Principal): Promise<boolean> {
    const [x] = await tx.query(
      `SELECT 1 FROM employee e JOIN employment m ON m.manager_employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$2")} WHERE e.user_id = $1 AND e.deleted_at IS NULL LIMIT 1`,
      [principal.userId, this.today()],
    );
    return x !== undefined;
  }

  /** What is live now for this person: published, not expired, and meant for them. Managers' notices only reach managers. */
  async announcements(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    if (principal.tenantId !== tenantId) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const mgr = this.has(principal, tenantId, "announcement.manage") || (await this.isManager(tx, principal));
      const now = this.d.clock.now();
      const rows = await tx.query(
        `SELECT * FROM announcement WHERE deleted_at IS NULL AND publish_at <= $1 AND (expires_at IS NULL OR expires_at > $1) AND (audience = 'all' OR $2::boolean) ORDER BY publish_at DESC, id LIMIT 50`,
        [now, mgr],
      );
      return { items: rows.map((r) => this.aview(r)) };
    });
  }

  /** For those who write them: everything not deleted, including what is scheduled or expired. */
  async manageAnnouncements(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "announcement.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM announcement WHERE deleted_at IS NULL ORDER BY publish_at DESC, id LIMIT 200`));
    return { items: rows.map((r) => this.aview(r)) };
  }

  async updateAnnouncement(tenantId: string, principal: Principal, id: string, input: unknown): Promise<Record<string, unknown>> {
    if (!isUuid(id)) throw notFound("Announcement");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [a] = await tx.query(`SELECT * FROM announcement WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!a) throw notFound("Announcement");
      this.need(principal, tenantId, "announcement.manage");
      const r = announcementPatch.safeParse(input);
      if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
      const publish = when(r.data.publishAt, "publishAt") ?? (a["publish_at"] as Date);
      const expires = r.data.expiresAt !== undefined ? when(r.data.expiresAt, "expiresAt") : (a["expires_at"] as Date | null);
      if (expires && expires <= publish) throw fail(400, "validation_error", "Invalid request: expiresAt must be after publishAt.");
      await tx.query(`UPDATE announcement SET title = $2, body = $3, audience = $4, publish_at = $5, expires_at = $6, updated_by = $7 WHERE id = $1`, [id, r.data.title ?? a["title"], r.data.body ?? a["body"], r.data.audience ?? a["audience"], publish, expires ?? null, principal.userId]);
      await recordAudit(tx, { tenantId, action: "announcement.update", entity: "announcement", entityId: id, actorUserId: principal.userId, after: { fields: Object.keys(r.data) }, occurredAt: this.d.clock.now() });
      return this.aview((await tx.query(`SELECT * FROM announcement WHERE id = $1`, [id]))[0]!);
    });
  }

  async deleteAnnouncement(tenantId: string, principal: Principal, id: string): Promise<{ id: string }> {
    if (!isUuid(id)) throw notFound("Announcement");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [a] = await tx.query(`SELECT id FROM announcement WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!a) throw notFound("Announcement");
      this.need(principal, tenantId, "announcement.manage");
      await tx.query(`UPDATE announcement SET deleted_at = now(), updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "announcement.delete", entity: "announcement", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Directory (limited fields)
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Who works here: name, position, department, work email and manager, for people employed today. Nothing else: no birth date, mobile,
   * employee number, government ID, pay or status detail. Open to every employee, which is why the fields are so few.
   */
  async directory(tenantId: string, principal: Principal, o: { q?: string | undefined; limit?: number | undefined; offset?: number | undefined }): Promise<{ items: Array<Record<string, unknown>>; total: number }> {
    this.need(principal, tenantId, "directory.read");
    const limit = o.limit ?? 50;
    const offset = o.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw fail(400, "validation_error", "limit must be between 1 and 200.");
    if (!Number.isInteger(offset) || offset < 0) throw fail(400, "validation_error", "offset must be 0 or more.");
    const q = o.q?.trim() ? `%${o.q.trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%` : null;
    const today = this.today();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const base = `FROM employee e
         LEFT JOIN LATERAL (SELECT * FROM employment x WHERE x.employee_id = e.id AND x.deleted_at IS NULL AND x.effective_from <= $1::date ORDER BY x.effective_from DESC LIMIT 1) m ON true
         LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id LEFT JOIN employee mg ON mg.id = m.manager_employee_id AND mg.deleted_at IS NULL
        WHERE e.deleted_at IS NULL AND e.date_hired <= $1::date AND (e.separated_on IS NULL OR e.separated_on > $1::date) AND e.status <> 'pre_hire'
          AND NOT EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (purpose) status FROM consent_record WHERE employee_id = e.id AND purpose = 'directory_listing' ORDER BY purpose, recorded_at DESC, id DESC) listed WHERE listed.status = 'withdrawn')
          AND ($2::text IS NULL OR lower(e.first_name || ' ' || e.last_name) LIKE $2 ESCAPE '\\' OR lower(coalesce(d.name, '')) LIKE $2 ESCAPE '\\' OR lower(coalesce(p.title, '')) LIKE $2 ESCAPE '\\' OR lower(e.email_work) LIKE $2 ESCAPE '\\')`;
      const [count] = await tx.query(`SELECT count(*)::int AS n ${base}`, [today, q]);
      const rows = await tx.query(
        `SELECT e.id, e.first_name, e.last_name, e.email_work, d.name AS department, p.title AS position, mg.first_name AS mfirst, mg.last_name AS mlast ${base} ORDER BY lower(e.last_name), lower(e.first_name), e.id LIMIT $3 OFFSET $4`,
        [today, q, limit, offset],
      );
      return {
        total: count?.["n"] ?? 0,
        items: rows.map((r) => ({ id: r["id"], name: `${r["first_name"]} ${r["last_name"]}`, position: r["position"] ?? null, department: r["department"] ?? null, email: r["email_work"], manager: r["mfirst"] ? `${r["mfirst"]} ${r["mlast"]}` : null })),
      };
    });
  }
}
