// Reads the attendance file a time clock exports to a USB stick (D325). Brands differ (Nideka, ZKTeco .dat, Excel/CSV saved from the clock's own
// software), so nothing here assumes one layout: the delimiter, a header row, which column is the person's ID, the date and time, and the date
// order are all detected from the data, and every one of them can be set by HR when the guess is wrong or the file is ambiguous. A scan only
// ever becomes "ID X at time T"; the result goes through the same ingest as every other source.

export type DateOrder = "ymd" | "dmy" | "mdy";
export type Delimiter = "\t" | "," | ";" | "|" | " ";

/** Zero-based column positions. Either `datetime`, or `date` plus `time`. `direction` is optional (without it scans alternate in, out). */
export interface PunchColumns {
  pin?: number | undefined;
  datetime?: number | undefined;
  date?: number | undefined;
  time?: number | undefined;
  direction?: number | undefined;
}
export interface PunchFileOptions {
  delimiter?: Delimiter | undefined;
  hasHeader?: boolean | undefined;
  columns?: PunchColumns | undefined;
  dateOrder?: DateOrder | undefined;
}
export interface ParsedScan {
  line: number;
  pin: string;
  /** "YYYY-MM-DD HH:MM:SS" on the device's own clock */
  time: string;
  direction: "in" | "out" | null;
}
export interface PunchFileResult {
  delimiter: Delimiter;
  hasHeader: boolean;
  headers: string[];
  columns: PunchColumns;
  /** null when the dates could be read in more than one order and HR has not said which; `dateOrderChoices` lists the possibilities */
  dateOrder: DateOrder | null;
  dateOrderChoices: DateOrder[];
  /** the first few data lines as the file shows them, to check the guess by eye */
  sample: string[][];
  lines: number;
  scans: ParsedScan[];
  problems: Array<{ line: number; message: string }>;
  /** what must be decided before this file can be imported (empty = ready) */
  needs: string[];
}

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_LINES = 120_000;
const MAX_PROBLEMS = 25;
const SAMPLE_ROWS = 5;
const DELIMS: Delimiter[] = ["\t", ",", ";", "|"];

// -------------------------------------------------------------------------------------------------------------------------------------
// Text to cells
// -------------------------------------------------------------------------------------------------------------------------------------

/** Splits one line, honouring "quoted, cells" for comma/semicolon files. */
function splitLine(line: string, d: Delimiter): string[] {
  if (d === " ") return line.trim().split(/\s+/);
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"' && cur === "") quoted = true;
    else if (c === d) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function detectDelimiter(lines: string[]): Delimiter {
  const probe = lines.slice(0, 30);
  let best: { d: Delimiter; score: number } | null = null;
  for (const d of DELIMS) {
    const counts = probe.map((l) => splitLine(l, d).length);
    const min = Math.min(...counts);
    if (min < 2) continue;
    // a delimiter that splits every line into the same number of cells wins; more cells breaks ties
    const same = counts.every((c) => c === counts[0]);
    const score = (same ? 1000 : 0) + min;
    if (!best || score > best.score) best = { d, score };
  }
  return best?.d ?? " ";
}

// -------------------------------------------------------------------------------------------------------------------------------------
// Cells to values
// -------------------------------------------------------------------------------------------------------------------------------------

const TIME_PART = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?`;
const TIME_RE = new RegExp(`^${TIME_PART}$`);
const DATE_PART = String.raw`(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})`;
const DATE_RE = new RegExp(`^${DATE_PART}$`);
const COMPACT_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const DATETIME_RE = new RegExp(`^${DATE_PART}[T\\s]+${TIME_PART}$`);
const COMPACT_DATETIME_RE = /^(\d{4})(\d{2})(\d{2})[T\s]?(\d{2}):?(\d{2}):?(\d{2})$/;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const realDate = (y: number, m: number, d: number): boolean => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const fullYear = (y: number, digits: number): number => (digits <= 2 ? 2000 + y : y);

/** The three numbers of a date cell and how many digits the year part had, or null. Compact 20261127 is read as year, month, day. */
function dateParts(s: string): { a: number; b: number; c: number; aDigits: number; cDigits: number; compact: boolean } | null {
  let m = DATE_RE.exec(s);
  if (m) return { a: Number(m[1]), b: Number(m[2]), c: Number(m[3]), aDigits: m[1]!.length, cDigits: m[3]!.length, compact: false };
  m = COMPACT_DATE_RE.exec(s);
  if (m) return { a: Number(m[1]), b: Number(m[2]), c: Number(m[3]), aDigits: 4, cDigits: 2, compact: true };
  return null;
}

/**
 * Which orders can read these date cells. An order stands when it reads at least 95% of the cells that look like dates at all (a few bad
 * lines must not block the file; they are reported one by one later), and among those only the orders that read the most cells remain.
 */
function ordersFor(cells: string[]): DateOrder[] {
  const parts = cells.map(dateParts).filter((p): p is NonNullable<ReturnType<typeof dateParts>> => p !== null);
  if (parts.length === 0 || parts.length < cells.length * 0.95) return [];
  // a 4-digit first part can only be a year; a 4-digit last part can only be a year; compact dates are always year first
  const yearFirstOnly = parts.every((p) => p.aDigits === 4);
  const yearLastOnly = parts.every((p) => p.cDigits === 4);
  const reads: Array<[DateOrder, number]> = [
    ["ymd", yearLastOnly ? 0 : parts.filter((p) => realDate(fullYear(p.a, p.aDigits), p.b, p.c)).length],
    ["dmy", yearFirstOnly ? 0 : parts.filter((p) => realDate(fullYear(p.c, p.cDigits), p.b, p.a)).length],
    ["mdy", yearFirstOnly ? 0 : parts.filter((p) => realDate(fullYear(p.c, p.cDigits), p.a, p.b)).length],
  ];
  const best = Math.max(...reads.map(([, n]) => n));
  if (best < parts.length * 0.95) return [];
  return reads.filter(([, n]) => n === best).map(([o]) => o);
}

function toIsoDate(p: NonNullable<ReturnType<typeof dateParts>>, order: DateOrder): string | null {
  const [y, m, d, yd] = order === "ymd" ? [p.a, p.b, p.c, p.aDigits] : order === "dmy" ? [p.c, p.b, p.a, p.cDigits] : [p.c, p.a, p.b, p.cDigits];
  const year = fullYear(y, yd);
  return realDate(year, m, d) ? `${pad(year, 4)}-${pad(m)}-${pad(d)}` : null;
}

function toTime(m: RegExpExecArray | null, at = 0): string | null {
  if (!m) return null;
  let h = Number(m[at + 1]);
  const mi = Number(m[at + 2]);
  const s = m[at + 3] ? Number(m[at + 3]) : 0;
  const ap = m[at + 4]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
  }
  if (h > 23 || mi > 59 || s > 59) return null;
  return `${pad(h)}:${pad(mi)}:${pad(s)}`;
}

const WORD_IN = /^(in|i|c\/in|check ?in|clock ?in|ot ?in|entry|enter|0|3|4)$/i;
const WORD_OUT = /^(out|o|c\/out|check ?out|clock ?out|ot ?out|exit|leave|1|2|5)$/i;
/** Text in/out only. Numeric status codes differ by brand (0/1 on one, 1/2 on another), so numbers are never read as a direction unless HR picks that column and the device's own in/out key mode says so. */
const WORDS_ONLY_IN = /^(in|i|c\/in|check ?in|clock ?in|ot ?in|entry|enter)$/i;
const WORDS_ONLY_OUT = /^(out|o|c\/out|check ?out|clock ?out|ot ?out|exit|leave)$/i;

// -------------------------------------------------------------------------------------------------------------------------------------
// Column detection
// -------------------------------------------------------------------------------------------------------------------------------------

const HEAD = {
  pin: /^(pin|id|no\.?|enno|en-?no|user ?id|userid|person ?id|emp(loyee)?\.?\s*(id|no\.?|number|code)?|badge|card ?no|acc(ess)? ?no|ac-?no\.?)$/i,
  datetime: /^(date ?time|datetime|time ?stamp|timestamp|clock(ing)? ?time|punch ?time|check ?time|verify ?time)$/i,
  date: /^(date|day|punch date|work ?date)$/i,
  time: /^(time|punch|clock|clocking)$/i,
  direction: /^(status|state|in\/out|in-out|inout|mode|direction|type|punch ?type|dk|f\.?key|function)$/i,
};

function looksLikeHeader(row: string[]): boolean {
  // a header has no cell that is a time or a date
  return !row.some((c) => TIME_RE.test(c) || DATE_RE.test(c) || DATETIME_RE.test(c) || COMPACT_DATETIME_RE.test(c));
}

const column = (rows: string[][], i: number): string[] => rows.map((r) => r[i] ?? "");

function detectColumns(headers: string[], rows: string[][]): PunchColumns {
  const width = Math.max(headers.length, ...rows.slice(0, 50).map((r) => r.length));
  const cols: PunchColumns = {};
  const sample = rows.slice(0, 200);
  const all = (i: number, re: RegExp) => {
    const cells = column(sample, i).filter((c) => c !== "");
    return cells.length > 0 && cells.every((c) => re.test(c));
  };
  // by content first: the cell shapes are more reliable than headers (which are in any language and any spelling)
  for (let i = 0; i < width; i++) {
    if (cols.datetime === undefined && (all(i, DATETIME_RE) || all(i, COMPACT_DATETIME_RE))) cols.datetime = i;
  }
  if (cols.datetime === undefined) {
    for (let i = 0; i < width; i++) {
      const isDate = (() => {
        const cells = column(sample, i).filter((c) => c !== "");
        return cells.length > 0 && cells.every((c) => dateParts(c) !== null);
      })();
      if (cols.date === undefined && isDate) cols.date = i;
      else if (cols.time === undefined && all(i, TIME_RE)) cols.time = i;
    }
  }
  const used = new Set([cols.datetime, cols.date, cols.time]);
  // direction: only a column of in/out words is taken without being asked
  for (let i = 0; i < width; i++) {
    if (used.has(i)) continue;
    const cells = column(sample, i).filter((c) => c !== "");
    if (cells.length > 0 && cells.every((c) => WORDS_ONLY_IN.test(c) || WORDS_ONLY_OUT.test(c))) { cols.direction = i; break; }
  }
  // by header, for what content could not tell
  headers.forEach((h, i) => {
    const t = h.trim();
    if (cols.pin === undefined && HEAD.pin.test(t) && !used.has(i)) cols.pin = i;
    if (cols.direction === undefined && HEAD.direction.test(t) && !used.has(i)) cols.direction = i;
  });
  if (cols.pin === undefined) {
    // the first column that is not date, time or direction and holds short letters/digits
    for (let i = 0; i < width; i++) {
      if (used.has(i) || i === cols.direction) continue;
      const cells = column(sample, i).filter((c) => c !== "");
      if (cells.length > 0 && cells.every((c) => /^[0-9A-Za-z]{1,24}$/.test(c))) { cols.pin = i; break; }
    }
  }
  return cols;
}

// -------------------------------------------------------------------------------------------------------------------------------------
// The whole file
// -------------------------------------------------------------------------------------------------------------------------------------

export function parsePunchFile(text: string, options: PunchFileOptions = {}): PunchFileResult {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  const result: PunchFileResult = {
    delimiter: options.delimiter ?? "\t", hasHeader: false, headers: [], columns: {}, dateOrder: null, dateOrderChoices: [], sample: [], lines: lines.length,
    scans: [], problems: [], needs: [],
  };
  if (lines.length === 0) { result.needs.push("The file is empty."); return result; }
  const delimiter = options.delimiter ?? detectDelimiter(lines);
  result.delimiter = delimiter;
  const first = splitLine(lines[0]!, delimiter);
  const hasHeader = options.hasHeader ?? looksLikeHeader(first);
  result.hasHeader = hasHeader;
  const headers = hasHeader ? first : [];
  result.headers = headers;
  const body = lines.slice(hasHeader ? 1 : 0);
  const firstLineNo = hasHeader ? 2 : 1;
  const rows = body.map((l) => splitLine(l, delimiter));
  result.sample = rows.slice(0, SAMPLE_ROWS);
  if (rows.length === 0) { result.needs.push("The file has no scans in it."); return result; }

  const detected = detectColumns(headers, rows);
  const cols: PunchColumns = { ...detected, ...(options.columns ?? {}) };
  if (options.columns) {
    // HR's choice replaces the guess: choosing a datetime column drops a guessed date/time pair and the other way round
    if (options.columns.datetime !== undefined && options.columns.date === undefined && options.columns.time === undefined) { delete cols.date; delete cols.time; }
    if ((options.columns.date !== undefined || options.columns.time !== undefined) && options.columns.datetime === undefined) delete cols.datetime;
  }
  result.columns = cols;
  if (cols.pin === undefined) result.needs.push("Choose which column is the person's ID on the device.");
  if (cols.datetime === undefined && (cols.date === undefined || cols.time === undefined)) result.needs.push("Choose the column with the date and time (or one for the date and one for the time).");
  if (result.needs.length > 0) return result;

  // the date order, from the cells themselves when HR did not say
  const dateCells = rows.map((r) => {
    if (cols.datetime !== undefined) {
      const c = r[cols.datetime] ?? "";
      const m = DATETIME_RE.exec(c);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      const cm = COMPACT_DATETIME_RE.exec(c);
      return cm ? `${cm[1]}${cm[2]}${cm[3]}` : "";
    }
    return r[cols.date!] ?? "";
  }).filter((c) => c !== "");
  const choices = ordersFor(dateCells);
  result.dateOrderChoices = choices;
  const order: DateOrder | null = options.dateOrder ?? (choices.length === 1 ? choices[0]! : null);
  result.dateOrder = order;
  if (order === null) {
    result.needs.push(choices.length === 0 ? "Some dates in the file cannot be read. Check the date column." : "The dates could be read in more than one order. Choose how the device writes them (the X639U shows YY/MM/DD).");
    if (choices.length === 0) {
      // show which cells are the trouble rather than failing silently
      rows.forEach((r, i) => {
        const c = cols.datetime !== undefined ? (r[cols.datetime] ?? "") : (r[cols.date!] ?? "");
        if (result.problems.length < MAX_PROBLEMS && !DATETIME_RE.test(c) && dateParts(c) === null && !COMPACT_DATETIME_RE.test(c)) result.problems.push({ line: firstLineNo + i, message: `"${c.slice(0, 40)}" is not a date.` });
      });
    }
    return result;
  }

  const note = (line: number, message: string) => { if (result.problems.length < MAX_PROBLEMS) result.problems.push({ line, message }); };
  rows.forEach((r, i) => {
    const line = firstLineNo + i;
    const pin = (r[cols.pin!] ?? "").trim();
    if (!/^[0-9A-Za-z]{1,24}$/.test(pin)) { note(line, "The ID is empty or has characters other than letters and digits."); return; }
    let date: string | null = null;
    let time: string | null = null;
    if (cols.datetime !== undefined) {
      const c = r[cols.datetime] ?? "";
      const m = DATETIME_RE.exec(c);
      if (m) {
        date = toIsoDate({ a: Number(m[1]), b: Number(m[2]), c: Number(m[3]), aDigits: m[1]!.length, cDigits: m[3]!.length, compact: false }, order);
        time = toTime(m, 3);
      } else {
        const cm = COMPACT_DATETIME_RE.exec(c);
        if (cm) { date = toIsoDate({ a: Number(cm[1]), b: Number(cm[2]), c: Number(cm[3]), aDigits: 4, cDigits: 2, compact: true }, "ymd"); time = `${cm[4]}:${cm[5]}:${cm[6]}`; }
      }
    } else {
      const dp = dateParts(r[cols.date!] ?? "");
      date = dp ? toIsoDate(dp, dp.compact ? "ymd" : order) : null;
      time = toTime(TIME_RE.exec((r[cols.time!] ?? "").trim()));
    }
    if (!date || !time) { note(line, "The date or time cannot be read."); return; }
    let direction: "in" | "out" | null = null;
    if (cols.direction !== undefined) {
      const d = (r[cols.direction] ?? "").trim();
      // words are read as they are; a numeric column is read only when HR chose it (the options say so), 0/3/4 in and 1/2/5 out
      if (WORDS_ONLY_IN.test(d)) direction = "in";
      else if (WORDS_ONLY_OUT.test(d)) direction = "out";
      else if (options.columns?.direction !== undefined) direction = WORD_IN.test(d) ? "in" : WORD_OUT.test(d) ? "out" : null;
    }
    result.scans.push({ line, pin, time: `${date} ${time}`, direction });
  });
  if (result.scans.length === 0) result.needs.push("None of the lines could be read as a scan.");
  return result;
}
