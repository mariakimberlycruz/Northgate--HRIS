import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";

// 201 file, Slice 2 (D269): each employee's checklist, HR verification, requests, and the employee's own uploads.
//   F201-10 the checklist lists every required type with a status: missing, uploaded, verified, expiring or expired
//   F201-11 completion percentage = verified (or verified and expiring) required items / required items
//   F201-12 HR verifies a document; who and when is recorded and audited; a new version needs verifying again; nobody verifies their own
//   F201-13 HR requests a document; the employee sees the request and uploads it themself; it counts only after HR verifies it
//   F201-14 the employee cannot upload without an open request of their own, nor for someone else, nor verify
//   F201-15 HR finds incomplete files: a list of employees with their completion, filterable to the incomplete ones
//   F201-16 who sees a checklist: the employee and HR; not the manager or other staff; not another company
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let tokB: string;
let empId: string;
let hrEmpId: string;
let otherEmpId: string;

const pdf = (tag = "x") => Buffer.from(`%PDF-1.4\n% fake ${tag}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const file = (tag = "x") => ({ contentType: "application/pdf", filename: `${tag}.pdf`, contentBase64: pdf(tag).toString("base64") });
const upload = (token: string, employeeId: string, docType: string, over: Record<string, unknown> = {}) =>
  ctx.http("POST", `/v1/employees/${employeeId}/documents`, { token, body: { docType, title: docType, ...file(docType), ...over } });
const checklist = (token: string, employeeId: string) => ctx.http("GET", `/v1/employees/${employeeId}/file201`, { token });
const item = async (code: string, employeeId = empId) => ((await checklist(tok["hr_admin"]!, employeeId)).body.items as Array<Record<string, any>>).find((i) => i["code"] === code)!;
const manilaDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(ctx.clock.now().getTime() + offsetDays * 86_400_000));
const verify = (token: string, documentId: string) => ctx.http("POST", `/v1/documents/${documentId}/verify`, { token, body: {} });

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201c", { seatLimit: 50 });
  B = await ctx.newTenant("f201d", { seatLimit: 10 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ["hr_admin", "manager", "employee", "payroll_officer", "auditor"]) {
    const u = await ctx.addUser(A, role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
  tokB = (await ctx.signIn(B, B.owner)).accessToken;
  const mk = async (over: Record<string, unknown>) => (await ctx.http("POST", "/v1/employees", { token: tok["owner"]!, body: employeeInput(over) })).body.id as string;
  const mgr = await mk({ userId: uid["manager"] });
  empId = await mk({ userId: uid["employee"], managerEmployeeId: mgr });
  hrEmpId = await mk({ userId: uid["hr_admin"] });
  otherEmpId = await mk({ userId: uid["payroll_officer"] });
});
afterAll(() => ctx.close());

describe("F201-10/11 the checklist and completion", () => {
  it("starts with every required type missing and 0% complete", async () => {
    const res = await checklist(tok["hr_admin"]!, empId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ employeeId: empId, required: 16, complete: 0, percent: 0 });
    const req = (res.body.items as Array<Record<string, any>>).filter((i) => i["required"]);
    expect(req).toHaveLength(16);
    for (const i of req) expect(i["status"]).toBe("missing");
    // grouped by Part A order: hiring first
    expect(res.body.items[0]).toMatchObject({ category: "hiring" });
  });

  it("an uploaded document is 'uploaded' and does not count until verified", async () => {
    const up = await upload(tok["hr_admin"]!, empId, "contract");
    expect(up.status).toBe(201);
    expect(await item("contract")).toMatchObject({ status: "uploaded", documentId: up.body.id, verifiedAt: null });
    expect((await checklist(tok["hr_admin"]!, empId)).body).toMatchObject({ complete: 0, percent: 0 });
    expect((await verify(tok["hr_admin"]!, up.body.id)).status).toBe(200);
    expect(await item("contract")).toMatchObject({ status: "verified" });
    expect((await checklist(tok["hr_admin"]!, empId)).body).toMatchObject({ complete: 1, percent: 6 }); // 1 of 16
  });

  it("dates decide expiring (within 30 days) and expired; expired does not count", async () => {
    const soon = await upload(tok["hr_admin"]!, empId, "id_copy", { expiresOn: manilaDate(10) });
    await verify(tok["hr_admin"]!, soon.body.id);
    expect(await item("id_copy")).toMatchObject({ status: "expiring", expiresOn: manilaDate(10) });
    const old = await upload(tok["hr_admin"]!, empId, "nbi_clearance", { expiresOn: manilaDate(-1) });
    await verify(tok["hr_admin"]!, old.body.id);
    expect(await item("nbi_clearance")).toMatchObject({ status: "expired" });
    expect((await checklist(tok["hr_admin"]!, empId)).body).toMatchObject({ complete: 2 }); // contract + expiring ID
  });

  it("an optional type with a document is listed, but never counts toward completion", async () => {
    await upload(tok["hr_admin"]!, empId, "exit_interview");
    const i = await item("exit_interview");
    expect(i).toMatchObject({ required: false, status: "uploaded" });
    expect((await checklist(tok["hr_admin"]!, empId)).body.required).toBe(16);
  });
});

describe("F201-12 verification", () => {
  it("records who verified and when, audited with identifiers only", async () => {
    const up = await upload(tok["hr_admin"]!, empId, "job_offer");
    const res = await verify(tok["owner"]!, up.body.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: up.body.id, verifiedVersion: 1 });
    const i = await item("job_offer");
    expect(i["verifiedAt"]).toBeTruthy();
    expect(i["verifiedByName"]).toBeTruthy();
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action='document.verify' AND entity_id=$2`, [A.tenantId, up.body.id])).rows[0];
    expect(audit.after).toMatchObject({ employeeId: empId, docType: "job_offer", version: 1 });
  });

  it("a new version must be verified again", async () => {
    const id = (await item("job_offer"))["documentId"];
    const v2 = await ctx.http("POST", `/v1/documents/${id}/versions`, { token: tok["hr_admin"]!, body: file("v2") });
    expect(v2.status).toBe(201);
    expect(await item("job_offer")).toMatchObject({ status: "uploaded", currentVersion: 2 });
    await verify(tok["hr_admin"]!, id);
    expect(await item("job_offer")).toMatchObject({ status: "verified" });
  });

  it("nobody verifies a document in their own file, and roles without file201.manage cannot verify", async () => {
    const own = await upload(tok["owner"]!, hrEmpId, "contract");
    expect((await verify(tok["hr_admin"]!, own.body.id)).status).toBe(403);
    const up = await upload(tok["hr_admin"]!, empId, "job_description");
    for (const role of ["manager", "employee", "payroll_officer", "auditor"]) expect((await verify(tok[role]!, up.body.id)).status, role).toBe(403);
    expect((await verify(tokB, up.body.id)).status).toBe(404);
  });
});

describe("F201-13/14 requests and the employee's own uploads", () => {
  let requestId: string;

  it("HR requests a document; the employee sees it as requested", async () => {
    const t = (await ctx.http("GET", "/v1/document-types", { token: tok["hr_admin"]! })).body.documentTypes.find((x: any) => x.code === "psa_birth_certificate");
    const res = await ctx.http("POST", `/v1/employees/${empId}/document-requests`, { token: tok["hr_admin"]!, body: { documentTypeId: t.id, note: "Please upload your PSA copy", dueOn: manilaDate(14) } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    requestId = res.body.id;
    expect((await ctx.http("POST", `/v1/employees/${empId}/document-requests`, { token: tok["hr_admin"]!, body: { documentTypeId: t.id } })).status).toBe(409); // one open request per type
    const mine = await ctx.http("GET", `/v1/employees/${empId}/document-requests`, { token: tok["employee"]! });
    expect(mine.status).toBe(200);
    expect(mine.body.requests).toEqual([expect.objectContaining({ id: requestId, documentTypeCode: "psa_birth_certificate", status: "open", note: "Please upload your PSA copy" })]);
    const i = await item("psa_birth_certificate");
    expect(i).toMatchObject({ status: "missing", requestId });
  });

  it("the employee uploads against the request; it is 'uploaded' until HR verifies it", async () => {
    const res = await ctx.http("POST", `/v1/document-requests/${requestId}/upload`, { token: tok["employee"]!, body: { ...file("psa"), title: "My PSA" } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ docType: "psa_birth_certificate", scanStatus: "clean" });
    const reqs = (await ctx.http("GET", `/v1/employees/${empId}/document-requests`, { token: tok["employee"]! })).body.requests;
    expect(reqs[0]).toMatchObject({ status: "fulfilled", documentId: res.body.id });
    expect(await item("psa_birth_certificate")).toMatchObject({ status: "uploaded", documentId: res.body.id });
    expect((await verify(tok["employee"]!, res.body.id)).status).toBe(403);
    expect((await verify(tok["hr_admin"]!, res.body.id)).status).toBe(200);
    expect(await item("psa_birth_certificate")).toMatchObject({ status: "verified" });
    // a fulfilled request cannot be used again
    expect((await ctx.http("POST", `/v1/document-requests/${requestId}/upload`, { token: tok["employee"]!, body: file("again") })).status).toBe(409);
  });

  it("refuses an upload by someone else, for a cancelled request, malware, and the general upload for employees", async () => {
    const t = (await ctx.http("GET", "/v1/document-types", { token: tok["hr_admin"]! })).body.documentTypes.find((x: any) => x.code === "emergency_contact");
    const r = (await ctx.http("POST", `/v1/employees/${empId}/document-requests`, { token: tok["hr_admin"]!, body: { documentTypeId: t.id } })).body.id;
    expect((await ctx.http("POST", `/v1/document-requests/${r}/upload`, { token: tok["payroll_officer"]!, body: file() })).status).toBe(403);
    expect((await ctx.http("POST", `/v1/document-requests/${r}/upload`, { token: tok["manager"]!, body: file() })).status).toBe(403);
    expect((await ctx.http("POST", `/v1/document-requests/${r}/upload`, { token: tokB, body: file() })).status).toBe(404);
    const bad = await ctx.http("POST", `/v1/document-requests/${r}/upload`, { token: tok["employee"]!, body: { ...file(), contentBase64: pdf("EICAR-TEST").toString("base64") } });
    expect(bad.status).toBe(422);
    expect((await ctx.http("POST", `/v1/document-requests/${r}/cancel`, { token: tok["employee"]! })).status).toBe(403);
    expect((await ctx.http("POST", `/v1/document-requests/${r}/cancel`, { token: tok["hr_admin"]! })).status).toBe(200);
    expect((await ctx.http("POST", `/v1/document-requests/${r}/upload`, { token: tok["employee"]!, body: file() })).status).toBe(409);
    // without a request, the employee still cannot file into their own record
    expect((await upload(tok["employee"]!, empId, "emergency_contact")).status).toBe(403);
  });

  it("only HR requests documents", async () => {
    const t = (await ctx.http("GET", "/v1/document-types", { token: tok["hr_admin"]! })).body.documentTypes[0];
    for (const role of ["manager", "employee", "payroll_officer", "auditor"]) {
      expect((await ctx.http("POST", `/v1/employees/${empId}/document-requests`, { token: tok[role]!, body: { documentTypeId: t.id } })).status, role).toBe(403);
    }
  });
});

describe("F201-15 finding incomplete files", () => {
  it("lists employees with their completion, and filters to the incomplete ones", async () => {
    const res = await ctx.http("GET", "/v1/file201/employees", { token: tok["hr_admin"]! });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const mine = res.body.items.find((x: any) => x.employeeId === empId);
    expect(mine).toMatchObject({ required: 16, complete: 4, percent: 25 }); // contract, ID (expiring), job offer, PSA
    expect(mine.employeeNo).toBeTruthy();
    // make one file complete: verify every required type for otherEmpId
    const lines = ((await checklist(tok["hr_admin"]!, otherEmpId)).body.items as Array<Record<string, any>>).filter((i) => i["required"]);
    for (const l of lines) await verify(tok["hr_admin"]!, (await upload(tok["hr_admin"]!, otherEmpId, l["code"])).body.id);
    expect((await checklist(tok["hr_admin"]!, otherEmpId)).body).toMatchObject({ complete: 16, percent: 100 });
    const incomplete = (await ctx.http("GET", "/v1/file201/employees?incomplete=true", { token: tok["hr_admin"]! })).body.items.map((x: any) => x.employeeId);
    expect(incomplete).toContain(empId);
    expect(incomplete).not.toContain(otherEmpId);
    for (const role of ["manager", "employee", "payroll_officer", "auditor"]) expect((await ctx.http("GET", "/v1/file201/employees", { token: tok[role]! })).status, role).toBe(403);
    expect((await ctx.http("GET", "/v1/file201/employees", { token: tokB })).body.items.map((x: any) => x.employeeId)).not.toContain(empId);
  });
});

describe("F201-16 who sees a checklist", () => {
  it("the employee and HR; not the manager, other staff, or another company", async () => {
    expect((await checklist(tok["employee"]!, empId)).status).toBe(200);
    expect((await checklist(tok["owner"]!, empId)).status).toBe(200);
    for (const role of ["manager", "payroll_officer", "auditor"]) expect((await checklist(tok[role]!, empId)).status, role).toBe(403);
    expect((await checklist(tokB, empId)).status).toBe(404);
    expect((await ctx.http("GET", `/v1/employees/${empId}/document-requests`, { token: tok["manager"]! })).status).toBe(403);
  });
});
