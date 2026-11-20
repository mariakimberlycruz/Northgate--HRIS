import { renderPdf } from "@northgate/platform-pdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { BANK, compensationInput, employeeInput, PAGIBIG, PHILHEALTH, SSS, TIN } from "./hr-helpers";
import { pdfText } from "./pdf-text";

// 201 file, Slice 5 (D269): the printable 201 file, one PDF.
//   F201-40 HR exports one PDF: an index page, then the documents in category order; PDFs merged, images as pages, others listed
//   F201-41 every page carries a watermark with who exported it and when
//   F201-42 a reason is required; the export is audited with counts and ids, and every document included is logged as read
//   F201-43 sensitive categories can be left out; categories the exporter may not open are always left out
//   F201-44 government numbers never appear (index says only whether each is on file); no bank details; the file name holds no number
//   F201-45 only those who manage the 201 file export it: not the employee (open question for counsel), manager, payroll; another company 404
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let tokB: string;
let empId: string;
let empNo: string;
let medicalId: string;
let ndaPdfId: string;

const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]);
const realPdf = (text: string) =>
  renderPdf({ branding: { legalName: "Fake Co", primaryColor: "#0F1B33" }, title: text, date: new Date("2026-01-01T00:00:00Z"), blocks: [{ type: "paragraph", text }] });
const upload = async (employeeId: string, docType: string, contentType: string, bytes: Uint8Array, filename: string) => {
  const r = await ctx.http("POST", `/v1/employees/${employeeId}/documents`, { token: tok["hr_admin"]!, body: { docType, title: `${docType} title`, contentType, filename, contentBase64: Buffer.from(bytes).toString("base64") } });
  if (r.status !== 201) throw new Error(`${docType} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
};
const exportFile = (who: string, body: Record<string, unknown> = { reason: "Labor inspection" }, token = tok[who]!) =>
  fetch(`${ctx.baseUrl}/v1/employees/${empId}/file201/export`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201h", { seatLimit: 50 });
  B = await ctx.newTenant("f201i", { seatLimit: 10 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ["hr_admin", "employee", "manager", "payroll_officer", "auditor"]) {
    const u = await ctx.addUser(A, role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
  tokB = (await ctx.signIn(B, B.owner)).accessToken;
  const mgr = (await ctx.http("POST", "/v1/employees", { token: tok["owner"]!, body: employeeInput({ userId: uid["manager"] }) })).body.id;
  const emp = (await ctx.http("POST", "/v1/employees", { token: tok["owner"]!, body: employeeInput({ userId: uid["employee"], managerEmployeeId: mgr, sssNo: SSS, tin: TIN, philhealthNo: PHILHEALTH, pagibigNo: PAGIBIG }) })).body;
  empId = emp.id;
  empNo = emp.employeeNo;
  const comp = await ctx.http("POST", `/v1/employees/${empId}/compensation`, { token: tok["owner"]!, body: compensationInput() });
  if (comp.status >= 300) throw new Error(`compensation ${comp.status} ${JSON.stringify(comp.body)}`);
  ndaPdfId = await upload(empId, "contract", "application/pdf", await realPdf("CONTRACT-PAGE-TEXT"), "contract.pdf");
  await ctx.http("POST", `/v1/documents/${ndaPdfId}/verify`, { token: tok["owner"]!, body: {} });
  await upload(empId, "id_copy", "image/png", PNG_1PX, "id.png");
  medicalId = await upload(empId, "medical", "application/pdf", await realPdf("MEDICAL-PAGE-TEXT"), "medical.pdf");
  await upload(empId, "handbook_acknowledgement", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", DOCX, "handbook.docx");
});
afterAll(() => ctx.close());

describe("F201-40/41/44 the PDF", () => {
  let bytes: Buffer;
  let text: string;
  let res: Response;

  beforeAll(async () => {
    res = await exportFile("hr_admin");
    bytes = Buffer.from(await res.arrayBuffer());
    text = pdfText(bytes);
  });

  it("is one PDF with a safe file name", () => {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const cd = res.headers.get("content-disposition")!;
    expect(cd).toBe(`attachment; filename="201-file-${empNo}.pdf"`);
  });

  it("opens with an index in category order, then the merged documents", () => {
    expect(text).toContain("201 File");
    expect(text).toContain(empNo);
    const order = ["Signed employment contract", "Valid government-issued ID (copy)", "Pre-employment medical or fit-to-work certificate", "Signed handbook and policy acknowledgements"].map((n) => text.indexOf(n));
    for (const i of order) expect(i).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // the contract's and the medical certificate's own pages are in the file, after the index
    expect(text.indexOf("CONTRACT-PAGE-TEXT")).toBeGreaterThan(text.indexOf("Signed handbook"));
    expect(text).toContain("MEDICAL-PAGE-TEXT");
    // a Word file cannot be merged: it is listed as such
    expect(text).toMatch(/not merged/i);
    // the checklist's statuses are on the index
    expect(text).toMatch(/Verified/);
    expect(text).toMatch(/Missing/);
  });

  it("watermarks every page with the exporter and the time", () => {
    const pages = (bytes.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(4); // index + contract + ID image + medical
    const marks = (text.match(/Exported by hr_admin user/g) ?? []).length;
    expect(marks).toBeGreaterThanOrEqual(pages);
    expect(text).toMatch(/CONFIDENTIAL/);
  });

  it("shows no government number or bank detail, only whether each number is on file", () => {
    for (const n of [SSS, TIN, PHILHEALTH, PAGIBIG]) {
      expect(text).not.toContain(n);
      expect(text).not.toContain(n.replace(/\D/g, ""));
    }
    expect(text).toMatch(/SSS number\s*On file/i);
    expect(text).not.toContain(BANK);
  });
});

describe("F201-42 reason and log", () => {
  it("needs a reason, and is audited with counts; each included document is logged as read", async () => {
    expect((await exportFile("hr_admin", {})).status).toBe(400);
    const r = await exportFile("hr_admin", { reason: "Audit by DOLE inspector" });
    expect(r.status).toBe(200);
    const audit = (await ctx.admin.query(`SELECT after, reason FROM audit_log WHERE tenant_id=$1 AND action='file201.export' ORDER BY created_at DESC LIMIT 1`, [A.tenantId])).rows[0];
    expect(audit.reason).toBe("Audit by DOLE inspector");
    expect(audit.after).toMatchObject({ employeeId: empId, documents: 4, merged: 3, notMerged: 1, excludeSensitive: false });
    const reads = (await ctx.admin.query(`SELECT entity_id FROM access_log WHERE tenant_id=$1 AND entity='document' AND reason=$2`, [A.tenantId, "201 file export: Audit by DOLE inspector"])).rows.map((x) => x.entity_id);
    expect(reads).toContain(medicalId);
    expect(reads).toHaveLength(4);
  });
});

describe("F201-43 leaving out sensitive categories", () => {
  it("excludeSensitive leaves out medical and government-ID documents and says so on the index", async () => {
    const r = await exportFile("hr_admin", { reason: "Copy for the new branch manager", excludeSensitive: true });
    const text = pdfText(Buffer.from(await r.arrayBuffer()));
    expect(text).not.toContain("MEDICAL-PAGE-TEXT");
    expect(text).toContain("CONTRACT-PAGE-TEXT");
    expect(text).toMatch(/left out/i);
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action='file201.export' ORDER BY created_at DESC LIMIT 1`, [A.tenantId])).rows[0];
    expect(audit.after).toMatchObject({ excludeSensitive: true, documents: 2 });
  });

  it("a category the exporter may not open is always left out", async () => {
    expect((await ctx.http("PUT", "/v1/file201/category-access", { token: tok["owner"]!, body: { category: "medical", roles: ["owner"] } })).status).toBe(200);
    const text = pdfText(Buffer.from(await (await exportFile("hr_admin")).arrayBuffer()));
    expect(text).not.toContain("MEDICAL-PAGE-TEXT");
    const owners = pdfText(Buffer.from(await (await exportFile("owner")).arrayBuffer()));
    expect(owners).toContain("MEDICAL-PAGE-TEXT");
    await ctx.http("PUT", "/v1/file201/category-access", { token: tok["owner"]!, body: { category: "medical", roles: ["owner", "hr_admin"] } });
  });
});

describe("F201-45 who may export", () => {
  it("not the employee, manager, payroll or auditor; another company gets 404", async () => {
    for (const role of ["employee", "manager", "payroll_officer", "auditor"]) expect((await exportFile(role)).status, role).toBe(403);
    expect((await exportFile("x", { reason: "x" }, tokB)).status).toBe(404);
  });
});
