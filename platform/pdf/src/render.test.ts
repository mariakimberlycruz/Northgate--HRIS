import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdf, type DocSpec } from "./render.js";
import { coeLayout, fillTemplate, imageTypeOf, payslipLayout, withDefaults } from "./settings.js";

// The shared PDF renderer and the document settings (D180). Made-up company and people only.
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
