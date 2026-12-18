import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate, CURRENT_EMPLOYMENT } from "@northgate/platform-hr";
import { OWN_WORK, type Principal } from "@northgate/platform-identity";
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
  /** Announcements are e-mailed through the notification module (D198); without an outbox they only appear on Home. */
  outbox?: { enqueue(tx: Tx, m: { tenantId: string; topic: string; payload: Record<string, unknown>; dedupeKey?: string; availableAt?: Date }): Promise<void> };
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
        `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.clocks_in_out, e.celebrate_birthday, e.overtime_handling, d.name AS department, p.title AS position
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
        // what the person holds over the whole company or tenant, not just their own record (D327): decides whether a made role shows admin tabs
        broadPermissions: [...new Set(principal.grants.filter((g) => (g.scope === "tenant" || g.scope === "company") && !OWN_WORK.some((o) => o.permission === g.permission && o.scope === g.scope)).map((g) => g.permission))].sort(),
        employee: e ? { id: e["id"], employeeNo: e["employee_no"], name: `${e["first_name"]} ${e["last_name"]}`, department: e["department"] ?? null, position: e["position"] ?? null, clocksInOut: e["clocks_in_out"] !== false, celebrateBirthday: e["celebrate_birthday"] === true, overtimeHandling: e["overtime_handling"] ?? "paid" } : null,
        isManager: (reports?.["n"] ?? 0) > 0,
      };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Announcements
  // -------------------------------------------------------------------------------------------------------------------

  private aview(r: Row): Record<string, unknown> {
    // who posted it (D197): their name and current position from their employee record, else the name on their account
    const name = r["by_first"] ? `${r["by_first"]} ${r["by_last"]}` : (r["by_user"] ?? null);
    return {
      id: r["id"], title: r["title"], body: r["body"], audience: r["audience"], publishAt: (r["publish_at"] as Date).toISOString(), expiresAt: r["expires_at"] ? (r["expires_at"] as Date).toISOString() : null,
      postedBy: name ? { name, position: r["by_position"] ?? null } : null,
      kind: r["kind"] ?? "manual",
    };
  }
  /** Announcements with their poster: the same name and position the directory shows everyone. */
  private announcementSql(where: string, tail: string): string {
    return `SELECT a.*, u.display_name AS by_user, e.first_name AS by_first, e.last_name AS by_last, pos.title AS by_position
              FROM announcement a
              LEFT JOIN app_user u ON u.id = a.created_by
              LEFT JOIN employee e ON e.user_id = a.created_by AND e.deleted_at IS NULL
              LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "now()::date")}
              LEFT JOIN position pos ON pos.id = m.position_id
             WHERE a.deleted_at IS NULL ${where} ${tail}`;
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
      // e-mailed to everyone it is for when it goes live, together with the announcement or not at all (D198)
      await this.d.outbox?.enqueue(tx, { tenantId, topic: "announcement.published", payload: { announcementId: id }, dedupeKey: `announcement:${id}:${publish.toISOString()}`, availableAt: publish });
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
        this.announcementSql("AND a.publish_at <= $1 AND (a.expires_at IS NULL OR a.expires_at > $1) AND (a.audience = 'all' OR $2::boolean)", "ORDER BY a.publish_at DESC, a.id LIMIT 50"),
        [now, mgr],
      );
      // forMe: this is the viewer's own birthday greeting, so their screen gets the fireworks (D217). A yes / no only: nobody is
      // told whose employee record a greeting is about.
      const [mine] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [principal.userId]);
      return { items: rows.map((r) => ({ ...this.aview(r), forMe: r["kind"] === "birthday" && !!mine && r["subject_employee_id"] === mine["id"] })) };
    });
  }

  /** For those who write them: everything not deleted, including what is scheduled or expired. */
  async manageAnnouncements(tenantId: string, principal: Principal): Promise<{ items: Array<Record<string, unknown>> }> {
    this.need(principal, tenantId, "announcement.manage");
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(this.announcementSql("", "ORDER BY a.publish_at DESC, a.id LIMIT 200")));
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
      // a new go-live time gets its own send at that time; people already e-mailed are not e-mailed again (D198)
      if (publish.getTime() !== (a["publish_at"] as Date).getTime()) {
        await this.d.outbox?.enqueue(tx, { tenantId, topic: "announcement.published", payload: { announcementId: id }, dedupeKey: `announcement:${id}:${publish.toISOString()}`, availableAt: publish });
      }
      await recordAudit(tx, { tenantId, action: "announcement.update", entity: "announcement", entityId: id, actorUserId: principal.userId, after: { fields: Object.keys(r.data) }, occurredAt: this.d.clock.now() });
      return this.aview((await tx.query(this.announcementSql("AND a.id = $1", ""), [id]))[0]!);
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
  // Birthday greetings (D209): opt-in by the person, posted by the daily job, the day only (never the year or age)
  // -------------------------------------------------------------------------------------------------------------------

  /** The person's own choice to have their birthday announced. Turning it off also takes down today's greeting, if there is one. */
  async setBirthdayCelebration(tenantId: string, principal: Principal, input: unknown): Promise<{ celebrateBirthday: boolean }> {
    if (principal.tenantId !== tenantId) throw forbidden();
    const r = z.object({ on: z.boolean() }).strict().safeParse(input);
    if (!r.success) throw fail(400, "validation_error", "Invalid request: on must be true or false.");
    const on = r.data.on;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id, celebrate_birthday FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL FOR UPDATE`, [principal.userId]);
      if (!e) throw fail(409, "no_employee_record", "Your account has no employee record.");
      if (e["celebrate_birthday"] === on) return { celebrateBirthday: on };
      const now = this.d.clock.now();
      await tx.query(`UPDATE employee SET celebrate_birthday = $2, celebrate_birthday_at = $3, updated_by = $4 WHERE id = $1`, [e["id"], on, on ? now : null, principal.userId]);
      if (!on) await tx.query(`UPDATE announcement SET deleted_at = $2 WHERE subject_employee_id = $1 AND kind = 'birthday' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > $2)`, [e["id"], now]);
      await recordAudit(tx, { tenantId, action: "employee.birthday_celebration", entity: "employee", entityId: e["id"], actorUserId: principal.userId, after: { on }, occurredAt: now });
      return { celebrateBirthday: on };
    });
  }

  /**
   * Today's birthdays in one company (Manila date): a greeting for each person employed today who opted in, live until midnight and
   * e-mailed to everyone like any announcement. Safe to run again: one greeting per person per year. Feb 29 birthdays are greeted on
   * Feb 28 in other years.
   */
  async sweepBirthdays(tenantId: string): Promise<number> {
    const today = this.today();
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const days = [today.slice(5)];
    if (!leap && m === 2 && d === 28) days.push("02-29");
    const now = this.d.clock.now();
    // midnight at the end of today in Manila (UTC+8, no daylight saving)
    const ends = new Date(Date.UTC(y, m - 1, d + 1) - 8 * 3_600_000);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const people = await tx.query(
        `SELECT e.id, e.first_name, e.last_name FROM employee e
          WHERE e.celebrate_birthday AND e.deleted_at IS NULL AND e.erased_at IS NULL AND e.status IN ('active', 'on_leave')
            AND to_char(e.birth_date, 'MM-DD') = ANY($1::text[])
          ORDER BY e.last_name, e.first_name, e.id`,
        [days],
      );
      let posted = 0;
      for (const p of people) {
        const first = String(p["first_name"]);
        const id = newId();
        const made = await tx.query(
          `INSERT INTO announcement (id, tenant_id, title, body, audience, publish_at, expires_at, kind, subject_employee_id, occasion_key)
           VALUES ($1, $2, $3, $4, 'all', $5, $6, 'birthday', $7, $8)
           ON CONFLICT (tenant_id, occasion_key) WHERE occasion_key IS NOT NULL DO NOTHING RETURNING id`,
          [id, tenantId, `Happy birthday, ${first}!`.slice(0, 200), `Today is ${first} ${p["last_name"]}'s birthday. Send your best wishes!`.slice(0, 5000), now, ends, p["id"], `birthday:${p["id"]}:${y}`],
        );
        if (made.length === 0) continue;
        await this.d.outbox?.enqueue(tx, { tenantId, topic: "announcement.published", payload: { announcementId: id }, dedupeKey: `announcement:${id}:${now.toISOString()}`, availableAt: now });
        await recordAudit(tx, { tenantId, action: "announcement.birthday", entity: "announcement", entityId: id, after: { employeeId: p["id"] }, occurredAt: now });
        posted++;
      }
      return posted;
    });
  }

  /**
   * Birthdays falling between two dates, for the calendar (D228): people employed today who switched greetings on (D209), and the
   * viewer's own. Name and the day only, never the year or age. Feb 29 birthdays fall on Feb 28 in other years, as the greeting does.
   * At most 92 days at a time.
   */
  async birthdays(tenantId: string, principal: Principal, o: { from?: string | undefined; to?: string | undefined }): Promise<{ items: Array<{ employeeId: string; name: string; date: string; mine: boolean }> }> {
    this.need(principal, tenantId, "directory.read");
    const isDate = (s: string | undefined): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
    if (!isDate(o.from) || !isDate(o.to)) throw fail(400, "validation_error", "from and to must be real dates like 2030-03-04.");
    const from = Date.parse(`${o.from}T00:00:00Z`);
    const to = Date.parse(`${o.to}T00:00:00Z`);
    if (to < from) throw fail(400, "validation_error", "to is before from.");
    if ((to - from) / 86_400_000 + 1 > 92) throw fail(400, "validation_error", "Ask for at most 92 days at a time.");
    const today = this.today();
    const rows = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT e.id, e.first_name, e.last_name, to_char(e.birth_date, 'MM-DD') AS md, (e.user_id = $2) AS mine FROM employee e
          WHERE e.birth_date IS NOT NULL AND e.deleted_at IS NULL AND e.erased_at IS NULL AND e.status IN ('active', 'on_leave')
            AND e.date_hired <= $1::date AND (e.separated_on IS NULL OR e.separated_on > $1::date)
            AND (e.celebrate_birthday OR e.user_id = $2)`,
        [today, principal.userId],
      ),
    );
    const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const items: Array<{ employeeId: string; name: string; date: string; mine: boolean }> = [];
    for (let y = new Date(from).getUTCFullYear(); y <= new Date(to).getUTCFullYear(); y++) {
      for (const r of rows) {
        const md = String(r["md"]);
        const date = `${y}-${md === "02-29" && !leap(y) ? "02-28" : md}`;
        const t = Date.parse(`${date}T00:00:00Z`);
        if (t >= from && t <= to) items.push({ employeeId: r["id"], name: `${r["first_name"]} ${r["last_name"]}`, date, mine: r["mine"] === true });
      }
    }
    items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
    return { items };
  }

  /** The daily job: every active customer company. Failures are collected and thrown at the end so the job is seen to fail. */
  async sweepBirthdaysAll(): Promise<{ tenants: number; posted: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let posted = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        posted += await this.sweepBirthdays(t["id"]);
      } catch (err) {
        failures.push(`${t["id"]}: ${(err as Error).message}`);
      }
    }
    if (failures.length > 0) throw new Error(`Birthday greetings failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, posted };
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
