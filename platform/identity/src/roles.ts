import { notFound } from "@northgate/validation";
import { newId, type Db, type Tx } from "@northgate/platform-db";
import { DEFAULT_ROLE_DEFINITIONS } from "./rbac.js";

export interface RoleView {
  id: string;
  key: string;
  name: string;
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
  constructor(private readonly db: Db) {}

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
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(`SELECT id, key, name FROM role WHERE deleted_at IS NULL ORDER BY key`),
    );
    return rows.map((r) => ({ id: r["id"], key: r["key"], name: r["name"] }));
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
