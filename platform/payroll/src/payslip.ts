import { Decimal } from "decimal.js";
import { brandingOf, type Block, type DocSpec, type DocumentSettings, type TableSpec } from "@northgate/platform-pdf";

// The payslip, as data for the shared renderer (D180). What appears is decided by the company's payslip settings: title, detailed or
// compact (side by side) layout, quantity and rate details, attendance summary, year-to-date totals, employer contributions, the pay
// group, a note to employees and the confidentiality line. Any pay item the company defines appears on its own line automatically.
// Pure: the caller reads the data; this only arranges it.

export interface PayslipLine {
  code: string;
  description: string;
  kind: string; // earning | deduction | tax | employer_contribution | adjustment
  amount: Decimal.Value;
  quantity?: Decimal.Value | null;
  rate?: Decimal.Value | null;
}
export interface PayslipData {
  employeeName: string;
  employeeNo: string;
  position?: string | null;
  department?: string | null;
  payGroup: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  gross: Decimal.Value;
  totalDeductions: Decimal.Value;
  net: Decimal.Value;
  lines: PayslipLine[];
  deferred: Array<{ description: string; amount: string }>;
  ytd?: { gross: string; tax: string; net: string } | null;
  unverified: boolean;
}

const money = (v: Decimal.Value): string => {
  const d = new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const [i, f] = d.abs().toFixed(2).split(".");
  return `${d.isNegative() ? "-" : ""}${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};
const longDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-PH", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
const qty = (l: PayslipLine): string => {
  if (l.quantity === null || l.quantity === undefined) return "";
  const q = new Decimal(l.quantity).toDecimalPlaces(2).toString();
  const unit = l.code === "LATE" || l.code === "UNDERTIME" ? " min" : l.code === "ABSENCE" ? " day(s)" : "";
  return l.rate !== null && l.rate !== undefined ? `${q}${unit} x ${money(l.rate)}` : `${q}${unit}`;
};

export const isEarning = (l: PayslipLine) => l.kind === "earning" || (l.kind === "adjustment" && new Decimal(l.amount).gt(0));
export const isDeduction = (l: PayslipLine) => l.kind === "deduction" || l.kind === "tax" || (l.kind === "adjustment" && new Decimal(l.amount).lt(0));

export function payslipSpec(settings: DocumentSettings, p: PayslipData): DocSpec {
  const L = settings.payslip;
  const details = L.showRateDetails;
  const earnings = p.lines.filter(isEarning);
  const deductions = p.lines.filter(isDeduction);
  const employer = p.lines.filter((l) => l.kind === "employer_contribution");

  const cols = (withDetail: boolean) => (withDetail ? [{ label: "Item", width: 2.6 }, { label: "Details", width: 1.6 }, { label: "Amount", align: "right" as const, width: 1.2 }] : [{ label: "Item", width: 3 }, { label: "Amount", align: "right" as const, width: 1.2 }]);
  const row = (l: PayslipLine, withDetail: boolean, abs: boolean) => (withDetail ? [l.description, qty(l), money(abs ? new Decimal(l.amount).abs() : l.amount)] : [l.description, money(abs ? new Decimal(l.amount).abs() : l.amount)]);
  const total = (label: string, v: Decimal.Value, withDetail: boolean) => (withDetail ? [label, "", money(v)] : [label, money(v)]);

  const detailCols = details && L.layout === "detailed";
  const earnTable: TableSpec = { title: "Earnings", columns: cols(detailCols), rows: earnings.map((l) => row(l, detailCols, false)), totals: total("Gross pay", p.gross, detailCols), empty: "No earnings" };
  const dedTable: TableSpec = { title: "Deductions", columns: cols(false), rows: deductions.map((l) => row(l, false, true)), totals: total("Total deductions", p.totalDeductions, false), empty: "No deductions" };

  const fields: Array<[string, string]> = [["Employee", p.employeeName], ["Employee no.", p.employeeNo]];
  if (p.position) fields.push(["Position", p.position]);
  if (p.department) fields.push(["Department", p.department]);
  if (L.showPayGroup) fields.push(["Pay group", p.payGroup]);
  fields.push(["Pay period", `${longDate(p.periodStart)} to ${longDate(p.periodEnd)}`], ["Pay date", longDate(p.payDate)]);

  const blocks: Block[] = [{ type: "title", text: L.title, eyebrow: "Payroll" }, { type: "fields", rows: fields, columns: 3, card: true }];
  if (L.layout === "compact") blocks.push({ type: "split", left: earnTable, right: dedTable });
  else blocks.push({ type: "table", ...earnTable }, { type: "table", ...dedTable });
  blocks.push({ type: "amount", label: "Net pay", value: `PHP ${money(p.net)}` });

  for (const f of p.deferred) blocks.push({ type: "note", text: `Deferred to a later pay so your net pay stays above zero: ${f.description} ${f.amount}` });

  if (L.showAttendance) {
    const att = p.lines.filter((l) => ["ABSENCE", "LATE", "UNDERTIME"].includes(l.code) && l.quantity !== null && l.quantity !== undefined);
    const fieldsAtt: Array<[string, string]> = att.map((l) => [l.code === "ABSENCE" ? "Absences" : l.code === "LATE" ? "Late" : "Undertime", qty({ ...l, rate: null })]);
    blocks.push(fieldsAtt.length > 0 ? { type: "fields", rows: fieldsAtt, columns: 3 } : { type: "note", text: "Attendance: no absences, late arrivals or undertime were deducted this period." });
  }
  if (L.showYearToDate && p.ytd) {
    blocks.push({ type: "fields", rows: [["Gross pay, year to date", `PHP ${money(p.ytd.gross)}`], ["Tax withheld, year to date", `PHP ${money(p.ytd.tax)}`], ["Net pay, year to date", `PHP ${money(p.ytd.net)}`]], columns: 3 });
  }
  if (L.showEmployerContributions && employer.length > 0) {
    blocks.push({ type: "table", title: "Paid by your employer (not deducted from you)", columns: cols(false), rows: employer.map((l) => row(l, false, false)) });
  }
  if (L.note.trim()) blocks.push({ type: "paragraph", text: L.note, size: 9 });
  if (p.unverified) blocks.push({ type: "note", tone: "warn", text: "DEVELOPMENT ONLY: statutory rules used for this payslip have not been verified by a payroll specialist." });
  if (L.confidentialLine.trim()) blocks.push({ type: "note", text: L.confidentialLine });

  return {
    branding: brandingOf(settings),
    showLogo: L.showLogo,
    paper: L.paper,
    title: `${L.title} ${p.employeeNo} ${p.periodStart} to ${p.periodEnd}`,
    date: new Date(`${p.payDate}T00:00:00Z`),
    blocks,
  };
}
