export type CsvErrorCode = "unterminated_quote" | "empty" | "too_many_rows" | "bad_header";

export class CsvError extends Error {
  constructor(
    readonly code: CsvErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CsvError";
  }
}

export interface ParsedCsv {
  header: string[];
  rows: string[][];
  /** 1-based line in the source file where each row starts (for error reports). */
  lines: number[];
}

/**
 * RFC 4180 style CSV: quoted fields with commas, doubled quotes and line breaks; CRLF or LF; a leading BOM is ignored.
 * Completely blank lines are skipped. Rows are returned as they are (short or long rows included) so the caller can report them.
 */
export function parseCsv(text: string, opts: { maxRows?: number } = {}): ParsedCsv {
  const maxRows = opts.maxRows ?? 5000;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: Array<{ fields: string[]; line: number }> = [];

  let field = "";
  let fields: string[] = [];
  let inQuotes = false;
  let sawContent = false;
  let line = 1;
  let startLine = 1;

  const endField = () => {
    fields.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    const blank = fields.length === 1 && fields[0] === "" && !sawContent;
    if (!blank) records.push({ fields, line: startLine });
    fields = [];
    sawContent = false;
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      sawContent = true;
    } else if (c === ",") {
      sawContent = true;
      endField();
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRecord();
      line++;
      startLine = line;
    } else {
      sawContent = true;
      field += c;
    }
  }
  if (inQuotes) throw new CsvError("unterminated_quote", "A quoted field is never closed.");
  if (field !== "" || fields.length > 0 || sawContent) endRecord();

  const first = records.shift();
  if (!first) throw new CsvError("empty", "The file is empty.");
  const header = first.fields.map((h) => h.trim());
  if (header.some((h) => h === "")) throw new CsvError("bad_header", "The header has a blank column name.");
  if (new Set(header).size !== header.length) throw new CsvError("bad_header", "The header has a repeated column name.");
  if (records.length > maxRows) throw new CsvError("too_many_rows", `The file has more than ${maxRows} rows.`);
  return { header, rows: records.map((r) => r.fields), lines: records.map((r) => r.line) };
}
