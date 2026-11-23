import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { pdfText } from "./pdf-text";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";
import { docxFromBody, docxText, sampleTemplateDocx } from "@northgate/platform-documents";

// D284: certificates the company defines beyond the certificate of employment, the documents an employee must attach to ask for one, and
// certificates HR issues by uploading a file (signed elsewhere) instead of drawing one from wording. Made-up company, people and files only.
let ctx: TestContext;
let W: PayrollWorld;
const C = () => ctx.services.coe;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const pdf = (tag: string) => Buffer.from(`%PDF-1.4 ${tag} (test)`).toString("base64");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64");
const file = (requirementKey: string, tag: string) => ({ requirementKey, filename: `${tag}.pdf`, contentType: "application/pdf", contentBase64: pdf(tag) });

let clearance: string; // generated, one required and one optional document
let bir: string; // uploaded by HR

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "certtypes");
});
afterAll(() => ctx.close());

describe("certificate types the company defines (D284)", () => {
  it("HR with document.manage defines generated and uploaded types; wording is checked; employees cannot", async () => {
    const c = await C().createType(T(), W.hr, {
      name: "Certificate of Clearance", delivery: "generated", description: "For people who have left (test)",
      layout: { title: "Certificate of Clearance", body: "This certifies that {{employee_name}} has no accountabilities with {{company_name}}.", referencePrefix: "CLR" },
      requirements: [{ label: "Signed clearance form" }, { label: "Exit interview form", required: false, hint: "If you had one" }],
    });
    clearance = c.id;
    expect(c.requirements.map((r) => [r.key, r.required])).toEqual([["signed_clearance_form", true], ["exit_interview_form", false]]);
    const b = await C().createType(T(), W.hr, { name: "BIR Form 2316", delivery: "uploaded", requirements: [] });
    bir = b.id;
    await expect(C().createType(T(), W.hr, { name: "Bad", delivery: "generated", layout: { body: "Hello {{password}}" } })).rejects.toMatchObject({ status: 400 });
    await expect(C().createType(T(), W.hr, { name: "Dupes", delivery: "uploaded", requirements: [{ key: "a", label: "A" }, { key: "a", label: "B" }] })).rejects.toMatchObject({ status: 400 });
    await expect(C().createType(T(), W.hr, { name: "certificate of clearance", delivery: "uploaded" })).rejects.toMatchObject({ status: 409, code: "duplicate_name" });
    await expect(C().createType(T(), W.emp.principal, { name: "Mine", delivery: "uploaded" })).rejects.toMatchObject({ status: 403 });
  });

  it("everyone who may ask sees the active types, the certificate of employment first", async () => {
    const off = await C().createType(T(), W.hr, { name: "Retired type (test)", delivery: "uploaded", active: false });
    const forEmp = (await C().listTypes(T(), W.emp.principal)).items;
    expect(forEmp[0]).toMatchObject({ id: "coe", builtin: true });
    expect(forEmp.map((t) => t.id)).toEqual(expect.arrayContaining(["coe", clearance, bir]));
    expect(forEmp.map((t) => t.id)).not.toContain(off.id);
    expect((await C().listTypes(T(), W.hr)).items.map((t) => t.id)).toContain(off.id);
  });

  it("the certificate of employment can require documents too, set in Documents and branding", async () => {
    const coe = (await ctx.services.documentSettings.get(T(), W.hr)).coe;
    const saved = await ctx.services.documentSettings.update(T(), W.hr, { coe: { ...coe, requirements: [{ label: "Valid ID", required: false }] } });
    expect(saved.coe.requirements).toEqual([{ key: "valid_id", label: "Valid ID", hint: "", required: false }]);
    expect((await C().listTypes(T(), W.emp.principal)).items[0]!.requirements).toHaveLength(1);
  });

  it("a type is renamed and its documents changed; an existing name is refused", async () => {
    const t = (await C().listTypes(T(), W.hr)).items.find((x) => x.id === bir)!;
    const u = await C().updateType(T(), W.hr, bir, { name: "BIR Form 2316 (test)", delivery: "uploaded", requirements: [{ label: "Previous employer's 2316", required: false }], active: true, sortOrder: t.sortOrder });
    expect(u.name).toBe("BIR Form 2316 (test)");
    await expect(C().updateType(T(), W.hr, bir, { name: "Certificate of Clearance", delivery: "uploaded" })).rejects.toMatchObject({ status: 409 });
    await expect(C().updateType(T(), W.hr, "coe", { name: "x", delivery: "uploaded" })).rejects.toMatchObject({ status: 404 });
  });

  it("a preview of a generated type is drawn with sample data", async () => {
    const { bytes } = await C().previewType(T(), W.hr, { name: "Draft", delivery: "generated", layout: { title: "Service Record", body: "{{employee_name}} served {{employment_period}}." } });
    expect(pdfText(bytes)).toContain("Service Record");
  });
});

describe("asking for a certificate with documents attached (D284)", () => {
  let req: string;

  it("a required document must be attached; unknown or mismatched files are refused", async () => {
    await expect(C().request(T(), W.emp.principal, { certificateTypeId: clearance, purpose: "new employer (test)" })).rejects.toMatchObject({ status: 400, code: "missing_requirement" });
    await expect(C().request(T(), W.emp.principal, { certificateTypeId: clearance, purpose: "x", attachments: [file("signed_clearance_form", "a"), file("nope", "b")] })).rejects.toMatchObject({ status: 400, code: "unknown_requirement" });
    await expect(C().request(T(), W.emp.principal, { certificateTypeId: clearance, purpose: "x", attachments: [{ ...file("signed_clearance_form", "a"), contentType: "image/png" }] })).rejects.toMatchObject({ status: 400, code: "content_mismatch" });
    await expect(C().request(T(), W.emp.principal, { certificateTypeId: clearance, purpose: "x", includeSalary: true, attachments: [file("signed_clearance_form", "a")] })).rejects.toMatchObject({ status: 409, code: "salary_not_allowed" });
    expect(await q(`SELECT 1 FROM coe_request WHERE tenant_id = $1 AND certificate_type_id = $2`, [T(), clearance])).toHaveLength(0);
  });

  it("the files are scanned, stored encrypted, and listed on the request", async () => {
    const before = ctx.scanner.calls;
    const r = await C().request(T(), W.emp.principal, {
      certificateTypeId: clearance, purpose: "new employer (test)",
      attachments: [file("signed_clearance_form", "clearance"), { requirementKey: "exit_interview_form", filename: "exit.png", contentType: "image/png", contentBase64: png }],
    });
    req = r.id;
    expect(ctx.scanner.calls).toBe(before + 2);
    expect(r).toMatchObject({ certificateTypeId: clearance, certificateName: "Certificate of Clearance", delivery: "generated" });
    expect(r.attachments.map((a) => [a.label, a.fileName])).toEqual([["Signed clearance form", "clearance.pdf"], ["Exit interview form", "exit.png"]]);
    const [row] = await q(`SELECT storage_key FROM certificate_attachment WHERE request_id = $1 AND requirement_key = 'signed_clearance_form'`, [req]);
    expect(row.storage_key).toContain(T());
    expect(Buffer.from(await ctx.storage.get(row.storage_key)).toString("latin1")).not.toContain("%PDF");
  });

  it("HR and the person open the attached files (logged); nobody else does", async () => {
    const att = (await C().listMine(T(), W.emp.principal)).items.find((x) => x.id === req)!.attachments[0]!;
    const got = await C().downloadAttachment(T(), W.hr, att.id);
    expect(Buffer.from(got.bytes).toString()).toBe("%PDF-1.4 clearance (test)");
    expect(got.contentType).toBe("application/pdf");
    await C().downloadAttachment(T(), W.emp.principal, att.id);
    await expect(C().downloadAttachment(T(), W.emp2.principal, att.id)).rejects.toMatchObject({ status: 404 });
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'certificate_attachment' AND entity_id = $1`, [att.id]))[0].n).toBe(2);
  });

  it("issuing a generated type uses its own wording and reference prefix", async () => {
    const issued = await C().issue(T(), W.hr, req, {});
    expect(issued.referenceNo).toMatch(/^CLR-\d{8}-[0-9A-F]{6}$/);
    const text = pdfText((await C().download(T(), W.emp.principal, req)).bytes);
    expect(text).toContain("Certificate of Clearance");
    expect(text).toContain("has no accountabilities with");
  });

  it("an uploaded type is issued with HR's file, and that file is what the person downloads", async () => {
    const r = await C().request(T(), W.emp2.principal, { certificateTypeId: bir, purpose: "new employer (test)" });
    expect(r.delivery).toBe("uploaded");
    await expect(C().issue(T(), W.hr, r.id, {})).rejects.toMatchObject({ status: 400, code: "file_required" });
    const issued = await C().issue(T(), W.hr, r.id, { file: { filename: "2316.pdf", contentType: "application/pdf", contentBase64: pdf("signed 2316") } });
    expect(issued.status).toBe("issued");
    expect(issued.referenceNo).toMatch(/^CERT-/);
    const got = await C().download(T(), W.emp2.principal, r.id);
    expect(Buffer.from(got.bytes).toString()).toBe("%PDF-1.4 signed 2316 (test)");
    expect(got.contentType).toBe("application/pdf");
    expect(got.fileName).toBe(`${issued.referenceNo}.pdf`);
    // the issued file is not one of the person's attached documents
    expect((await C().listMine(T(), W.emp2.principal)).items.find((x) => x.id === r.id)!.attachments).toEqual([]);
  });

  it("a type that is switched off cannot be asked for, but what is waiting can still be decided", async () => {
    const t = await C().createType(T(), W.hr, { name: "Short-lived (test)", delivery: "uploaded" });
    const r = await C().request(T(), W.emp2.principal, { certificateTypeId: t.id, purpose: "x (test)" });
    await C().updateType(T(), W.hr, t.id, { name: "Short-lived (test)", delivery: "uploaded", active: false });
    await expect(C().request(T(), W.emp2.principal, { certificateTypeId: t.id, purpose: "x" })).rejects.toMatchObject({ status: 404 });
    expect((await C().reject(T(), W.hr, r.id, { note: "No longer offered (test)" })).status).toBe("rejected");
  });

  it("the old way of asking (no type) is still a certificate of employment", async () => {
    const r = await C().request(T(), W.emp2.principal, { purpose: "a bank loan (test)" });
    expect(r).toMatchObject({ certificateTypeId: "coe", delivery: "generated" });
  });
});

describe("certificates filled in from the company's Word template (D286)", () => {
  const word = (body: string) => docxFromBody(body).toString("base64");
  const run = (t: string, bold = false) => `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
  let tpl: string;
  let withSalary: string;

  it("HR uploads a Word template; its fields are found (even split by Word) and checked", async () => {
    await expect(C().createType(T(), W.hr, { name: "No file (test)", delivery: "template" })).rejects.toMatchObject({ status: 400, code: "template_required" });
    await expect(C().createType(T(), W.hr, { name: "Bad field (test)", delivery: "template", template: { filename: "x.docx", contentBase64: word(`<w:p>${run("{{password}}")}</w:p>`) } })).rejects.toMatchObject({ status: 400, code: "unknown_field" });
    await expect(C().createType(T(), W.hr, { name: "Not Word (test)", delivery: "template", template: { filename: "x.pdf", contentBase64: pdf("x") } })).rejects.toMatchObject({ status: 400, code: "not_docx" });
    const scans = ctx.scanner.calls;
    const t = await C().createType(T(), W.hr, {
      name: "Company COE (Word, test)", delivery: "template", layout: { referencePrefix: "WCOE" },
      template: { filename: "Our COE.docx", contentBase64: word(`<w:p>${run("This certifies that {{employ")}${run("ee_name}}", true)}${run(", {{position}}, for {{purpose}}. Ref {{reference_no}}")}</w:p>`) },
    });
    expect(ctx.scanner.calls).toBe(scans + 1);
    tpl = t.id;
    expect(t.template).toMatchObject({ fileName: "Our COE.docx", fields: ["employee_name", "position", "purpose", "reference_no"] });
    expect(t.statesSalary).toBe(false);
    expect(Buffer.from((await C().templateFile(T(), W.hr, tpl)).bytes).equals(Buffer.from(word(`<w:p>${run("This certifies that {{employ")}${run("ee_name}}", true)}${run(", {{position}}, for {{purpose}}. Ref {{reference_no}}")}</w:p>`), "base64"))).toBe(true);
    await expect(C().templateFile(T(), W.emp.principal, tpl)).rejects.toMatchObject({ status: 403 });
  });

  it("a preview fills the saved template with sample people", async () => {
    const t = (await C().listTypes(T(), W.hr)).items.find((x) => x.id === tpl)!;
    const prev = await C().previewType(T(), W.hr, { typeId: tpl, name: t.name, delivery: "template" });
    expect(prev.contentType).toMatch(/wordprocessingml/);
    expect(docxText(Buffer.from(prev.bytes))).toContain("Juan Dela Cruz (sample)");
  });

  it("issuing fills it from the person's record; the person downloads the Word file, kept encrypted", async () => {
    const r = await C().request(T(), W.emp2.principal, { certificateTypeId: tpl, purpose: "a condo lease (test)" });
    expect(r.delivery).toBe("template");
    await expect(C().issue(T(), W.hr, r.id, { file: { filename: "x.pdf", contentType: "application/pdf", contentBase64: pdf("x") } })).rejects.toMatchObject({ status: 400, code: "file_not_expected" });
    const issued = await C().issue(T(), W.hr, r.id, {});
    expect(issued.referenceNo).toMatch(/^WCOE-/);
    expect(issued.downloadName).toBe(`${issued.referenceNo}.docx`);
    const got = await C().download(T(), W.emp2.principal, r.id);
    const text = docxText(Buffer.from(got.bytes));
    expect(text).toContain("a condo lease (test)");
    expect(text).toContain(issued.referenceNo!);
    expect(text).not.toContain("{{");
    const [row] = await q(`SELECT storage_key FROM certificate_attachment WHERE request_id = $1 AND role = 'issued'`, [r.id]);
    expect(Buffer.from(await ctx.storage.get(row.storage_key)).toString("latin1")).not.toContain("condo lease");
  });

  it("a template with the salary in it always states it, needs an issuer who may see salaries, and each download is logged as a salary read", async () => {
    const t = await C().createType(T(), W.hr, {
      name: "Word COE with pay (test)", delivery: "template",
      template: { filename: "pay.docx", contentBase64: sampleTemplateDocx({ title: "Certificate of Employment", salary: true }).toString("base64") },
    });
    withSalary = t.id;
    expect(t.statesSalary).toBe(true);
    const r = await C().request(T(), W.emp.principal, { certificateTypeId: withSalary, purpose: "a car loan (test)" });
    expect(r.includeSalary).toBe(true);
    await expect(C().issue(T(), W.hr, r.id, {})).rejects.toMatchObject({ status: 403 });
    await C().issue(T(), W.officer, r.id, {});
    const got = await C().download(T(), W.emp.principal, r.id);
    expect(docxText(Buffer.from(got.bytes))).toContain("PHP 26,100.00");
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'coe_request' AND entity_id = $1 AND 'salary' = ANY(fields)`, [r.id]))[0].n).toBe(1);
  });
});
