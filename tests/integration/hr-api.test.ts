import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { compensationInput, employeeInput, SALARY, SSS } from "./hr-helpers";

// The HR HTTP surface: employees, effective-dated events, compensation, reveal, import, org.
let ctx: TestContext;
let T: TestTenant;
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
let managerEmp: string;
let reportEmp: string;
let strangerEmp: string;

const api = (method: string, path: string, who: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("hrapi", { seatLimit: 2000 });
  for (const role of ["hr_admin", "payroll_officer", "manager", "employee", "auditor"]) {
    const u = await ctx.addUser(T, role);
    ids[role] = u.userId;
    tok[role] = (await ctx.signIn(T, u)).accessToken;
  }
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  const mk = async (over: Record<string, unknown>) => {
    const r = await api("POST", "/v1/employees", "hr_admin", employeeInput(over));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  managerEmp = await mk({ userId: ids["manager"] });
  reportEmp = await mk({ managerEmployeeId: managerEmp, userId: ids["employee"] });
  strangerEmp = await mk({});
});
afterAll(() => ctx.close());

describe("employees over HTTP", () => {
  it("HR Admin creates an employee; the response is masked and complete", async () => {
    const r = await api("POST", "/v1/employees", "hr_admin", employeeInput({ sssNo: SSS, mobile: "+63 917 000 0000" }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: "active", govIds: { sssNo: "********", tin: null }, employment: { eventType: "hire" } });
    expect(JSON.stringify(r.body)).not.toContain("3312345678");
  });

  it("refuses the people who may not create employees, and bad or duplicate input with clear codes", async () => {
    for (const who of ["payroll_officer", "manager", "employee", "auditor"]) expect((await api("POST", "/v1/employees", who, employeeInput())).status, who).toBe(403);
    const bad = await api("POST", "/v1/employees", "hr_admin", employeeInput({ emailWork: "nope", sex: "Z" }));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation_error");
    const a = employeeInput({ firstName: "Dupe", lastName: "Person", birthDate: "1980-01-01" });
    expect((await api("POST", "/v1/employees", "hr_admin", a)).status).toBe(201);
    const dup = await api("POST", "/v1/employees", "hr_admin", employeeInput({ firstName: "Dupe", lastName: "Person", birthDate: "1980-01-01" }));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("possible_duplicate");
    expect(dup.body.details.matches[0]).toMatchObject({ employeeNo: expect.any(String) });
    expect(JSON.stringify(dup.body)).not.toMatch(/sss|tin/i);
  });

  it("reads are scoped: a manager sees a limited view of the team and is denied everyone else; an employee sees only themselves", async () => {
    const team = await api("GET", `/v1/employees/${reportEmp}`, "manager");
    expect(team.status).toBe(200);
    expect(team.body).not.toHaveProperty("birthDate");
    expect((await api("GET", `/v1/employees/${strangerEmp}`, "manager")).status).toBe(403);
    expect((await api("GET", `/v1/employees/${reportEmp}`, "employee")).status).toBe(200);
    expect((await api("GET", `/v1/employees/${managerEmp}`, "employee")).status).toBe(403);
    const mine = await api("GET", "/v1/employees", "manager");
    expect(mine.body.items.map((e: any) => e.id).sort()).toEqual([managerEmp, reportEmp].sort());
    const all = await api("GET", "/v1/employees?limit=200", "hr_admin");
    expect(all.body.items.length).toBeGreaterThanOrEqual(3);
    expect(all.body.total).toBeGreaterThanOrEqual(3);
  });

  it("searches by name and filters by status, and paginates", async () => {
    await api("POST", "/v1/employees", "hr_admin", employeeInput({ firstName: "Zelda", lastName: "Findable" }));
    const q = await api("GET", "/v1/employees?q=findable", "hr_admin");
    expect(q.body.items).toHaveLength(1);
    expect(q.body.items[0].lastName).toBe("Findable");
    expect((await api("GET", "/v1/employees?status=separated", "hr_admin")).body.items).toEqual([]);
    const page = await api("GET", "/v1/employees?limit=2&offset=0", "hr_admin");
    expect(page.body.items).toHaveLength(2);
    expect((await api("GET", "/v1/employees?limit=0", "hr_admin")).status).toBe(400);
    expect((await api("GET", "/v1/employees?status=nonsense", "hr_admin")).status).toBe(400);
  });

  it("updates personal details; rejects fields that are not editable", async () => {
    expect((await api("PATCH", `/v1/employees/${strangerEmp}`, "hr_admin", { mobile: "+63 918 111 2222", civilStatus: "single" })).body).toMatchObject({ mobile: "+63 918 111 2222" });
    expect((await api("PATCH", `/v1/employees/${strangerEmp}`, "hr_admin", { status: "separated" })).status).toBe(400);
    expect((await api("PATCH", `/v1/employees/${strangerEmp}`, "manager", { mobile: "+63 900 000 0000" })).status).toBe(403);
  });

  it("records an employment event and returns the history", async () => {
    const ev = await api("POST", `/v1/employees/${reportEmp}/events`, "hr_admin", { eventType: "regularization", effectiveFrom: "2025-02-01", employmentType: "regular", reason: "Passed probation" });
    expect(ev.status).toBe(200);
    expect(ev.body).toMatchObject({ backdated: true, effectiveFrom: "2025-02-01" });
    const h = await api("GET", `/v1/employees/${reportEmp}/employment`, "hr_admin");
    expect(h.status).toBe(200);
    expect(h.body.history.map((r: any) => r.eventType)).toEqual(["hire", "regularization"]);
    expect((await api("POST", `/v1/employees/${reportEmp}/events`, "hr_admin", { eventType: "promotion", effectiveFrom: "2020-01-01", reason: "x" })).body.code).toBe("before_hire");
    expect((await api("POST", `/v1/employees/${reportEmp}/events`, "manager", { eventType: "promotion", effectiveFrom: "2025-05-01", reason: "x" })).status).toBe(403);
  });
});

describe("compensation and reveal over HTTP", () => {
  it("payroll sets compensation, the history shows no amounts, and reveal returns them with a logged reason", async () => {
    expect((await api("POST", `/v1/employees/${strangerEmp}/compensation`, "hr_admin", compensationInput())).status).toBe(403);
    const set = await api("POST", `/v1/employees/${strangerEmp}/compensation`, "payroll_officer", compensationInput());
    expect(set.status).toBe(200);
    const hist = await api("GET", `/v1/employees/${strangerEmp}/compensation`, "payroll_officer");
    expect(hist.body.history[0]).toMatchObject({ payBasis: "monthly", hasBankAccount: true });
    expect(JSON.stringify(hist.body)).not.toContain(SALARY);

    expect((await api("POST", `/v1/employees/${strangerEmp}/reveal`, "payroll_officer", { fields: ["salary"] })).status).toBe(400); // no reason
    const r = await api("POST", `/v1/employees/${strangerEmp}/reveal`, "payroll_officer", { fields: ["salary", "bank_account"], reason: "Payroll run check" });
    expect(r.status).toBe(200);
    expect(r.body.values).toEqual({ salary: SALARY, bank_account: "0123456789012" });
    const log = (await ctx.admin.query(`SELECT reason, fields FROM access_log WHERE tenant_id=$1 AND actor_user_id=$2 AND entity_id=$3`, [T.tenantId, ids["payroll_officer"], strangerEmp])).rows;
    expect(log).toHaveLength(1);
    expect(log[0].reason).toBe("Payroll run check");
    expect((await api("POST", `/v1/employees/${strangerEmp}/reveal`, "hr_admin", { fields: ["salary"], reason: "peek" })).status).toBe(403);
    expect((await api("POST", `/v1/employees/${strangerEmp}/reveal`, "manager", { fields: ["sss_no"], reason: "peek" })).status).toBe(403);
  });
});

describe("org structure over HTTP", () => {
  it("creates and lists each kind; only org managers may create", async () => {
    for (const [path, body] of [
      ["companies", { code: "ACME2", name: "Acme Two" }],
      ["departments", { code: "FIN", name: "Finance" }],
      ["cost-centers", { code: "CC1", name: "Head office" }],
      ["job-grades", { code: "G7", name: "Grade 7", rank: 7 }],
      ["positions", { code: "ACCT", title: "Accountant", headcount: 3 }],
    ] as const) {
      const who = path === "companies" ? "owner" : "hr_admin";
      expect((await api("POST", `/v1/org/${path}`, who, body)).status, path).toBe(201);
      expect((await api("GET", `/v1/org/${path}`, "employee")).status, path).toBe(200); // everyone can read the structure
      expect((await api("POST", `/v1/org/${path}`, "employee", { ...body, code: "ZZ9" })).status, path).toBe(403);
    }
    expect((await api("POST", "/v1/org/companies", "hr_admin", { code: "NOPE", name: "x" })).status).toBe(403);
    expect((await api("POST", "/v1/org/departments", "hr_admin", { code: "FIN", name: "dup" })).status).toBe(409);
    expect((await api("POST", "/v1/org/departments", "hr_admin", { name: "no code" })).status).toBe(400);
    const pos = (await api("GET", "/v1/org/positions", "hr_admin")).body.items.find((p: any) => p.code === "ACCT");
    expect((await api("PATCH", `/v1/org/positions/${pos.id}`, "hr_admin", { headcount: 5 })).body.headcount).toBe(5);
    expect((await api("PATCH", `/v1/org/positions/${pos.id}`, "manager", { headcount: 9 })).status).toBe(403);
  });

  it("the org chart shows each person a view limited to who they may see", async () => {
    const hr = await api("GET", "/v1/org/chart", "hr_admin");
    expect(hr.status).toBe(200);
    expect(hr.body.people.length).toBeGreaterThanOrEqual(3);
    expect(hr.body.people[0]).toEqual(expect.objectContaining({ employeeId: expect.any(String), name: expect.any(String) }));
    expect(JSON.stringify(hr.body)).not.toMatch(/sss|birth|salary/i);
    const mgr = await api("GET", "/v1/org/chart", "manager");
    expect(mgr.body.people.map((p: any) => p.employeeId).sort()).toEqual([managerEmp, reportEmp].sort());
  });
});

describe("import over HTTP", () => {
  // the org test above adds a second company, so an unaffiliated HR Admin has to say which one a row belongs to
  const header = "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,company_code";
  const row = (i: number, tag: string) => `Imp${i},Person${tag}${i}${"x".repeat(60)},1990-01-1${i % 9},F,imp${i}.${tag}@example.test,2024-02-01,regular,MAIN`;

  it("takes a CSV in the body, reports a dry run, then imports; a large file fits", async () => {
    const tag = "h" + Date.now().toString(36);
    const csv = [header, ...Array.from({ length: 700 }, (_, i) => row(i + 1, tag))].join("\n");
    expect(csv.length).toBeGreaterThan(100_000); // bigger than a default JSON body limit
    const dry = await api("POST", "/v1/employees/import", "hr_admin", { csv, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body, JSON.stringify(dry.body.rows?.slice(0, 2))).toMatchObject({ dryRun: true, total: 700, imported: 700, rejected: 0 });
    const real = await api("POST", "/v1/employees/import", "hr_admin", { csv });
    expect(real.body).toMatchObject({ dryRun: false, imported: 700 });
    expect((await api("POST", "/v1/employees/import", "employee", { csv })).status).toBe(403);
    expect((await api("POST", "/v1/employees/import", "hr_admin", { csv: 5 })).status).toBe(400);
    expect((await api("POST", "/v1/employees/import", "hr_admin", { csv: "a,b\n1,2", dryRun: true })).body.code).toBe("bad_file");
  }, 120_000);
});

describe("ids", () => {
  it("malformed and unknown ids are 404", async () => {
    expect((await api("GET", "/v1/employees/not-a-uuid", "hr_admin")).status).toBe(404);
    expect((await api("GET", `/v1/employees/${randomUUID()}`, "hr_admin")).status).toBe(404);
    expect((await ctx.http("GET", "/v1/employees")).status).toBe(401);
  });
});
