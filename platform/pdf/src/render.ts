import { readFileSync } from "node:fs";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, StandardFonts, popGraphicsState, pushGraphicsState, rgb, setCharacterSpacing, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";

// One renderer for every PDF the product makes (payslips, certificates of employment, report exports): the company's letterhead on each
// page, then a list of blocks laid out top to bottom, breaking onto new pages as needed, and a footer with page numbers. What goes on the
// page is data (a DocSpec), so each company's layout settings decide the content without code changes (D180). Deterministic: the same spec
// gives the same bytes (fixed dates, no ids), so an unchanged payslip hashes the same.
//
// The look (D257) follows the owner's document templates: a dark band across the top of the first page with the logo, the name and the
// reference; a two-colour stripe under it and along the foot of every page; a small spaced-out label above a large title; dark table
// headers with rounded tops; a details card with a coloured edge; a dark total box; and a signature line with an optional seal circle.
// Text is set in Inter (SIL Open Font License, fonts/Inter-LICENSE.txt), embedded as a subset under a fixed name so the bytes stay the
// same; if the font files are missing the standard Helvetica is used instead.

/** Inter, read once; null when the files are not there (then Helvetica). */
let interFiles: { regular: Uint8Array; bold: Uint8Array } | null | undefined;
function inter() {
  if (interFiles === undefined) {
    try {
      interFiles = { regular: readFileSync(new URL("../fonts/Inter-Regular.ttf", import.meta.url)), bold: readFileSync(new URL("../fonts/Inter-Bold.ttf", import.meta.url)) };
    } catch {
      interFiles = null;
    }
  }
  return interFiles;
}

export interface Branding {
  legalName: string;
  address?: string | null;
  registrationLine?: string | null;
  primaryColor: string; // #RRGGBB
  footerText?: string | null;
  logo?: { bytes: Uint8Array; type: "png" | "jpeg" } | null;
}

export interface TableColumn {
  label: string;
  align?: "left" | "right";
  width?: number; // relative weight, default 1
}
export interface TableSpec {
  title?: string;
  columns: TableColumn[];
  rows: string[][];
  totals?: string[];
  empty?: string;
}

export type Block =
  | { type: "title"; text: string; subtitle?: string; eyebrow?: string }
  | { type: "fields"; rows: Array<[string, string]>; columns?: 1 | 2 | 3; card?: boolean }
  | ({ type: "table" } & TableSpec)
  | { type: "split"; left: TableSpec; right: TableSpec }
  | { type: "amount"; label: string; value: string }
  | { type: "paragraph"; text: string; size?: number; align?: "left" | "justify"; bold?: boolean; spaced?: boolean; muted?: boolean; /** Values printed in bold wherever they appear as whole words (D262). */ emphasis?: string[] }
  | { type: "note"; text: string; tone?: "muted" | "warn" }
  | { type: "signature"; name: string; title?: string; seal?: boolean }
  /** Number cards in a row (four at most per row), each with a coloured top edge, a small label, a large value and an optional note (D263). */
  | { type: "cards"; items: Array<{ label: string; value: string; note?: string }> }
  | { type: "spacer"; height: number };

export interface DocSpec {
  branding: Branding;
  showLogo?: boolean;
  paper?: "A4" | "Letter";
  orientation?: "portrait" | "landscape";
  title: string; // document metadata
  date: Date; // fixed creation date (determinism)
  reference?: string; // printed top right of the first page, e.g. a certificate's reference number
  /** A line printed in every page's footer before the company's own footer text, e.g. a certificate's validity note (D261). */
  footerNote?: string;
  /** A dark cover page before the content (D263): the logo and name at the top, then a category pill, a large title, a line under it and a row of label/value pairs at the foot. It counts as page 1 but has no footer. */
  cover?: { category: string; title: string; subtitle?: string; meta: Array<[string, string]> };
  blocks: Block[];
}

const PAPER = { A4: [595.28, 841.89], Letter: [612, 792] } as const;
const M = 44; // side margin
const BAND = 74; // dark band on the first page
const STRIPE = 3.5;
const FOOT = 52; // space kept for the footer
const DARK = rgb(0.043, 0.047, 0.063);
const INK = rgb(0.07, 0.09, 0.15);
const BODY = rgb(0.18, 0.21, 0.27);
const MUTED = rgb(0.42, 0.46, 0.53);
const ON_DARK_MUTED = rgb(0.64, 0.67, 0.73);
const RULE = rgb(0.9, 0.91, 0.93);
const ROW_LINE = rgb(0.925, 0.933, 0.945);
const ZEBRA = rgb(0.969, 0.973, 0.98);
const CARD = rgb(0.969, 0.973, 0.98);
const CARD_EDGE = rgb(0.9, 0.915, 0.935);
const TOTAL_BG = rgb(0.945, 0.953, 0.965);
const WARN_BG = rgb(1, 0.965, 0.88);
const WARN_INK = rgb(0.55, 0.33, 0);
const TEAL = rgb(0.176, 0.804, 0.725); // #2DCDB9
const TEAL_TEXT = rgb(0.06, 0.55, 0.47); // readable on white
const PURPLE = rgb(0.522, 0.541, 0.933); // #858AEE

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return rgb(0.06, 0.11, 0.2);
  return rgb(parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255);
}
const tint = (c: RGB, t: number): RGB => rgb(c.red + (1 - c.red) * t, c.green + (1 - c.green) * t, c.blue + (1 - c.blue) * t);
const shade = (c: RGB, t: number): RGB => rgb(c.red * (1 - t), c.green * (1 - t), c.blue * (1 - t));
const mix = (a: RGB, b: RGB, t: number): RGB => rgb(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t);
const lum = (c: RGB) => 0.2126 * c.red + 0.7152 * c.green + 0.0722 * c.blue;

/**
 * The accent colours from the company's colour. A very dark or very light colour (the default navy, white) cannot be an accent on a dark
 * band or white page, so the house teal and purple are used instead.
 */
function accents(primary: string): { accent: RGB; accent2: RGB; text: RGB } {
  const c = hexToRgb(primary);
  const l = lum(c);
  if (l < 0.16 || l > 0.85) return { accent: TEAL, accent2: PURPLE, text: TEAL_TEXT };
  return { accent: c, accent2: tint(c, 0.45), text: l > 0.45 ? shade(c, 0.4) : c };
}

// A character the font has no shape for becomes "?"; a few common ones are spelled out first (the peso sign as PHP, as before).
const SPELL: Record<string, string> = { "₱": "PHP ", "−": "-", " ": " ", " ": " ", " ": " " };
function safeText(font: PDFFont, s: string, cache: Map<PDFFont, Set<number>>): string {
  let set = cache.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    cache.set(font, set);
  }
  let out = "";
  for (const ch of s.replace(/\r\n?/g, "\n")) {
    const spelled = SPELL[ch];
    if (spelled !== undefined) {
      out += spelled;
      continue;
    }
    if (ch === "\n") {
      out += ch;
      continue;
    }
    out += set.has(ch.codePointAt(0)!) ? ch : "?";
  }
  return out;
}

/**
 * Splits text into regular and bold runs: each value in `emphasis` is bold where it stands as whole words (so "Engineer" does not bold the
 * start of "Engineering"). Longer values are matched first; empty values are ignored. (D262)
 */
export function emphasisRuns(s: string, emphasis: string[]): Array<{ text: string; bold: boolean }> {
  const values = [...new Set(emphasis.map((v) => v.trim()).filter((v) => v.length > 1))].sort((a, b) => b.length - a.length);
  if (values.length === 0) return s ? [{ text: s, bold: false }] : [];
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${values.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const out: Array<{ text: string; bold: boolean }> = [];
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > at) out.push({ text: s.slice(at, m.index), bold: false });
    out.push({ text: m[0], bold: true });
    at = m.index! + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at), bold: false });
  return out;
}

/** An SVG path for a rectangle with rounded corners, drawn from its top-left corner (pdf-lib flips the y axis for SVG paths). */
function roundedPath(w: number, h: number, r: number, corners: { tl?: boolean; tr?: boolean; br?: boolean; bl?: boolean } = { tl: true, tr: true, br: true, bl: true }): string {
  const R = Math.max(0, Math.min(r, w / 2, h / 2));
  const tl = corners.tl ? R : 0;
  const tr = corners.tr ? R : 0;
  const br = corners.br ? R : 0;
  const bl = corners.bl ? R : 0;
  return [
    `M ${tl} 0`, `H ${w - tr}`, tr ? `Q ${w} 0 ${w} ${tr}` : "", `V ${h - br}`, br ? `Q ${w} ${h} ${w - br} ${h}` : "",
    `H ${bl}`, bl ? `Q 0 ${h} 0 ${h - bl}` : "", `V ${tl}`, tl ? `Q 0 0 ${tl} 0` : "", "Z",
  ].filter(Boolean).join(" ");
}

export async function renderPdf(spec: DocSpec): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(spec.title);
  doc.setCreator("Northgate HRIS");
  doc.setProducer("Northgate HRIS");
  doc.setCreationDate(spec.date);
  doc.setModificationDate(spec.date);
  const files = inter();
  let regular: PDFFont;
  let bold: PDFFont;
  if (files) {
    doc.registerFontkit(fontkit);
    regular = await doc.embedFont(files.regular, { subset: true, customName: "Inter-Regular" });
    bold = await doc.embedFont(files.bold, { subset: true, customName: "Inter-Bold" });
  } else {
    regular = await doc.embedFont(StandardFonts.Helvetica);
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  }
  const cache = new Map<PDFFont, Set<number>>();
  const T = (s: string, f: PDFFont = regular) => safeText(f, s, cache);
  const { accent, accent2, text: accentText } = accents(spec.branding.primaryColor);

  let logo: PDFImage | null = null;
  if (spec.showLogo !== false && spec.branding.logo) {
    try {
      logo = spec.branding.logo.type === "png" ? await doc.embedPng(spec.branding.logo.bytes) : await doc.embedJpg(spec.branding.logo.bytes);
    } catch {
      logo = null; // an unreadable image never stops a payslip; the name is still printed
    }
  }

  const [pw, ph] = PAPER[spec.paper ?? "A4"];
  const [W, H] = spec.orientation === "landscape" ? [ph, pw] : [pw, ph];
  const inner = W - 2 * M;
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const docLabel = (spec.blocks.find((b) => b.type === "title") as { text: string } | undefined)?.text ?? spec.title;

  const width = (s: string, size: number, f: PDFFont = regular, spacing = 0) => f.widthOfTextAtSize(T(s, f), size) + spacing * T(s, f).length;
  const fit = (s: string, size: number, w: number, f: PDFFont = regular, spacing = 0): string => {
    let t = T(s, f);
    const wOf = (x: string) => f.widthOfTextAtSize(x, size) + spacing * x.length;
    if (wOf(t) <= w) return t;
    while (t.length > 1 && wOf(`${t}...`) > w) t = t.slice(0, -1);
    return `${t}...`;
  };
  const wrap = (s: string, size: number, w: number, f: PDFFont = regular): string[] => {
    const lines: string[] = [];
    for (const para of T(s, f).split("\n")) {
      let line = "";
      for (const word of para.split(/ +/)) {
        const next = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(next, size) <= w || !line) line = next;
        else {
          lines.push(line);
          line = word;
        }
      }
      lines.push(line);
    }
    return lines;
  };
  /** Draws text that is already safe (from fit/wrap/T); `spacing` spreads the letters out. */
  const text = (s: string, x: number, yy: number, size: number, f: PDFFont = regular, color: RGB = INK, spacing = 0) => {
    if (spacing) page.pushOperators(pushGraphicsState(), setCharacterSpacing(spacing));
    page.drawText(s, { x, y: yy, size, font: f, color });
    if (spacing) page.pushOperators(popGraphicsState());
  };
  const box = (x: number, top: number, w: number, h: number, r: number, color: RGB, corners?: Parameters<typeof roundedPath>[3], border?: { color: RGB; width: number }) =>
    page.drawSvgPath(roundedPath(w, h, r, corners), { x, y: top, color, ...(border ? { borderColor: border.color, borderWidth: border.width } : {}) });
  /** A left-to-right stripe from the accent to the second accent. */
  const stripe = (x: number, yy: number, w: number, h: number) => {
    const n = 48;
    for (let i = 0; i < n; i++) page.drawRectangle({ x: x + (w * i) / n, y: yy, width: w / n + 0.6, height: h, color: mix(accent, accent2, i / (n - 1)) });
  };
  /** The largest size from `max` down to `min` at which the text fits, so a long value shrinks a little before it is cut. */
  const shrink = (s: string, max: number, min: number, w: number, f: PDFFont) => {
    let size = max;
    while (size > min && f.widthOfTextAtSize(T(s, f), size) > w) size -= 0.5;
    return size;
  };
  const logoSize = (max: number) => (logo ? Math.min(max * 3 / logo.width, max / logo.height, 1) : 0);

  function newPage() {
    page = doc.addPage([W, H]);
    pages.push(page);
    const b = spec.branding;
    if (pages.length === 1) {
      // the dark band: logo, company name, address; the reference and registration on the right
      page.drawRectangle({ x: 0, y: H - BAND, width: W, height: BAND, color: DARK });
      stripe(0, H - BAND - STRIPE, W, STRIPE);
      let x = M;
      if (logo) {
        const s = logoSize(42);
        const lw = logo.width * s;
        const lh = logo.height * s;
        page.drawImage(logo, { x: M, y: H - BAND / 2 - lh / 2, width: lw, height: lh });
        x = M + lw + 12;
      }
      const right: Array<{ label?: string; value: string; strong: boolean }> = [];
      if (spec.reference) right.push({ label: "Ref. No. ", value: spec.reference, strong: true });
      if (b.registrationLine?.trim()) right.push({ value: b.registrationLine.trim(), strong: false });
      const rightW = right.length ? Math.min(inner * 0.42, Math.max(...right.map((r) => width(`${r.label ?? ""}${r.value}`, 8.5, r.strong ? bold : regular)))) : 0;
      const leftW = W - M - x - (rightW ? rightW + 18 : 0);
      const addr = b.address?.trim() ? wrap(b.address.trim(), 8.5, leftW).slice(0, 2) : [];
      const blockH = 17 + addr.length * 11;
      let ly = H - BAND / 2 + blockH / 2 - 14;
      text(fit(b.legalName, 15, leftW, bold), x, ly, 15, bold, rgb(1, 1, 1));
      for (const l of addr) {
        ly -= 12;
        text(l, x, ly, 8.5, regular, ON_DARK_MUTED);
      }
      let ry = H - BAND / 2 + (right.length * 12) / 2 - 9;
      for (const r of right) {
        const v = fit(r.value, 8.5, rightW - (r.label ? width(r.label, 8.5) : 0), r.strong ? bold : regular);
        const vw = (r.strong ? bold : regular).widthOfTextAtSize(v, 8.5);
        text(v, W - M - vw, ry, 8.5, r.strong ? bold : regular, r.strong ? rgb(1, 1, 1) : ON_DARK_MUTED);
        if (r.label) text(T(r.label.trim()), W - M - vw - 4 - width(r.label.trim(), 8.5), ry, 8.5, regular, ON_DARK_MUTED);
        ry -= 12;
      }
      y = H - BAND - STRIPE - 24;
    } else {
      // later pages: a light header with a small logo, the name and what the document is
      let x = M;
      const top = H - 30;
      if (logo) {
        const s = logoSize(20);
        page.drawImage(logo, { x: M, y: top - 20 + (20 - logo.height * s) / 2, width: logo.width * s, height: logo.height * s });
        x = M + logo.width * s + 8;
      }
      const label = fit(docLabel, 8.5, inner * 0.4);
      const lw = regular.widthOfTextAtSize(label, 8.5);
      text(fit(b.legalName, 10.5, W - M - x - lw - 20, bold), x, top - 14, 10.5, bold, INK);
      text(label, W - M - lw, top - 13, 8.5, regular, MUTED);
      page.drawLine({ start: { x: M, y: top - 30 }, end: { x: W - M, y: top - 30 }, thickness: 0.7, color: RULE });
      y = top - 30 - 28;
    }
  }
  /** The cover: a dark page with soft glows, the logo and name at the top, and the title block anchored to the foot. */
  function drawCover(c: NonNullable<DocSpec["cover"]>) {
    page = doc.addPage([W, H]);
    pages.push(page);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: DARK });
    // soft glows: stacked faint circles, purple to the upper right and the accent to the lower left
    const glow = (cx: number, cy: number, r: number, color: RGB, steps: number, alpha: number) => {
      for (let i = 0; i < steps; i++) page.drawCircle({ x: cx, y: cy, size: r * (1 - i / steps), color, opacity: alpha });
    };
    glow(W * 0.72, H * 0.58, Math.min(W, H) * 0.62, accent2, 30, 0.012);
    glow(W * 0.04, H * 0.1, Math.min(W, H) * 0.42, accent, 26, 0.012);
    // the logo and name
    const top = H - 48;
    let x = M;
    if (logo) {
      const s = logoSize(46);
      const lw = logo.width * s;
      const lh = logo.height * s;
      page.drawImage(logo, { x: M, y: top - lh, width: lw, height: lh });
      x = M + lw + 14;
    }
    text(fit(spec.branding.legalName, 17, W - M - x, bold), x, top - 23 - 6, 17, bold, rgb(1, 1, 1));
    // the foot: the meta row under a faint rule
    const cols = c.meta.slice(0, 5);
    let yy = 46;
    if (cols.length) {
      const colW = inner / cols.length;
      // a value shrinks a little first; one still too long (a period in portrait) takes two lines rather than being cut
      const sizeOf = (v: string) => shrink(v, 10, 8.5, colW - 12, bold);
      const linesOf = (v: string) => (bold.widthOfTextAtSize(T(v, bold), sizeOf(v)) <= colW - 12 ? [T(v, bold)] : wrap(v, 10, colW - 12, bold));
      const tall = cols.some(([, value]) => linesOf(value || "-").length > 1);
      const top = yy + (tall ? 13 : 0); // the first value line; labels sit level above it, a second line goes below
      cols.forEach(([label, value], i) => {
        const cx = M + i * colW;
        const all = linesOf(value || "-");
        const vs = all.length > 1 ? 10 : sizeOf(value || "-");
        const lines = all.length > 1 ? [all[0]!, fit(all.slice(1).join(" "), 10, colW - 12, bold)] : all;
        text(fit(label.toUpperCase(), 6.8, colW - 12, regular, 1.1), cx, top + 16, 6.8, regular, ON_DARK_MUTED, 1.1);
        lines.forEach((l, j) => text(l, cx, top - j * 13, vs, bold, rgb(1, 1, 1)));
      });
      yy += 46 + (tall ? 13 : 0);
      page.drawLine({ start: { x: M, y: yy }, end: { x: W - M, y: yy }, thickness: 0.6, color: rgb(0.22, 0.24, 0.28) });
      yy += 46;
    }
    // the subtitle, the title above it, and the pill above that
    const sub = c.subtitle?.trim() ? wrap(c.subtitle.trim(), 12.5, Math.min(inner, 400)).slice(0, 3) : [];
    for (const l of [...sub].reverse()) {
      text(l, M, yy, 12.5, regular, rgb(0.8, 0.82, 0.86));
      yy += 19;
    }
    if (sub.length) yy += 10;
    const tsize = H < 650 ? 32 : 38;
    const tlines = wrap(c.title, tsize, Math.min(inner, 470), bold).slice(0, 3);
    for (const l of [...tlines].reverse()) {
      text(l, M, yy, tsize, bold, rgb(1, 1, 1));
      yy += tsize * 1.08;
    }
    yy += 14;
    const pill = fit(c.category.toUpperCase(), 7.5, inner / 2, bold, 1.8);
    const pw = bold.widthOfTextAtSize(pill, 7.5) + 1.8 * pill.length + 26;
    box(M, yy + 19, pw, 19, 9.5, accent);
    text(pill, M + 13, yy + 6.5, 7.5, bold, lum(accent) > 0.4 ? DARK : rgb(1, 1, 1), 1.8);
    stripe(0, 0, W, 5);
  }

  const room = (h: number) => {
    if (y - h < FOOT) newPage();
  };

  function drawTable(t: TableSpec, x: number, w: number, repeatOnBreak: boolean) {
    const weights = t.columns.map((c) => c.width ?? 1);
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((wt) => (wt / total) * w);
    const pad = 9;
    const headH = 20;
    const rowH = 18;
    const cellX = (i: number) => x + widths.slice(0, i).reduce((a, b) => a + b, 0);
    const cell = (v: string, i: number, rowTop: number, h: number, size: number, f: PDFFont, color: RGB, spacing = 0) => {
      const col = t.columns[i]!;
      const s = fit(v, size, widths[i]! - 2 * pad, f, spacing);
      const sw = f.widthOfTextAtSize(s, size) + spacing * s.length;
      const cx = col.align === "right" ? cellX(i) + widths[i]! - pad - sw : cellX(i) + pad;
      text(s, cx, rowTop - h / 2 - size * 0.35, size, f, color, spacing);
    };
    const header = () => {
      if (t.title) {
        text(fit(t.title, 11.5, w, bold), x, y - 11.5, 11.5, bold, INK);
        y -= 19;
      }
      box(x, y, w, headH, 6, DARK, { tl: true, tr: true });
      t.columns.forEach((c, i) => cell(c.label.toUpperCase(), i, y, headH, 7, bold, rgb(1, 1, 1), 0.8));
      y -= headH;
    };
    if (repeatOnBreak) room(headH + rowH * 2 + (t.title ? 19 : 0));
    header();
    if (t.rows.length === 0) {
      cell(t.empty ?? "None", 0, y, rowH, 9, regular, MUTED);
      y -= rowH;
      page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 0.6, color: ROW_LINE });
    }
    t.rows.forEach((r, n) => {
      if (repeatOnBreak && y - rowH < FOOT) {
        newPage();
        header();
      }
      if (n % 2 === 0) page.drawRectangle({ x, y: y - rowH, width: w, height: rowH, color: ZEBRA });
      r.forEach((v, i) => cell(v, i, y, rowH, 9, regular, BODY));
      y -= rowH;
      page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 0.6, color: ROW_LINE });
    });
    if (t.totals) {
      if (repeatOnBreak) room(rowH + 2);
      page.drawRectangle({ x, y: y - rowH - 2, width: w, height: rowH + 2, color: TOTAL_BG });
      page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 0.9, color: INK });
      t.totals.forEach((v, i) => cell(v, i, y, rowH + 2, 9.5, bold, INK));
      y -= rowH + 2;
    }
  }
  const tableHeight = (t: TableSpec) => (t.title ? 19 : 0) + 20 + 18 * Math.max(1, t.rows.length) + (t.totals ? 20 : 0);

  if (spec.cover) drawCover(spec.cover);
  newPage();
  for (const b of spec.blocks) {
    switch (b.type) {
      case "title": {
        room(64);
        if (b.eyebrow) {
          text(fit(b.eyebrow.toUpperCase(), 7.5, inner, bold, 2.2), M, y - 7.5, 7.5, bold, accentText, 2.2);
          y -= 16;
        }
        const size = inner < 400 ? 20 : 23;
        for (const l of wrap(b.text, size, inner, bold).slice(0, 3)) {
          text(l, M, y - size, size, bold, INK);
          y -= size * 1.15;
        }
        y -= 6;
        if (b.subtitle) {
          for (const l of wrap(b.subtitle, 10, inner)) {
            text(l, M, y - 10, 10, regular, MUTED);
            y -= 14;
          }
        }
        y -= 10;
        break;
      }
      case "fields": {
        const cols = b.columns ?? 2;
        if (b.card) {
          const padX = 18;
          const rowsN = Math.ceil(b.rows.length / cols);
          const rowH = 28;
          const h = 12 + rowsN * rowH + 3;
          room(h);
          const colW = (inner - padX - 12) / cols;
          box(M, y, inner, h, 8, CARD, undefined, { color: CARD_EDGE, width: 0.6 });
          box(M, y, 4, h, 4, accent, { tl: true, bl: true });
          b.rows.forEach(([label, value], i) => {
            const cx = M + padX + (i % cols) * colW;
            const top = y - 12 - Math.floor(i / cols) * rowH;
            text(fit(label.toUpperCase(), 6.8, colW - 10, bold, 0.9), cx, top - 6.8, 6.8, bold, MUTED, 0.9);
            const vs = shrink(value || "-", 10.5, 7.5, colW - 10, bold);
            text(fit(value || "-", vs, colW - 10, bold), cx, top - 20, vs, bold, INK);
          });
          y -= h + 16;
          break;
        }
        const colW = inner / cols;
        for (let i = 0; i < b.rows.length; i += cols) {
          room(28);
          b.rows.slice(i, i + cols).forEach(([label, value], j) => {
            text(fit(label.toUpperCase(), 6.8, colW - 10, bold, 0.9), M + j * colW, y - 7, 6.8, bold, MUTED, 0.9);
            text(fit(value || "-", 10.5, colW - 10), M + j * colW, y - 21, 10.5, regular, INK);
          });
          y -= 28;
        }
        y -= 6;
        break;
      }
      case "table":
        drawTable(b, M, inner, true);
        y -= 13;
        break;
      case "split": {
        const gap = 16;
        const half = (inner - gap) / 2;
        room(Math.max(tableHeight(b.left), tableHeight(b.right)));
        const top = y;
        drawTable(b.left, M, half, false);
        const leftEnd = y;
        y = top;
        drawTable(b.right, M + half + gap, half, false);
        y = Math.min(y, leftEnd) - 15;
        break;
      }
      case "amount": {
        room(44);
        const h = 36;
        box(M, y, inner, h, 7, DARK);
        text(fit(b.label.toUpperCase(), 9, inner / 2, bold, 1.6), M + 18, y - h / 2 - 3.2, 9, bold, accent, 1.6);
        const v = T(b.value, bold);
        text(v, M + inner - 18 - bold.widthOfTextAtSize(v, 18), y - h / 2 - 6.3, 18, bold, rgb(1, 1, 1));
        y -= h + 14;
        break;
      }
      case "paragraph": {
        const size = b.size ?? 10.5;
        const f = b.bold ? bold : regular;
        const spacing = b.spaced ? 1 : 0;
        const lh = size * 1.7;
        if (b.emphasis?.length && !b.bold && !spacing) {
          // regular words with the filled-in values in bold, wrapped word by word with each word's own font
          const color = b.muted ? MUTED : BODY;
          const spaceW = regular.widthOfTextAtSize(" ", size);
          for (const para of b.text.split(/\n{2,}/)) {
            for (const sub of para.trim().split("\n")) {
              const words: Array<{ t: string; f: PDFFont; space: boolean }> = [];
              let space = false;
              for (const run of emphasisRuns(sub, b.emphasis)) {
                const f = run.bold ? bold : regular;
                for (const piece of run.text.split(/( +)/)) {
                  if (piece === "") continue;
                  if (/^ +$/.test(piece)) {
                    space = true;
                    continue;
                  }
                  words.push({ t: T(piece, f), f, space });
                  space = false;
                }
              }
              let line: typeof words = [];
              let lw = 0;
              const flush = () => {
                room(lh);
                // neighbouring words in the same font are drawn as one piece of text
                const pieces: Array<{ t: string; f: PDFFont; space: boolean }> = [];
                line.forEach((w, i) => {
                  const last = pieces[pieces.length - 1];
                  if (last && last.f === w.f) last.t += (w.space ? " " : "") + w.t;
                  else pieces.push({ ...w, space: i > 0 && w.space });
                });
                let x = M;
                for (const p of pieces) {
                  if (p.space) x += spaceW;
                  text(p.t, x, y - size, size, p.f, p.f === bold ? INK : color);
                  x += p.f.widthOfTextAtSize(p.t, size);
                }
                y -= lh;
                line = [];
                lw = 0;
              };
              for (const w of words) {
                const step = (line.length && w.space ? spaceW : 0) + w.f.widthOfTextAtSize(w.t, size);
                if (line.length && lw + step > inner) flush();
                lw += line.length && w.space ? step : w.f.widthOfTextAtSize(w.t, size);
                line.push(w);
              }
              if (line.length) flush();
            }
            y -= lh * 0.45;
          }
          break;
        }
        for (const para of b.text.split(/\n{2,}/)) {
          for (const l of wrap(para.trim(), size, inner - spacing * 60, f)) {
            room(lh);
            text(l, M, y - size, size, f, b.bold ? INK : b.muted ? MUTED : BODY, spacing);
            y -= lh;
          }
          y -= lh * 0.45;
        }
        break;
      }
      case "note": {
        if (b.tone === "warn") {
          const lines = wrap(b.text, 8, inner - 28);
          const h = lines.length * 11 + 14;
          room(h);
          box(M, y, inner, h, 6, WARN_BG, undefined, { color: tint(WARN_INK, 0.55), width: 0.6 });
          lines.forEach((l, i) => text(l, M + 14, y - 15 - i * 11, 8, regular, WARN_INK));
          y -= h + 12;
        } else {
          const lines = wrap(b.text, 8, inner);
          room(lines.length * 11 + 6);
          lines.forEach((l, i) => text(l, M, y - 9 - i * 11, 8, regular, MUTED));
          y -= lines.length * 11 + 12;
        }
        break;
      }
      case "signature": {
        room(120);
        y -= 60;
        page.drawLine({ start: { x: M, y }, end: { x: M + 190, y }, thickness: 1.1, color: INK });
        text(fit(b.name, 11, 260, bold), M, y - 15, 11, bold, INK);
        if (b.title) text(fit(b.title, 9, 260), M, y - 28, 9, regular, MUTED);
        if (b.seal) {
          const cx = W - M - 38;
          const cy = y + 4;
          page.drawCircle({ x: cx, y: cy, size: 36, borderColor: accent2, borderWidth: 0.8, borderDashArray: [2.2, 2.2] });
          for (const [i, word] of ["COMPANY", "DRY SEAL"].entries()) {
            const s = T(word, bold);
            text(s, cx - (bold.widthOfTextAtSize(s, 6.5) + 0.9 * s.length) / 2, cy + 2 - i * 9, 6.5, bold, shade(accent2, 0.15), 0.9);
          }
        }
        y -= 44;
        break;
      }
      case "cards": {
        // up to four side by side; more wrap onto further rows
        const per = Math.min(4, Math.max(1, b.items.length));
        const gap = 12;
        const cw = (inner - gap * (per - 1)) / per;
        const edges = [accent, accent2, DARK, tint(accent, 0.4)];
        for (let r = 0; r < b.items.length; r += per) {
          // one value size for the whole row, the largest at which every value fits; the card is as tall as what it holds
          const rowVs = Math.min(...b.items.slice(r, r + per).map((it) => shrink(it.value, 19, 10, cw - 26, bold)));
          const ch = 36 + rowVs + (b.items.slice(r, r + per).some((it) => it.note) ? 14 : 0);
          room(ch + 4);
          b.items.slice(r, r + per).forEach((it, i) => {
            const cx = M + i * (cw + gap);
            box(cx, y, cw, ch, 8, edges[(r + i) % edges.length]!);
            box(cx, y - 3, cw, ch - 3, 8, rgb(1, 1, 1), { bl: true, br: true }, { color: CARD_EDGE, width: 0.6 });
            text(fit(it.label.toUpperCase(), 6.8, cw - 26, bold, 1), cx + 13, y - 18, 6.8, bold, MUTED, 1);
            const vs = rowVs;
            text(fit(it.value, vs, cw - 26, bold), cx + 13, y - 18 - 7 - vs, vs, bold, INK);
            if (it.note) text(fit(it.note, 7.5, cw - 26, bold), cx + 13, y - ch + 10, 7.5, bold, accentText);
          });
          y -= ch + 12;
        }
        y -= 4;
        break;
      }
      case "spacer":
        y -= b.height;
        break;
    }
  }

  // footers, now that the page count is known: a light rule, the footer text, the page number, and the stripe along the foot
  const footer = [spec.footerNote?.trim(), spec.branding.footerText?.trim()].filter(Boolean).join(" · ");
  pages.forEach((p, i) => {
    if (i === 0 && spec.cover) return; // the cover has its own stripe and no footer
    page = p;
    page.drawLine({ start: { x: 0, y: 40 }, end: { x: W, y: 40 }, thickness: 0.6, color: RULE });
    const label = `Page ${i + 1} of ${pages.length}`;
    const lw = width(label, 7.5);
    if (footer) {
      // a long footer (a certificate's validity note and the company's text) takes two lines rather than being cut
      const fw = inner - lw - 20;
      const lines = wrap(footer, 7.5, fw);
      if (lines.length === 1) text(lines[0]!, M, 20, 7.5, regular, MUTED);
      else {
        text(fit(lines[0]!, 7.5, fw), M, 25, 7.5, regular, MUTED);
        text(fit(lines.slice(1).join(" "), 7.5, fw), M, 15, 7.5, regular, MUTED);
      }
    }
    text(T(label), W - M - lw, 20, 7.5, regular, MUTED);
    stripe(0, 0, W, STRIPE);
  });

  return doc.save({ useObjectStreams: false });
}
