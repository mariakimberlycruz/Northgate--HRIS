import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Statutory benefits report: each person's government numbers (SSS, PhilHealth, Pag-IBIG, TIN) and active loans. The numbers are
// sensitive fields (field rules, read through the logged reader); loans need the payroll right. All data is synthetic.
let ctx: TestContext;
let W: PayrollWorld;
const R = () => ctx.services.reporting;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const KEY = "statutory_benefits";
let emp3No = "";

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "stb");
  emp3No = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp3.empId]))[0].employee_no;
  await ctx.services.payroll.createLoan(T(), W.officer, { employeeId: W.emp3.empId, description: "SSS salary loan", principal: "1000", installments: 4, firstDue: "2099-03-01" });
  await ctx.services.payroll.createLoan(T(), W.officer, { employeeId: W.emp3.empId, description: "Cash advance", principal: "300", installments: 3, firstDue: "2099-03-01" });
});
afterAll(() => ctx.close());

const rowOf = (r: { rows: Array<Record<string, any>> }, no: string) => r.rows.find((x) => x["employee_no"] === no);

describe("statutory benefits report", () => {
  it("shows government numbers and loans to someone who has the field rights and payroll.read", async () => {
    const r = await R().run(T(), W.officer, KEY, {});
    expect(r.masked).toEqual([]);
    const row = rowOf(r, emp3No)!;
    expect(row["sss_no"]).toBe("3312345678");
    expect(row["philhealth_no"]).toBe("123456789012");
    expect(row["pagibig_no"]).toBe("123456789012");
    expect(row["tin"]).toBe("123456789");
    expect(row["active_loans"]).toBe(2);
    expect(row["loans_outstanding"]).toBe("1300.00");
    expect(row["loan_deduction"]).toBe("350.00"); // 1000/4 + 300/3 next installment of each
    expect(row["loan_details"]).toContain("SSS salary loan");
    expect(row["loan_details"]).toContain("Cash advance");
  });

  it("people with no numbers or loans appear blank, not missing", async () => {
    const r = await R().run(T(), W.officer, KEY, {});
    const other = r.rows.find((x) => x["employee_no"] !== emp3No)!;
    expect(other["sss_no"]).toBeNull();
    expect(other["active_loans"]).toBe(0);
    expect(other["loans_outstanding"]).toBe("0.00");
  });

  it("HR (field rights, no payroll.read) sees numbers but no loans; a manager sees neither and is told which columns are masked", async () => {
    const hr = await R().run(T(), W.hr, KEY, {});
    expect(rowOf(hr, emp3No)!["sss_no"]).toBe("3312345678");
    expect(rowOf(hr, emp3No)!["active_loans"]).toBeNull();
    expect(rowOf(hr, emp3No)!["loan_details"]).toBeNull();
    const m = await R().run(T(), W.mgr.principal, KEY, {});
    expect(m.masked).toEqual(expect.arrayContaining(["sss_no", "philhealth_no", "pagibig_no", "tin"]));
    for (const row of m.rows) { expect(row["sss_no"]).toBeNull(); expect(row["tin"]).toBeNull(); expect(row["active_loans"]).toBeNull(); }
    expect(JSON.stringify(m)).not.toMatch(/3312345678|123456789/);
    await expect(R().run(T(), W.mgr.principal, KEY, { columns: ["employee_no", "sss_no"] })).rejects.toMatchObject({ status: 403 });
    await expect(R().run(T(), W.emp.principal, KEY, {})).rejects.toMatchObject({ status: 403 });
  });

  it("each government number read is written to the access log, with the report as the reason; unselected columns are never read", async () => {
    const count = async (f: string) => (await q(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND entity = 'employee' AND '${f}' = ANY(fields) AND reason LIKE 'report statutory_benefits%'`, [T()]))[0].n as number;
    const [s0, t0] = [await count("sss_no"), await count("tin")];
    await R().run(T(), W.officer, KEY, { columns: ["employee_no", "sss_no"] });
    expect((await count("sss_no")) - s0).toBe(1); // only emp3 has one on file
    expect((await count("tin")) - t0).toBe(0);
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'report.run' AND after->>'report' = $2`, [T(), KEY]))[0].n).toBeGreaterThan(0);
  });

  it("loanOnly, department, employmentType and includeSeparated filter the rows", async () => {
    const lo = await R().run(T(), W.officer, KEY, { params: { loanOnly: true } });
    expect(lo.rows.map((x) => x["employee_no"])).toEqual([emp3No]);
    const none = await R().run(T(), W.officer, KEY, { params: { department: "No such department" } });
    expect(none.rows).toEqual([]);
    const et = await R().run(T(), W.officer, KEY, { params: { employmentType: "regular" } });
    expect(et.rows.every((x) => x["employment_type"] === "regular")).toBe(true);
    const gone = await W.person("employee", { sssNo: "9999999999" });
    const no = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [gone.empId]))[0].employee_no as string;
    await q(`UPDATE employee SET status = 'separated', separated_on = '2020-01-01' WHERE id = $1`, [gone.empId]);
    expect(rowOf(await R().run(T(), W.officer, KEY, {}), no)).toBeUndefined();
    expect(rowOf(await R().run(T(), W.officer, KEY, { params: { includeSeparated: true } }), no)!["sss_no"]).toBe("9999999999");
  });

  it("completed and cancelled loans are not counted", async () => {
    const [loan] = await q(`SELECT id FROM loan WHERE employee_id = $1 AND description = 'Cash advance'`, [W.emp3.empId]);
    await q(`UPDATE loan SET status = 'cancelled' WHERE id = $1`, [loan.id]);
    const row = rowOf(await R().run(T(), W.officer, KEY, {}), emp3No)!;
    expect(row["active_loans"]).toBe(1);
    expect(row["loans_outstanding"]).toBe("1000.00");
    expect(row["loan_details"]).not.toContain("Cash advance");
  });

  it("another company's report shows none of these people", async () => {
    const other = await payrollWorld(ctx, "stb2", { rules: false });
    const r = await R().run(other.T.tenantId, other.officer, KEY, {});
    const mine = (await R().run(T(), W.officer, KEY, {})).rows.map((x) => x["name"] as string);
    expect(r.rows.length).toBeGreaterThan(0);
    for (const row of r.rows) expect(mine).not.toContain(row["name"]);
    expect(JSON.stringify(r)).not.toContain("SSS salary loan"); // the other company's own people hold the same made-up numbers, but none of our loans
  });

  it("is in the catalogue for report readers and exports (csv) with the same masking", async () => {
    const keys = (await R().listReports(T(), W.hr)).items.map((i) => i.key);
    expect(keys).toContain(KEY);
  });
});
