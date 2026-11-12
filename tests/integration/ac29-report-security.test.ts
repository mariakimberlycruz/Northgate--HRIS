import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// AC-29: a manager runs a report with a salary field and gets it masked or denied. Around it: row-level security in the query
// layer (a manager sees their team), the field right needed for salary, reads logged, and the report catalogue by permission.
// All data is synthetic.
let ctx: TestContext;
let W: PayrollWorld;
let outsider: { empId: string; principal: PayrollWorld["emp"]["principal"] };
const R = () => ctx.services.reporting;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "ac29");
  // a person outside the manager's team
  outsider = await W.person("employee");
});
afterAll(() => ctx.close());

describe("AC-29 report security", () => {
  it("the roster report masks salary for a manager and says which column it masked", async () => {
    const r = await R().run(T(), W.mgr.principal, "employee_roster", {});
    expect(r.masked).toEqual(["basic_rate"]);
    expect(r.columns.map((c) => c.key)).toContain("basic_rate");
    expect(r.rows.length).toBeGreaterThan(0);
    for (const row of r.rows) expect(row["basic_rate"]).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/26100|1200\.00|150\.00/);
  });

  it("asking for the salary column by name is denied, and audited", async () => {
    await expect(R().run(T(), W.mgr.principal, "employee_roster", { columns: ["employee_no", "basic_rate"] })).rejects.toMatchObject({ status: 403 });
    const n = (await q(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'report.denied' AND actor_user_id = $2`, [T(), W.mgr.userId]))[0].n;
    expect(n).toBeGreaterThan(0);
    await expect(R().run(T(), W.hr, "employee_roster", { columns: ["basic_rate"] })).rejects.toMatchObject({ status: 403 }); // HR has no salary right by default (D44)
  });

  it("a person with the salary right sees salary, one read of each person logged", async () => {
    const before = (await q(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND entity = 'employee' AND 'salary' = ANY(fields) AND reason LIKE 'report employee_roster%'`, [T()]))[0].n as number;
    const r = await R().run(T(), W.officer, "employee_roster", {});
    expect(r.masked).toEqual([]);
    const monthly = r.rows.find((x) => Number(x["basic_rate"]) === 26100);
    expect(monthly).toBeDefined();
    const after = (await q(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND entity = 'employee' AND 'salary' = ANY(fields) AND reason LIKE 'report employee_roster%'`, [T()]))[0].n as number;
    // one read for each person who has a compensation record, and no more
    expect(after - before).toBe(r.rows.filter((x) => x["basic_rate"] !== null).length);
    expect(after - before).toBeGreaterThanOrEqual(3);
  });

  it("row-level security: a manager sees their team and themselves, an employee only themselves, HR the company", async () => {
    const names = async (p: PayrollWorld["hr"]) => (await R().run(T(), p, "employee_roster", { columns: ["employee_no"] })).rows.map((x) => x["employee_no"] as string);
    const no = async (id: string) => (await q(`SELECT employee_no FROM employee WHERE id = $1`, [id]))[0].employee_no as string;
    const mgrSees = await names(W.mgr.principal);
    for (const p of [W.mgr, W.emp, W.emp2, W.emp3]) expect(mgrSees).toContain(await no(p.empId));
    expect(mgrSees).not.toContain(await no(outsider.empId));
    // an employee has no report permission at all
    await expect(R().run(T(), W.emp.principal, "employee_roster", {})).rejects.toMatchObject({ status: 403 });
    const hrSees = await names(W.hr);
    expect(hrSees).toContain(await no(outsider.empId));
  });

  it("the catalogue lists only the reports a person may run; payroll reports need payroll.read", async () => {
    const keys = async (p: PayrollWorld["hr"]) => (await R().listReports(T(), p)).items.map((i) => i.key);
    expect(await keys(W.mgr.principal)).toEqual(expect.arrayContaining(["headcount", "employee_roster", "attendance_summary", "leave_summary"]));
    expect(await keys(W.mgr.principal)).not.toContain("payroll_cost_by_department");
    expect(await keys(W.officer)).toContain("payroll_cost_by_department");
    await expect(R().run(T(), W.mgr.principal, "payroll_cost_by_department", {})).rejects.toMatchObject({ status: 403 });
    await expect(R().listReports(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
    await expect(R().run(T(), W.hr, "no_such_report", {})).rejects.toMatchObject({ status: 404 });
  });

  it("another tenant's person cannot run anything here", async () => {
    const other = await payrollWorld(ctx, "ac29b", { rules: false });
    await expect(R().run(T(), other.officer, "headcount", {})).rejects.toMatchObject({ status: 403 });
  });
});
