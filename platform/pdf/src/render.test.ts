import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { emphasisRuns, renderPdf, type DocSpec } from "./render.js";
import { coeLayout, fillTemplate, imageTypeOf, payslipLayout, withDefaults } from "./settings.js";

// The shared PDF renderer (Inter embedded, D258) and the document settings (D180). Made-up company and people only.
const logo = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../apps/web/public/icon-192.png", import.meta.url))));
const date = new Date("2026-10-20T00:00:00Z");
const base = (blocks: DocSpec["blocks"], extra: Partial<DocSpec> = {}): DocSpec => ({
  branding: { legalName: "Acme Demo Corporation", address: "1 Demo Street, Makati City", registrationLine: "TIN 000-000-000-000 (demo)", primaryColor: "#0F7B6C", footerText: "Made-up company for testing", logo: { bytes: logo, type: "png" } },
  title: "Test", date, blocks, ...extra,
});

describe("renderPdf", () => {
  it("draws a branded document with a logo, and the same input gives the same bytes", async () => {
    const spec = base([
      { type: "title", text: "Payslip", subtitle: "1 to 15 October 2026" },
      { type: "fields", rows: [["Employee", "Ana Reyes (E-0006)"], ["Pay date", "20 Oct 2026"]] },
      { type: "split", left: { title: "Earnings", columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [["Basic pay", "14,000.00"]], totals: ["Gross", "14,000.00"] }, right: { title: "Deductions", columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [], empty: "No deductions" } },
      { type: "amount", label: "Net pay", value: "PHP 14,000.00" },
      { type: "note", text: "Development only", tone: "warn" },
      { type: "signature", name: "Liza Ramos", title: "HR Manager" },
    ]);
    const a = await renderPdf(spec);
    const b = await renderPdf(spec);
    expect(Buffer.from(a).subarray(0, 5).toString()).toBe("%PDF-");
    expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).toBe(0);
    const doc = await PDFDocument.load(a);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Test");
    expect(Buffer.from(a).toString("latin1")).toMatch(/\/Subtype \/Image/);
  });

  it("breaks a long table over pages and numbers them", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`Person ${i + 1}`, `${(i + 1) * 100}.00`]);
    const pdf = await renderPdf(base([{ type: "table", columns: [{ label: "Name", width: 3 }, { label: "Net", align: "right" }], rows }], { orientation: "landscape" }));
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThan(2);
    const [w, h] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
    expect(w).toBeGreaterThan(h);
  });

  it("does not fail on characters the PDF font cannot draw, and works without a logo", async () => {
    const pdf = await renderPdf(base([{ type: "paragraph", text: "Peso ₱ 1,000 – Señora Peña 中文 😀" }], { branding: { legalName: "No Logo Inc.", primaryColor: "#ffffff" } }));
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });

  it("draws the house look (D257): a reference in the band, a spaced label, a details card, a seal, and the stripe on every page", async () => {
    const spec = base(
      [
        { type: "title", text: "Certificate of Employment", eyebrow: "Human Resources" },
        { type: "fields", card: true, columns: 3, rows: [["Employee", "Ana Reyes"], ["Pay period", "October 1, 2026 to October 15, 2026"], ["Pay date", "October 20, 2026"]] },
        { type: "paragraph", text: "TO WHOM IT MAY CONCERN", bold: true, spaced: true },
        { type: "signature", name: "Liza Ramos", title: "HR Manager", seal: true },
        { type: "table", columns: [{ label: "Name" }], rows: Array.from({ length: 60 }, (_, i) => [`Person ${i + 1}`]) },
      ],
      { reference: "COE-20261119-ABC123" },
    );
    const a = await renderPdf(spec);
    expect(Buffer.compare(Buffer.from(a), Buffer.from(await renderPdf(spec)))).toBe(0);
    const doc = await PDFDocument.load(a);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it("bolds the filled-in values inside a paragraph, whole words only (D262)", async () => {
    expect(emphasisRuns("Juan Dela Cruz works as Engineer in Engineering since March 2, 2022.", ["Engineer", "Juan Dela Cruz", "March 2, 2022", ""])).toEqual([
      { text: "Juan Dela Cruz", bold: true },
      { text: " works as ", bold: false },
      { text: "Engineer", bold: true },
      { text: " in Engineering since ", bold: false },
      { text: "March 2, 2022", bold: true },
      { text: ".", bold: false },
    ]);
    expect(emphasisRuns("No values here.", [])).toEqual([{ text: "No values here.", bold: false }]);
    const para = (emphasis?: string[]) => base([{ type: "paragraph", text: "This is to certify that Ana Reyes (sample) has been employed with Acme Demo Corporation as Project Engineer from March 2, 2022 to the present, and this sentence is long enough to wrap onto a second line.", ...(emphasis ? { emphasis } : {}) }]);
    const plain = await renderPdf(para());
    const rich = await renderPdf(para(["Ana Reyes (sample)", "Acme Demo Corporation", "Project Engineer", "March 2, 2022"]));
    expect(Buffer.compare(Buffer.from(rich), Buffer.from(await renderPdf(para(["Ana Reyes (sample)", "Acme Demo Corporation", "Project Engineer", "March 2, 2022"]))))).toBe(0);
    expect(Buffer.compare(Buffer.from(plain), Buffer.from(rich))).not.toBe(0);
    expect((await PDFDocument.load(rich)).getPageCount()).toBe(1);
  });

  it("draws a cover page and number cards (D263); the cover is page 1 without a footer, in portrait and landscape", async () => {
    for (const orientation of ["portrait", "landscape"] as const) {
      const spec = base(
        [
          { type: "title", text: "Payroll cost by department", eyebrow: "Report" },
          { type: "cards", items: [{ label: "Gross pay", value: "PHP 12,345,678.90" }, { label: "Net pay", value: "PHP 9,876,543.21", note: "after deductions" }, { label: "Employees", value: "1,234" }, { label: "Departments", value: "12" }] },
          { type: "table", columns: [{ label: "Department" }], rows: [["Operations"]] },
        ],
        { orientation, cover: { category: "Payroll", title: "Payroll cost by department, a long title that needs two lines", subtitle: "What each department cost in the period.", meta: [["Prepared by", "Liza Ramos"], ["Period", "March 1, 2025 to March 31, 2025"], ["Date", "October 20, 2026"], ["Rows", "12"]] } },
      );
      const a = await renderPdf(spec);
      expect(Buffer.compare(Buffer.from(a), Buffer.from(await renderPdf(spec)))).toBe(0);
      const doc = await PDFDocument.load(a);
      expect(doc.getPageCount()).toBe(2);
    }
    // more cards than fit side by side wrap onto a second row
    const many = await renderPdf(base([{ type: "cards", items: Array.from({ length: 6 }, (_, i) => ({ label: `Card ${i + 1}`, value: String(i) })) }]));
    expect((await PDFDocument.load(many)).getPageCount()).toBe(1);
  });

  it("ignores a broken logo instead of failing the document", async () => {
    const pdf = await renderPdf(base([{ type: "title", text: "X" }], { branding: { legalName: "Broken", primaryColor: "#123456", logo: { bytes: new Uint8Array([1, 2, 3]), type: "png" } } }));
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });
});

describe("document settings", () => {
  it("fills missing layout settings with defaults and ignores unknown or invalid ones", () => {
    expect(withDefaults(payslipLayout, { title: "Pay advice", nonsense: 1 })).toMatchObject({ title: "Pay advice", layout: "detailed", showYearToDate: true });
    expect(withDefaults(payslipLayout, { layout: "sideways" }).layout).toBe("detailed");
    expect(withDefaults(payslipLayout, null).title).toBe("Payslip");
  });

  it("refuses certificate wording with an unknown fill-in field", () => {
    expect(coeLayout.safeParse({ body: "Hello {{employee_name}}" }).success).toBe(true);
    expect(coeLayout.safeParse({ body: "Hello {{password}}" }).success).toBe(false);
  });

  it("fills a template and leaves out fields with no value", () => {
    expect(fillTemplate("{{employee_name}} works as {{position}}{{department_phrase}} .", { employee_name: "Ana Reyes", position: "Associate" })).toBe("Ana Reyes works as Associate.");
  });

  it("recognises PNG and JPEG by their bytes", () => {
    expect(imageTypeOf(logo)).toBe("png");
    expect(imageTypeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(imageTypeOf(new TextEncoder().encode("<svg"))).toBeNull();
  });
});
