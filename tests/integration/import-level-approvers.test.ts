import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";

// D253: the new-employee upload also sets each person's level (the position's job grade, added when new) and their approvers in order,
// so one file sets a new hire up completely. Rows that name another row as manager or approver may be in any order. All data is made up.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const HEAD = "employee_no,first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,department_code,position_code,level,manager_employee_no,approver_1,approver_2";
const run = (rows: string[], dryRun = false) => ctx.services.imports.run(T.tenantId, S.hr.principal, [HEAD, ...rows].join("\n"), { dryRun });
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const emp = async (no: string) => (await q(`SELECT id, user_id FROM employee WHERE tenant_id = $1 AND employee_no = $2`, [T.tenantId, no]))[0] as { id: string; user_id: string } | undefined;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("implevel", { seatLimit: 200 });
  S = await staff(ctx, T);
  // new hires get a sign-in account, so a new hire can approve another new hire in the same file
  await ctx.services.accounts.setSettings(T.tenantId, S.hr.user.userId, { startingPassword: "Welcome-Northgate-2026", autoCreate: true });
  const it = await ctx.services.org.create(T.tenantId, S.hr.principal, "department", { code: "IT", name: "IT" });
  for (const [code, title] of [["DBA", "DBA"], ["DBA-ASST", "Database assistant"], ["SYS", "Systems admin"]]) {
    await ctx.services.org.create(T.tenantId, S.hr.principal, "position", { code, title, departmentId: it["id"] });
  }
});
afterAll(() => ctx.close());

describe("employee upload with level and approvers", () => {
  it("adds the level's job grade, gives it to the position, and sets the approvers, with the approver's row later in the file", async () => {
    const rows = [
      // Juan comes first but reports to, and is approved by, Maria further down
      `LA-002,Juan,Dela Cruz,1992-04-18,M,juan.la@example.test,2025-01-06,regular,IT,DBA-ASST,Rank and file 1,LA-001,LA-001,${S.hr.user.email}`,
      `LA-001,Maria,Santos,1988-09-02,F,maria.la@example.test,2025-01-06,regular,IT,DBA,Supervisory Level 3,,,`,
      `LA-003,Pedro,Reyes,1990-01-15,M,pedro.la@example.test,2025-01-06,regular,IT,SYS,supervisory 3,,LA-001,`,
    ];
    const dry = await run(rows, true);
    expect(dry).toMatchObject({ dryRun: true, imported: 3, rejected: 0 });
    expect(await q(`SELECT 1 FROM job_grade WHERE tenant_id = $1`, [T.tenantId])).toHaveLength(0);

    expect(await run(rows)).toMatchObject({ imported: 3, rejected: 0, rows: [] });
    const grades = await q(`SELECT code, name, rank, category FROM job_grade WHERE tenant_id = $1 ORDER BY code`, [T.tenantId]);
    // one grade per level: Pedro's "supervisory 3" reuses Maria's
    expect(grades).toEqual([
      { code: "RF-1", name: "Rank and file 1", rank: 1, category: "rank_and_file" },
      { code: "SUP-3", name: "Supervisory 3", rank: 3, category: "supervisory" },
    ]);
    const posGrade = await q(`SELECT p.code, g.code AS grade FROM position p LEFT JOIN job_grade g ON g.id = p.job_grade_id WHERE p.tenant_id = $1 ORDER BY p.code`, [T.tenantId]);
    expect(posGrade).toEqual([{ code: "DBA", grade: "SUP-3" }, { code: "DBA-ASST", grade: "RF-1" }, { code: "SYS", grade: "SUP-3" }]);

    const [maria, juan] = [(await emp("LA-001"))!, (await emp("LA-002"))!];
    const chain = await q(`SELECT approver_user_id, position FROM approver_override WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY position`, [juan.id]);
    expect(chain).toEqual([{ approver_user_id: maria.user_id, position: 1 }, { approver_user_id: S.hr.user.userId, position: 2 }]);
    const mgr = await q(`SELECT manager_employee_id FROM employment WHERE employee_id = $1 AND deleted_at IS NULL`, [juan.id]);
    expect(mgr[0].manager_employee_id).toBe(maria.id);

    const box = (await ctx.services.employees.orgChart(T.tenantId, S.hr.principal)).people.find((p) => p["employeeId"] === maria.id)!;
    expect(box["level"]).toEqual({ grade: "Supervisory 3", rank: 3, category: "supervisory" });
  });

  it("reports level and approver problems in the file's words and adds nobody for those rows", async () => {
    const r = await run([
      `LB-001,Ana,Uno,1991-02-02,F,ana.lb@example.test,2025-01-06,regular,IT,,Boss 9,,,`,
      `LB-002,Ben,Dos,1991-03-03,M,ben.lb@example.test,2025-01-06,regular,IT,,,,NO-SUCH-EMP,`,
      `LB-003,Cara,Tres,1991-04-04,F,cara.lb@example.test,2025-01-06,regular,IT,,,,LB-003,`,
      `LB-004,Dan,Cuatro,1991-05-05,M,dan.lb@example.test,2025-01-06,regular,IT,,,,,LA-001`,
      `LB-005,Eva,Cinco,1991-06-06,F,eva.lb@example.test,2025-01-06,regular,IT,DBA,Managerial 5,,,`,
      // Fe's approver is Ana, whose row above could not be added
      `LB-006,Fe,Seis,1991-07-07,F,fe.lb@example.test,2025-01-06,regular,IT,,,,LB-001,`,
      `LB-007,Gil,Siete,1991-08-08,M,gil.lb@example.test,2025-01-06,regular,IT,,,,LA-001,LA-001`,
    ]);
    expect(r).toMatchObject({ imported: 0, rejected: 7 });
    const why = Object.fromEntries(r.rows.map((x) => [x.employeeNo, x.errors.join("; ")]));
    expect(why["LB-001"]).toMatch(/^level: "Boss 9" is not a level/);
    expect(why["LB-002"]).toMatch(/^approver_1: no employee has the number "NO-SUCH-EMP"/);
    expect(why["LB-003"]).toMatch(/^approver_1: a person cannot approve their own requests/);
    expect(why["LB-004"]).toMatch(/^approver_1: fill the approvers in order/);
    expect(why["LB-005"]).toMatch(/^level: the position DBA is Supervisory · Level 3/);
    expect(why["LB-006"]).toMatch(/^approver_1: "LB-001" is in this file but could not be added/);
    expect(why["LB-007"]).toMatch(/^approver_2: the same person as approver_1/);
    expect(r.rows.map((x) => x.line)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    // the conflicting level did not add a Managerial 5 grade
    expect(await q(`SELECT 1 FROM job_grade WHERE tenant_id = $1 AND category = 'managerial'`, [T.tenantId])).toHaveLength(0);
  });

  it("uses an existing grade for a level number alone, and asks for the group when there is none", async () => {
    const r = await run([
      `LC-001,Hana,Uno,1993-02-02,F,hana.lc@example.test,2025-01-06,regular,IT,,3,,,`,
      `LC-002,Ivo,Dos,1993-03-03,M,ivo.lc@example.test,2025-01-06,regular,IT,,7,,,`,
    ]);
    expect(r.imported).toBe(1);
    expect(r.rows[0]!.errors.join()).toMatch(/level: no job grade is Level 7; write its group too/);
    const hana = (await emp("LC-001"))!;
    const g = await q(`SELECT g.code FROM employment m JOIN job_grade g ON g.id = m.job_grade_id WHERE m.employee_id = $1`, [hana.id]);
    expect(g[0].code).toBe("SUP-3");
  });
});
