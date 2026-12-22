import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_DEFINITIONS } from "@northgate/platform-identity";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// Who clocks in and out (decision D194): office roles get their own self-service, and each person's record says whether they punch.
// Set one at a time on the record, on the hire import, or in bulk for people already on file. All data is made up.
let ctx: TestContext;
let W: LeaveWorld;
const T = () => W.T.tenantId;
const A = () => ctx.services.attendance;
const empNo = async (empId: string) => (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [empId])).rows[0].employee_no as string;
const clocks = async (empId: string) => (await ctx.admin.query(`SELECT clocks_in_out FROM employee WHERE id = $1`, [empId])).rows[0].clocks_in_out as boolean;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "clocks");
});
afterAll(() => ctx.close());

describe("office roles have their own self-service", () => {
  it("every staff role may clock, fix a punch, file leave and read its own payslips, for its own record only", () => {
    for (const key of ["owner", "hr_admin", "payroll_officer", "payroll_approver", "data_protection_officer", "manager", "employee"]) {
      const own = DEFAULT_ROLE_DEFINITIONS[key]!.grants.filter((g) => g.scope === "own").map((g) => g.permission);
      for (const p of ["attendance.read", "attendance.punch", "attendance.request", "leave.read", "leave.request", "payslip.read"]) expect(own, `${key} ${p}`).toContain(p);
    }
  });

  it("an HR admin with an employee record clocks in and out, and sees the switch on their own record", async () => {
    const liza = await W.person("hr_admin");
    const a = await A().punch(T(), liza.principal, { location: { latitude: 14.6, longitude: 121, accuracyM: 10 } });
    expect(a).toMatchObject({ direction: "in", duplicate: false });
    const me = await ctx.services.portal.me(T(), liza.principal);
    expect(me["employee"]).toMatchObject({ id: liza.empId, clocksInOut: true });
    expect(me["permissions"]).toEqual(expect.arrayContaining(["attendance.punch", "attendance.request", "leave.request", "payslip.read"]));
  });
});

describe("the switch on a person's record", () => {
  it("is on for a new hire; when HR turns it off, punching is refused with a clear reason; on again, it works", async () => {
    const p = await W.person("employee");
    expect(await clocks(p.empId)).toBe(true);
    const off = await ctx.services.employees.update(T(), W.hr, p.empId, { clocksInOut: false });
    expect(off["clocksInOut"]).toBe(false);
    await expect(A().punch(T(), p.principal, { location: { latitude: 14.6, longitude: 121, accuracyM: 10 } })).rejects.toMatchObject({ status: 409, code: "does_not_clock" });
    expect((await ctx.services.portal.me(T(), p.principal))["employee"]).toMatchObject({ clocksInOut: false });
    await ctx.services.employees.update(T(), W.hr, p.empId, { clocksInOut: true });
    await expect(A().punch(T(), p.principal, { location: { latitude: 14.6, longitude: 121, accuracyM: 10 } })).resolves.toMatchObject({ direction: "in" });
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'employee.update' ORDER BY occurred_at`, [T(), p.empId])).rows;
    expect(audit.some((r) => (r.after.changed as string[]).includes("clocksInOut"))).toBe(true);
  });

  it("can be set when hiring, one at a time or with the hire import", async () => {
    const one = await ctx.services.employees.create(T(), W.hr, {
      firstName: "Off", lastName: "Clock One", birthDate: "1990-01-01", sex: "F", emailWork: "off.one@example.test", dateHired: "2024-02-01", employmentType: "regular", clocksInOut: false,
    });
    expect(one["clocksInOut"]).toBe(false);
    const csv = [
      "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,employee_no,clocks_in_out",
      "Imp,Clocks Yes,1991-02-02,M,imp.yes@example.test,2024-02-01,regular,CLK-001,yes",
      "Imp,Clocks No,1991-02-03,F,imp.no@example.test,2024-02-01,regular,CLK-002,no",
      "Imp,Clocks Blank,1991-02-04,F,imp.blank@example.test,2024-02-01,regular,CLK-003,",
      "Imp,Clocks Bad,1991-02-05,F,imp.bad@example.test,2024-02-01,regular,CLK-004,sometimes",
    ].join("\n");
    const r = await ctx.services.imports.run(T(), W.hr, csv, { dryRun: false });
    expect(r).toMatchObject({ total: 4, imported: 3, rejected: 1 });
    expect(r.rows[0]!.errors.join(" ")).toMatch(/clocks_in_out: .*yes or no/);
    const rows = (await ctx.admin.query(`SELECT employee_no, clocks_in_out FROM employee WHERE tenant_id = $1 AND employee_no LIKE 'CLK-%' ORDER BY employee_no`, [T()])).rows;
    expect(rows).toEqual([{ employee_no: "CLK-001", clocks_in_out: true }, { employee_no: "CLK-002", clocks_in_out: false }, { employee_no: "CLK-003", clocks_in_out: true }]);
  });
});

describe("in bulk, for people already on file", () => {
  it("a dry run reports and changes nothing; the real run changes only the rows that are right", async () => {
    const a = await W.person("employee");
    const b = await W.person("employee");
    const csv = ["employee_no,clocks_in_out", `${await empNo(a.empId)},no`, `${await empNo(b.empId)},No`, "EMP-NOPE-1,no", `${await empNo(W.emp.empId)},maybe`].join("\n");
    const dry = await ctx.services.imports.clocking(T(), W.hr, csv, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, total: 4, imported: 2, rejected: 2 });
    expect(dry.rows.map((r) => r.errors.join(" "))).toEqual([expect.stringMatching(/no employee has the number/), expect.stringMatching(/yes or no/)]);
    expect(await clocks(a.empId)).toBe(true);
    const real = await ctx.services.imports.clocking(T(), W.hr, csv, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, imported: 2, rejected: 2 });
    expect(await clocks(a.empId)).toBe(false);
    expect(await clocks(b.empId)).toBe(false);
    expect(await clocks(W.emp.empId)).toBe(true);
    // and back on in bulk
    await ctx.services.imports.clocking(T(), W.hr, `employee_no,clocks_in_out\n${await empNo(a.empId)},yes\n`, { dryRun: false });
    expect(await clocks(a.empId)).toBe(true);
  });

  it("needs the right columns and the right to manage employees", async () => {
    await expect(ctx.services.imports.clocking(T(), W.hr, "employee_no\nX\n", { dryRun: true })).rejects.toMatchObject({ status: 400, code: "bad_file" });
    await expect(ctx.services.imports.clocking(T(), W.hr, "employee_no,clocks_in_out,salary\nX,yes,1\n", { dryRun: true })).rejects.toMatchObject({ status: 400, code: "bad_file" });
    await expect(ctx.services.imports.clocking(T(), W.emp.principal, "employee_no,clocks_in_out\nX,yes\n", { dryRun: true })).rejects.toMatchObject({ status: 403 });
  });
});
