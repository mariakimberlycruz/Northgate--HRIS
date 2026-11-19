import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// The organization upload (decision D208): one CSV for the structure (companies, branches, departments, cost centres, job grades,
// positions) and the people already on file placed into it. Structure first, people last; each row on its own; a dry run changes
// nothing; the download is the same format, so it round-trips. All data is made up.
let ctx: TestContext;
let W: LeaveWorld;
const T = () => W.T.tenantId;
const up = (csv: string, dryRun = false, reason?: string) => ctx.services.orgImport.run(T(), W.hr, { csv, dryRun, ...(reason ? { reason } : {}) });
/** The owner manages every company, so only the owner's file may add a company. */
const upOwner = (csv: string, dryRun = false, reason?: string) => ctx.services.orgImport.run(T(), W.S.owner.principal, { csv, dryRun, ...(reason ? { reason } : {}) });
const no = async (empId: string) => (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [empId])).rows[0].employee_no as string;
const job = async (empId: string) =>
  (await ctx.admin.query(
    `SELECT d.code AS dept, p.code AS pos, mgr.employee_no AS boss, m.event_type, m.reason FROM employment m
       LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id LEFT JOIN employee mgr ON mgr.id = m.manager_employee_id
      WHERE m.employee_id = $1 AND m.deleted_at IS NULL AND m.effective_to IS NULL`, [empId])).rows[0] as { dept: string | null; pos: string | null; boss: string | null; event_type: string; reason: string };
const HEAD = "kind,code,name,company_code,parent_code,department_code,job_grade_code,rank,headcount,reports_to,position_code,event_type,reason";

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "orgimp");
});
afterAll(() => ctx.close());

describe("the organization upload", () => {
  it("builds the structure in any row order and places people into it; a dry run changes nothing", async () => {
    const [mgr, a] = [await no(W.mgr.empId), await no(W.emp.empId)];
    const csv = [
      HEAD,
      // people and children first on purpose: the upload orders them
      `employee,${a},,,,UPX-OPS,,,,${mgr},UPX-LEAD,promotion,Leads the new team`,
      `employee,${mgr},,,,UPX-OPS,,,,none,,,`,
      `position,UPX-LEAD,Team Lead,,,UPX-OPS,UPX-G2,,2,,,,`,
      `department,UPX-OPS,Operations (upload),UPX-CO,UPX-ROOT,,,,,,,,`,
      `department,UPX-ROOT,Head office (upload),UPX-CO,,,,,,,,,`,
      `job_grade,UPX-G2,Grade 2,,,,,20,,,,,`,
      `company,UPX-CO,Upload Company,,,,,,,,,,`,
      `cost_center,UPX-CC,Shared services,,,,,,,,,,`,
    ].join("\n");

    // HR may build everything but a company: that row is refused, the rest that depends on it with it
    const hrTry = await up(csv, true);
    expect(hrTry.rows.find((x) => x.code === "UPX-CO")?.errors.join()).toMatch(/only someone who manages every company/);

    const dry = await upOwner(csv, true);
    expect(dry).toMatchObject({ dryRun: true, total: 8, created: 6, placed: 2, rejected: 0 });
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM department WHERE tenant_id = $1 AND code LIKE 'UPX-%'`, [T()])).rows[0].n).toBe(0);

    const real = await upOwner(csv, false, "New structure for 2027");
    expect(real).toMatchObject({ dryRun: false, created: 6, placed: 2, rejected: 0, rows: [] });
    const ops = (await ctx.admin.query(`SELECT p.code AS parent FROM department d JOIN department p ON p.id = d.parent_id WHERE d.tenant_id = $1 AND d.code = 'UPX-OPS'`, [T()])).rows[0];
    expect(ops.parent).toBe("UPX-ROOT");
    expect(await job(W.emp.empId)).toMatchObject({ dept: "UPX-OPS", pos: "UPX-LEAD", boss: mgr, event_type: "promotion", reason: "Leads the new team" });
    expect(await job(W.mgr.empId)).toMatchObject({ dept: "UPX-OPS", boss: null, event_type: "transfer", reason: "New structure for 2027" });
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'org.import' ORDER BY occurred_at`, [T()])).rows.map((r) => r.after);
    expect(audit.map((x) => x.dryRun)).toEqual([true, true, false]);

    // the same file again changes nothing
    expect(await upOwner(csv)).toMatchObject({ created: 0, updated: 0, placed: 0, unchanged: 8, rejected: 0 });
  });

  it("updates what differs, and a swap of manager and report in one file works", async () => {
    const [mgr, a] = [await no(W.mgr.empId), await no(W.emp.empId)];
    // today: a reports to mgr. The file puts mgr under a and a under no one: the first row is a loop until the second is applied
    const r = await up([HEAD, `department,UPX-OPS,Operations and Logistics,,,,,,,,,,`, `employee,${mgr},,,,,,,,${a},,,`, `employee,${a},,,,,,,,none,,,`].join("\n"));
    expect(r).toMatchObject({ updated: 1, placed: 2, rejected: 0 });
    expect((await ctx.admin.query(`SELECT name FROM department WHERE tenant_id = $1 AND code = 'UPX-OPS'`, [T()])).rows[0].name).toBe("Operations and Logistics");
    expect((await job(W.mgr.empId)).boss).toBe(a);
    expect((await job(W.emp.empId)).boss).toBeNull();
  });

  it("reports each bad row in the file's own words and still applies the good ones", async () => {
    const b = await no(W.emp2.empId);
    const r = await up([
      HEAD,
      `team,X1,Nope,,,,,,,,,,`,
      `position,UPX-P9,Analyst,,,NO-SUCH-DEPT,,,,,,,`,
      `department,UPX-A,Loop A,,UPX-B,,,,,,,,`,
      `department,UPX-B,Loop B,,UPX-A,,,,,,,,`,
      `employee,${b},,,,,,,,${b},,,`,
      `employee,NO-SUCH-EMP,,,,UPX-OPS,,,,,,,`,
      `cost_center,UPX-CC2,Good one,,,,,,,,,,`,
      `cost_center,UPX-CC2,Twice,,,,,,,,,,`,
    ].join("\n"));
    expect(r.created).toBe(1);
    const why = Object.fromEntries(r.rows.map((x) => [x.line, x.errors.join("; ")]));
    expect(why[2]).toMatch(/^kind: write one of/);
    expect(why[3]).toMatch(/department_code: no department has the code "NO-SUCH-DEPT"/);
    expect(why[4]).toMatch(/parent_code: .*circle/);
    expect(why[5]).toMatch(/parent_code: .*circle/);
    expect(why[6]).toMatch(/reports_to: a person cannot report to themselves/);
    expect(why[7]).toMatch(/code: no employee has the number "NO-SUCH-EMP"/);
    expect(why[9]).toMatch(/appears more than once/);
    expect(r.rejected).toBe(7);
  });

  it("downloads the organization in the upload's format, and uploading it back changes nothing", async () => {
    const { csv } = await ctx.services.orgImport.export(T(), W.hr);
    expect(csv.split("\n")[0]).toBe("kind,code,name,company_code,parent_code,head_employee_no,rank,level,department_code,job_grade_code,headcount,position_code,branch_code,cost_center_code,reports_to,employment_type,event_type,effective_from,reason");
    expect(csv).toContain("department,UPX-OPS,Operations and Logistics,UPX-CO,UPX-ROOT");
    const back = await upOwner(csv);
    expect(back).toMatchObject({ created: 0, updated: 0, placed: 0, rejected: 0 });
  });

  it("is for people who manage the organization only", async () => {
    await expect(ctx.services.orgImport.run(T(), W.emp.principal, { csv: HEAD })).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.orgImport.export(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
  });
});
