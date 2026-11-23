import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { DomainError } from "@northgate/validation";

// Word (.docx) certificate templates (D286). A .docx is a zip of XML parts; the company's own certificate, with fill-in fields such as
// {{employee_name}} typed into it, is filled in by replacing those fields in the text of the body, headers and footers. Everything else in
// the file (layout, logo, fonts, tables) is copied as it is. Word often splits what was typed as one field over several runs of text (when
// spelling marks or formatting changes land in the middle); the fields are found in the joined text and the runs are rewritten around them.
// No package: the zip reading and writing below covers what Word writes (stored or deflated entries, no encryption, no zip64).

const fail = (code: string, message: string) => new DomainError(400, code, message);
export const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024;
const MAX_UNZIPPED = 25 * 1024 * 1024;
export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface Entry {
  name: string;
  method: number;
  crc: number;
  data: Buffer; // compressed as stored in the file
  size: number; // uncompressed
}

function readZip(buf: Buffer): Entry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw fail("not_docx", "This is not a Word (.docx) file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw fail("not_docx", "This Word file is damaged.");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (flags & 1) throw fail("not_docx", "This Word file is password-protected. Save it without a password and upload it again.");
    if (csize === 0xffffffff || size === 0xffffffff) throw fail("not_docx", "This Word file is too large.");
    if (method !== 0 && method !== 8) throw fail("not_docx", "This Word file uses a compression Word does not normally use. Save it again in Word.");
    total += size;
    if (total > MAX_UNZIPPED) throw fail("not_docx", "This Word file is too large once opened.");
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw fail("not_docx", "This Word file is damaged.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.push({ name, method, crc, size, data: buf.subarray(start, start + csize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const unpack = (e: Entry): Buffer => (e.method === 0 ? e.data : inflateRawSync(e.data, { maxOutputLength: MAX_UNZIPPED }));

function writeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // names in UTF-8
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(0, 10); // a fixed time and date (1 January 1980): the same input gives the same bytes
    h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(e.crc >>> 0, 14);
    h.writeUInt32LE(e.data.length, 18);
    h.writeUInt32LE(e.size, 22);
    h.writeUInt16LE(name.length, 26);
    h.writeUInt16LE(0, 28);
    locals.push(h, name, e.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(e.crc >>> 0, 16);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const packed = (name: string, xml: string): Entry => {
  const raw = Buffer.from(xml, "utf8");
  return { name, method: 8, crc: crc32(raw), size: raw.length, data: deflateRawSync(raw) };
};

/** The parts whose text may hold fill-in fields: the body, headers, footers, footnotes. */
const isTextPart = (name: string) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name);

const T_RE = /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g;
const FIELD_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface TextRun {
  start: number;
  end: number;
  open: string;
  close: string;
  text: string;
}
function runsOf(xml: string): TextRun[] {
  return [...xml.matchAll(T_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, open: m[1]!, close: m[3]!, text: decode(m[2]!) }));
}

/** Replaces each field in one XML part, rewriting the runs a field was split over. */
function fillPart(xml: string, values: Record<string, string>): string {
  const runs = runsOf(xml);
  if (runs.length === 0) return xml;
  const texts = runs.map((r) => r.text);
  const starts: number[] = [];
  let full = "";
  for (const t of texts) {
    starts.push(full.length);
    full += t;
  }
  // the run that holds the character at `pos` (runs with no text hold none)
  const at = (pos: number) => {
    for (let i = 0; i < texts.length; i++) if (pos >= starts[i]! && pos < starts[i]! + texts[i]!.length) return i;
    return texts.length - 1;
  };
  const matches = [...full.matchAll(FIELD_RE)];
  const out = [...texts];
  for (const m of matches.reverse()) {
    const value = values[m[1]!] ?? "";
    const s = m.index!;
    const e = s + m[0].length;
    const i = at(s);
    const j = at(e - 1);
    const a = s - starts[i]!;
    const b = e - starts[j]!;
    if (i === j) out[i] = out[i]!.slice(0, a) + value + out[i]!.slice(b);
    else {
      out[i] = out[i]!.slice(0, a) + value;
      for (let k = i + 1; k < j; k++) out[k] = "";
      out[j] = out[j]!.slice(b);
    }
  }
  let res = "";
  let last = 0;
  runs.forEach((r, k) => {
    res += xml.slice(last, r.start);
    const changed = out[k] !== texts[k];
    const open = changed && !/xml:space=/.test(r.open) ? r.open.replace(/^<w:t/, '<w:t xml:space="preserve"') : r.open;
    res += open + (changed ? encode(out[k]!) : xml.slice(r.start + r.open.length, r.end - r.close.length)) + r.close;
    last = r.end;
  });
  return res + xml.slice(last);
}

/**
 * Checks an uploaded template: a real Word file, opens, has a body, and every {{field}} in it is one of the allowed ones. Returns the
 * fields it uses, in order of first use.
 */
export function inspectTemplate(bytes: Buffer, allowed: readonly string[]): { fields: string[] } {
  if (bytes.length === 0) throw fail("validation_error", "The template is empty.");
  if (bytes.length > MAX_TEMPLATE_BYTES) throw new DomainError(413, "too_large", `The template is larger than ${MAX_TEMPLATE_BYTES / 1024 / 1024} MB. Use smaller pictures in it.`);
  if (!bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw fail("not_docx", "The template must be a Word (.docx) file. An old .doc file can be saved as .docx in Word.");
  const entries = readZip(bytes);
  if (!entries.some((e) => e.name === "word/document.xml")) throw fail("not_docx", "This is not a Word document (.docx).");
  const fields: string[] = [];
  for (const e of entries.filter((x) => isTextPart(x.name))) {
    let xml: string;
    try {
      xml = unpack(e).toString("utf8");
    } catch {
      throw fail("not_docx", "This Word file is damaged.");
    }
    const full = runsOf(xml).map((r) => r.text).join("");
    for (const m of full.matchAll(FIELD_RE)) if (!fields.includes(m[1]!)) fields.push(m[1]!);
  }
  const unknown = fields.filter((f) => !allowed.includes(f));
  if (unknown.length > 0) throw fail("unknown_field", `The template has fill-in fields that do not exist: ${unknown.map((f) => `{{${f}}}`).join(", ")}. Allowed: ${allowed.join(", ")}.`);
  return { fields };
}

/** The template with every field filled in. Values are plain text; fields with no value are left empty. */
export function fillTemplateDocx(bytes: Buffer, values: Record<string, string>): Buffer {
  const entries = readZip(bytes).map((e) => (isTextPart(e.name) ? packed(e.name, fillPart(unpack(e).toString("utf8"), values)) : e));
  return writeZip(entries);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A sample template to start from: a plain certificate with the fill-in fields in place. The company opens it in Word, adds its logo and
// letterhead, changes the wording, and uploads it back.
// ---------------------------------------------------------------------------------------------------------------------------------

const para = (text: string, o: { bold?: boolean; size?: number; center?: boolean; after?: number } = {}) =>
  `<w:p><w:pPr>${o.center ? '<w:jc w:val="center"/>' : '<w:jc w:val="both"/>'}<w:spacing w:after="${o.after ?? 200}" w:line="300" w:lineRule="auto"/></w:pPr>` +
  `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${o.bold ? "<w:b/>" : ""}<w:sz w:val="${(o.size ?? 11) * 2}"/></w:rPr><w:t xml:space="preserve">${encode(text)}</w:t></w:r></w:p>`;

export function sampleTemplateDocx(o: { title: string; salary?: boolean }): Buffer {
  const body = [
    para("{{company_name}}", { bold: true, size: 14, center: true, after: 0 }),
    para("{{company_address}}", { size: 9, center: true, after: 480 }),
    para(o.title.toUpperCase(), { bold: true, size: 16, center: true, after: 360 }),
    para("{{issue_date}}", { after: 240 }),
    para("TO WHOM IT MAY CONCERN:", { bold: true, after: 240 }),
    para("This is to certify that {{employee_name}} has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}."),
    ...(o.salary ? [para("{{employee_name}} receives a basic monthly salary of PHP {{salary_monthly}}.")] : []),
    para("This certification is issued upon the request of {{employee_name}} for {{purpose}}.", { after: 720 }),
    para("______________________________", { after: 0 }),
    para("Name of signatory", { bold: true, after: 0 }),
    para("Position of signatory", { after: 480 }),
    para("Reference no. {{reference_no}}", { size: 8 }),
  ].join("");
  return docxFromBody(body);
}

/** A minimal Word document around the given body XML (paragraphs). */
export function docxFromBody(body: string): Buffer {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return writeZip([
    packed("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    packed("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    packed("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
  ]);
}

/** The text of a filled document, for tests and checks: every text run joined, paragraphs on their own lines. */
export function docxText(bytes: Buffer): string {
  return readZip(bytes)
    .filter((e) => isTextPart(e.name))
    .map((e) => unpack(e).toString("utf8").replace(/<\/w:p>/g, "\n"))
    .map((xml) => runsOf(xml.replace(/\n/g, "<w:t>\n</w:t>")).map((r) => r.text).join(""))
    .join("\n");
}
