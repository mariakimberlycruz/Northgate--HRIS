import { describe, expect, it } from "vitest";
import { docxFromBody, docxText, fillTemplateDocx, inspectTemplate, sampleTemplateDocx } from "./docx.js";

// D286: filling the company's Word certificate template. Made-up values only.
const ALLOWED = ["employee_name", "position", "purpose", "salary_monthly", "company_name", "company_address", "issue_date", "reference_no", "department_phrase", "employment_period"];
const run = (t: string, bold = false) => `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;

describe("Word certificate templates (D286)", () => {
  it("finds a field that Word split over several runs, and fills it keeping the text around it", () => {
    const doc = docxFromBody(p(run("Name: {{employ"), "<w:proofErr w:type=\"spellStart\"/>", run("ee_na", true), run("me}} &amp; co, "), run("{{position}}")));
    expect(inspectTemplate(doc, ALLOWED).fields).toEqual(["employee_name", "position"]);
    const out = fillTemplateDocx(doc, { employee_name: "Juan <Dela> Cruz", position: "Clerk" });
    expect(docxText(out)).toContain("Name: Juan <Dela> Cruz & co, Clerk");
    expect(docxText(out)).not.toContain("{{");
  });

  it("fills several fields in one run and leaves a field with no value empty", () => {
    const doc = docxFromBody(p(run("{{employee_name}} for {{purpose}}{{salary_monthly}}.")));
    expect(docxText(fillTemplateDocx(doc, { employee_name: "Ana", purpose: "a loan" }))).toContain("Ana for a loan.");
  });

  it("refuses unknown fields, files that are not Word documents, and damaged ones", () => {
    expect(() => inspectTemplate(docxFromBody(p(run("{{password}}"))), ALLOWED)).toThrow(/do not exist/);
    expect(() => inspectTemplate(Buffer.from("%PDF-1.4 x"), ALLOWED)).toThrow(/Word/);
    expect(() => inspectTemplate(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), ALLOWED)).toThrow(/Word/);
  });

  it("the sample template uses only allowed fields, with the salary line only when asked", () => {
    expect(inspectTemplate(sampleTemplateDocx({ title: "Certificate of Employment" }), ALLOWED).fields).not.toContain("salary_monthly");
    expect(inspectTemplate(sampleTemplateDocx({ title: "Certificate of Employment", salary: true }), ALLOWED).fields).toContain("salary_monthly");
  });

  it("gives the same bytes for the same input", () => {
    const doc = sampleTemplateDocx({ title: "X" });
    expect(fillTemplateDocx(doc, { employee_name: "A" }).equals(fillTemplateDocx(doc, { employee_name: "A" }))).toBe(true);
  });
});
