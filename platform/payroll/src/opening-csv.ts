import { DomainError } from "@northgate/validation";

/**
 * Opening year-to-date figures as a CSV file (D336). Pure parsing: it turns the file into the rows the JSON import takes, so every check on
 * the figures (employee number, year, dates, amounts, locked runs) stays in one place, the import itself.
 */

/** The columns, in the order the template has them. The last two are optional (13th month for a company that starts mid-year). */
export const OPENING_YTD_COLUMNS = ["employee_no", "tax_year", "through_date", "taxable_income", "tax_withheld", "basic_earned", "thirteenth_paid"] as const;
const REQUIRED = ["employee_no", "tax_year", "through_date", "taxable_income", "tax_withheld"];
const MAX_ROWS = 5000;

/** The downloadable template: the header and one made-up example row. */
export const OPENING_YTD_TEMPLATE = `${OPENING_YTD_COLUMNS.join(",")}\nEMP-0001,2027,2027-02-28,120000.00,8500.00,110000.00,0\n`;

export interface OpeningYtdCsvRow {
  employeeNo: string;
  taxYear: number;
  throughDate: string;
  taxableIncome: string;
  taxWithheld: string;
  basicEarned?: string;
  thirteenthPaid?: string;
}

/** Splits one line into fields: the delimiter, double quotes around a field, "" for a quote inside one. */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === "") {
      quoted = true;
      cur = "";
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const header = (h: string) => h.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
/** "1,234.50" or "₱1,234.50" (a spreadsheet's money format) becomes "1234.50"; anything else is passed on for the import to judge. */
const amount = (v: string) => v.replace(/^₱|^PHP\s*/i, "").replace(/,(?=\d{3}(\D|$))/g, "").trim();

export function parseOpeningYtdCsv(csv: string): OpeningYtdCsvRow[] {
  const lines = csv.split(/\r\n|\n|\r/);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0) throw new DomainError(422, "opening_ytd_invalid", "The file is empty.", { errors: [] });
  const head = lines[first]!;
  const delim = (head.match(/;/g)?.length ?? 0) > (head.match(/,/g)?.length ?? 0) ? ";" : ",";
  const cols = splitLine(head, delim).map(header);
  const missing = REQUIRED.filter((c) => !cols.includes(c));
  const unknown = cols.filter((c) => c !== "" && !(OPENING_YTD_COLUMNS as readonly string[]).includes(c));
  if (missing.length > 0 || unknown.length > 0) {
    const parts = [missing.length > 0 ? `missing column(s): ${missing.join(", ")}` : "", unknown.length > 0 ? `unknown column(s): ${unknown.join(", ")}` : ""].filter(Boolean);
    throw new DomainError(422, "opening_ytd_invalid", `The header row does not match the template (${parts.join("; ")}). The columns are ${OPENING_YTD_COLUMNS.join(", ")}.`, { errors: [] });
  }
  const at = (c: string) => cols.indexOf(c);
  const rows: OpeningYtdCsvRow[] = [];
  // row: the data row's number (1 for the first under the header), as the import names rows; the message gives the file's line number
  const errors: Array<{ row: number; employeeNo: string; message: string }> = [];
  let dataRow = 0;
  for (let i = first + 1; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trim() === "" || /^[,;\s]*$/.test(raw)) continue;
    dataRow++;
    const f = splitLine(raw, delim);
    const get = (c: string) => (at(c) >= 0 ? (f[at(c)] ?? "") : "");
    const employeeNo = get("employee_no");
    if (f.length > cols.length && f.slice(cols.length).some((x) => x !== "")) {
      errors.push({ row: dataRow, employeeNo, message: `Line ${i + 1} has more fields than the header (an amount with a thousands comma must be in quotes).` });
      continue;
    }
    const year = get("tax_year");
    if (!/^\d{4}$/.test(year)) {
      errors.push({ row: dataRow, employeeNo, message: `Line ${i + 1}: tax_year must be a year like 2027.` });
      continue;
    }
    const row: OpeningYtdCsvRow = { employeeNo, taxYear: Number(year), throughDate: get("through_date"), taxableIncome: amount(get("taxable_income")), taxWithheld: amount(get("tax_withheld")) };
    if (get("basic_earned") !== "") row.basicEarned = amount(get("basic_earned"));
    if (get("thirteenth_paid") !== "") row.thirteenthPaid = amount(get("thirteenth_paid"));
    rows.push(row);
  }
  if (errors.length > 0) throw new DomainError(422, "opening_ytd_invalid", `${errors.length} line(s) cannot be read; nothing was loaded.`, { errors });
  if (rows.length === 0) throw new DomainError(422, "opening_ytd_invalid", "The file has a header but no rows.", { errors: [] });
  if (rows.length > MAX_ROWS) throw new DomainError(422, "opening_ytd_invalid", `The file has ${rows.length} rows; at most ${MAX_ROWS} can be loaded at once.`, { errors: [] });
  return rows;
}
