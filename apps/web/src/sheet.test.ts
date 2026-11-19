// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readSpreadsheet, SheetError, toCsv } from "./sheet";

// D229: spreadsheets of any common kind become CSV text in the browser. The workbooks here are built by hand: a zip of the same XML files
// Excel and LibreOffice write, some entries stored and some deflated, as real files have.

const enc = new TextEncoder();

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({ start(c) { c.enqueue(data as BufferSource); c.close(); } }).pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A zip with the given files. The reader does not check CRCs, so they are left at 0. */
async function zip(files: Record<string, string>, compress = true): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const data = compress ? await deflate(raw) : raw;
    const n = enc.encode(name);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, compress ? 8 : 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, compress ? 8 : 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    c.set(n, 46);
    parts.push(local, data);
    central.push(c);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

const file = (bytes: Uint8Array | string, name: string) => new File([typeof bytes === "string" ? bytes : (bytes as BlobPart)], name);

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function xlsx(sheetRows: string, opts: { date1904?: boolean; extraSheetFirst?: boolean } = {}) {
  const sheets = opts.extraSheetFirst
    ? '<sheet name="Notes" sheetId="1" r:id="rId9"/><sheet name="People" sheetId="2" r:id="rId1"/>'
    : '<sheet name="People" sheetId="1" r:id="rId1"/>';
  return {
    "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    "xl/workbook.xml": `<?xml version="1.0"?><workbook ${NS}><workbookPr${opts.date1904 ? ' date1904="1"' : ""}/><sheets>${sheets}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Target="worksheets/sheet9.xml"/></Relationships>',
    "xl/sharedStrings.xml": `<?xml version="1.0"?><sst ${NS}><si><t>first_name</t></si><si><t>date_hired</t></si><si><t>employee_no</t></si><si><t>basic_rate</t></si><si><r><t>Juan</t></r><r><t xml:space="preserve"> Miguel</t></r></si><si><t>Dela Cruz, Jr.</t></si><si><t>clocks_in_out</t></si></sst>`,
    // style 0 General, 1 a built-in date (14), 2 a custom date code, 3 a number with thousands separator, 4 a custom time
    "xl/styles.xml": `<?xml version="1.0"?><styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/><numFmt numFmtId="165" formatCode="[$-409]h:mm AM/PM"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="4"/><xf numFmtId="165"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet ${NS}><sheetData>${sheetRows}</sheetData></worksheet>`,
    "xl/worksheets/sheet9.xml": `<?xml version="1.0"?><worksheet ${NS}><sheetData/></worksheet>`,
  };
}

describe("Excel workbooks (.xlsx)", () => {
  it("reads text, numbers, dates in any display format, booleans and gaps, as CSV", async () => {
    const rows =
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>6</v></c></row>' +
      // a shared string made of runs, a built-in date (2025-01-06), a number, a money number shown as 25,000.00, TRUE
      '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" s="1"><v>45663</v></c><c r="C2"><v>1001</v></c><c r="D2" s="3"><v>25000</v></c><c r="E2" t="b"><v>1</v></c></row>' +
      // an empty row 3 in between, then a custom date code, a text employee number with leading zeros, float noise, and a skipped column
      '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4" s="2"><v>45717</v></c><c r="C4" t="inlineStr"><is><t>00042</t></is></c><c r="D4"><v>0.30000000000000004</v></c></row>';
    const csv = await readSpreadsheet(file(await zip(xlsx(rows)), "people.xlsx"));
    expect(csv).toBe(
      "first_name,date_hired,employee_no,basic_rate,clocks_in_out\n" + "Juan Miguel,2025-01-06,1001,25000,yes\n" + '"Dela Cruz, Jr.",2025-03-01,00042,0.3,\n',
    );
  });

  it("uses the first sheet that has data, and reads 1904 workbooks and stored (uncompressed) entries", async () => {
    const rows = '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>0</v></c></row><row r="2"><c r="A2" s="1"><v>44201</v></c><c r="B2" s="4"><v>0.75</v></c></row>';
    const csv = await readSpreadsheet(file(await zip(xlsx(rows, { date1904: true, extraSheetFirst: true }), false), "book.xlsm"));
    expect(csv).toBe("date_hired,first_name\n2025-01-06,18:00\n");
  });

  it("an empty workbook is said plainly", async () => {
    await expect(readSpreadsheet(file(await zip(xlsx("")), "empty.xlsx"))).rejects.toThrow(SheetError);
  });
});

describe("OpenDocument sheets (.ods)", () => {
  it("reads strings, floats, dates and booleans, with repeated cells and padding rows", async () => {
    const content = `<?xml version="1.0"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1">
<table:table-row><table:table-cell office:value-type="string"><text:p>employee_no</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>date_hired</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>clocks_in_out</text:p></table:table-cell><table:table-cell table:number-columns-repeated="1020"/></table:table-row>
<table:table-row><table:table-cell office:value-type="float" office:value="7"><text:p>7</text:p></table:table-cell><table:table-cell office:value-type="date" office:date-value="2025-01-06"><text:p>Jan 6</text:p></table:table-cell><table:table-cell office:value-type="boolean" office:boolean-value="false"><text:p>FALSE</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>
</table:table></office:spreadsheet></office:body></office:document-content>`;
    const csv = await readSpreadsheet(file(await zip({ mimetype: "application/vnd.oasis.opendocument.spreadsheet", "content.xml": content }), "people.ods"));
    expect(csv).toBe("employee_no,date_hired,clocks_in_out\n7,2025-01-06,no\n");
  });
});

describe("text files and the formats it cannot read", () => {
  it("passes CSV through and turns tab-separated text into CSV", async () => {
    expect(await readSpreadsheet(file("﻿a,b\n1,2\n", "x.csv"))).toBe("a,b\n1,2\n");
    expect(await readSpreadsheet(file("a\tb\nx, y\t2\n", "x.txt"))).toBe('a,b\n"x, y",2\n');
  });

  it("says how to save an old .xls or a binary .xlsb as .xlsx", async () => {
    await expect(readSpreadsheet(file("anything", "old.xls"))).rejects.toThrow(/Save As/);
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    await expect(readSpreadsheet(file(ole, "renamed.csv"))).rejects.toThrow(/older Excel file/);
  });

  it("CSV out: empty rows dropped, every row as wide as the header, values quoted when needed", () => {
    expect(toCsv([["a", "b", ""], [], ["1"], ["x\ny", '"q"', "extra"]])).toBe('a,b\n1,\n"x\ny","""q"""\n');
  });
});
