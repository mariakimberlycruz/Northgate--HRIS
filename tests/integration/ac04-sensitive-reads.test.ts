import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-04: view salary and IDs as different roles; one access-log row per read, with actor and reason.
// Block 3 proves the mechanism (SensitiveReader). The real salary, SSS, TIN and bank columns arrive in Block 6, where
// this must be re-run against them (decision D20).
let ctx: TestContext;
let T: TestTenant;
let hr: Principal;
let payroll: Principal;
let employee: Principal;
const employeeId = randomUUID();
const SALARY = "45000.0000";
const SSS = "33-1234567-8";
let salaryBlob: Uint8Array;
let sssBlob: Uint8Array;
const aad = (col: string) => `employee.${col}.${employeeId}`;

const principal = (userId: string, roles: string[], allow: string[]): Principal => ({
  userId,
  tenantId: T.tenantId,
  tenantKind: "customer",
  roles,
  grants: [],
  fieldRules: allow.map((fieldKey) => ({ fieldKey, effect: "allow" as const })),
});

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("sens");
  const u1 = await ctx.addUser(T, "hr_admin");
  const u2 = await ctx.addUser(T, "payroll_officer");
  const u3 = await ctx.addUser(T, "employee");
  hr = principal(u1.userId, ["hr_admin"], ["salary", "sss_no"]);
  payroll = principal(u2.userId, ["payroll_officer"], ["salary"]);
  employee = principal(u3.userId, ["employee"], []);
  salaryBlob = await ctx.services.cipher.encrypt(T.tenantId, SALARY, aad("salary"));
  sssBlob = await ctx.services.cipher.encrypt(T.tenantId, SSS, aad("sss_no"));
});
afterAll(() => ctx.close());

const fields = (...keys: Array<"salary" | "sss_no">) =>
  keys.map((key) => ({ key, blob: key === "salary" ? salaryBlob : sssBlob, aad: aad(key) }));
const read = (p: Principal, reason: string, ...keys: Array<"salary" | "sss_no">) =>
  ctx.services.db.withTenant(T.tenantId, (tx) =>
    ctx.services.sensitive.read(tx, { principal: p, reason, ip: "203.0.113.5", requestId: "req-1" }, { entity: "employee", entityId: employeeId }, fields(...keys)),
  );
const accessRows = async (actor?: string) =>
  (await ctx.admin.query(`SELECT * FROM access_log WHERE tenant_id=$1 ${actor ? "AND actor_user_id=$2" : ""} ORDER BY occurred_at, id`, actor ? [T.tenantId, actor] : [T.tenantId])).rows;

describe("AC-04 sensitive reads are logged", () => {
  it("logs exactly one row per read, with actor, role, entity, fields, reason, ip and request id", async () => {
    const before = (await accessRows(hr.userId)).length;
    const out = await read(hr, "monthly payroll review", "salary", "sss_no");
    expect(out).toEqual({ salary: SALARY, sss_no: SSS });
    const rows = await accessRows(hr.userId);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({
      actor_user_id: hr.userId,
      actor_role: "hr_admin",
      entity: "employee",
      entity_id: employeeId,
      reason: "monthly payroll review",
      ip: "203.0.113.5",
      request_id: "req-1",
    });
    expect([...rows.at(-1)!.fields].sort()).toEqual(["salary", "sss_no"]);
  });

  it("three reads make three rows", async () => {
    const before = (await accessRows(payroll.userId)).length;
    for (let i = 0; i < 3; i++) await read(payroll, `run ${i}`, "salary");
    expect(await accessRows(payroll.userId)).toHaveLength(before + 3);
  });

  it("different roles see different fields: a role without the grant is refused and nothing is decrypted or logged", async () => {
    const before = (await accessRows(employee.userId)).length;
    await expect(read(employee, "curiosity", "salary")).rejects.toMatchObject({ status: 403 });
    await expect(read(payroll, "needs ids", "sss_no")).rejects.toMatchObject({ status: 403 });
    expect(await accessRows(employee.userId)).toHaveLength(before);
  });

  it("a read that includes any field the role may not see is refused as a whole", async () => {
    const before = (await accessRows(payroll.userId)).length;
    await expect(read(payroll, "sneaky", "salary", "sss_no")).rejects.toMatchObject({ status: 403 });
    expect(await accessRows(payroll.userId)).toHaveLength(before);
  });

  it("refusals are written to the audit log (separate transaction) with the fields requested, never values", async () => {
    await expect(read(employee, "curiosity", "salary", "sss_no")).rejects.toMatchObject({ status: 403 });
    const rows = (await ctx.admin.query(
      `SELECT actor_user_id, entity, entity_id, after, reason FROM audit_log WHERE tenant_id=$1 AND action='sensitive_read.denied' AND actor_user_id=$2`,
      [T.tenantId, employee.userId])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const last = rows.at(-1)!;
    expect(last).toMatchObject({ entity: "employee", entity_id: employeeId });
    expect([...last.after.fields].sort()).toEqual(["salary", "sss_no"]);
    expect(JSON.stringify(rows)).not.toContain(SALARY);
  });

  it("requires a reason", async () => {
    const before = (await accessRows()).length;
    await expect(read(hr, "   ", "salary")).rejects.toMatchObject({ status: 400, code: "reason_required" });
    expect(await accessRows()).toHaveLength(before);
  });

  it("does not log a read that failed to decrypt (value bound to another row)", async () => {
    const before = (await accessRows(hr.userId)).length;
    await expect(
      ctx.services.db.withTenant(T.tenantId, (tx) =>
        // the blob belongs to employee A; asking for it as employee B (a different AAD) must not decrypt
        ctx.services.sensitive.read(tx, { principal: hr, reason: "replay" }, { entity: "employee", entityId: randomUUID() }, [
          { key: "salary", blob: salaryBlob, aad: aad("salary").replace(employeeId, randomUUID()) },
        ]),
      ),
    ).rejects.toThrow();
    expect(await accessRows(hr.userId)).toHaveLength(before);
  });

  it("never stores the values it logged", async () => {
    await read(hr, "check", "salary");
    expect(JSON.stringify(await accessRows())).not.toContain(SALARY);
    expect(JSON.stringify(await accessRows())).not.toContain(SSS);
  });

  it("rejects a principal from another tenant", async () => {
    const other = await ctx.newTenant("sens2");
    const foreign = { ...hr, tenantId: other.tenantId };
    await expect(read(foreign, "x", "salary")).rejects.toMatchObject({ status: 403 });
  });

  it("the access log is append-only and tenant-isolated", async () => {
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE access_log SET reason='x'`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`DELETE FROM access_log`))).rejects.toThrow(/permission denied/i);
    await expect(ctx.admin.query(`UPDATE access_log SET reason='x' WHERE tenant_id=$1`, [T.tenantId])).rejects.toThrow(/append-only/i);
    const other = await ctx.newTenant("sens3");
    const seen = await ctx.services.db.withTenant(other.tenantId, (tx) => tx.query(`SELECT 1 FROM access_log`));
    expect(seen).toHaveLength(0);
  });
});
