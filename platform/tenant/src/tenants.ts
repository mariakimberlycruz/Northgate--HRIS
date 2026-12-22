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
  /** How people may sign in (D324). */
  signIn: SignInSettings;
}

export interface SignInSettings {
  password: boolean;
  microsoft: boolean;
  google: boolean;
  /** Microsoft 365 directory (tenant) id; Microsoft needs it. */
  microsoftDirectory: string | null;
  /** Optional: only Google accounts of this e-mail domain. */
  googleDomain: string | null;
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
  signIn: {
    password: r["password_login_enabled"],
    microsoft: r["sso_microsoft_enabled"],
    google: r["sso_google_enabled"],
    microsoftDirectory: r["sso_microsoft_directory"],
    googleDomain: r["sso_google_domain"],
  },
});

const COLUMNS = `id, name, slug, kind, status, plan_code, seat_limit, region, password_min_length, password_login_enabled, sso_microsoft_enabled, sso_google_enabled, sso_microsoft_directory, sso_google_domain`;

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

  /** Before sign-in: which ways a company allows (the buttons to show). An unknown or inactive company gets the password form only, like any other. */
  async signInOptions(slug: string): Promise<{ microsoft: boolean; google: boolean; password: boolean }> {
    const rows = await this.db.anonymous((tx) => tx.query(`SELECT microsoft, google, password FROM tenant_sign_in_options($1)`, [slug.trim()]));
    return rows[0] ? { microsoft: rows[0]["microsoft"], google: rows[0]["google"], password: rows[0]["password"] } : { microsoft: false, google: false, password: true };
  }

  /**
   * The owner's choice of sign-in ways. `available` is what this server has Microsoft / Google credentials for: a way that cannot work is
   * never switched on, and the password cannot be switched off unless another way that works is on. The change and its audit entry commit together.
   */
  async updateSignIn(tenantId: string, actorUserId: string, input: Partial<SignInSettings>, available: readonly string[]): Promise<TenantView> {
    return this.db.withPlatform(async (tx) => {
      const cur = toView((await tx.query(`SELECT ${COLUMNS} FROM tenant WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [tenantId]))[0] ?? (() => { throw notFound("Tenant"); })()).signIn;
      const next: SignInSettings = {
        password: input.password ?? cur.password,
        microsoft: input.microsoft ?? cur.microsoft,
        google: input.google ?? cur.google,
        microsoftDirectory: input.microsoftDirectory === undefined ? cur.microsoftDirectory : input.microsoftDirectory,
        googleDomain: input.googleDomain === undefined ? cur.googleDomain : input.googleDomain,
      };
      if (next.microsoft && !available.includes("microsoft")) throw new DomainError(409, "sso_not_configured", "Signing in with Microsoft is not set up on this server yet.");
      if (next.google && !available.includes("google")) throw new DomainError(409, "sso_not_configured", "Signing in with Google is not set up on this server yet.");
      if (next.microsoft && !next.microsoftDirectory) throw new DomainError(400, "directory_required", "Enter your Microsoft 365 directory (tenant) ID to switch Microsoft sign-in on.");
      // RB-03: like Microsoft's directory, Google sign-in is limited to the company's own Workspace domain, so a personal Gmail address
      // that happens to match an employee's e-mail cannot be used to enter
      if (next.google && !next.googleDomain?.trim()) throw new DomainError(400, "domain_required", "Enter your company's Google Workspace domain (for example acme.com) to switch Google sign-in on.");
      const working = (next.microsoft ? 1 : 0) + (next.google ? 1 : 0);
      if (!next.password && working === 0) throw new DomainError(409, "no_sign_in_way", "Keep at least one way to sign in switched on.");
      if (cur.password && !next.password) {
        // whoever switches the password off must already be able to get back in with Microsoft / Google, or the company could lock itself out
        const mine = await tx.query(`SELECT 1 FROM user_identity WHERE tenant_id = $1 AND user_id = $2 AND ((provider = 'microsoft' AND $3) OR (provider = 'google' AND $4))`, [tenantId, actorUserId, next.microsoft, next.google]);
        if (!mine[0]) throw new DomainError(409, "link_yourself_first", "Sign in once with Microsoft or Google yourself before you switch the password off, so you cannot lock yourself out.");
      }
      const r = await tx.query(
        `UPDATE tenant SET password_login_enabled = $2, sso_microsoft_enabled = $3, sso_google_enabled = $4, sso_microsoft_directory = $5, sso_google_domain = $6
          WHERE id = $1 RETURNING ${COLUMNS}`,
        [tenantId, next.password, next.microsoft, next.google, next.microsoftDirectory?.trim().toLowerCase() || null, next.googleDomain?.trim().toLowerCase() || null],
      );
      await recordAudit(tx, { tenantId, action: "tenant.sign_in_changed", entity: "tenant", entityId: tenantId, actorUserId, after: { passwordForm: next.password, microsoft: next.microsoft, google: next.google, microsoftDirectory: next.microsoftDirectory, googleDomain: next.googleDomain }, occurredAt: this.clock ? this.clock.now() : new Date() });
      return toView(r[0]!);
    });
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
