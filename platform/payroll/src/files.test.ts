import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { buildPdf, parseCsv, renderBankFile, renderRemittance, toCsv, validateLayout, validateRemitLayout } from "./files.js";

// Made-up layouts and amounts only: no bank's real layout and no statutory figure.
const ctx = { payDate: "2025-03-20", periodStart: "2025-03-01", periodEnd: "2025-03-15" };
const rec = (n: number, amount: string) => ({ employeeNo: `E${n}`, employeeName: `Name, ${n}`, accountNumber: `00123${n}`, amount: new Decimal(amount), sequence: n });

describe("CSV", () => {
  it("quotes cells with commas, quotes and line breaks, and defuses formulas", () => {
    expect(toCsv([["a", "b,c", 'd"e', "f\ng"]])).toBe('a,"b,c","d""e","f\ng"\r\n');
    expect(toCsv([["=SUM(A1)", "+1", "@x", "-cmd"]])).toBe("'=SUM(A1),'+1,'@x,'-cmd\r\n");
    expect(toCsv([["-12.50", 5, null]])).toBe("-12.50,5,\r\n");
  });
  it("parses what it writes, including quoted cells, CRLF and a leading byte-order mark", () => {
    const rows = [["emp", "code", "amount"], ["E1", "BASIC", "100.00"], ['E,2', 'he said "hi"', "2"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
    expect(parseCsv("﻿a,b\nc,d")).toEqual([["a", "b"], ["c", "d"]]);
  });
  it("refuses a quote that never closes", () => {
    expect(() => parseCsv('a,"b')).toThrowError(/never closes/);
  });
});

describe("the text PDF", () => {
  it("is a well-formed PDF with a correct cross-reference table, and the same input gives the same bytes", () => {
    const a = buildPdf(["Payslip", "Line (with) parens \\ and ünïcode"]);
    expect(a.toString("latin1").startsWith("%PDF-1.4")).toBe(true);
    expect(a.toString("latin1").trimEnd().endsWith("%%EOF")).toBe(true);
    const text = a.toString("latin1");
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe("xref");
    for (const m of text.matchAll(/(\d{10}) 00000 n /g)) expect(text.slice(Number(m[1]), Number(m[1]) + 7)).toMatch(/^\d+ 0 obj/);
    expect(buildPdf(["Payslip", "Line (with) parens \\ and ünïcode"]).equals(a)).toBe(true);
    expect(text).toContain("\\(with\\)");
    expect(text).toContain("\\\\");
    expect(text).toContain("?n?code"); // outside Latin-1 printable is replaced, never written raw
  });
  it("starts a new page every 62 lines", () => {
    const text = buildPdf(Array.from({ length: 130 }, (_, i) => `line ${i}`)).toString("latin1");
    expect(text).toContain("/Count 3");
  });
});

describe("bank file layouts", () => {
  it("validates the shape, literals, widths and formats", () => {
    expect(() => validateLayout({ format: "fixed", columns: [{ field: "amount" }] })).toThrowError(/width/);
    expect(() => validateLayout({ format: "delimited", columns: [{ field: "literal" }] })).toThrowError(/literal/);
    expect(() => validateLayout({ format: "delimited", columns: [{ field: "amount", format: "iso" }] })).toThrowError(/amount/);
    expect(() => validateLayout({ format: "delimited", header: ["a"], columns: [{ field: "amount" }, { field: "employee_no" }] })).toThrowError(/header/);
    expect(() => validateLayout({ format: "delimited", columns: [{ field: "shoe_size" }] })).toThrowError(/Invalid bank file layout/);
    expect(() => validateLayout({ format: "delimited", columns: [{ field: "amount" }], run: "x" })).toThrowError(/Invalid bank file layout/);
  });

  it("renders a delimited file with a header and a trailer, amounts to the centavo", () => {
    const layout = validateLayout({
      format: "delimited", lineEnding: "lf", header: ["No", "Name", "Account", "Amount", "Date"],
      columns: [{ field: "employee_no" }, { field: "employee_name" }, { field: "account_number" }, { field: "amount" }, { field: "pay_date", format: "compact" }],
      trailer: { columns: [{ field: "literal", value: "T" }, { field: "record_count" }, { field: "total_amount" }] },
    });
    const { text, total } = renderBankFile(layout, ctx, [rec(1, "1234.5"), rec(2, "99.999")]);
    expect(text).toBe('No,Name,Account,Amount,Date\nE1,"Name, 1",001231,1234.50,20250320\nE2,"Name, 2",001232,100.00,20250320\nT,2,1334.50\n');
    expect(total.toFixed(2)).toBe("1334.50");
  });

  it("renders a fixed-width file: numbers right-aligned and zero-padded, text left-aligned and cut, amounts in centavos", () => {
    const layout = validateLayout({
      format: "fixed",
      columns: [
        { field: "literal", value: "D", width: 1 }, { field: "account_number", width: 10 }, { field: "employee_name", width: 8 },
        { field: "amount", width: 12, format: "cents" }, { field: "sequence", width: 4 },
      ],
    });
    const { text } = renderBankFile(layout, ctx, [rec(1, "1234.50")]);
    expect(text).toBe("D0000001231Name, 1 0000001234500001\r\n");
    expect(text.trimEnd().length).toBe(1 + 10 + 8 + 12 + 4);
  });

  it("refuses a number that does not fit its column instead of cutting it", () => {
    const layout = validateLayout({ format: "fixed", columns: [{ field: "amount", width: 4, format: "cents" }] });
    expect(() => renderBankFile(layout, ctx, [rec(1, "1234.50")])).toThrowError(/does not fit/);
  });
});

describe("remittance layouts (D338): the company's own description of an agency file", () => {
  const rec = (no: string, ee: string, er: string, ec = "0") => ({ employee_no: no, last_name: "Dela Cruz", first_name: "Juan", middle_name: "Santos", birth_date: "1990-07-14", agency_no: "33-1234567-8", employee_share: new Decimal(ee), employer_share: new Decimal(er), ec: new Decimal(ec) });

  it("writes the columns in order with the separator, formats and a total row", () => {
    const layout = validateRemitLayout({
      delimiter: "|", header: true, totalRow: true, upperCase: true, monthFormat: "MMYYYY", dateFormat: "MM/DD/YYYY", digitsOnlyNumbers: true,
      columns: [{ header: "SSS NO", field: "agency_no" }, { header: "NAME", field: "full_name" }, { header: "MI", field: "middle_initial" }, { header: "BDAY", field: "birth_date" }, { header: "PERIOD", field: "month" }, { header: "EE", field: "employee_share" }, { header: "ER", field: "employer_share" }, { header: "EC", field: "ec" }, { header: "TYPE", text: "R" }],
    });
    const text = renderRemittance(layout, "2027-01", [rec("E1", "650", "1300", "15"), rec("E2", "100.5", "200", "10")]);
    expect(text.split("\r\n")).toEqual([
      "SSS NO|NAME|MI|BDAY|PERIOD|EE|ER|EC|TYPE",
      "3312345678|DELA CRUZ, JUAN SANTOS|S.|07/14/1990|012027|650.00|1300.00|15.00|R",
      "3312345678|DELA CRUZ, JUAN SANTOS|S.|07/14/1990|012027|100.50|200.00|10.00|R",
      "TOTAL|||||750.50|1500.00|25.00|",
      "",
    ]);
  });

  it("defaults to commas, a header and no total; refuses an unknown field or no columns", () => {
    const layout = validateRemitLayout({ columns: [{ header: "No", field: "employee_no" }, { header: "Total", field: "total" }] });
    expect(renderRemittance(layout, "2027-01", [rec("E1", "1", "2", "3")])).toBe("No,Total\r\nE1,6.00\r\n");
    expect(() => validateRemitLayout({ columns: [{ header: "x", field: "salary" }] })).toThrow(/Invalid layout/);
    expect(() => validateRemitLayout({ columns: [] })).toThrow(/Invalid layout/);
  });
});
