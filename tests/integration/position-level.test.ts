import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// D249: a position's level is its job grade's level group (rank and file, supervisory, managerial, executive) and number (the rank).
// A DBA position on the grade "Supervisor 3" shows Supervisory, Level 3 on the org chart. All data is made up.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const O = () => ctx.services.org;
const E = () => ctx.services.employees;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("poslevel", { seatLimit: 100 });
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("position level", () => {
  it("is set on the job grade, reached through the position, and shown on the org chart", async () => {
    const grade = await O().create(T.tenantId, S.hr.principal, "job_grade", { code: "LV-SUP3", name: "Supervisor 3", rank: 3, category: "supervisory" });
    expect(grade).toMatchObject({ rank: 3, category: "supervisory" });
    const dba = await O().create(T.tenantId, S.hr.principal, "position", { code: "LV-DBA", title: "DBA", jobGradeId: grade["id"] });
    const person = (await E().create(T.tenantId, S.hr.principal, employeeInput({ positionId: dba["id"] }))) as Record<string, any>;

    const box = (await E().orgChart(T.tenantId, S.hr.principal)).people.find((p) => p["employeeId"] === person["id"])!;
    expect(box).toMatchObject({ positionTitle: "DBA", level: { grade: "Supervisor 3", rank: 3, category: "supervisory" } });

    // changing the grade's level, or the position's grade, changes the chart
    const mgr = await O().create(T.tenantId, S.hr.principal, "job_grade", { code: "LV-MGR5", name: "Manager 5", rank: 5 });
    expect(mgr["category"]).toBeNull();
    await O().update(T.tenantId, S.hr.principal, "job_grade", mgr["id"], { category: "managerial" });
    await O().update(T.tenantId, S.hr.principal, "position", dba["id"], { jobGradeId: mgr["id"] });
    const after = (await E().orgChart(T.tenantId, S.hr.principal)).people.find((p) => p["employeeId"] === person["id"])!;
    expect(after["level"]).toEqual({ grade: "Manager 5", rank: 5, category: "managerial" });

    // a position without a grade has no level
    await O().update(T.tenantId, S.hr.principal, "position", dba["id"], { jobGradeId: null });
    expect((await E().orgChart(T.tenantId, S.hr.principal)).people.find((p) => p["employeeId"] === person["id"])!["level"]).toBeNull();

    const audit = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2`, [T.tenantId, mgr["id"]])).rows.map((r) => r.action);
    expect(audit).toEqual(expect.arrayContaining(["org.job_grade.create", "org.job_grade.update"]));
  });

  it("refuses an unknown level group or grade, and people who may not manage the organization", async () => {
    await expect(O().create(T.tenantId, S.hr.principal, "job_grade", { code: "LV-X", name: "X", rank: 1, category: "boss" })).rejects.toMatchObject({ status: 400 });
    const pos = await O().create(T.tenantId, S.hr.principal, "position", { code: "LV-P2", title: "Analyst" });
    await expect(O().update(T.tenantId, S.hr.principal, "position", pos["id"], { jobGradeId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ status: 400 });
    const token = (await ctx.signIn(T, S.payroll.user)).accessToken;
    const r = await ctx.http("PATCH", `/v1/org/positions/${pos["id"]}`, { token, body: { title: "Nope" } });
    expect(r.status).toBe(403);
  });

  it("comes in and out through the organization upload as words", async () => {
    const head = "kind,code,name,rank,level";
    const r = await ctx.services.orgImport.run(T.tenantId, S.hr.principal, { csv: [head, "job_grade,LV-RF1,Staff 1,1,Rank and file", "job_grade,LV-EX9,Exec 9,9,executive", "job_grade,LV-BAD,Bad,2,chief"].join("\n") });
    expect(r).toMatchObject({ created: 2, rejected: 1 });
    expect(r.rows[0]!.errors.join()).toMatch(/level: write one of/);
    const { csv } = await ctx.services.orgImport.export(T.tenantId, S.hr.principal);
    expect(csv).toContain("job_grade,LV-RF1,Staff 1,,,,1,Rank and file,");
    expect(csv).toContain("job_grade,LV-EX9,Exec 9,,,,9,Executive,");
  });
});
