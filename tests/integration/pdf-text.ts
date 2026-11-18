import { inflateSync } from "node:zlib";

/**
 * The text drawn on the pages of a PDF made by the shared renderer (platform/pdf, pdf-lib), for assertions. pdf-lib compresses page
 * content and writes text as hex strings, so the raw bytes do not contain it: this inflates each stream and decodes the strings shown
 * with Tj, one per line. Test use only.
 */
export function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1");
    } catch {
      body = m[1]!;
    }
    for (const t of body.matchAll(/<([0-9A-Fa-f]*)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
      out.push(t[1] !== undefined ? Buffer.from(t[1], "hex").toString("latin1") : t[2]!.replace(/\\(.)/g, "$1"));
    }
  }
  return out.join("\n");
}

/** 12345.6 -> "12,345.60", as the documents print money. */
export const printed = (n: number | string): string => {
  const [i, f] = Number(n).toFixed(2).split(".");
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};
