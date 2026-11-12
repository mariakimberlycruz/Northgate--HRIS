import { Decimal } from "decimal.js";
import { z } from "zod";
import { DomainError } from "@northgate/validation";

// Pure helpers for payroll outputs: CSV in and out, a small text PDF, and bank-file layouts. No statutory data and no I/O here.

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);

// ---------------------------------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------------------------------

/** Quotes a cell when it holds a delimiter, quote or line break, and defuses spreadsheet formulas (a leading = + - @ in text). */
export function csvCell(v: unknown, delimiter = ","): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+@]/.test(s)) s = `'${s}`;
  if (typeof v === "string" && /^-/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return s.includes(delimiter) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: unknown[][], eol = "\r\n"): string => rows.map((r) => r.map((c) => csvCell(c)).join(",")).join(eol) + eol;

/** Parses CSV text with quoted cells. Throws on an unterminated quote. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const src = text.replace(/^﻿/, "");
  while (i < src.length) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { quoted = true; i++; continue; }
    if (c === ",") { row.push(cell); cell = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = []; i++; continue;
    }
    cell += c; i++;
  }
  if (quoted) throw fail(400, "invalid_csv", "The CSV has a quoted cell that never closes.");
  if (cell !== "" || row.length > 0) { row.push(cell); if (row.length > 1 || row[0] !== "") rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// A small, dependency-free PDF: monospaced text on A4 pages. Deterministic (no dates, no ids), so the same payslip hashes the same.
// ---------------------------------------------------------------------------------------------------------------------

const pdfText = (s: string): string => s.replace(/[^\x20-\x7e]/g, "?").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export function buildPdf(lines: string[], opts: { perPage?: number } = {}): Buffer {
  const perPage = opts.perPage ?? 62;
  const chunks: string[][] = [];
  for (let i = 0; i < lines.length; i += perPage) chunks.push(lines.slice(i, i + perPage));
  if (chunks.length === 0) chunks.push([""]);
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>";
  const kids: string[] = [];
  chunks.forEach((chunk, i) => {
    const pageNo = 4 + i * 2;
    const contentNo = pageNo + 1;
    kids.push(`${pageNo} 0 R`);
    const stream = `BT /F1 9 Tf 40 800 Td 12 TL ${chunk.map((l) => `(${pdfText(l)}) Tj T*`).join(" ")} ET`;
    objs[pageNo] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNo} 0 R >>`;
    objs[contentNo] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${chunks.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = Buffer.byteLength(out, "latin1");
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objs.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// ---------------------------------------------------------------------------------------------------------------------
// Bank file layouts (BRS 11: per-bank layout templates uploaded by the customer as data, no bank API)
// ---------------------------------------------------------------------------------------------------------------------

const BODY_FIELDS = ["employee_no", "employee_name", "account_number", "amount", "pay_date", "period_start", "period_end", "sequence", "literal"] as const;
const TRAILER_FIELDS = ["record_count", "total_amount", "pay_date", "literal"] as const;
const column = <F extends readonly [string, ...string[]]>(fields: F) =>
  z
    .object({
      field: z.enum(fields),
      value: z.string().max(100).optional(), // for "literal"
      width: z.number().int().min(1).max(200).optional(), // required for fixed-width layouts
      align: z.enum(["left", "right"]).optional(),
      pad: z.string().length(1).optional(),
      format: z.enum(["two_decimals", "cents", "iso", "compact"]).optional(),
    })
    .strict();

export const layoutSchema = z
  .object({
    format: z.enum(["delimited", "fixed"]),
    delimiter: z.string().length(1).optional(),
    lineEnding: z.enum(["lf", "crlf"]).optional(),
    header: z.array(z.string().max(100)).max(30).optional(),
    columns: z.array(column(BODY_FIELDS)).min(1).max(30),
    trailer: z.object({ columns: z.array(column(TRAILER_FIELDS)).min(1).max(30) }).strict().optional(),
  })
  .strict();
export type BankLayout = z.infer<typeof layoutSchema>;
type Col = z.infer<ReturnType<typeof column>>;

export function validateLayout(input: unknown): BankLayout {
  const r = layoutSchema.safeParse(input);
  if (!r.success) throw fail(400, "invalid_layout", `Invalid bank file layout: ${r.error.issues.map((i) => `${i.path.join(".") || "layout"}: ${i.message}`).join("; ")}`);
  const l = r.data;
  const all = [...l.columns, ...(l.trailer?.columns ?? [])];
  for (const c of all) {
    if (c.field === "literal" && c.value === undefined) throw fail(400, "invalid_layout", 'Invalid bank file layout: a "literal" column needs a value.');
    if (l.format === "fixed" && c.width === undefined) throw fail(400, "invalid_layout", "Invalid bank file layout: every column of a fixed-width layout needs a width.");
    if ((c.field === "amount" || c.field === "total_amount") && c.format !== undefined && c.format !== "two_decimals" && c.format !== "cents") throw fail(400, "invalid_layout", "Invalid bank file layout: an amount is formatted two_decimals or cents.");
    if ((c.field === "pay_date" || c.field === "period_start" || c.field === "period_end") && c.format !== undefined && c.format !== "iso" && c.format !== "compact") throw fail(400, "invalid_layout", "Invalid bank file layout: a date is formatted iso or compact.");
  }
  if (l.format === "delimited" && l.header && l.header.length !== l.columns.length) throw fail(400, "invalid_layout", "Invalid bank file layout: the header needs one name per column.");
  return l;
}

export interface BankRecord {
  employeeNo: string;
  employeeName: string;
  accountNumber: string;
  amount: Decimal;
  sequence: number;
}
export interface BankContext {
  payDate: string;
  periodStart: string;
  periodEnd: string;
}

const cellFor = (c: Col, v: { text?: string; money?: Decimal; date?: string; int?: number }): string => {
  if (c.field === "literal") return c.value ?? "";
  if (v.money !== undefined) return c.format === "cents" ? v.money.times(100).toFixed(0) : v.money.toFixed(2);
  if (v.date !== undefined) return c.format === "compact" ? v.date.replace(/-/g, "") : v.date;
  if (v.int !== undefined) return String(v.int);
  return v.text ?? "";
};

function render(l: BankLayout, cols: Col[], values: Array<{ text?: string; money?: Decimal; date?: string; int?: number }>): string {
  const cells = cols.map((c, i) => cellFor(c, values[i]!));
  if (l.format === "delimited") return cells.map((x) => csvCellFor(x, l.delimiter ?? ",")).join(l.delimiter ?? ",");
  return cells
    .map((x, i) => {
      const c = cols[i]!;
      const w = c.width!;
      const numeric = c.field === "amount" || c.field === "total_amount" || c.field === "record_count" || c.field === "sequence" || c.field === "account_number";
      if (x.length > w) {
        if (numeric) throw fail(422, "field_too_wide", `A value does not fit its ${w}-character column (${c.field}). Widen the column in the bank layout.`);
        x = x.slice(0, w);
      }
      const right = (c.align ?? (numeric ? "right" : "left")) === "right";
      const pad = c.pad ?? (right && numeric ? "0" : " ");
      return right ? x.padStart(w, pad) : x.padEnd(w, pad);
    })
    .join("");
}
const csvCellFor = (x: string, d: string): string => (x.includes(d) || /["\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);

/** Builds the bank file text from the layout and the records. A value that does not fit a numeric fixed-width column is an error, never silently cut. */
export function renderBankFile(layout: BankLayout, ctx: BankContext, records: BankRecord[]): { text: string; total: Decimal } {
  const eol = layout.lineEnding === "lf" ? "\n" : "\r\n";
  const out: string[] = [];
  if (layout.header && layout.format === "delimited") out.push(layout.header.map((h) => csvCellFor(h, layout.delimiter ?? ",")).join(layout.delimiter ?? ","));
  const total = records.reduce((n, r) => n.plus(r.amount), new Decimal(0));
  for (const r of records) {
    out.push(
      render(layout, layout.columns, layout.columns.map((c) => {
        switch (c.field) {
          case "employee_no": return { text: r.employeeNo };
          case "employee_name": return { text: r.employeeName };
          case "account_number": return { text: r.accountNumber };
          case "amount": return { money: r.amount };
          case "pay_date": return { date: ctx.payDate };
          case "period_start": return { date: ctx.periodStart };
          case "period_end": return { date: ctx.periodEnd };
          case "sequence": return { int: r.sequence };
          default: return {};
        }
      })),
    );
  }
  if (layout.trailer) {
    out.push(
      render(layout, layout.trailer.columns as Col[], layout.trailer.columns.map((c) => {
        switch (c.field) {
          case "record_count": return { int: records.length };
          case "total_amount": return { money: total };
          case "pay_date": return { date: ctx.payDate };
          default: return {};
        }
      })),
    );
  }
  return { text: out.join(eol) + eol, total };
}
