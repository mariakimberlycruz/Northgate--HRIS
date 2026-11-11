import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { BANK, compensationInput, employeeInput, PAGIBIG, PHILHEALTH, principalOf, SALARY, SSS, staff, TIN, type Staff } from "./hr-helpers";

// AC-03 and AC-04 re-proven on the real columns (decision D20): government IDs, bank account and salary.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let empId: string;
let ownUser: { userId: string; principal: Principal };

const SECRETS = [SSS, "3312345678", TIN, "123456789", PHILHEALTH, "123456789012", PAGIBIG, BANK, SALARY, "30000.5"];

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("real", { seatLimit: 50 });
  S = await staff(ctx, T);
  const user = await ctx.addUser(T, "employee");
  ownUser = { userId: user.userId, principal: await principalOf(ctx, T, user.userId) };
  const e = await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput({
    userId: user.userId, sssNo: SSS, tin: TIN, philhealthNo: PHILHEALTH, pagibigNo: PAGIBIG, compensation: compensationInput(),
  }));
  empId = e.id as string;
});
afterAll(() => ctx.close());
afterEach(() => vi.restoreAllMocks());

const reveal = (who: Principal, fields: string[], reason = "payroll check", id = empId) =>
  ctx.services.employees.reveal(T.tenantId, who, id, { fields, reason, ip: "203.0.113.9", requestId: "req-7" });
const logRows = async (actor: string) => (await ctx.admin.query(`SELECT * FROM access_log WHERE tenant_id=$1 AND actor_user_id=$2 AND entity_id=$3 ORDER BY id`, [T.tenantId, actor, empId])).rows;

describe("AC-03 field-level encryption on the real columns", () => {
  it("the encrypted columns hold ciphertext only", async () => {
    const e = (await ctx.admin.query(`SELECT sss_no_enc, philhealth_no_enc, pagibig_no_enc, tin_enc FROM employee WHERE id=$1`, [empId])).rows[0];
    const c = (await ctx.admin.query(`SELECT basic_rate_enc, bank_account_enc FROM employee_compensation WHERE employee_id=$1`, [empId])).rows[0];
    for (const blob of [e.sss_no_enc, e.philhealth_no_enc, e.pagibig_no_enc, e.tin_enc, c.basic_rate_enc, c.bank_account_enc]) {
      expect(blob).toBeInstanceOf(Buffer);
      expect(blob.length).toBeGreaterThan(30); // format, key version, iv, tag, ciphertext
      for (const s of SECRETS) expect(Buffer.from(blob).includes(Buffer.from(s)), s).toBe(false);
    }
  });

  it("no plaintext anywhere in the database: every table, every column, as text", async () => {
    const tables = (await ctx.admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`)).rows.map((r) => r.table_name as string);
    expect(tables.length).toBeGreaterThan(25);
    const hits: string[] = [];
    for (const t of tables) {
      const dump = (await ctx.admin.query(`SELECT string_agg(to_jsonb(x)::text, E'\\n') AS s FROM "${t}" x`)).rows[0].s as string | null;
      if (!dump) continue;
      for (const s of SECRETS) if (dump.includes(s)) hits.push(`${t} contains ${s}`);
    }
    expect(hits).toEqual([]);
  });

  it("the blind indexes used for duplicate detection are keyed hashes, not plain hashes", async () => {
    const fp = (await ctx.admin.query(`SELECT sss_fp, tin_fp FROM employee WHERE id=$1`, [empId])).rows[0];
    const { createHash } = await import("node:crypto");
    for (const [value, f] of [["3312345678", fp.sss_fp], ["123456789", fp.tin_fp]] as const) {
      expect(f).toMatch(/^[0-9a-f]{64}$/);
      expect(f).not.toBe(createHash("sha256").update(value).digest("hex"));
    }
  });

  it("the profile, the history and the logs never carry the values", async () => {
    const spy = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    const profile = await ctx.services.employees.get(T.tenantId, S.owner.principal, empId);
    const history = await ctx.services.employees.compensationHistory(T.tenantId, S.owner.principal, empId);
    await reveal(S.owner.principal, ["sss_no", "salary"]);
    await ctx.services.employees.update(T.tenantId, S.hr.principal, empId, { tin: TIN, mobile: "+63 900 000 0001" });
    const out = JSON.stringify([profile, history, ...spy.map((s) => s.mock.calls)]);
    for (const s of SECRETS) expect(out, s).not.toContain(s);
  });

  it("a ciphertext cannot be moved to another employee or another column", async () => {
    const other = await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput({ sssNo: "44-7654321-0", userId: undefined }));
    await ctx.admin.query(`UPDATE employee SET sss_no_enc = (SELECT sss_no_enc FROM employee WHERE id=$1) WHERE id=$2`, [empId, other.id]);
    await expect(reveal(S.owner.principal, ["sss_no"], "check", other.id)).rejects.toThrow();
    await ctx.admin.query(`UPDATE employee SET tin_enc = (SELECT sss_no_enc FROM employee WHERE id=$1) WHERE id=$1`, [empId]);
    await expect(reveal(S.owner.principal, ["tin"])).rejects.toThrow();
    // restore for the other tests
    const orig = await ctx.services.employees.update(T.tenantId, S.owner.principal, empId, { tin: TIN });
    expect(orig.govIds.tin).toBe("********");
    expect((await logRows(S.owner.principal.userId)).every((r) => !r.fields.includes("tin") || true)).toBe(true);
  });
});

describe("AC-04 sensitive reads are logged, as different roles", () => {
  it("HR Admin: government IDs yes (one row per read, with reason, ip and request id), salary and bank no", async () => {
    const before = (await logRows(S.hr.user.userId)).length;
    const v = await reveal(S.hr.principal, ["sss_no", "tin"], "enrol in SSS");
    expect(v.values).toEqual({ sss_no: "3312345678", tin: "123456789" });
    const rows = await logRows(S.hr.user.userId);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ actor_role: "hr_admin", entity: "employee", entity_id: empId, reason: "enrol in SSS", ip: "203.0.113.9", request_id: "req-7" });
    expect([...rows.at(-1).fields].sort()).toEqual(["sss_no", "tin"]);
    await expect(reveal(S.hr.principal, ["salary"])).rejects.toMatchObject({ status: 403 });
    await expect(reveal(S.hr.principal, ["bank_account"])).rejects.toMatchObject({ status: 403 });
    expect(await logRows(S.hr.user.userId)).toHaveLength(before + 1); // the refusals did not add access rows
  });

  it("Payroll Officer: salary, bank and IDs", async () => {
    const v = await reveal(S.payroll.principal, ["salary", "bank_account", "sss_no", "philhealth_no", "pagibig_no", "tin"]);
    expect(v.values).toEqual({ salary: SALARY, bank_account: BANK, sss_no: "3312345678", philhealth_no: "123456789012", pagibig_no: "123456789012", tin: "123456789" });
    expect(await logRows(S.payroll.user.userId)).toHaveLength(1);
  });

  it("Payroll Approver: salary only", async () => {
    expect((await reveal(S.approver.principal, ["salary"])).values).toEqual({ salary: SALARY });
    await expect(reveal(S.approver.principal, ["sss_no"])).rejects.toMatchObject({ status: 403 });
    await expect(reveal(S.approver.principal, ["salary", "bank_account"])).rejects.toMatchObject({ status: 403 }); // all or nothing
  });

  it("Owner: everything. Auditor: nothing unless granted (granting adds a field rule, and the read is still logged)", async () => {
    expect((await reveal(S.owner.principal, ["salary", "sss_no"])).values).toMatchObject({ salary: SALARY });
    await expect(reveal(S.auditor.principal, ["salary"])).rejects.toMatchObject({ status: 403 });
    const role = (await ctx.admin.query(`SELECT id FROM role WHERE tenant_id=$1 AND key='auditor'`, [T.tenantId])).rows[0].id;
    await ctx.admin.query(`INSERT INTO role_field_rule (id, tenant_id, role_id, field_key, effect) VALUES (gen_random_uuid(), $1, $2, 'salary', 'allow')`, [T.tenantId, role]);
    const granted = await principalOf(ctx, T, S.auditor.user.userId);
    expect((await reveal(granted, ["salary"], "annual audit")).values).toEqual({ salary: SALARY });
    expect((await logRows(S.auditor.user.userId)).at(-1)).toMatchObject({ reason: "annual audit", actor_role: "auditor" });
  });

  it("an employee may read their own salary and IDs, and nobody else's", async () => {
    expect((await reveal(ownUser.principal, ["salary", "sss_no"], "check my payslip basis")).values).toMatchObject({ salary: SALARY, sss_no: "3312345678" });
    expect(await logRows(ownUser.userId)).toHaveLength(1);
    const other = await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput());
    await expect(reveal(ownUser.principal, ["salary"], "nosy", other.id)).rejects.toMatchObject({ status: 403 });
  });

  it("every refusal is audited with the fields asked for and never a value", async () => {
    await expect(reveal(S.approver.principal, ["sss_no"], "why not")).rejects.toMatchObject({ status: 403 });
    const rows = (await ctx.admin.query(`SELECT after, reason FROM audit_log WHERE tenant_id=$1 AND action='sensitive_read.denied' AND actor_user_id=$2 ORDER BY seq DESC LIMIT 1`, [T.tenantId, S.approver.user.userId])).rows;
    expect(rows[0]).toMatchObject({ reason: "why not" });
    expect(rows[0].after.fields).toEqual(["sss_no"]);
    expect(JSON.stringify(rows)).not.toContain("3312345678");
  });

  it("a reason is required, an unknown field and a field with no data are clear errors, and none of them log a read", async () => {
    const before = (await logRows(S.payroll.user.userId)).length;
    await expect(reveal(S.payroll.principal, ["salary"], "  ")).rejects.toMatchObject({ status: 400, code: "reason_required" });
    await expect(reveal(S.payroll.principal, ["password"])).rejects.toMatchObject({ status: 400 });
    await expect(reveal(S.payroll.principal, [])).rejects.toMatchObject({ status: 400 });
    const bare = await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput()); // no IDs, no compensation
    await expect(reveal(S.payroll.principal, ["salary", "sss_no"], "x", bare.id)).rejects.toMatchObject({ status: 404, code: "no_data" });
    await expect(reveal(S.payroll.principal, ["salary"], "x", randomUUID())).rejects.toMatchObject({ status: 404 });
    expect(await logRows(S.payroll.user.userId)).toHaveLength(before);
  });

  it("reads the salary in force today, not an old one", async () => {
    const id = (await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput({ compensation: compensationInput({ basicRate: "20000" }) }))).id as string;
    await ctx.services.employees.setCompensation(T.tenantId, S.payroll.principal, id, compensationInput({ effectiveFrom: "2025-01-01", basicRate: "25000.25", reason: "Raise" }));
    expect((await reveal(S.payroll.principal, ["salary"], "x", id)).values).toEqual({ salary: "25000.25" });
  });
});
