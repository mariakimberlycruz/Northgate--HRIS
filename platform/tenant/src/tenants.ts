import { DomainError, notFound } from "@northgate/validation";
import { newId, recordAudit, type Clock, type Db } from "@northgate/platform-db";

export type TenantStatus = "provisioning" | "active" | "suspended";
export type TenantKind = "customer" | "platform";

export interface TenantView {
  id: string;
  name: string;
  slug: string;
  kind: TenantKind;
  status: TenantStatus;
  planCode: string;
  seatLimit: number;
  region: string;
  passwordMinLength: number;
}

const toView = (r: Record<string, any>): TenantView => ({
  id: r["id"],
  name: r["name"],
  slug: r["slug"],
  kind: r["kind"],
  status: r["status"],
  planCode: r["plan_code"],
  seatLimit: r["seat_limit"],
  region: r["region"],
  passwordMinLength: r["password_min_length"],
});

const COLUMNS = `id, name, slug, kind, status, plan_code, seat_limit, region, password_min_length`;

export class TenantService {
  constructor(
    private readonly db: Db,
    private readonly clock?: Clock,
  ) {}

  /** Pre-authentication lookup through the SECURITY DEFINER function (returns id, status, kind only). */
  async resolveBySlug(slug: string): Promise<{ id: string; status: TenantStatus; kind: TenantKind } | null> {
    const rows = await this.db.anonymous((tx) => tx.query(`SELECT id, status, kind FROM resolve_tenant_by_slug($1)`, [slug]));
    return rows[0] ? { id: rows[0]["id"], status: rows[0]["status"], kind: rows[0]["kind"] } : null;
  }

  async getOwn(tenantId: string): Promise<TenantView> {
    const rows = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT ${COLUMNS} FROM tenant WHERE id = $1`, [tenantId]));
    if (!rows[0]) throw notFound("Tenant");
    return toView(rows[0]);
  }

  /** Platform operations (platform database role). */
  /** `demo` marks the company as the demo company for good (D166); it cannot be set later. */
  async create(input: { name: string; slug: string; seatLimit: number; kind: TenantKind; demo?: boolean }): Promise<string> {
    const id = newId();
    try {
      await this.db.withPlatform((tx) =>
        tx.query(`INSERT INTO tenant (id, tenant_id, name, slug, kind, seat_limit, is_demo) VALUES ($1,$1,$2,$3,$4,$5,$6)`, [
          id,
          input.name,
          input.slug,
          input.kind,
          input.seatLimit,
          input.demo ?? false,
        ]),
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new DomainError(409, "slug_taken", "That tenant slug is already in use.");
      throw err;
    }
    return id;
  }

  async setStatus(tenantId: string, status: TenantStatus): Promise<TenantView> {
    const rows = await this.db.withPlatform((tx) =>
      tx.query(`UPDATE tenant SET status = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING ${COLUMNS}`, [tenantId, status]),
    );
    if (!rows[0]) throw notFound("Tenant");
    return toView(rows[0]);
  }

  /**
   * The settings a company's owner may change: its name and the minimum password length. Seat limit, plan, region and status are the
   * vendor's. The change and its audit entry commit together; the entry holds the new values (neither is sensitive).
   */
  async updateSettings(tenantId: string, actorUserId: string, input: { name?: string | undefined; passwordMinLength?: number | undefined }): Promise<TenantView> {
    const changes: Record<string, unknown> = {};
    if (input.name !== undefined) changes["name"] = input.name;
    if (input.passwordMinLength !== undefined) changes["passwordMinLength"] = input.passwordMinLength;
    const rows = await this.db.withPlatform(async (tx) => {
      const r = await tx.query(
        `UPDATE tenant SET name = COALESCE($2, name), password_min_length = COALESCE($3, password_min_length) WHERE id = $1 AND deleted_at IS NULL RETURNING ${COLUMNS}`,
        [tenantId, input.name ?? null, input.passwordMinLength ?? null],
      );
      if (!r[0]) throw notFound("Tenant");
      await recordAudit(tx, { tenantId, action: "tenant.settings_changed", entity: "tenant", entityId: tenantId, actorUserId, after: changes, occurredAt: this.clock ? this.clock.now() : new Date() });
      return r;
    });
    return toView(rows[0]!);
  }

  /** Frees the slug if provisioning fails half way. */
  async abandon(tenantId: string): Promise<void> {
    await this.db.withPlatform((tx) => tx.query(`UPDATE tenant SET deleted_at = now(), status = 'suspended' WHERE id = $1`, [tenantId]));
  }

  async list(): Promise<TenantView[]> {
    const rows = await this.db.withPlatform((tx) => tx.query(`SELECT ${COLUMNS} FROM tenant WHERE deleted_at IS NULL ORDER BY created_at`));
    return rows.map(toView);
  }

  /**
   * The read-only company list for the platform's statutory verification role: the id and name of each customer company, nothing else.
   * Every read is logged in the platform's own audit log (who, and how many; never the names).
   */
  async listCompanies(actor: { userId: string; tenantId: string }): Promise<Array<{ id: string; name: string }>> {
    return this.db.withPlatform(async (tx) => {
      const rows = await tx.query(`SELECT id, name FROM tenant WHERE kind = 'customer' AND deleted_at IS NULL ORDER BY name, id`);
      await recordAudit(tx, { tenantId: actor.tenantId, action: "platform.company_list_read", entity: "tenant", entityId: actor.tenantId, actorUserId: actor.userId, after: { companies: rows.length }, occurredAt: this.clock ? this.clock.now() : new Date() });
      return rows.map((r) => ({ id: r["id"] as string, name: r["name"] as string }));
    });
  }

  async get(tenantId: string): Promise<TenantView> {
    const rows = await this.db.withPlatform((tx) => tx.query(`SELECT ${COLUMNS} FROM tenant WHERE id = $1 AND deleted_at IS NULL`, [tenantId]));
    if (!rows[0]) throw notFound("Tenant");
    return toView(rows[0]);
  }
}
