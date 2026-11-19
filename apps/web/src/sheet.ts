// Spreadsheets for the upload screens (D229): an Excel workbook (.xlsx, .xlsm), an OpenDocument sheet (.ods, LibreOffice and Google Sheets
// downloads), CSV or tab-separated text, all turned into CSV text in the browser. The server keeps reading CSV, so every check, the dry run and
// the error report stay as they are. No library: a workbook is a zip of XML files, read here with the browser's own DecompressionStream and
// DOMParser. The first sheet that has data is used. Dates come out as 2026-12-01 whatever the cell's display format. The old binary formats
// (.xls, .xlsb) are not read; the message says how to save them as .xlsx.

export const SPREADSHEET_ACCEPT =
  ".xlsx,.xlsm,.ods,.csv,.tsv,.txt,.xls,.xlsb,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.oasis.opendocument.spreadsheet,application/vnd.ms-excel";

const MAX_BYTES = 20 * 1024 * 1024;
/** Cells past these are ignored (an .ods row can claim a million repeated empty columns). */
const MAX_COLS = 512;
const MAX_ROWS = 100_000;

export class SheetError extends Error {}

type Cell = string;

/** The chosen file as CSV text, whatever kind of spreadsheet it is. */
export async function readSpreadsheet(file: File): Promise<string> {
  const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? "").toLowerCase();
  if (file.size > MAX_BYTES) throw new SheetError("The file is larger than 20 MB.");
  if (ext === "xls" || ext === "xlsb")
    throw new SheetError(`This is an older or binary Excel file (.${ext}). In Excel choose File, Save As, "Excel Workbook (.xlsx)" or "CSV UTF-8", then choose that file here.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) {
    const zip = await unzip(bytes);
    if (zip.has("xl/workbook.xml")) return toCsv(await readXlsx(zip));
    if (zip.has("content.xml")) return toCsv(await readOds(zip));
    throw new SheetError("This file is not a spreadsheet Northgate can read. Save it as .xlsx or CSV and try again.");
  }
  if (bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
    throw new SheetError('This is an older Excel file (.xls). In Excel choose File, Save As, "Excel Workbook (.xlsx)" or "CSV UTF-8", then choose that file here.');
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  if (ext === "tsv" || (ext !== "csv" && looksTabbed(text))) return toCsv(text.split(/\r?\n/).map((l) => l.split("\t")));
  return text;
}

const looksTabbed = (text: string) => {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  return first.includes("\t") && !first.includes(",");
};

// ---------------------------------------------------------------------------------------------------------------------
// CSV out
// ---------------------------------------------------------------------------------------------------------------------

const quote = (v: string) => (/[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Rows to CSV: empty rows dropped, trailing empty columns trimmed, every row as wide as the header. */
export function toCsv(rows: Cell[][]): string {
  const kept = rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
  if (kept.length === 0) throw new SheetError("The sheet is empty.");
  const header = kept[0]!;
  let width = header.length;
  while (width > 0 && header[width - 1] === "") width--;
  if (width === 0) throw new SheetError("The first row should hold the column names.");
  return `${kept.map((r) => Array.from({ length: width }, (_, i) => quote(r[i] ?? "")).join(",")).join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Zip
// ---------------------------------------------------------------------------------------------------------------------

type Zip = Map<string, () => Promise<Uint8Array>>;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({ start(c) { c.enqueue(data as BufferSource); c.close(); } }).pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(b: Uint8Array): Promise<Zip> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SheetError("The file is damaged or not a spreadsheet.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: Zip = new Map();
  const names = new TextDecoder("utf-8");
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new SheetError("The file is damaged or not a spreadsheet.");
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = names.decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, async () => {
      if (local + 30 > b.length || dv.getUint32(local, true) !== 0x04034b50) throw new SheetError("The file is damaged or not a spreadsheet.");
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = b.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflate(data);
      throw new SheetError("The file uses a kind of compression Northgate cannot read. Save it again as .xlsx or CSV.");
    });
  }
  return out;
}

async function xml(zip: Zip, name: string): Promise<Document | null> {
  const get = zip.get(name);
  if (!get) return null;
  const doc = new DOMParser().parseFromString(new TextDecoder("utf-8").decode(await get()), "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new SheetError("The file is damaged or not a spreadsheet.");
  return doc;
}

/** Elements by local name, whatever their namespace prefix. */
const all = (n: Document | Element, local: string): Element[] => Array.from(n.getElementsByTagNameNS("*", local));
const kids = (n: Element, local: string): Element[] => Array.from(n.children).filter((c) => c.localName === local);
const attr = (e: Element, local: string): string | null => {
  for (const a of Array.from(e.attributes)) if (a.localName === local) return a.value;
  return null;
};

// ---------------------------------------------------------------------------------------------------------------------
// Numbers and dates
// ---------------------------------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");
/** A number as plain text: no thousands separators, no float noise like 0.30000000000000004. */
const plainNumber = (v: number) => (Number.isFinite(v) ? String(Math.abs(v) < 1e15 ? Number(v.toPrecision(15)) : v) : "");

/** An Excel date serial (days since 1899-12-30, or since 1904-01-01 in 1904 workbooks) as 2026-12-01, with the time when it has one. */
function serialToText(serial: number, date1904: boolean, kind: "date" | "time"): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86_400_000) + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (kind === "time") return hm;
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return d.getUTCHours() === 0 && d.getUTCMinutes() === 0 ? day : `${day} ${hm}`;
}

/** Built-in number formats that show a date or a time. */
const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILTIN_TIME = new Set([18, 19, 20, 21, 32, 33, 45, 46, 47, 55, 56]);

/** What a custom format code shows: a date, a time, or a plain number. Text in quotes, [colours] and \escapes are ignored. */
function formatKind(code: string): "date" | "time" | "number" {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "").toLowerCase();
  if (/[dy]/.test(bare)) return "date";
  if (/[hs]/.test(bare)) return "time";
  return "number";
}

// ---------------------------------------------------------------------------------------------------------------------
// .xlsx
// ---------------------------------------------------------------------------------------------------------------------

const colIndex = (ref: string): number => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const textOf = (e: Element): string => all(e, "t").filter((t) => !t.closest("rPh")).map((t) => t.textContent ?? "").join("");

async function readXlsx(zip: Zip): Promise<Cell[][]> {
  const wb = (await xml(zip, "xl/workbook.xml"))!;
  const date1904 = ["1", "true"].includes(all(wb, "workbookPr")[0]?.getAttribute("date1904") ?? "");
  const rels = await xml(zip, "xl/_rels/workbook.xml.rels");
  const target = new Map((rels ? all(rels, "Relationship") : []).map((r) => [r.getAttribute("Id") ?? "", r.getAttribute("Target") ?? ""]));
  const sheetPaths = all(wb, "sheet").map((s) => {
    const t = target.get(attr(s, "id") ?? "") ?? "";
    return t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
  });

  const ss = await xml(zip, "xl/sharedStrings.xml");
  const shared = ss ? all(ss, "si").map(textOf) : [];
  const styles = await xml(zip, "xl/styles.xml");
  const custom = new Map((styles ? all(styles, "numFmt") : []).map((f) => [Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? ""]));
  const xfs = styles ? kids(all(styles, "cellXfs")[0] ?? styles.documentElement, "xf").map((x) => Number(x.getAttribute("numFmtId") ?? 0)) : [];
  const kindOfStyle = (s: number): "date" | "time" | "number" => {
    const id = xfs[s] ?? 0;
    if (custom.has(id)) return formatKind(custom.get(id)!);
    return BUILTIN_DATE.has(id) ? "date" : BUILTIN_TIME.has(id) ? "time" : "number";
  };

  for (const path of sheetPaths) {
    const sheet = await xml(zip, path);
    if (!sheet) continue;
    const rows: Cell[][] = [];
    for (const row of all(sheet, "row")) {
      const r = Number(row.getAttribute("r") ?? rows.length + 1) - 1;
      if (r >= MAX_ROWS) break;
      const cells: Cell[] = [];
      let next = 0;
      for (const c of kids(row, "c")) {
        const ref = c.getAttribute("r");
        const i = ref ? colIndex(ref) : next;
        next = i + 1;
        if (i >= MAX_COLS) continue;
        const t = c.getAttribute("t") ?? "n";
        const v = kids(c, "v")[0]?.textContent ?? "";
        let out = "";
        if (t === "s") out = shared[Number(v)] ?? "";
        else if (t === "inlineStr") out = kids(c, "is")[0] ? textOf(kids(c, "is")[0]!) : "";
        else if (t === "str") out = v;
        else if (t === "b") out = v === "1" ? "yes" : "no";
        else if (t === "e") out = "";
        else if (t === "d") out = v.slice(0, 10);
        else if (v !== "") {
          const num = Number(v);
          const kind = kindOfStyle(Number(c.getAttribute("s") ?? 0));
          out = kind === "number" ? plainNumber(num) : serialToText(num, date1904, kind);
        }
        cells[i] = out;
      }
      rows[r] = Array.from(cells, (x) => x ?? "");
    }
    const filled = Array.from(rows, (x) => x ?? []);
    if (filled.some((r) => r.some((c) => c.trim() !== ""))) return filled;
  }
  throw new SheetError("The workbook has no data.");
}

// ---------------------------------------------------------------------------------------------------------------------
// .ods
// ---------------------------------------------------------------------------------------------------------------------

async function readOds(zip: Zip): Promise<Cell[][]> {
  const doc = (await xml(zip, "content.xml"))!;
  for (const table of all(doc, "table")) {
    const rows: Cell[][] = [];
    for (const row of all(table, "table-row")) {
      if (rows.length >= MAX_ROWS) break;
      const cells: Cell[] = [];
      for (const c of Array.from(row.children)) {
        if (c.localName !== "table-cell" && c.localName !== "covered-table-cell") continue;
        const type = attr(c, "value-type");
        let v = "";
        if (type === "date") v = (attr(c, "date-value") ?? "").replace("T00:00:00", "").replace("T", " ").slice(0, 16);
        else if (type === "time") v = /PT(\d+)H(\d+)M/.exec(attr(c, "time-value") ?? "")?.slice(1, 3).map((x) => pad(Number(x))).join(":") ?? "";
        else if (type === "boolean") v = attr(c, "boolean-value") === "true" ? "yes" : "no";
        else if (type === "float" || type === "percentage" || type === "currency") v = plainNumber(Number(attr(c, "value")));
        else v = kids(c, "p").map((p) => p.textContent ?? "").join("\n");
        const repeat = Math.min(Number(attr(c, "number-columns-repeated") ?? 1), MAX_COLS - cells.length);
        for (let k = 0; k < repeat; k++) cells.push(v);
        if (cells.length >= MAX_COLS) break;
      }
      const times = Math.min(Number(attr(row, "number-rows-repeated") ?? 1), MAX_ROWS - rows.length);
      // a long run of empty rows is only padding
      if (cells.every((x) => x === "")) rows.push([]);
      else for (let k = 0; k < times; k++) rows.push([...cells]);
    }
    if (rows.some((r) => r.some((c) => c.trim() !== ""))) return rows;
  }
  throw new SheetError("The spreadsheet has no data.");
}
