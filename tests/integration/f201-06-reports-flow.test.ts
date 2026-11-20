import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";
import { pdfText } from "./pdf-text";

// 201 file, Slice 6 (D269): reports, and the main flow end to end.
//   F201-50 completeness by company, branch and department: people, complete files, average completion
//   F201-51 expired, expiring and missing documents: one row per person and type, filterable by status
//   F201-52 reports are for those who manage the 201 file only; another company's people never appear
//   F201-53 the main flow: hire -> checklist -> HR requests -> the employee uploads -> HR verifies -> export includes it
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let tokB: string;
let deptOps: string;
let deptFin: string;
let opsEmp: string;
let finEmp: string;
let bEmp: string;

const manilaDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(ctx.clock.now().getTime() + offsetDays * 86_400_000));
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const file = (tag: string) => ({ contentType: "application/pdf", filename: `${tag}.pdf`, contentBase64: pdf(tag).toString("base64") });
const upload = async (token: string, employeeId: string, code: string, over: Record<string, unknown> = {}) =>
  (await ctx.http("POST", `/v1/employees/${employeeId}/documents`, { token, body: { docType: code, title: code, ...file(code), ...over } })).body.id as string;
const verify = (id: string) => ctx.http("POST", `/v1/documents/${id}/verify`, { token: tok["hr_admin"]!, body: {} });

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201j", { seatLimit: 50 });
  B = await ctx.newTenant("f201k", { seatLimit: 10 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ["hr_admin", "employee", "manager", "payroll_officer", "auditor"]) {
    const u = await ctx.addUser(A, role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
  tokB = (await ctx.signIn(B, B.owner)).accessToken;
  const dept = async (code: string, name: string) => (await ctx.http("POST", "/v1/org/departments", { token: tok["owner"]!, body: { code, name } })).body.id as string;
  deptOps = await dept("OPS", "Operations");
  deptFin = await dept("FIN", "Finance");
  const mk = async (token: string, over: Record<string, unknown>) => (await ctx.http("POST", "/v1/employees", { token, body: employeeInput(over) })).body.id as string;
  opsEmp = await mk(tok["owner"]!, { departmentId: deptOps });
  finEmp = await mk(tok["owner"]!, { departmentId: deptFin });
  bEmp = await mk(tokB, {});
  // finance: everything required verified; operations: one verified, one expired, one expiring
  const req = ((await ctx.http("GET", `/v1/employees/${finEmp}/file201`, { token: tok["hr_admin"]! })).body.items as Array<Record<string, any>>).filter((i) => i["required"]);
  for (const i of req) await verify(await upload(tok["hr_admin"]!, finEmp, i["code"]));
  await verify(await upload(tok["hr_admin"]!, opsEmp, "contract"));
  await verify(await upload(tok["hr_admin"]!, opsEmp, "nbi_clearance", { expiresOn: manilaDate(-3) }));
  await verify(await upload(tok["hr_admin"]!, opsEmp, "id_copy", { expiresOn: manilaDate(20) }));
});
afterAll(() => ctx.close());

describe("F201-50 completeness", () => {
  it("by department", async () => {
    const res = await ctx.http("GET", "/v1/file201/reports/completeness?groupBy=department", { token: tok["hr_admin"]! });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const by = Object.fromEntries((res.body.rows as Array<Record<string, any>>).map((r) => [r["groupName"], r]));
    expect(by["Finance"]).toMatchObject({ employees: 1, completeFiles: 1, averagePercent: 100 });
    expect(by["Operations"]).toMatchObject({ employees: 1, completeFiles: 0, averagePercent: 12 }); // 2 of 16 (contract, expiring ID)
  });

  it("by company and by branch (people with no branch are grouped as such)", async () => {
    const co = await ctx.http("GET", "/v1/file201/reports/completeness?groupBy=company", { token: tok["hr_admin"]! });
    expect(co.status).toBe(200);
    expect(co.body.rows).toHaveLength(1);
    expect(co.body.rows[0]).toMatchObject({ employees: 2, completeFiles: 1 });
    const br = await ctx.http("GET", "/v1/file201/reports/completeness?groupBy=branch", { token: tok["hr_admin"]! });
    expect(br.status).toBe(200);
    expect(br.body.rows[0]).toMatchObject({ groupId: null, groupName: "No branch", employees: 2 });
    expect((await ctx.http("GET", "/v1/file201/reports/completeness?groupBy=planet", { token: tok["hr_admin"]! })).status).toBe(400);
  });
});

describe("F201-51 gaps", () => {
  it("lists expired, expiring and missing documents per person, and filters by status", async () => {
    const res = await ctx.http("GET", "/v1/file201/reports/gaps", { token: tok["hr_admin"]! });
    expect(res.status).toBe(200);
    const ops = (res.body.rows as Array<Record<string, any>>).filter((r) => r["employeeId"] === opsEmp);
    expect(ops.find((r) => r["code"] === "nbi_clearance")).toMatchObject({ status: "expired", expiresOn: manilaDate(-3), documentTypeName: "NBI clearance" });
    expect(ops.find((r) => r["code"] === "id_copy")).toMatchObject({ status: "expiring" });
    expect(ops.filter((r) => r["status"] === "missing")).toHaveLength(13);
    expect((res.body.rows as Array<Record<string, any>>).some((r) => r["employeeId"] === finEmp)).toBe(false);
    const expired = await ctx.http("GET", "/v1/file201/reports/gaps?status=expired", { token: tok["hr_admin"]! });
    expect((expired.body.rows as Array<Record<string, any>>).map((r) => r["status"])).toEqual(["expired"]);
    expect((await ctx.http("GET", "/v1/file201/reports/gaps?status=lost", { token: tok["hr_admin"]! })).status).toBe(400);
  });
});

describe("F201-52 report access", () => {
  it("refuses roles that do not manage the 201 file; another company sees only its own people", async () => {
    for (const role of ["employee", "manager", "payroll_officer", "auditor"]) {
      expect((await ctx.http("GET", "/v1/file201/reports/completeness?groupBy=department", { token: tok[role]! })).status, role).toBe(403);
      expect((await ctx.http("GET", "/v1/file201/reports/gaps", { token: tok[role]! })).status, role).toBe(403);
    }
    const b = await ctx.http("GET", "/v1/file201/reports/gaps", { token: tokB });
    const ids = new Set((b.body.rows as Array<Record<string, any>>).map((r) => r["employeeId"]));
    expect(ids.has(opsEmp)).toBe(false);
    expect(ids.has(bEmp)).toBe(true);
  });
});

describe("F201-53 the main flow", () => {
  it("hire, checklist, request, the employee's upload, verification, export", async () => {
    // hire
    const hired = await ctx.http("POST", "/v1/employees", { token: tok["hr_admin"]!, body: employeeInput({ userId: uid["employee"], dateHired: manilaDate(0) }) });
    expect(hired.status).toBe(201);
    const id = hired.body.id as string;
    // the checklist appears, all missing
    const first = await ctx.http("GET", `/v1/employees/${id}/file201`, { token: tok["hr_admin"]! });
    expect(first.body).toMatchObject({ required: 16, complete: 0 });
    // HR asks for the emergency contact form
    const type = (await ctx.http("GET", "/v1/document-types", { token: tok["hr_admin"]! })).body.documentTypes.find((t: any) => t.code === "emergency_contact");
    const req = await ctx.http("POST", `/v1/employees/${id}/document-requests`, { token: tok["hr_admin"]!, body: { documentTypeId: type.id, note: "Fill in and upload" } });
    expect(req.status).toBe(201);
    // the employee sees it in their own checklist and uploads it
    const mine = await ctx.http("GET", `/v1/employees/${id}/file201`, { token: tok["employee"]! });
    expect((mine.body.items as Array<Record<string, any>>).find((i) => i["code"] === "emergency_contact")).toMatchObject({ status: "missing", requestId: req.body.id });
    const up = await ctx.http("POST", `/v1/document-requests/${req.body.id}/upload`, { token: tok["employee"]!, body: { ...file("emergency"), title: "Emergency contacts" } });
    expect(up.status).toBe(201);
    // HR verifies it
    expect((await verify(up.body.id)).status).toBe(200);
    const after = await ctx.http("GET", `/v1/employees/${id}/file201`, { token: tok["hr_admin"]! });
    expect(after.body).toMatchObject({ complete: 1 });
    expect((after.body.items as Array<Record<string, any>>).find((i) => i["code"] === "emergency_contact")).toMatchObject({ status: "verified" });
    // and the export carries it (the fake PDF cannot be merged; it is on the index)
    const ex = await fetch(`${ctx.baseUrl}/v1/employees/${id}/file201/export`, { method: "POST", headers: { authorization: `Bearer ${tok["hr_admin"]}`, "content-type": "application/json" }, body: JSON.stringify({ reason: "New hire file check" }) });
    expect(ex.status).toBe(200);
    const text = pdfText(Buffer.from(await ex.arrayBuffer()));
    expect(text).toContain("Emergency contact form");
    expect(text).toMatch(/Verified \d{4}-\d{2}-\d{2}/);
    expect(text).toContain("Not merged (unreadable)"); // the fake PDF loads but has no pages
    // a broken image (valid header, no image data) is listed the same way rather than failing the export
    await upload(tok["hr_admin"]!, id, "id_photo", { contentType: "image/png", filename: "p.png", contentBase64: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]).toString("base64") });
    const ex2 = await fetch(`${ctx.baseUrl}/v1/employees/${id}/file201/export`, { method: "POST", headers: { authorization: `Bearer ${tok["hr_admin"]}`, "content-type": "application/json" }, body: JSON.stringify({ reason: "Again" }) });
    expect(ex2.status).toBe(200);
  });
});
