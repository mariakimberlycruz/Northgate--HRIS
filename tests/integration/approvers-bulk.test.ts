import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";

// D254: approvers and position levels for people already on file, in bulk; the download is the same format, so it round-trips.
// All data is made up.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const I = () => ctx.services.imports;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const emp = async (no: string) => (await q(`SELECT id, user_id FROM employee WHERE tenant_id = $1 AND employee_no = $2`, [T.tenantId, no]))[0] as { id: string; user_id: string };
const chainOf = async (id: string) => (await q(`SELECT approver_user_id FROM approver_override WHERE employee_id = $1 AND workflow_key IS NULL AND deleted_at IS NULL ORDER BY position`, [id])).map((r) => r.approver_user_id);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("apprbulk", { seatLimit: 200 });
  S = await staff(ctx, T);
  await ctx.services.accounts.setSettings(T.tenantId, S.hr.user.userId, { startingPassword: "Welcome-Northgate-2026", autoCreate: true });
  const dept = await ctx.services.org.create(T.tenantId, S.hr.principal, "department", { code: "IT", name: "IT" });
  await ctx.services.org.create(T.tenantId, S.hr.principal, "position", { code: "DBA", title: "DBA", departmentId: dept["id"] });
  await ctx.services.org.create(T.tenantId, S.hr.principal, "position", { code: "DEV", title: "Developer", departmentId: dept["id"] });
  const r = await I().run(T.tenantId, S.hr.principal, [
    "employee_no,first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,department_code,position_code",
    "AB-001,Maria,Santos,1988-09-02,F,maria.ab@example.test,2025-01-06,regular,IT,DBA",
    "AB-002,Juan,Dela Cruz,1992-04-18,M,juan.ab@example.test,2025-01-06,regular,IT,DEV",
    "AB-003,Ana,Reyes,1990-01-15,F,ana.ab@example.test,2025-01-06,regular,IT,",
  ].join("\n"), { dryRun: false });
  expect(r.rejected).toBe(0);
});
afterAll(() => ctx.close());

describe("approvers and levels in bulk", () => {
  it("sets levels and approvers for people on file; a dry run changes nothing; the download round-trips", async () => {
    const csv = ["employee_no,name,level,approver_1,approver_2", `AB-002,Juan,Rank and file 1,AB-001,${S.hr.user.email}`, "AB-001,Maria,Supervisory 3,,"].join("\n");
    expect(await I().approversAndLevels(T.tenantId, S.hr.principal, csv, { dryRun: true })).toMatchObject({ imported: 2, rejected: 0 });
    expect(await q(`SELECT 1 FROM job_grade WHERE tenant_id = $1`, [T.tenantId])).toHaveLength(0);

    expect(await I().approversAndLevels(T.tenantId, S.hr.principal, csv, { dryRun: false })).toMatchObject({ imported: 2, rejected: 0, rows: [] });
    const [maria, juan] = [await emp("AB-001"), await emp("AB-002")];
    expect(await chainOf(juan.id)).toEqual([maria.user_id, S.hr.user.userId]);
    expect(await chainOf(maria.id)).toEqual([]); // empty approver cells keep what is there (nothing)
    const pos = await q(`SELECT p.code, g.code AS grade FROM position p LEFT JOIN job_grade g ON g.id = p.job_grade_id WHERE p.tenant_id = $1 ORDER BY p.code`, [T.tenantId]);
    expect(pos).toEqual([{ code: "DBA", grade: "SUP-3" }, { code: "DEV", grade: "RF-1" }]);

    const { csv: out } = await I().approversExport(T.tenantId, S.hr.principal);
    expect(out.split("\n")[0]).toBe("employee_no,name,level,approver_1,approver_2,approver_3,approver_4,approver_5");
    expect(out).toContain(`AB-002,Juan Dela Cruz,Rank and file 1,AB-001,${S.hr.user.email},,,`);
    expect(out).toContain("AB-001,Maria Santos,Supervisory 3,,,,,");
    // uploading the download changes nothing: no new chain rows
    const before = (await q(`SELECT count(*)::int AS n FROM approver_override WHERE tenant_id = $1`, [T.tenantId]))[0].n;
    expect(await I().approversAndLevels(T.tenantId, S.hr.principal, out, { dryRun: false })).toMatchObject({ rejected: 0 });
    expect((await q(`SELECT count(*)::int AS n FROM approver_override WHERE tenant_id = $1`, [T.tenantId]))[0].n).toBe(before);
  });

  it("removes approvers with none, and names each problem", async () => {
    const juan = await emp("AB-002");
    const r = await I().approversAndLevels(T.tenantId, S.hr.principal, [
      "employee_no,level,approver_1,approver_2",
      "AB-002,,none,",
      "AB-003,Supervisory 3,,",
      "AB-001,,AB-001,",
      "AB-009,,AB-001,",
      "AB-001,,,AB-002",
      "AB-002,,,",
    ].join("\n"), { dryRun: false });
    expect(await chainOf(juan.id)).toEqual([]);
    const why = r.rows.map((x) => `${x.line}|${x.errors.join("; ")}`);
    expect(why).toEqual([
      expect.stringMatching(/^3\|level: this person has no position/),
      expect.stringMatching(/^4\|approver_1: a person cannot approve their own requests/),
      expect.stringMatching(/^5\|employee_no: no employee has the number "AB-009"/),
      // AB-001 is on line 4 too: both problems are named
      expect.stringMatching(/^6\|employee_no: appears more than once.*; approver_1: fill the approvers in order/),
      expect.stringMatching(/^7\|employee_no: appears more than once/),
    ]);
  });

  it("is refused to people who may not manage employees", async () => {
    await expect(I().approversAndLevels(T.tenantId, S.payroll.principal, "employee_no,approver_1\nAB-001,AB-002", { dryRun: true })).rejects.toMatchObject({ status: 403 });
    await expect(I().approversExport(T.tenantId, S.payroll.principal)).rejects.toMatchObject({ status: 403 });
  });
});
