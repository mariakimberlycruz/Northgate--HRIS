import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";

// AC-15: a 500-row file with 10 bad rows imports 490, and the report lists the 10 reasons. A bad row never aborts the file.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;

const HEADER = "employee_no,first_name,middle_name,last_name,birth_date,sex,email_work,mobile,date_hired,employment_type,department_code,position_code,manager_employee_no,sss_no,tin";
const cols = HEADER.split(",");
type Row = Record<string, string>;

const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const toCsv = (rows: Row[], header = cols) => [header.join(","), ...rows.map((r) => header.map((h) => esc(r[h] ?? "")).join(","))].join("\r\n") + "\r\n";

let batch = 0;
function good(i: number, tag: string): Row {
  return {
    employee_no: `${tag}-${String(i).padStart(4, "0")}`,
    first_name: `First${i}`,
    middle_name: i % 3 === 0 ? "Santos" : "",
    last_name: `Last${tag}${i}`,
    birth_date: `19${70 + (i % 30)}-0${1 + (i % 9)}-1${i % 9}`,
    sex: i % 2 ? "M" : "F",
    email_work: `emp${i}.${tag}@example.test`.toLowerCase(),
    mobile: "+63 917 123 4567",
    date_hired: "2024-02-01",
    employment_type: "regular",
    department_code: "OPS",
    position_code: "ANALYST",
    manager_employee_no: "",
    sss_no: "",
    tin: "",
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("ac15", { seatLimit: 2000 });
  S = await staff(ctx, T);
  const org = ctx.services.org;
  await org.create(T.tenantId, S.owner.principal, "department", { code: "OPS", name: "Operations" });
  await org.create(T.tenantId, S.owner.principal, "position", { code: "ANALYST", title: "Analyst" });
});
afterAll(() => ctx.close());

const employeeCount = async (tag: string) => Number((await ctx.admin.query(`SELECT count(*) FROM employee WHERE tenant_id=$1 AND employee_no LIKE $2`, [T.tenantId, `${tag}-%`])).rows[0].count);

describe("AC-15 employee import", () => {
  it("imports 490 of 500 rows and reports the 10 bad ones with their line numbers and reasons", async () => {
    const tag = `A${++batch}`;
    const rows = Array.from({ length: 500 }, (_, i) => good(i + 1, tag));
    // ten different defects, at known rows (file line = index + 2 because of the header)
    const defects: Array<[number, (r: Row) => void, RegExp]> = [
      [10, (r) => (r.email_work = "not-an-email"), /email_work/],
      [60, (r) => (r.last_name = ""), /last_name/],
      [110, (r) => (r.birth_date = "2999-01-01"), /birth_date/],
      [160, (r) => (r.sss_no = "123"), /sss_no/],
      [210, (r) => (r.employee_no = rows[0]!.employee_no), /duplicate.*employee_no|employee_no.*already/i],
      [260, (r) => (r.department_code = "NOPE"), /department_code/],
      [310, (r) => (r.sex = "Q"), /sex/],
      [360, (r) => ((r.birth_date = "2015-01-01"), (r.date_hired = "2024-02-01")), /15 years|birth_date/i],
      [410, (r) => (r.email_work = rows[0]!.email_work), /email_work.*(already|duplicate)|duplicate.*email/i],
      [460, (r) => (r.date_hired = ""), /date_hired/],
    ];
    for (const [idx, mutate] of defects) mutate(rows[idx - 1]!);

    const report = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv(rows), { dryRun: false });
    expect(report).toMatchObject({ dryRun: false, total: 500, imported: 490, rejected: 10 });
    expect(report.rows).toHaveLength(10);
    for (const [idx, , re] of defects) {
      const entry = report.rows.find((r) => r.line === idx + 1)!;
      expect(entry, `line ${idx + 1}`).toBeDefined();
      expect(entry.errors.join(" | "), `line ${idx + 1}`).toMatch(re);
    }
    expect(await employeeCount(tag)).toBe(490);

    // every imported employee has a hire row and is active
    const check = (await ctx.admin.query(
      `SELECT count(*)::int AS n, count(DISTINCT e.id)::int AS people FROM employee e JOIN employment m ON m.employee_id=e.id AND m.event_type='hire' AND m.effective_to IS NULL
        WHERE e.tenant_id=$1 AND e.employee_no LIKE $2 AND e.status='active'`, [T.tenantId, `${tag}-%`])).rows[0];
    expect(check).toEqual({ n: 490, people: 490 });
  }, 120_000);

  it("a dry run reports exactly what a real run would, and writes nothing", async () => {
    const tag = `B${++batch}`;
    const rows = Array.from({ length: 40 }, (_, i) => good(i + 1, tag));
    rows[4]!.email_work = "broken";
    rows[5]!.employee_no = rows[0]!.employee_no; // a duplicate inside the file itself
    const csv = toCsv(rows);
    const dry = await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, total: 40, imported: 38, rejected: 2 });
    expect(await employeeCount(tag)).toBe(0);
    const real = await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, total: 40, imported: 38, rejected: 2 });
    expect(real.rows.map((r) => [r.line, r.errors])).toEqual(dry.rows.map((r) => [r.line, r.errors]));
    expect(await employeeCount(tag)).toBe(38);
  });

  it("importing the same file again imports nothing: every row is a reported duplicate", async () => {
    const tag = `C${++batch}`;
    const csv = toCsv(Array.from({ length: 12 }, (_, i) => good(i + 1, tag)));
    expect((await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false })).imported).toBe(12);
    const again = await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false });
    expect(again).toMatchObject({ imported: 0, rejected: 12 });
    expect(await employeeCount(tag)).toBe(12);
  });

  it("flags a likely duplicate person (same name and birth date) instead of importing them twice", async () => {
    const tag = `D${++batch}`;
    const a = good(1, tag);
    const b = { ...good(2, tag), first_name: a.first_name, last_name: a.last_name, birth_date: a.birth_date };
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([a, b]), { dryRun: false });
    expect(r).toMatchObject({ imported: 1, rejected: 1 });
    expect(r.rows[0]!.errors.join(" ")).toMatch(/possible duplicate/i);
  });

  it("stores government IDs encrypted, and a bad one rejects only its own row", async () => {
    const tag = `E${++batch}`;
    const a = { ...good(1, tag), sss_no: "33-1234567-8", tin: "123-456-789" };
    const b = { ...good(2, tag), sss_no: "999" };
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([a, b]), { dryRun: false });
    expect(r).toMatchObject({ imported: 1, rejected: 1 });
    const row = (await ctx.admin.query(`SELECT sss_no_enc, tin_enc FROM employee WHERE tenant_id=$1 AND employee_no=$2`, [T.tenantId, a.employee_no])).rows[0];
    expect(Buffer.from(row.sss_no_enc).includes("3312345678")).toBe(false);
    expect(Buffer.from(row.tin_enc).includes("123456789")).toBe(false);
  });

  it("resolves a manager by employee number, from earlier rows of the same file or from existing staff", async () => {
    const tag = `F${++batch}`;
    const boss = good(1, tag);
    const report = good(2, tag);
    report.manager_employee_no = boss.employee_no!;
    const orphan = good(3, tag);
    orphan.manager_employee_no = "NOBODY-1";
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([boss, report, orphan]), { dryRun: false });
    expect(r).toMatchObject({ imported: 2, rejected: 1 });
    expect(r.rows[0]!.errors.join(" ")).toMatch(/manager_employee_no/);
    const link = (await ctx.admin.query(
      `SELECT m.manager_employee_id, b.employee_no AS boss FROM employee e JOIN employment m ON m.employee_id=e.id AND m.effective_to IS NULL JOIN employee b ON b.id=m.manager_employee_id WHERE e.employee_no=$1 AND e.tenant_id=$2`,
      [report.employee_no, T.tenantId])).rows[0];
    expect(link.boss).toBe(boss.employee_no);
  });

  it("stops at the seat limit and says so, importing the rows that fit", async () => {
    const small = await ctx.newTenant("ac15seat", { seatLimit: 5 });
    const s2 = await staff(ctx, small);
    await ctx.services.org.create(small.tenantId, s2.owner.principal, "department", { code: "OPS", name: "Operations" });
    await ctx.services.org.create(small.tenantId, s2.owner.principal, "position", { code: "ANALYST", title: "Analyst" });
    const tag = `G${++batch}`;
    const r = await ctx.services.imports.run(small.tenantId, s2.hr.principal, toCsv(Array.from({ length: 8 }, (_, i) => good(i + 1, tag))), { dryRun: false });
    expect(r).toMatchObject({ total: 8, imported: 5, rejected: 3 });
    expect(r.rows.every((x) => /seat limit/i.test(x.errors.join(" ")))).toBe(true);
  });

  it("rejects the whole file, with no rows imported, when a required column is missing or the file is unusable", async () => {
    const tag = `H${++batch}`;
    const noEmail = cols.filter((c) => c !== "email_work");
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([good(1, tag)], noEmail), { dryRun: false })).rejects.toMatchObject({ status: 400, code: "bad_file" });
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, "", { dryRun: false })).rejects.toMatchObject({ status: 400, code: "bad_file" });
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, `${HEADER}\n"unterminated`, { dryRun: false })).rejects.toMatchObject({ status: 400, code: "bad_file" });
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([good(1, tag)], [...cols, "salary"]), { dryRun: false })).rejects.toMatchObject({ status: 400, code: "bad_file" }); // unknown column
    expect(await employeeCount(tag)).toBe(0);
  });

  it("reports a row with the wrong number of columns without aborting the file", async () => {
    const tag = `I${++batch}`;
    const csv = toCsv([good(1, tag)]) + "only,three,columns\r\n" + toCsv([good(3, tag)]).split("\r\n")[1] + "\r\n";
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false });
    expect(r).toMatchObject({ total: 3, imported: 2, rejected: 1 });
    expect(r.rows[0]!.errors.join(" ")).toMatch(/columns/i);
  });

  it("is limited to people who manage employees, and is audited without personal data", async () => {
    const tag = `J${++batch}`;
    const csv = toCsv([good(1, tag)]);
    for (const who of [S.payroll.principal, S.employeeRole.principal, S.auditor.principal]) {
      await expect(ctx.services.imports.run(T.tenantId, who, csv, { dryRun: false })).rejects.toMatchObject({ status: 403 });
    }
    expect(await employeeCount(tag)).toBe(0);
    await ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: false });
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action='employee.import' ORDER BY seq DESC LIMIT 1`, [T.tenantId])).rows[0];
    expect(audit.after).toMatchObject({ total: 1, imported: 1, rejected: 0, dryRun: false });
    expect(JSON.stringify(audit.after)).not.toContain("example.test");
  });
});

describe("words typed in a spreadsheet (D231)", () => {
  it("matches employment type, civil status and sex in any case, and says what a cell held when it still does not match", async () => {
    const tag = `K${++batch}`;
    const header = [...cols, "civil_status"];
    const rows = [
      { ...good(1, tag), employment_type: "Regular", sex: "Male", civil_status: "MARRIED" },
      { ...good(2, tag), employment_type: " PROBATIONARY ", sex: "f", civil_status: "Single" },
      { ...good(3, tag), employment_type: "Permanent" },
      { ...good(4, tag), employment_type: "Project-Based" },
      { ...good(5, tag), employment_type: "contract" },
    ];
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv(rows, header), { dryRun: false });
    expect(r).toMatchObject({ total: 5, imported: 4, rejected: 1 });
    expect(r.rows[0]!.errors).toEqual(['employment_type: "Permanent" is not one of regular, probationary, project, casual, contractual, ojt']); // D338 added ojt
    const saved = (await ctx.admin.query(`SELECT e.employee_no, (SELECT m.employment_type FROM employment m WHERE m.employee_id = e.id LIMIT 1) AS employment_type, e.sex, e.civil_status FROM employee e WHERE e.tenant_id=$1 AND e.employee_no LIKE $2 ORDER BY e.employee_no`, [T.tenantId, `${tag}-%`])).rows;
    expect(saved.map((e) => [e.employment_type, e.sex, e.civil_status])).toEqual([["regular", "M", "married"], ["probationary", "F", "single"], ["project", "F", null], ["contractual", "M", null]]);
  });
});

describe("new departments and positions, and the same person twice (D233)", () => {
  const deptCount = async (code: string) => Number((await ctx.admin.query(`SELECT count(*) FROM department WHERE tenant_id=$1 AND code=$2 AND deleted_at IS NULL`, [T.tenantId, code])).rows[0].count);

  it("lists codes not on file with their lines, and adds nothing on a check", async () => {
    const tag = `N${++batch}`;
    const rows = [good(1, tag), good(2, tag), good(3, tag)];
    rows[0]!.department_code = "MKTG";
    rows[1]!.department_code = "mktg";
    rows[2]!.position_code = "CLERK";
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv(rows), { dryRun: true });
    expect(r.newCodes).toEqual({ department: [{ code: "MKTG", lines: [2, 3] }], position: [{ code: "CLERK", lines: [4] }] });
    expect(r.rows.flatMap((x) => x.errors).join(" | ")).toMatch(/"MKTG" is a new department; choose to add it or to use an existing one/);
    expect(await deptCount("MKTG")).toBe(0);
  });

  it("adds a new one only with the import, or uses an existing one instead, as HR chose", async () => {
    const tag = `N${++batch}`;
    const rows = [good(1, tag), good(2, tag)];
    rows[0]!.department_code = "MKTG";
    rows[1]!.position_code = "ANL";
    const resolve = { department: { MKTG: { action: "create", name: "Marketing" } }, position: { ANL: { action: "use", id: (await ctx.admin.query(`SELECT id FROM position WHERE tenant_id=$1 AND code='ANALYST'`, [T.tenantId])).rows[0].id } } };
    const check = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv(rows), { dryRun: true, resolve });
    expect(check).toMatchObject({ rejected: 0, newCodes: { department: [], position: [] } });
    expect(await deptCount("MKTG")).toBe(0); // a check never adds it
    const done = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv(rows), { dryRun: false, resolve });
    expect(done).toMatchObject({ imported: 2, rejected: 0 });
    const [d] = (await ctx.admin.query(`SELECT name FROM department WHERE tenant_id=$1 AND code='MKTG'`, [T.tenantId])).rows;
    expect(d.name).toBe("Marketing");
    // the "use" choice is for this file only: no ANL position was made
    expect(Number((await ctx.admin.query(`SELECT count(*) FROM position WHERE tenant_id=$1 AND code='ANL'`, [T.tenantId])).rows[0].count)).toBe(0);
    const audit = (await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id=$1 AND action='org.department.create'`, [T.tenantId])).rows;
    expect(audit.length).toBeGreaterThan(0);
  });

  it("refuses choices that make no sense", async () => {
    const csv = toCsv([good(1, `N${++batch}`)]);
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: true, resolve: { department: { X: { action: "create", name: "" } } } })).rejects.toMatchObject({ code: "bad_file" });
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: true, resolve: { branch: {} } })).rejects.toMatchObject({ code: "bad_file" });
    await expect(ctx.services.imports.run(T.tenantId, S.hr.principal, csv, { dryRun: true, resolve: { department: { X: { action: "use", id: "00000000-0000-0000-0000-000000000000" } } } })).rejects.toMatchObject({ code: "bad_file" });
  });

  it("catches the same name and birth date twice in the file, and names who is already on file", async () => {
    const tag = `N${++batch}`;
    const a = good(1, tag);
    const twin = { ...good(2, tag), first_name: ` ${a.first_name.toUpperCase()} `, last_name: a.last_name.toLowerCase(), birth_date: a.birth_date };
    const r = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([a, twin]), { dryRun: false });
    expect(r).toMatchObject({ imported: 1, rejected: 1 });
    expect(r.rows[0]!.errors.join(" ")).toMatch(/same name and birth date as line 2 in this file/);
    // a later file with the same person again: the message names who is on file
    const again = { ...good(3, tag), first_name: a.first_name, last_name: `${a.last_name}  `, birth_date: a.birth_date };
    const r2 = await ctx.services.imports.run(T.tenantId, S.hr.principal, toCsv([again]), { dryRun: true });
    expect(r2.rows[0]!.errors.join(" ")).toContain(`looks like ${a.first_name} ${a.last_name} (${a.employee_no}), already on file`);
  });
});
