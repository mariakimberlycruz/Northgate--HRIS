import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";

// One renderer for every PDF the product makes (payslips, certificates of employment, report exports): the company's letterhead on each
// page, then a list of blocks laid out top to bottom, breaking onto new pages as needed, and a footer with page numbers. What goes on the
// page is data (a DocSpec), so each company's layout settings decide the content without code changes (D180). Deterministic: the same spec
// gives the same bytes (fixed dates, no ids), so an unchanged payslip hashes the same.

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
  | { type: "title"; text: string; subtitle?: string }
  | { type: "fields"; rows: Array<[string, string]>; columns?: 1 | 2 | 3 }
  | ({ type: "table" } & TableSpec)
  | { type: "split"; left: TableSpec; right: TableSpec }
  | { type: "amount"; label: string; value: string }
  | { type: "paragraph"; text: string; size?: number; align?: "left" | "justify" }
  | { type: "note"; text: string; tone?: "muted" | "warn" }
  | { type: "signature"; name: string; title?: string }
  | { type: "spacer"; height: number };

export interface DocSpec {
  branding: Branding;
  showLogo?: boolean;
  paper?: "A4" | "Letter";
  orientation?: "portrait" | "landscape";
  title: string; // document metadata
  date: Date; // fixed creation date (determinism)
  blocks: Block[];
}

const PAPER = { A4: [595.28, 841.89], Letter: [612, 792] } as const;
const M = 40; // margin
const INK = rgb(0.09, 0.11, 0.16);
const MUTED = rgb(0.4, 0.44, 0.5);
const RULE = rgb(0.85, 0.87, 0.9);
const ZEBRA = rgb(0.965, 0.97, 0.978);
const WARN_BG = rgb(1, 0.965, 0.88);
const WARN_INK = rgb(0.55, 0.33, 0);

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return rgb(0.06, 0.11, 0.2);
  return rgb(parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255);
}
const tint = (c: RGB, t: number): RGB => rgb(c.red + (1 - c.red) * t, c.green + (1 - c.green) * t, c.blue + (1 - c.blue) * t);
/** Black or white text, whichever reads better on the colour. */
const inkOn = (c: RGB): RGB => (0.2126 * c.red + 0.7152 * c.green + 0.0722 * c.blue > 0.6 ? INK : rgb(1, 1, 1));

// The standard PDF fonts cover Windows-1252 only. Common characters outside it are spelled out; anything else becomes "?".
const SPELL: Record<string, string> = { "₱": "PHP ", "−": "-", " ": " ", " ": " ", " ": " " };
function safeText(font: PDFFont, s: string, cache: Map<string, boolean>): string {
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
    let ok = cache.get(ch);
    if (ok === undefined) {
      try {
        font.widthOfTextAtSize(ch, 10);
        ok = true;
      } catch {
        ok = false;
      }
      cache.set(ch, ok);
    }
    out += ok ? ch : "?";
  }
  return out;
}

export async function renderPdf(spec: DocSpec): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(spec.title);
  doc.setCreator("Northgate HRIS");
  doc.setProducer("Northgate HRIS");
  doc.setCreationDate(spec.date);
  doc.setModificationDate(spec.date);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const cache = new Map<string, boolean>();
  const T = (s: string, f: PDFFont = regular) => safeText(f, s, cache);
  const brand = hexToRgb(spec.branding.primaryColor);
  const brandSoft = tint(brand, 0.9);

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
  const footerSpace = 34;

  const textWidth = (s: string, size: number, f: PDFFont = regular) => f.widthOfTextAtSize(T(s, f), size);
  const fit = (s: string, size: number, width: number, f: PDFFont = regular): string => {
    let t = T(s, f);
    if (f.widthOfTextAtSize(t, size) <= width) return t;
    while (t.length > 1 && f.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
    return `${t}...`;
  };
  const wrap = (s: string, size: number, width: number, f: PDFFont = regular): string[] => {
    const lines: string[] = [];
    for (const para of T(s, f).split("\n")) {
      let line = "";
      for (const word of para.split(/ +/)) {
        const next = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(next, size) <= width || !line) line = next;
        else {
          lines.push(line);
          line = word;
        }
      }
      lines.push(line);
    }
    return lines;
  };
  const text = (s: string, x: number, yy: number, size: number, f: PDFFont = regular, color: RGB = INK) => page.drawText(s, { x, y: yy, size, font: f, color });

  function letterhead() {
    page = doc.addPage([W, H]);
    pages.push(page);
    let top = H - M;
    let x = M;
    const b = spec.branding;
    if (logo) {
      const s = Math.min(150 / logo.width, 46 / logo.height, 1);
      const lw = logo.width * s;
      const lh = logo.height * s;
      page.drawImage(logo, { x: M, y: top - lh, width: lw, height: lh });
      x = M + lw + 12;
      top = top - Math.max(0, (lh - 40) / 2);
    }
    text(fit(b.legalName, 13, W - M - x, bold), x, top - 13, 13, bold);
    let ly = top - 26;
    for (const line of [b.address, b.registrationLine].filter((v): v is string => Boolean(v && v.trim()))) {
      for (const l of wrap(line, 8.5, W - M - x).slice(0, 2)) {
        text(l, x, ly, 8.5, regular, MUTED);
        ly -= 11;
      }
    }
    const bottom = Math.min(ly + 4, H - M - (logo ? Math.min(46, logo.height * Math.min(150 / logo.width, 46 / logo.height, 1)) : 30)) - 8;
    page.drawRectangle({ x: M, y: bottom, width: inner, height: 2.2, color: brand });
    y = bottom - 18;
  }
  const room = (h: number) => {
    if (y - h < M + footerSpace) letterhead();
  };

  function drawTable(t: TableSpec, x: number, width: number, repeatOnBreak: boolean) {
    const weights = t.columns.map((c) => c.width ?? 1);
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / total) * width);
    const pad = 5;
    const rowH = 15;
    const cellX = (i: number) => x + widths.slice(0, i).reduce((a, b) => a + b, 0);
    const cell = (v: string, i: number, yy: number, size: number, f: PDFFont, color: RGB) => {
      const col = t.columns[i]!;
      const s = fit(v, size, widths[i]! - 2 * pad, f);
      const cx = col.align === "right" ? cellX(i) + widths[i]! - pad - f.widthOfTextAtSize(s, size) : cellX(i) + pad;
      text(s, cx, yy, size, f, color);
    };
    const header = () => {
      if (t.title) {
        text(fit(t.title.toUpperCase(), 8.5, width, bold), x, y - 9, 8.5, bold, brand);
        y -= 15;
      }
      page.drawRectangle({ x, y: y - rowH, width, height: rowH, color: brand });
      t.columns.forEach((c, i) => cell(c.label, i, y - rowH + 4.5, 8, bold, inkOn(brand)));
      y -= rowH;
    };
    if (repeatOnBreak) room(rowH * 3 + (t.title ? 15 : 0));
    header();
    if (t.rows.length === 0) {
      text(fit(t.empty ?? "None", 9, width - 2 * pad), x + pad, y - rowH + 4.5, 9, regular, MUTED);
      y -= rowH;
    }
    t.rows.forEach((r, n) => {
      if (repeatOnBreak && y - rowH < M + footerSpace) {
        letterhead();
        header();
      }
      if (n % 2 === 1) page.drawRectangle({ x, y: y - rowH, width, height: rowH, color: ZEBRA });
      r.forEach((v, i) => cell(v, i, y - rowH + 4.5, 9, regular, INK));
      y -= rowH;
    });
    if (t.totals) {
      if (repeatOnBreak) room(rowH + 2);
      page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: 0.8, color: brand });
      page.drawRectangle({ x, y: y - rowH, width, height: rowH, color: brandSoft });
      t.totals.forEach((v, i) => cell(v, i, y - rowH + 4.5, 9, bold, INK));
      y -= rowH;
    }
    page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: 0.5, color: RULE });
  }
  const tableHeight = (t: TableSpec) => (t.title ? 15 : 0) + 15 * (1 + Math.max(1, t.rows.length) + (t.totals ? 1 : 0));

  letterhead();
  for (const b of spec.blocks) {
    switch (b.type) {
      case "title": {
        room(40);
        text(fit(b.text, 17, inner, bold), M, y - 17, 17, bold, brand);
        y -= 22;
        if (b.subtitle) {
          for (const l of wrap(b.subtitle, 9.5, inner)) {
            text(l, M, y - 10, 9.5, regular, MUTED);
            y -= 13;
          }
        }
        y -= 10;
        break;
      }
      case "fields": {
        const cols = b.columns ?? 2;
        const colW = inner / cols;
        for (let i = 0; i < b.rows.length; i += cols) {
          room(28);
          b.rows.slice(i, i + cols).forEach(([label, value], j) => {
            text(fit(label.toUpperCase(), 7, colW - 8, bold), M + j * colW, y - 8, 7, bold, MUTED);
            text(fit(value || "-", 10, colW - 8), M + j * colW, y - 21, 10);
          });
          y -= 28;
        }
        y -= 6;
        break;
      }
      case "table":
        drawTable(b, M, inner, true);
        y -= 14;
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
        y = Math.min(y, leftEnd) - 14;
        break;
      }
      case "amount": {
        room(34);
        page.drawRectangle({ x: M, y: y - 28, width: inner, height: 28, color: brand });
        const ink = inkOn(brand);
        text(fit(b.label.toUpperCase(), 10, inner / 2, bold), M + 10, y - 18, 10, bold, ink);
        const v = T(b.value, bold);
        text(v, M + inner - 10 - bold.widthOfTextAtSize(v, 15), y - 19.5, 15, bold, ink);
        y -= 40;
        break;
      }
      case "paragraph": {
        const size = b.size ?? 10.5;
        const lh = size * 1.5;
        for (const para of b.text.split(/\n{2,}/)) {
          for (const l of wrap(para.trim(), size, inner)) {
            room(lh);
            text(l, M, y - size, size);
            y -= lh;
          }
          y -= lh * 0.6;
        }
        break;
      }
      case "note": {
        const lines = wrap(b.text, 8, inner - 16);
        const h = lines.length * 11 + 10;
        room(h);
        if (b.tone === "warn") page.drawRectangle({ x: M, y: y - h, width: inner, height: h, color: WARN_BG, borderColor: WARN_INK, borderWidth: 0.6 });
        lines.forEach((l, i) => text(l, M + 8, y - 13 - i * 11, 8, regular, b.tone === "warn" ? WARN_INK : MUTED));
        y -= h + 10;
        break;
      }
      case "signature": {
        room(80);
        y -= 46;
        page.drawLine({ start: { x: M, y }, end: { x: M + 200, y }, thickness: 0.8, color: INK });
        text(fit(b.name, 10.5, 260, bold), M, y - 14, 10.5, bold);
        if (b.title) text(fit(b.title, 9, 260), M, y - 27, 9, regular, MUTED);
        y -= 40;
        break;
      }
      case "spacer":
        y -= b.height;
        break;
    }
  }

  // footers, now that the page count is known
  const footer = spec.branding.footerText?.trim() ?? "";
  pages.forEach((p, i) => {
    page = p;
    p.drawLine({ start: { x: M, y: M + 14 }, end: { x: W - M, y: M + 14 }, thickness: 0.5, color: RULE });
    const label = `Page ${i + 1} of ${pages.length}`;
    if (footer) text(fit(footer, 7.5, inner - textWidth(label, 7.5) - 20), M, M + 2, 7.5, regular, MUTED);
    text(label, W - M - textWidth(label, 7.5), M + 2, 7.5, regular, MUTED);
  });

  return doc.save({ useObjectStreams: false });
}
