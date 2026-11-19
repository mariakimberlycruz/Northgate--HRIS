import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { compensationInput, employeeInput, staff, type Staff } from "./hr-helpers";

// Bulk salaries for people already on file (Payroll -> Salaries in bulk): the same rules as one-by-one entry, checked first,
// one bad row never stops the file, empty rates are skipped, and allowances are kept unless the file names them.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("payimp");
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

const hire = async (over: Record<string, unknown> = {}) => {
  const e = await ctx.services.employees.create(T.tenantId, S.hr.principal, employeeInput(over));
  return { id: e["id"] as string, no: e["employeeNo"] as string };
};
const live = async (employeeId: string) => {
  const rows = (await ctx.admin.query(
    `SELECT id, pay_basis, basic_rate_enc, allowances, to_char(effective_from,'YYYY-MM-DD') AS "from", bank_account_enc IS NOT NULL AS bank
       FROM employee_compensation WHERE tenant_id=$1 AND employee_id=$2 AND deleted_at IS NULL ORDER BY effective_from`, [T.tenantId, employeeId])).rows;
  return Promise.all(rows.map(async (r: Record<string, any>) => ({
    from: r.from, basis: r.pay_basis, bank: r.bank, allowances: r.allowances,
    rate: await ctx.services.cipher.decryptString(T.tenantId, r.basic_rate_enc, `employee_compensation.basic_rate_enc.${r.id}`),
  })));
};

describe("bulk salary upload", () => {
  it("checks without saving, then saves; empty rates are skipped and bad rows are reported by line", async () => {
    const a = await hire();
    const b = await hire();
    const c = await hire();
    const csv = [
      "employee_no,name,date_hired,basic_rate,pay_basis",
      `${a.no},Person A,2024-02-01,"32,500.00",monthly`,
      `${b.no},Person B,2024-02-01,,`,
      `${c.no},Person C,2024-02-01,abc,monthly`,
      `NOPE-1,Nobody,,700,daily`,
      `${a.no},Person A again,,1,monthly`,
    ].join("\n");
    const body = { csv, reason: "Opening salaries" };

    const dry = await ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { ...body, dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, total: 5, imported: 1, skipped: 1, rejected: 3 });
    expect(dry.rows.map((r) => r.line)).toEqual([4, 5, 6]);
    expect(dry.rows[0]!.errors.join(" ")).toMatch(/basic_rate/);
    expect(dry.rows[1]!.errors.join(" ")).toMatch(/no employee has the number "NOPE-1"/);
    expect(dry.rows[2]!.errors.join(" ")).toMatch(/more than once/);
    expect(await live(a.id)).toEqual([]); // a check changes nothing

    const real = await ctx.services.imports.compensation(T.tenantId, S.payroll.principal, body);
    expect(real).toMatchObject({ dryRun: false, imported: 1, skipped: 1, rejected: 3 });
    // no date given and no salary yet: the first row starts on the hire date
    expect(await live(a.id)).toEqual([{ from: "2024-02-01", basis: "monthly", bank: false, allowances: null, rate: "32500.00" }]);
    expect(await live(b.id)).toEqual([]);

    // the audit log holds counts and the per-person change, never an amount
    const audit = JSON.stringify((await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action LIKE 'employee_compensation.%'`, [T.tenantId])).rows);
    expect(audit).toContain('"imported":1');
    expect(audit).not.toContain("32500");
  });

  it("a raise keeps the bank account and the allowances when the file leaves them out; allowance_ columns replace them", async () => {
    const p = await hire();
    await ctx.services.employees.setCompensation(T.tenantId, S.payroll.principal, p.id, compensationInput({ allowances: [{ component: "RICE", amount: "1500" }] }));

    const noDate = await ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { csv: `employee_no,basic_rate\n${p.no},35000\n`, reason: "Raise" });
    expect(noDate.rows[0]!.errors.join(" ")).toMatch(/effective_from: needed/);

    await ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { csv: `employee_no,basic_rate\n${p.no},35000\n`, reason: "Raise", effectiveFrom: "2026-01-01" });
    let rows = await live(p.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ from: "2026-01-01", rate: "35000", bank: true, allowances: [{ component: "RICE", amount: "1500" }] });

    await ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { csv: `employee_no,effective_from,basic_rate,allowance_rice,allowance_TRANSPO\n${p.no},2026-06-01,36000,,800\n`, reason: "Mid-year" });
    rows = await live(p.id);
    expect(rows[2]).toMatchObject({ from: "2026-06-01", rate: "36000", bank: true, allowances: [{ component: "TRANSPO", amount: "800" }] });
  });

  it("refuses people without the salary permission, unknown columns, and a file with no reason", async () => {
    const p = await hire();
    const csv = `employee_no,basic_rate\n${p.no},30000\n`;
    await expect(ctx.services.imports.compensation(T.tenantId, S.hr.principal, { csv, reason: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { csv: `employee_no,basic_rate,salary\n${p.no},1,2\n`, reason: "x" })).rejects.toThrow(/Unknown column\(s\): salary/);
    await expect(ctx.services.imports.compensation(T.tenantId, S.payroll.principal, { csv })).rejects.toThrow(/reason/);
    expect(await live(p.id)).toEqual([]);
  });
});
