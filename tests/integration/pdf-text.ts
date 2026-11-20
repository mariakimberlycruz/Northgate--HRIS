import { inflateSync } from "node:zlib";

/**
 * The text drawn on the pages of a PDF made by the shared renderer (platform/pdf, pdf-lib), for assertions. pdf-lib compresses page
 * content and writes text as hex strings, so the raw bytes do not contain it: this inflates each stream and decodes the strings shown
 * with Tj, one per line. With an embedded font (Inter, D258) the hex is glyph numbers, so it is read back through that font's ToUnicode
 * map, chosen by the font name set with Tf just before. Test use only.
 */
export function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const inflate = (s: string) => {
    try {
      return inflateSync(Buffer.from(s, "latin1")).toString("latin1");
    } catch {
      return s;
    }
  };
  const objects = new Map<string, string>();
  for (const m of raw.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) objects.set(m[1]!, m[2]!);
  const streamOf = (body: string | undefined) => {
    const m = body ? /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(body) : null;
    return m ? inflate(m[1]!) : "";
  };
  const utf16 = (hex: string) => Buffer.from(hex, "hex").swap16().toString("utf16le");

  // font resource name (e.g. F1) -> glyph number (4 hex digits) -> text
  const maps = new Map<string, Map<string, string>>();
  const cmapOf = (fontId: string) => {
    const ref = /\/ToUnicode (\d+) 0 R/.exec(objects.get(fontId) ?? "");
    if (!ref) return null;
    const cmap = streamOf(objects.get(ref[1]!));
    const map = new Map<string, string>();
    for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const p of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(p[1]!.toUpperCase(), utf16(p[2]!));
    }
    for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const p of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])/g)) {
        const lo = parseInt(p[1]!, 16);
        const hi = parseInt(p[2]!, 16);
        const list = p[3]!.startsWith("[") ? [...p[3]!.matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]!) : null;
        const start = list ? 0 : parseInt(p[3]!.slice(1, -1), 16);
        for (let g = lo; g <= hi; g++) {
          const text = list ? (list[g - lo] ? utf16(list[g - lo]!) : "") : String.fromCodePoint(start + g - lo);
          map.set(g.toString(16).toUpperCase().padStart(p[1]!.length, "0"), text);
        }
      }
    }
    return map;
  };
  const fontDicts = [...raw.matchAll(/\/Font\s*<<([\s\S]*?)>>/g)].map((m) => m[1]!);
  for (const m of raw.matchAll(/\/Font (\d+) 0 R/g)) fontDicts.push(objects.get(m[1]!) ?? "");
  for (const dict of fontDicts) {
    for (const e of dict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+) 0 R/g)) {
      const map = cmapOf(e[2]!);
      if (map) maps.set(e[1]!, map);
    }
  }

  // A file made of several PDFs (the 201 file merges them, D269) reuses font names such as /F1 for different fonts on different pages:
  // each page's content stream is read with that page's own fonts; streams no page names fall back to the file-wide names above.
  const cmapCache = new Map<string, Map<string, string> | null>();
  const cmapById = (id: string) => {
    if (!cmapCache.has(id)) cmapCache.set(id, cmapOf(id));
    return cmapCache.get(id)!;
  };
  const pageMaps = new Map<string, Map<string, Map<string, string>>>(); // content stream object id -> font name -> map
  for (const body of objects.values()) {
    if (!/\/Type\s*\/Page(?![s\w])/.test(body)) continue;
    const contents = /\/Contents\s+(\d+) 0 R/.exec(body)?.[1] ? [/\/Contents\s+(\d+) 0 R/.exec(body)![1]!] : [...(/\/Contents\s*\[([^\]]*)\]/.exec(body)?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((x) => x[1]!);
    const resRef = /\/Resources\s+(\d+) 0 R/.exec(body)?.[1];
    const res = resRef ? (objects.get(resRef) ?? "") : body;
    const fontRef = /\/Font\s+(\d+) 0 R/.exec(res)?.[1];
    const fontDict = fontRef ? (objects.get(fontRef) ?? "") : (/\/Font\s*<<([\s\S]*?)>>/.exec(res)?.[1] ?? "");
    const fonts = new Map<string, Map<string, string>>();
    for (const e of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+) 0 R/g)) {
      const map = cmapById(e[2]!);
      if (map) fonts.set(e[1]!, map);
    }
    for (const c of contents) pageMaps.set(c, fonts);
  }

  const out: string[] = [];
  for (const [id, objBody] of objects) {
    const m = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(objBody);
    if (!m) continue;
    const body = inflate(m[1]!);
    const own = pageMaps.get(id);
    let font = "";
    for (const t of body.matchAll(/\/([^\s/<>[\]()]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
      if (t[1] !== undefined) font = t[1];
      else if (t[2] !== undefined) {
        const map = own?.get(font) ?? maps.get(font);
        out.push(map ? (t[2].toUpperCase().match(/.{4}/g) ?? []).map((g) => map.get(g) ?? "?").join("") : Buffer.from(t[2], "hex").toString("latin1"));
      } else out.push(t[3]!.replace(/\\(.)/g, "$1"));
    }
  }
  return out.join("\n");
}

/** 12345.6 -> "12,345.60", as the documents print money. */
export const printed = (n: number | string): string => {
  const [i, f] = Number(n).toFixed(2).split(".");
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};
