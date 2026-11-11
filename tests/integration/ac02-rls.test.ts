import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-02: queries as the tenant-A role with a missing filter return zero rows of tenant B (Row-Level Security).
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("a");
  B = await ctx.newTenant("b");
  await ctx.addUser(A, "employee");
  await ctx.addUser(B, "employee");
});
afterAll(() => ctx.close());

async function tenantTables(): Promise<string[]> {
  const r = await ctx.admin.query(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema='public' AND column_name='tenant_id' ORDER BY table_name`,
  );
  return r.rows.map((x) => x.table_name as string);
}

describe("AC-02 tenant isolation at the database layer", () => {
  it("every table with tenant_id has RLS enabled, forced, and at least one policy", async () => {
    const tables = await tenantTables();
    expect(tables).toEqual(expect.arrayContaining(["tenant", "app_user", "role", "auth_session", "refresh_token"]));
    for (const t of tables) {
      const r = await ctx.admin.query(
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
                (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
           FROM pg_class c WHERE c.relname = $1 AND c.relnamespace = 'public'::regnamespace`,
        [t],
      );
      expect(r.rows[0], t).toMatchObject({ rls: true, forced: true });
      expect(Number(r.rows[0].policies), `${t} has no policy`).toBeGreaterThan(0);
    }
  });

  it("the application roles can neither bypass RLS nor are superusers", async () => {
    const r = await ctx.admin.query(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('northgate_app','northgate_platform','northgate_worker')`,
    );
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) expect(row).toMatchObject({ rolsuper: false, rolbypassrls: false });
  });

  it("an unfiltered SELECT as tenant A returns only tenant A rows, in every tenant table", async () => {
    for (const t of await tenantTables()) {
      const rows = await ctx.services.db.withTenant(A.tenantId, (tx) => tx.query(`SELECT tenant_id FROM ${t}`));
      for (const row of rows) expect(row["tenant_id"], t).toBe(A.tenantId);
    }
    const users = await ctx.services.db.withTenant(A.tenantId, (tx) => tx.query(`SELECT email FROM app_user`));
    expect(users.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(users)).not.toContain(B.slug);
  });

  it("with no tenant context, nothing is visible", async () => {
    for (const t of ["app_user", "role", "auth_session", "tenant"]) {
      const rows = await ctx.services.db.anonymous((tx) => tx.query(`SELECT 1 FROM ${t}`));
      expect(rows, t).toHaveLength(0);
    }
  });

  it("an UPDATE or INSERT as tenant A cannot touch tenant B", async () => {
    const updated = await ctx.services.db.withTenant(A.tenantId, (tx) =>
      tx.query(`UPDATE app_user SET display_name = 'hacked' RETURNING tenant_id`),
    );
    for (const row of updated) expect(row["tenant_id"]).toBe(A.tenantId);
    const untouched = await ctx.admin.query(`SELECT count(*)::int AS n FROM app_user WHERE tenant_id=$1 AND display_name='hacked'`, [B.tenantId]);
    expect(untouched.rows[0].n).toBe(0);

    await expect(
      ctx.services.db.withTenant(A.tenantId, (tx) =>
        tx.query(
          `INSERT INTO role (id, tenant_id, key, name, is_system) VALUES (gen_random_uuid(), $1, 'evil', 'evil', false)`,
          [B.tenantId],
        ),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it("tenant A cannot read tenant B even by primary key", async () => {
    const bUser = await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 LIMIT 1`, [B.tenantId]);
    const rows = await ctx.services.db.withTenant(A.tenantId, (tx) =>
      tx.query(`SELECT id FROM app_user WHERE id=$1`, [bUser.rows[0].id]),
    );
    expect(rows).toHaveLength(0);
  });

  it("the platform database role has no access to tenant HR data", async () => {
    await expect(ctx.services.db.withPlatform((tx) => tx.query(`SELECT * FROM app_user`))).rejects.toThrow(/permission denied/i);
    const tenants = await ctx.services.db.withPlatform((tx) => tx.query(`SELECT id FROM tenant`));
    expect(tenants.length).toBeGreaterThanOrEqual(2);
  });

  it("the audit and access logs are append-only for the application role", async () => {
    for (const t of ["audit_log", "access_log"]) {
      await expect(ctx.services.db.withTenant(A.tenantId, (tx) => tx.query(`UPDATE ${t} SET reason='x'`))).rejects.toThrow(/permission denied/i);
      await expect(ctx.services.db.withTenant(A.tenantId, (tx) => tx.query(`DELETE FROM ${t}`))).rejects.toThrow(/permission denied/i);
    }
  });

  it("the worker database role cannot reach HR or identity tables", async () => {
    await expect(ctx.services.db.withWorker((tx) => tx.query(`SELECT * FROM app_user`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withWorker((tx) => tx.query(`SELECT * FROM role`))).rejects.toThrow(/permission denied/i);
  });
});
