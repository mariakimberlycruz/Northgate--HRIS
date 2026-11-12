import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// 13b-1: the screens hide what a role cannot do, but the API is what decides. Every call the people and organization screens make is tried
// here by a person who should not be able to make it, and must be refused by the server (403 or 404), with nothing changed. Synthetic data.
let ctx: TestContext;
let T: TestTenant;
let ownerTok: string;
let target: string;
let deptId: string;
let docId: string;
const tok: Record<string, string> = {};
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n").toString("base64");
const as = (who: string, method: string, path: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const refused = (r: { status: number }) => expect([403, 404], `status ${r.status}`).toContain(r.status);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("authz-people", { seatLimit: 30 });
  ownerTok = (await ctx.signIn(T, T.owner)).accessToken;
  for (const role of ["employee", "manager", "hr_admin", "payroll_officer", "payroll_approver", "auditor"]) tok[role] = (await ctx.signIn(T, await ctx.addUser(T, role))).accessToken;
  const owner = (m: string, p: string, b?: unknown) => ctx.http(m, p, { token: ownerTok, ...(b !== undefined ? { body: b } : {}) });
  const company = (await owner("POST", "/v1/org/companies", { code: "ACME", name: "Acme" })).body.id;
  deptId = (await owner("POST", "/v1/org/departments", { code: "OPS", name: "Operations", companyId: company })).body.id;
  target = (await owner("POST", "/v1/employees", { firstName: "Tess", lastName: "Ong", birthDate: "1990-01-01", sex: "F", emailWork: "tess.ong@authz.test", dateHired: "2024-01-01", employmentType: "regular", sssNo: "33-1234567-8" })).body.id;
  await owner("POST", `/v1/employees/${target}/compensation`, { effectiveFrom: "2024-01-01", payBasis: "monthly", basicRate: "25000", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "Hire", bankAccount: "123456789" });
  docId = (await owner("POST", `/v1/employees/${target}/documents`, { docType: "contract", title: "Contract", contentType: "application/pdf", filename: "c.pdf", contentBase64: PDF })).body.id;
});
afterAll(() => ctx.close());

const writes = (): Array<[string, string, unknown]> => [
  ["POST", "/v1/employees", { firstName: "X", lastName: "Y", birthDate: "1990-01-01", sex: "F", emailWork: "x.y@authz.test", dateHired: "2024-01-01", employmentType: "regular" }],
  ["PATCH", `/v1/employees/${target}`, { mobile: "+63 917 000 0000" }],
  ["POST", `/v1/employees/${target}/events`, { eventType: "transfer", effectiveFrom: "2025-01-01", reason: "x", departmentId: deptId }],
  ["POST", `/v1/employees/${target}/events`, { eventType: "separation", effectiveFrom: "2025-01-01", reason: "x" }],
  ["POST", "/v1/employees/import", { csv: "first_name\nA\n", dryRun: true }],
  ["POST", `/v1/employees/${target}/documents`, { docType: "contract", title: "T", contentType: "application/pdf", filename: "c.pdf", contentBase64: PDF }],
  ["POST", `/v1/documents/${docId}/versions`, { contentType: "application/pdf", filename: "c.pdf", contentBase64: PDF }],
  ["POST", "/v1/org/companies", { code: "ZZ", name: "Z" }],
  ["POST", "/v1/org/departments", { code: "ZZ", name: "Z" }],
  ["POST", "/v1/org/positions", { code: "ZZ", title: "Z" }],
  ["PATCH", `/v1/org/departments/${deptId}`, { name: "Renamed" }],
];

describe("who may not change people or the organization", () => {
  for (const who of ["employee", "manager", "payroll_officer", "payroll_approver", "auditor"]) {
    it(`${who} is refused every write`, async () => {
      for (const [m, p, b] of writes()) refused(await as(who, m, p, b));
    });
  }
  it("a refusal never doubles as a validator: a malformed body from someone with no right gets 403, not a list of what is wrong", async () => {
    for (const who of ["employee", "manager", "payroll_officer", "auditor"]) {
      expect((await as(who, "POST", "/v1/employees", { firstName: "X" })).status, who).toBe(403);
      expect((await as(who, "POST", "/v1/employees/import", { csv: "first_name,x", dryRun: true })).status, who).toBe(403);
    }
  });
  it("HR admin, who may manage people, may read the compensation history (no amounts) but not change it", async () => {
    const h = await as("hr_admin", "GET", `/v1/employees/${target}/compensation`);
    expect(h.status).toBe(200);
    expect(JSON.stringify(h.body)).not.toMatch(/25000|123456789/);
    refused(await as("hr_admin", "POST", `/v1/employees/${target}/compensation`, { effectiveFrom: "2025-01-01", payBasis: "monthly", basicRate: "99999", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "x" }));
  });
  it("nothing was changed by any of those attempts", async () => {
    const e = (await ctx.admin.query(`SELECT mobile, status FROM employee WHERE id = $1`, [target])).rows[0];
    expect(e.mobile).toBeNull();
    expect(e.status).toBe("active");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1`, [T.tenantId])).rows[0].n).toBe(1);
    expect((await ctx.admin.query(`SELECT name FROM department WHERE id = $1`, [deptId])).rows[0].name).toBe("Operations");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee_compensation WHERE employee_id = $1`, [target])).rows[0].n).toBe(1);
  });
});

describe("who may not read hidden details or other people's records", () => {
  it("an employee or a manager cannot reveal another person's hidden details, read their compensation or documents, or ask for a download", async () => {
    for (const who of ["employee", "manager"]) {
      refused(await as(who, "POST", `/v1/employees/${target}/reveal`, { fields: ["sss_no"], reason: "just looking around" }));
      refused(await as(who, "GET", `/v1/employees/${target}/compensation`));
      refused(await as(who, "GET", `/v1/employees/${target}/documents`));
      refused(await as(who, "GET", `/v1/documents/${docId}`));
      refused(await as(who, "POST", `/v1/documents/${docId}/download-link`, { reason: "just looking around" }));
    }
  });
  it("the people list shows an employee only what their role allows", async () => {
    const r = await as("employee", "GET", "/v1/employees?limit=50");
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: any) => x.id)).not.toContain(target);
  });
  it("revealing without a reason is refused even for someone who may read, and the attempt asks for the reason, not the value", async () => {
    const r = await ctx.http("POST", `/v1/employees/${target}/reveal`, { token: ownerTok, body: { fields: ["salary"] } });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toContain("25000");
  });
  it("hidden details are masked in every read that is not a reveal", async () => {
    for (const path of [`/v1/employees/${target}`, "/v1/employees?limit=5", `/v1/employees/${target}/compensation`]) {
      const r = await ctx.http("GET", path, { token: ownerTok });
      expect(JSON.stringify(r.body), path).not.toMatch(/3312345678|33-1234567-8|25000|123456789/);
    }
  });
  it("an auditor may read people but not reveal anything hidden", async () => {
    expect((await as("auditor", "GET", `/v1/employees/${target}`)).status).toBe(200);
    refused(await as("auditor", "POST", `/v1/employees/${target}/reveal`, { fields: ["salary"], reason: "audit sample" }));
    const h = await as("auditor", "GET", `/v1/employees/${target}/compensation`);
    expect(JSON.stringify(h.body)).not.toMatch(/25000|123456789/); // the history carries no amounts
  });
});
