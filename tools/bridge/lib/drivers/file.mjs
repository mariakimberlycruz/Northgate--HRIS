// Driver "file": reads punches from a text file (or a folder of daily files) that a device's own software exports and keeps appending to.
// CSV, TSV or JSON lines. Reads only what was added since the last look, and only complete lines, so a half-written line waits for the next time.
// A file that shrinks (rotated or replaced) is read again from the start; Northgate ignores a punch it already has, so a re-read is safe.
import { open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { mapRecord, mappingProblems } from "../mapping.mjs";

const MAX_BYTES = 20_000_000;

function splitLine(line, delimiter) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

async function targets(o) {
  if (o.path) return [o.path];
  const re = new RegExp(o.pattern ?? "\\.(csv|txt|log)$", "i");
  return (await readdir(o.dir)).filter((n) => re.test(n)).sort().map((n) => join(o.dir, n));
}

export default {
  name: "file",
  describe: "A CSV, TSV or JSON-lines file (or folder of them) that the device software exports",
  validate(o) {
    const out = [];
    if (!o.path && !o.dir) out.push('options.path (a file) or options.dir (a folder) is required');
    if (o.path && o.dir) out.push("use options.path or options.dir, not both");
    if (o.format !== undefined && !["csv", "tsv", "jsonl"].includes(o.format)) out.push('options.format must be "csv", "tsv" or "jsonl"');
    if (o.pattern !== undefined) {
      try {
        new RegExp(o.pattern);
      } catch {
        out.push("options.pattern is not a valid regular expression");
      }
    }
    return [...out, ...mappingProblems(o.fields, "options.fields")];
  },
  async poll({ options: o, cursor, offset }) {
    const format = o.format ?? "csv";
    const delimiter = o.delimiter ?? (format === "tsv" ? "\t" : ",");
    const hasHeader = format !== "jsonl" && o.header !== false;
    const files = { ...(cursor?.files ?? {}) };
    const punches = [];
    let rejected = 0;
    let budget = o.maxBytesPerPoll ?? MAX_BYTES;
    const seen = new Set();
    for (const file of await targets(o)) {
      const name = basename(file);
      seen.add(name);
      let st;
      try {
        st = await stat(file);
      } catch {
        continue;
      }
      const prev = files[name] ?? { offset: 0, header: null };
      let start = st.size < prev.offset ? 0 : prev.offset;
      let header = start === 0 ? null : prev.header;
      if (st.size === start || budget <= 0) {
        files[name] = { offset: start, header };
        continue;
      }
      const length = Math.min(st.size - start, budget);
      const fh = await open(file, "r");
      let text;
      try {
        const buf = Buffer.alloc(length);
        await fh.read(buf, 0, length, start);
        text = buf.toString("utf8");
      } finally {
        await fh.close();
      }
      const lastNl = text.lastIndexOf("\n");
      if (lastNl < 0) {
        files[name] = { offset: start, header };
        continue; // no complete line yet
      }
      const complete = text.slice(0, lastNl + 1);
      budget -= Buffer.byteLength(complete);
      const lines = complete.replace(/^﻿/, "").split(/\r?\n/);
      for (const line of lines) {
        if (line.trim() === "") continue;
        if (format === "jsonl") {
          let raw;
          try {
            raw = JSON.parse(line);
          } catch {
            rejected++;
            continue;
          }
          const r = mapRecord(raw, o.fields, offset);
          if (r.punch) punches.push(r.punch);
          else rejected++;
          continue;
        }
        const cells = splitLine(line, delimiter);
        if (hasHeader && header === null) {
          header = cells;
          continue;
        }
        const raw = header ? Object.fromEntries(header.map((h, i) => [h, cells[i]])) : cells;
        // a header name or a column number may be used in the mapping either way
        if (header) cells.forEach((c, i) => (raw[i] = c));
        const r = mapRecord(raw, o.fields, offset);
        if (r.punch) punches.push(r.punch);
        else rejected++;
      }
      files[name] = { offset: start + Buffer.byteLength(complete), header };
    }
    for (const name of Object.keys(files)) if (!seen.has(name)) delete files[name];
    return { punches, rejected, cursor: { files } };
  },
};
