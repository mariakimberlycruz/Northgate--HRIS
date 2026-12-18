import { DomainError, notFound } from "@northgate/validation";
import { newId, recordSecurityEvent, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { ACCESS_AREAS, areasOfGrants, resolveAreas, type AccessArea } from "./areas.js";
import { CUSTOM_PRIVILEGED_PREFIX, CUSTOM_ROLE_PREFIX, DEFAULT_ROLE_DEFINITIONS, OWN_WORK, isCustomRoleKey, type Grant } from "./rbac.js";

export interface RoleView {
  id: string;
  key: string;
  name: string;
  /** a role the company made itself (it can be changed or deleted; the built-in ones cannot) */
  custom?: boolean;
  /** custom roles only: the access areas ticked, and how many people hold it */
  areas?: string[];
  people?: number;
}

/** Seeds the system roles and their grants into a tenant. Platform tenants get only the platform role. */
export async function seedRoles(tx: Tx, tenantId: string, kind: "customer" | "platform"): Promise<void> {
  for (const [key, def] of Object.entries(DEFAULT_ROLE_DEFINITIONS)) {
    if (Boolean(def.platformOnly) !== (kind === "platform")) continue;
    const roleId = newId();
    await tx.query(`INSERT INTO role (id, tenant_id, key, name, is_system) VALUES ($1,$2,$3,$4,true)`, [roleId, tenantId, key, def.name]);
    for (const g of def.grants) {
      await tx.query(`INSERT INTO role_permission (id, tenant_id, role_id, permission, scope) VALUES ($1,$2,$3,$4,$5)`, [
        newId(), tenantId, roleId, g.permission, g.scope,
      ]);
    }
    for (const f of def.fieldRules ?? []) {
      await tx.query(`INSERT INTO role_field_rule (id, tenant_id, role_id, field_key, effect) VALUES ($1,$2,$3,$4,'allow')`, [newId(), tenantId, roleId, f]);
    }
  }
}

export class RoleService {
  constructor(private readonly db: Db, private readonly clock?: Clock) {}

  /**
   * Adds any default grant or field rule a tenant is missing, for the system roles. Additive and idempotent: it never
   * removes or changes anything, so custom rows survive. Needed because each block can add permissions to the defaults
   * (decision D32). Returns how many rows it added.
   */
  async syncDefaults(tenantId: string): Promise<number> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.query(`SELECT kind FROM tenant WHERE id = $1`, [tenantId]);
      if (!t) throw notFound("Tenant");
      let added = 0;
      for (const [key, def] of Object.entries(DEFAULT_ROLE_DEFINITIONS)) {
        if (Boolean(def.platformOnly) !== (t["kind"] === "platform")) continue;
        let [role] = await tx.query(`SELECT id FROM role WHERE key = $1 AND deleted_at IS NULL`, [key]);
        if (!role) {
          // a system role a later block introduced: create it, then give it its grants
          const id = newId();
          await tx.query(`INSERT INTO role (id, tenant_id, key, name, is_system) VALUES ($1,$2,$3,$4,true)`, [id, tenantId, key, def.name]);
          role = { id };
          added++;
        }
        for (const g of def.grants) {
          const rows = await tx.query(
            `INSERT INTO role_permission (id, tenant_id, role_id, permission, scope) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (tenant_id, role_id, permission, scope) DO UPDATE SET deleted_at = NULL WHERE role_permission.deleted_at IS NOT NULL
             RETURNING id`,
            [newId(), tenantId, role["id"], g.permission, g.scope],
          );
          added += rows.length;
        }
        for (const f of def.fieldRules ?? []) {
          const rows = await tx.query(
            `INSERT INTO role_field_rule (id, tenant_id, role_id, field_key, effect) VALUES ($1,$2,$3,$4,'allow')
             ON CONFLICT (tenant_id, role_id, field_key, effect) DO UPDATE SET deleted_at = NULL WHERE role_field_rule.deleted_at IS NOT NULL
             RETURNING id`,
            [newId(), tenantId, role["id"], f],
          );
          added += rows.length;
        }
      }
      return added;
    });
  }

  /** Runs syncDefaults for every active tenant (scheduled). */
  async syncAllTenants(): Promise<{ tenants: number; added: number }> {
    const tenants = await this.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND deleted_at IS NULL ORDER BY id`));
    let added = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        added += await this.syncDefaults(t["id"]);
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`role sync failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, added };
  }

  async list(tenantId: string): Promise<RoleView[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT id, key, name FROM role WHERE deleted_at IS NULL ORDER BY key`);
      const out: RoleView[] = [];
      for (const r of rows) {
        const view: RoleView = { id: r["id"], key: r["key"], name: r["name"] };
        if (isCustomRoleKey(r["key"])) {
          const perms = await tx.query(`SELECT permission, scope FROM role_permission WHERE role_id = $1 AND deleted_at IS NULL`, [r["id"]]);
          const [n] = await tx.query(`SELECT count(*)::int AS n FROM user_role ur JOIN app_user u ON u.id = ur.user_id AND u.deleted_at IS NULL WHERE ur.role_id = $1 AND ur.deleted_at IS NULL`, [r["id"]]);
          view.custom = true;
          view.areas = areasOfGrants(perms.map((p) => ({ permission: p["permission"], scope: p["scope"] }) as Grant));
          view.people = n?.["n"] ?? 0;
        }
        out.push(view);
      }
      return out;
    });
  }

  /** The areas an owner can tick, with the tabs each opens. */
  areas(): readonly AccessArea[] {
    return ACCESS_AREAS;
  }

  private parse(input: unknown, partial: boolean): { name?: string; areas?: AccessArea[] } {
    const o = (input ?? {}) as Record<string, unknown>;
    const bad = (m: string) => new DomainError(400, "validation_error", `Invalid request: ${m}`);
    for (const k of Object.keys(o)) if (k !== "name" && k !== "areas") throw bad(`${k} is not a field.`);
    const out: { name?: string; areas?: AccessArea[] } = {};
    if (o["name"] !== undefined || !partial) {
      if (typeof o["name"] !== "string" || o["name"].trim().length < 2 || o["name"].trim().length > 60) throw bad("name is 2 to 60 characters.");
      out.name = o["name"].trim();
    }
    if (o["areas"] !== undefined || !partial) {
      if (!Array.isArray(o["areas"]) || o["areas"].some((x) => typeof x !== "string")) throw bad("areas is a list of area ids.");
      const r = resolveAreas(o["areas"] as string[]);
      if (!r.ok) throw bad(r.message);
      out.areas = r.areas;
    }
    return out;
  }

  /** What a role built from these areas holds: everyone's own work, plus the areas. */
  private grantsFor(areas: AccessArea[]): Grant[] {
    const seen = new Set<string>();
    const out: Grant[] = [];
    for (const g of [...OWN_WORK, ...areas.flatMap((a) => a.grants)]) {
      const k = `${g.permission}|${g.scope}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(g);
      }
    }
    return out;
  }

  private slug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "role";
  }

  private async writeGrants(tx: Tx, tenantId: string, roleId: string, grants: Grant[]): Promise<void> {
    const want = new Set(grants.map((g) => `${g.permission}|${g.scope}`));
    const have = await tx.query(`SELECT id, permission, scope FROM role_permission WHERE role_id = $1 AND deleted_at IS NULL`, [roleId]);
    for (const h of have) if (!want.has(`${h["permission"]}|${h["scope"]}`)) await tx.query(`UPDATE role_permission SET deleted_at = now() WHERE id = $1`, [h["id"]]);
    const kept = new Set(have.map((h) => `${h["permission"]}|${h["scope"]}`));
    for (const g of grants) {
      if (kept.has(`${g.permission}|${g.scope}`)) continue;
      await tx.query(
        `INSERT INTO role_permission (id, tenant_id, role_id, permission, scope) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, role_id, permission, scope) DO UPDATE SET deleted_at = NULL`,
        [newId(), tenantId, roleId, g.permission, g.scope],
      );
    }
  }

  private async audit(tx: Tx, tenantId: string, actorUserId: string, action: string, roleId: string, details: Record<string, unknown>): Promise<void> {
    await recordSecurityEvent(tx, { tenantId, eventType: action, occurredAt: this.clock?.now() ?? new Date(), actorUserId, entity: "role", entityId: roleId, details });
  }

  /** The company makes its own role from access areas (D327). The key's prefix records whether it needs two-step sign-in. */
  async create(tenantId: string, actorUserId: string, input: unknown): Promise<RoleView> {
    const v = this.parse(input, false);
    const sensitive = v.areas!.some((a) => a.sensitive);
    return this.db.withTenant(tenantId, async (tx) => {
      const names = await tx.query(`SELECT 1 FROM role WHERE lower(name) = lower($1) AND deleted_at IS NULL`, [v.name]);
      if (names.length > 0) throw new DomainError(409, "role_name_taken", "A role with that name already exists.");
      const id = newId();
      const key = `${sensitive ? CUSTOM_PRIVILEGED_PREFIX : CUSTOM_ROLE_PREFIX}${this.slug(v.name!)}_${id.slice(-6)}`;
      await tx.query(`INSERT INTO role (id, tenant_id, key, name, is_system, created_by, updated_by) VALUES ($1,$2,$3,$4,false,$5,$5)`, [id, tenantId, key, v.name, actorUserId]);
      await this.writeGrants(tx, tenantId, id, this.grantsFor(v.areas!));
      await this.audit(tx, tenantId, actorUserId, "role.create", id, { name: v.name, areas: v.areas!.map((a) => a.id), twoStep: sensitive });
      return { id, key, name: v.name!, custom: true, areas: v.areas!.map((a) => a.id), people: 0 };
    });
  }

  private async customRole(tx: Tx, id: string): Promise<{ id: string; key: string; name: string }> {
    const [r] = await tx.query(`SELECT id, key, name FROM role WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!r) throw notFound("Role");
    if (!isCustomRoleKey(r["key"])) throw new DomainError(409, "system_role", "The built-in roles cannot be changed or deleted. Make your own role instead.");
    return { id: r["id"], key: r["key"], name: r["name"] };
  }

  async update(tenantId: string, actorUserId: string, id: string, input: unknown): Promise<RoleView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const cur = await this.customRole(tx, id);
      const v = this.parse(input, true);
      if (v.name !== undefined && v.name !== cur.name) {
        const names = await tx.query(`SELECT 1 FROM role WHERE lower(name) = lower($1) AND id <> $2 AND deleted_at IS NULL`, [v.name, id]);
        if (names.length > 0) throw new DomainError(409, "role_name_taken", "A role with that name already exists.");
      }
      let key = cur.key;
      if (v.areas) {
        const sensitive = v.areas.some((a) => a.sensitive);
        // the prefix follows the areas: a role that gains a sensitive area now needs two-step sign-in, and people holding it are asked to enrol
        key = `${sensitive ? CUSTOM_PRIVILEGED_PREFIX : CUSTOM_ROLE_PREFIX}${cur.key.replace(/^custom(priv)?_/, "")}`;
        await this.writeGrants(tx, tenantId, id, this.grantsFor(v.areas));
      }
      await tx.query(`UPDATE role SET name = $2, key = $3, updated_by = $4, updated_at = now(), version = version + 1 WHERE id = $1`, [id, v.name ?? cur.name, key, actorUserId]);
      await this.audit(tx, tenantId, actorUserId, "role.update", id, { ...(v.name ? { name: v.name } : {}), ...(v.areas ? { areas: v.areas.map((a) => a.id), twoStep: key.startsWith(CUSTOM_PRIVILEGED_PREFIX) } : {}) });
      const perms = await tx.query(`SELECT permission, scope FROM role_permission WHERE role_id = $1 AND deleted_at IS NULL`, [id]);
      const [n] = await tx.query(`SELECT count(*)::int AS n FROM user_role ur JOIN app_user u ON u.id = ur.user_id AND u.deleted_at IS NULL WHERE ur.role_id = $1 AND ur.deleted_at IS NULL`, [id]);
      return { id, key, name: v.name ?? cur.name, custom: true, areas: areasOfGrants(perms.map((p) => ({ permission: p["permission"], scope: p["scope"] }) as Grant)), people: n?.["n"] ?? 0 };
    });
  }

  /** Deleting a role is refused while anyone holds it, so no one silently loses access. */
  async remove(tenantId: string, actorUserId: string, id: string): Promise<{ id: string }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const cur = await this.customRole(tx, id);
      const [n] = await tx.query(`SELECT count(*)::int AS n FROM user_role ur JOIN app_user u ON u.id = ur.user_id AND u.deleted_at IS NULL WHERE ur.role_id = $1 AND ur.deleted_at IS NULL`, [id]);
      if ((n?.["n"] ?? 0) > 0) throw new DomainError(409, "role_in_use", `${n!["n"]} ${n!["n"] === 1 ? "person holds" : "people hold"} this role. Change their roles first.`);
      await tx.query(`UPDATE role_permission SET deleted_at = now() WHERE role_id = $1 AND deleted_at IS NULL`, [id]);
      await tx.query(`UPDATE role SET deleted_at = now(), updated_by = $2 WHERE id = $1`, [id, actorUserId]);
      await this.audit(tx, tenantId, actorUserId, "role.delete", id, { name: cur.name });
      return { id };
    });
  }

  async get(tenantId: string, roleId: string): Promise<RoleView & { permissions: { permission: string; scope: string }[] }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT id, key, name FROM role WHERE id = $1 AND deleted_at IS NULL`, [roleId]);
      if (!rows[0]) throw notFound("Role");
      const perms = await tx.query(
        `SELECT permission, scope FROM role_permission WHERE role_id = $1 AND deleted_at IS NULL ORDER BY permission, scope`,
        [roleId],
      );
      return {
        id: rows[0]["id"],
        key: rows[0]["key"],
        name: rows[0]["name"],
        permissions: perms.map((p) => ({ permission: p["permission"], scope: p["scope"] })),
      };
    });
  }
}
