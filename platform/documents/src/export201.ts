import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont } from "pdf-lib";
import { brandingOf, renderPdf, type Block, type DocumentSettings } from "@northgate/platform-pdf";
import type { Checklist, ChecklistStatus } from "./file201.js";

// The printable 201 file (decision D269, Slice 5): one PDF, an index page then the documents in category order, every page
// watermarked with who exported it and when. Rendering only: who may export, what is included and the log live in DocumentService.

/** One checklist line's document, as the export sees it: its bytes when included, or why it is not in the file. */
export interface ExportEntry {
  documentTypeId: string;
  /** null when the document is included; otherwise the reason it is left out. */
  leftOut: "sensitive" | "no_access" | null;
  file: { bytes: Uint8Array; contentType: string } | null;
}

export interface ExportInput {
  settings: DocumentSettings;
  checklist: Checklist;
  entries: Map<string, ExportEntry>;
  employee: { employeeNo: string; name: string; dateHired: string; position: string | null; govOnFile: Array<[string, boolean]> };
  exporter: string;
  at: Date;
}

const CATEGORY_LABEL: Record<string, string> = {
  hiring: "Hiring", identity: "Identity", government_tax: "Government and tax", education: "Education and history", medical: "Medical",
  family: "Family and contacts", employment: "During employment", discipline: "Discipline", separation: "Separation", other: "Other",
};
/** The status column: short words, with the date that matters. */
function statusText(s: ChecklistStatus, verifiedAt: string | null, expiresOn: string | null): string {
  switch (s) {
    case "missing": return "Missing";
    case "uploaded": return expiresOn ? `Not verified, exp. ${expiresOn}` : "Not verified";
    case "verified": return `Verified ${verifiedAt?.slice(0, 10) ?? ""}`.trim();
    case "expiring": return `Expires ${expiresOn ?? ""}`.trim();
    case "expired": return `Expired ${expiresOn ?? ""}`.trim();
  }
}

/** Text the standard PDF fonts can draw (WinAnsi); anything else becomes "?". */
const winAnsi = (s: string): string => s.replace(/[^ -~ -ÿ]/g, "?");
const manila = (d: Date): string =>
  new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

type Prepared = { kind: "pdf"; doc: PDFDocument } | { kind: "png" | "jpeg"; bytes: Uint8Array } | { kind: "none"; why: string };

async function prepare(file: ExportEntry["file"]): Promise<Prepared> {
  if (!file) return { kind: "none", why: "" };
  const b = file.bytes;
  if (file.contentType === "application/pdf") {
    try {
      const doc = await PDFDocument.load(b, { ignoreEncryption: false, updateMetadata: false });
      // a file can load and still have no usable pages: copy them once into a scratch document to be sure they merge
      if (doc.getPageCount() === 0) throw new Error("no pages");
      await (await PDFDocument.create()).copyPages(doc, doc.getPageIndices());
      return { kind: "pdf", doc };
    } catch {
      return { kind: "none", why: "Not merged (unreadable)" };
    }
  }
  if (file.contentType === "image/png" || file.contentType === "image/jpeg") {
    // an image with a valid header can still be broken: embed it once into a scratch document to be sure
    try {
      const scratch = await PDFDocument.create();
      if (file.contentType === "image/png") await scratch.embedPng(b);
      else await scratch.embedJpg(b);
      return { kind: file.contentType === "image/png" ? "png" : "jpeg", bytes: b };
    } catch {
      return { kind: "none", why: "Not merged (unreadable)" };
    }
  }
  return { kind: "none", why: "Not merged (Word)" };
}

/** Builds the PDF. Returns the bytes and how many documents were merged or not. */
export async function renderFile201(x: ExportInput): Promise<{ bytes: Uint8Array; merged: number; notMerged: number }> {
  // what each line's document will be, before the index is drawn (the index says what happened to each)
  const prepared = new Map<string, Prepared>();
  for (const it of x.checklist.items) {
    const e = x.entries.get(it.documentTypeId);
    if (it.documentId && e && e.leftOut === null) prepared.set(it.documentTypeId, await prepare(e.file));
  }
  const inFile = (typeId: string, hasDoc: boolean): string => {
    if (!hasDoc) return "-";
    const e = x.entries.get(typeId);
    if (e?.leftOut === "sensitive") return "Left out (sensitive)";
    if (e?.leftOut === "no_access") return "Left out (no access)";
    const p = prepared.get(typeId);
    if (!p) return "-";
    if (p.kind === "none") return p.why || "Not merged";
    return "Included";
  };

  const blocks: Block[] = [
    { type: "title", eyebrow: "Personnel record", text: "201 File", subtitle: winAnsi(x.employee.name) },
    {
      type: "fields", columns: 2, card: true,
      rows: [
        ["Employee no.", winAnsi(x.employee.employeeNo)],
        ["Date hired", x.employee.dateHired],
        ["Position", winAnsi(x.employee.position ?? "-")],
        ["Completion", `${x.checklist.percent}% (${x.checklist.complete} of ${x.checklist.required} required documents verified)`],
        ...x.employee.govOnFile.map(([label, on]): [string, string] => [label, on ? "On file" : "Not on file"]),
        ["Exported by", winAnsi(x.exporter)],
        ["Exported on", manila(x.at)],
      ],
    },
    // one table per category, in Part A order, so that names and statuses print in full
    ...[...new Set(x.checklist.items.map((it) => it.category))].map((cat): Block => ({
      type: "table", title: CATEGORY_LABEL[cat] ?? cat,
      columns: [{ label: "Document", width: 3.0 }, { label: "Status", width: 1.5 }, { label: "In this file", width: 1.6 }],
      rows: x.checklist.items.filter((it) => it.category === cat).map((it) => [
        winAnsi(it.name) + (it.required ? "" : " (optional)"),
        statusText(it.status, it.verifiedAt, it.expiresOn),
        inFile(it.documentTypeId, it.documentId !== null),
      ]),
    })),
    ...(x.checklist.items.length === 0 ? [{ type: "note", text: "No documents are required and none are on file." } as Block] : []),
    {
      type: "note", tone: "muted",
      text: "Documents follow in the order of this list. Word files and PDFs that cannot be read are not merged: open them in Northgate. Government numbers and bank details are never printed in this file.",
    },
  ];
  const index = await renderPdf({ branding: brandingOf(x.settings), title: `201 File ${x.employee.employeeNo}`, date: x.at, blocks });
  const out = await PDFDocument.load(index);

  let merged = 0;
  let notMerged = 0;
  for (const it of x.checklist.items) {
    const p = prepared.get(it.documentTypeId);
    if (!p) continue;
    if (p.kind === "none") {
      notMerged++;
      continue;
    }
    if (p.kind === "pdf") {
      const pages = await out.copyPages(p.doc, p.doc.getPageIndices());
      for (const pg of pages) out.addPage(pg);
    } else {
      const img = p.kind === "png" ? await out.embedPng(p.bytes) : await out.embedJpg(p.bytes);
      const page = out.addPage([595.28, 841.89]);
      const margin = 48;
      const scale = Math.min((595.28 - 2 * margin) / img.width, (841.89 - 2 * margin - 40) / img.height, 1 * 4);
      const w = img.width * scale;
      const h = img.height * scale;
      page.drawText(winAnsi(it.name), { x: margin, y: 841.89 - margin, size: 11, font: await out.embedFont(StandardFonts.HelveticaBold) });
      page.drawImage(img, { x: (595.28 - w) / 2, y: 841.89 - margin - 24 - h, width: w, height: h });
    }
    merged++;
  }

  await watermark(out, await out.embedFont(StandardFonts.Helvetica), `Exported by ${winAnsi(x.exporter)} on ${manila(x.at)}`, `CONFIDENTIAL - 201 file of ${winAnsi(x.employee.employeeNo)}`);
  out.setTitle(`201 File ${x.employee.employeeNo}`);
  out.setCreationDate(x.at);
  out.setModificationDate(x.at);
  // no object streams: plain page objects (and simpler for anything that inspects the file)
  return { bytes: await out.save({ useObjectStreams: false }), merged, notMerged };
}

async function watermark(doc: PDFDocument, font: PDFFont, line: string, diagonal: string): Promise<void> {
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.min(width, height) / 18;
    const w = font.widthOfTextAtSize(diagonal, size);
    page.drawText(diagonal, { x: width / 2 - (w / 2) * Math.cos(Math.PI / 4), y: height / 2 - (w / 2) * Math.sin(Math.PI / 4), size, font, color: rgb(0.75, 0.75, 0.78), opacity: 0.25, rotate: degrees(45) });
    page.drawText(line, { x: 24, y: 12, size: 7, font, color: rgb(0.35, 0.35, 0.4) });
  }
}
