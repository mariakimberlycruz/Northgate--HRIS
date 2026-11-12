import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rotateTenantDataKey } from "@northgate/platform-tenant";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// Block 14: rotating a tenant's data key. New writes use the new version; everything stored before still decrypts; the audit row is written with it.
let ctx: TestContext;
let T: TestTenant;
let other: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("rot");
  other = await ctx.newTenant("rot2");
});
afterAll(async () => ctx.close());

describe("data key rotation", () => {
  it("adds version 2, keeps old data readable, uses the new key for new writes, and audits it", async () => {
    const s = ctx.services;
    const old = await s.cipher.encrypt(T.tenantId, "before rotation", "test:1");
    expect(old[1]).toBe(1);
    const r = await s.db.withTenant(T.tenantId, (tx) => rotateTenantDataKey(tx, s.kms, T.tenantId, null, ctx.clock.now()));
    expect(r).toEqual({ from: 1, to: 2 });
    const fresh = await s.cipher.encrypt(T.tenantId, "after rotation", "test:2");
    expect(fresh[1]).toBe(2);
    expect(await s.cipher.decryptString(T.tenantId, old, "test:1")).toBe("before rotation");
    expect(await s.cipher.decryptString(T.tenantId, fresh, "test:2")).toBe("after rotation");
    const audit = (await ctx.admin.query(`SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.data_key_rotated'`, [T.tenantId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toEqual({ keyVersion: 2 });
    // the other company's keys were not touched
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM tenant_data_key WHERE tenant_id = $1`, [other.tenantId])).rows[0].n).toBe(1);
    // a second rotation goes to 3 and the old two still work
    await s.db.withTenant(T.tenantId, (tx) => rotateTenantDataKey(tx, s.kms, T.tenantId, null, ctx.clock.now()));
    expect(await s.cipher.decryptString(T.tenantId, old, "test:1")).toBe("before rotation");
    expect((await s.cipher.encrypt(T.tenantId, "x", "c"))[1]).toBe(3);
  });
});
