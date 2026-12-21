import { Decimal } from "decimal.js";
import type { SensitiveReader } from "@northgate/platform-audit";
import type { Tx } from "@northgate/platform-db";
import { accessLevel, type HrScope } from "@northgate/platform-hr";
import { fieldVisible, type Principal } from "@northgate/platform-identity";
import type { Resource } from "@northgate/platform-identity";

// The semantic layer: each report and metric is defined once here, with its own definition string, the permission it needs, and the
// columns that are sensitive fields. Row-level security is applied in the query layer: every report starts from the people the
// principal may read (company, team, own or tenant scope), and a sensitive column is only filled for someone who holds the field right.

export type Row = Record<string, any>;
export type ColumnType = "text" | "number" | "money" | "date";
export interface ReportColumn {
  key: string;
  label: string;
  type: ColumnType;
  /** The field-rule key that must be visible to the principal for this column to carry values. */
  sensitive?: string;
}
export interface Person {
  id: string;
  employeeNo: string;
  name: string;
  status: string;
  hired: string;
  separated: string | null;
  companyId: string | null;
  branchId: string | null;
  departmentId: string | null;
  department: string;
  position: string;
  employmentType: string;
}
export interface ReportContext {
  tx: Tx;
  principal: Principal;
  tenantId: string;
  today: string;
  people: Person[];
  sensitive: SensitiveReader;
  /** Which sensitive columns the caller selected (so a hidden one is never read). */
  selected: Set<string>;
  params: Record<string, any>;
  /** Leave still to be used this year, from the leave service (D340). */
  minUse?: (tx: Tx, year: number, asOf: string) => Promise<Row[]>;
}
export interface ReportDef {
  key: string;
  title: string;
  description: string;
  /** The permission needed to run it, over and above the row scope. */
  permission: string;
  columns: ReportColumn[];
  params: Array<{ name: string; description: string }>;
  run(c: ReportContext): Promise<Row[]>;
  /** The number cards on the PDF (D263), worked out from the rows: at most four. */
  summary?: SummaryCard[];
}

/**
 * One number card: the count of rows, the count of different values in a column, the sum of a column, or one column's sum as a percentage of
 * another's. Sums are exact (decimal), never floating point.
 */
export type SummaryCard =
  | { label: string; rows: true }
  | { label: string; distinct: string }
  | { label: string; sum: string }
  | { label: string; percent: [string, string] };

/** The cards for a report's rows. A card that needs a masked (or missing) column is left out. */
export function summarize(cards: SummaryCard[] | undefined, columns: Array<{ key: string; type: ColumnType }>, rows: Row[], masked: string[]): Array<{ label: string; value: string }> {
  const type = new Map(columns.map((c) => [c.key, c.type]));
  const usable = (k: string) => type.has(k) && !masked.includes(k);
  const total = (k: string): Decimal => rows.reduce<Decimal>((n, r) => (r[k] === null || r[k] === undefined || r[k] === "" ? n : n.plus(new Decimal(String(r[k])))), new Decimal(0));
  const groups = (d: Decimal, places: number) => {
    const [i, f] = d.toDecimalPlaces(places, Decimal.ROUND_HALF_UP).toFixed(places).split(".");
    return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${f ? `.${f}` : ""}`;
  };
  const show = (k: string, d: Decimal) => (type.get(k) === "money" ? `PHP ${groups(d, 2)}` : groups(d, d.isInteger() ? 0 : 2));
  const out: Array<{ label: string; value: string }> = [];
  for (const c of cards ?? []) {
    if ("rows" in c) out.push({ label: c.label, value: groups(new Decimal(rows.length), 0) });
    else if ("distinct" in c) {
      if (usable(c.distinct)) out.push({ label: c.label, value: groups(new Decimal(new Set(rows.map((r) => String(r[c.distinct] ?? ""))).size), 0) });
    } else if ("sum" in c) {
      if (usable(c.sum)) out.push({ label: c.label, value: show(c.sum, total(c.sum)) });
    } else if (usable(c.percent[0]) && usable(c.percent[1])) {
      const den = total(c.percent[1]);
      out.push({ label: c.label, value: `${den.isZero() ? "0.00" : groups(total(c.percent[0]).div(den).times(100), 2)}%` });
    }
  }
  return out.slice(0, 4);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const d2 = (v: Decimal.Value): string => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const addDays = (s: string, n: number): string => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addYears = (s: string, n: number): string => `${String(Number(s.slice(0, 4)) + n).padStart(4, "0")}${s.slice(4)}`;
export const employedOn = (p: Person, d: string): boolean => p.hired <= d && (p.separated === null || p.separated > d);

const dateParam = (c: ReportContext, name: string, dflt: string): string => {
  const v = c.params[name] ?? dflt;
  if (!isIsoDate(v)) throw Object.assign(new Error(`${name} must be a real date like 2025-03-01.`), { badParam: true });
  return v;
};
const range = (c: ReportContext, defaultFrom: string): { from: string; to: string } => {
  const from = dateParam(c, "from", defaultFrom);
  const to = dateParam(c, "to", c.today);
  if (to < from) throw Object.assign(new Error("to must not be before from."), { badParam: true });
  return { from, to };
};

/** The people the principal may read as of a date, with the department and position they held then. */
export async function visiblePeople(tx: Tx, principal: Principal, scope: HrScope, asOf: string): Promise<Person[]> {
  const rows = await tx.query(
    `SELECT e.id, e.tenant_id, e.user_id, e.employee_no, e.first_name, e.last_name, e.status, e.company_id,
            to_char(e.date_hired,'YYYY-MM-DD') AS hired, to_char(e.separated_on,'YYYY-MM-DD') AS sep,
            m.department_id, m.branch_id, m.employment_type, d.name AS department, p.title AS position
       FROM employee e
       LEFT JOIN LATERAL (SELECT * FROM employment x WHERE x.employee_id = e.id AND x.deleted_at IS NULL AND x.effective_from <= $1::date ORDER BY x.effective_from DESC LIMIT 1) m ON true
       LEFT JOIN department d ON d.id = m.department_id
       LEFT JOIN position p ON p.id = (SELECT position_id FROM employment y WHERE y.id = m.id)
      WHERE e.deleted_at IS NULL
      ORDER BY lower(e.last_name), lower(e.first_name), e.id LIMIT 5000`,
    [asOf],
  );
  return rows.flatMap((r): Person[] => {
    const res: Resource = { tenantId: r["tenant_id"], ...(r["user_id"] ? { ownerUserId: r["user_id"] } : {}), subjectId: r["id"], companyId: r["company_id"] };
    if (accessLevel(principal, "employee.read", res, scope) === null) return [];
    return [{
      id: r["id"], employeeNo: r["employee_no"], name: `${r["last_name"]}, ${r["first_name"]}`, status: r["status"], hired: r["hired"], separated: r["sep"], companyId: r["company_id"], branchId: r["branch_id"],
      departmentId: r["department_id"], department: r["department"] ?? "(no department)", position: r["position"] ?? "", employmentType: r["employment_type"] ?? "",
    }];
  });
}

const GROUPS: Record<string, (p: Person) => string> = {
  department: (p) => p.department,
  status: (p) => p.status,
  employment_type: (p) => p.employmentType || "(none)",
  company: (p) => p.companyId ?? "(none)",
  branch: (p) => p.branchId ?? "(none)",
};

// ---------------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------------

export const REPORTS: ReportDef[] = [
  {
    key: "headcount",
    title: "Headcount",
    summary: [{ label: "People", sum: "headcount" }, { label: "Groups", rows: true }],
    description: "People employed on a date, grouped by department, status, employment type, company or branch.",
    permission: "report.read",
    columns: [{ key: "group", label: "Group", type: "text" }, { key: "headcount", label: "Headcount", type: "number" }],
    params: [{ name: "asOf", description: "date, default today" }, { name: "groupBy", description: "department (default), status, employment_type, company or branch" }],
    async run(c) {
      const asOf = dateParam(c, "asOf", c.today);
      const by = String(c.params["groupBy"] ?? "department");
      if (!GROUPS[by]) throw Object.assign(new Error(`groupBy must be one of ${Object.keys(GROUPS).join(", ")}.`), { badParam: true });
      const counts = new Map<string, number>();
      for (const p of c.people.filter((x) => employedOn(x, asOf))) counts.set(GROUPS[by]!(p), (counts.get(GROUPS[by]!(p)) ?? 0) + 1);
      return [...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([group, headcount]) => ({ group, headcount }));
    },
  },
  {
    key: "employee_roster",
    title: "Employee roster",
    summary: [{ label: "People", rows: true }, { label: "Departments", distinct: "department" }, { label: "Positions", distinct: "position" }],
    description: "Each person with department, position, status, hire date and basic rate. The basic rate is a salary field: only someone with the salary right sees it.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "department", label: "Department", type: "text" },
      { key: "position", label: "Position", type: "text" }, { key: "status", label: "Status", type: "text" }, { key: "date_hired", label: "Date hired", type: "date" },
      { key: "employment_type", label: "Employment type", type: "text" }, { key: "basic_rate", label: "Basic rate", type: "money", sensitive: "salary" },
    ],
    params: [{ name: "includeSeparated", description: "true to include people who have left" }],
    async run(c) {
      const incl = c.params["includeSeparated"] === true;
      const rows: Row[] = [];
      for (const p of c.people.filter((x) => incl || employedOn(x, c.today))) {
        let basic: string | null = null;
        if (c.selected.has("basic_rate") && fieldVisible(c.principal, "salary")) {
          const [comp] = await c.tx.query(
            `SELECT id, basic_rate_enc FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`,
            [p.id, c.today],
          );
          if (comp) {
            const s = await c.sensitive.read(c.tx, { principal: c.principal, reason: "report employee_roster" }, { entity: "employee", entityId: p.id }, [
              { key: "salary", blob: comp["basic_rate_enc"], aad: `employee_compensation.basic_rate_enc.${comp["id"]}` },
            ]);
            basic = d2(s["salary"]!);
          }
        }
        rows.push({ employee_no: p.employeeNo, name: p.name, department: p.department, position: p.position, status: p.status, date_hired: p.hired, employment_type: p.employmentType, basic_rate: basic });
      }
      return rows;
    },
  },
  {
    key: "turnover",
    title: "Turnover",
    summary: [{ label: "Separations", sum: "separations" }, { label: "Average headcount", sum: "average_headcount" }, { label: "Turnover rate", percent: ["separations", "average_headcount"] }, { label: "Departments", rows: true }],
    description: "Separations in a period against average headcount (the headcount at the start and at the end of the period), by department.",
    permission: "report.read",
    columns: [
      { key: "department", label: "Department", type: "text" }, { key: "separations", label: "Separations", type: "number" },
      { key: "average_headcount", label: "Average headcount", type: "number" }, { key: "turnover_rate_percent", label: "Turnover rate %", type: "number" },
    ],
    params: [{ name: "from", description: "default one year before today" }, { name: "to", description: "default today" }],
    async run(c) {
      const { from, to } = range(c, addYears(c.today, -1));
      const depts = new Set(c.people.map((p) => p.department));
      return [...depts].sort().map((department) => {
        const here = c.people.filter((p) => p.department === department);
        const seps = here.filter((p) => p.separated !== null && p.separated > from && p.separated <= to).length;
        const avg = (here.filter((p) => employedOn(p, from)).length + here.filter((p) => employedOn(p, to)).length) / 2;
        return { department, separations: seps, average_headcount: d2(avg), turnover_rate_percent: avg === 0 ? "0.00" : d2(new Decimal(seps).div(avg).times(100)) };
      });
    },
  },
  {
    key: "attendance_summary",
    title: "Attendance summary",
    summary: [{ label: "People", rows: true }, { label: "Days absent", sum: "days_absent" }, { label: "Late minutes", sum: "late_minutes" }, { label: "Approved overtime minutes", sum: "ot_minutes_approved" }],
    description: "Days present, absent and on leave, late and undertime minutes, approved overtime and night minutes, per person, from computed attendance days.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "days_present", label: "Days present", type: "number" },
      { key: "days_absent", label: "Days absent", type: "number" }, { key: "days_leave", label: "Days on leave", type: "number" }, { key: "late_minutes", label: "Late minutes", type: "number" },
      { key: "undertime_minutes", label: "Undertime minutes", type: "number" }, { key: "ot_minutes_approved", label: "Approved overtime minutes", type: "number" }, { key: "nd_minutes", label: "Night minutes", type: "number" },
    ],
    params: [{ name: "from", description: "default the first of this month" }, { name: "to", description: "default today" }],
    async run(c) {
      const { from, to } = range(c, `${c.today.slice(0, 8)}01`);
      const ids = c.people.map((p) => p.id);
      const agg = ids.length === 0 ? [] : await c.tx.query(
        `SELECT employee_id, count(*) FILTER (WHERE status = 'present') AS present, count(*) FILTER (WHERE status = 'absent') AS absent, count(*) FILTER (WHERE status = 'leave') AS leave,
                COALESCE(sum(late_minutes),0)::int AS late, COALESCE(sum(undertime_minutes),0)::int AS under, COALESCE(sum(ot_minutes_approved),0)::int AS ot, COALESCE(sum(nd_minutes),0)::int AS nd
           FROM attendance_day WHERE employee_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date AND deleted_at IS NULL GROUP BY employee_id`,
        [ids, from, to],
      );
      const by = new Map(agg.map((r) => [r["employee_id"] as string, r]));
      return c.people.filter((p) => by.has(p.id)).map((p) => {
        const r = by.get(p.id)!;
        return { employee_no: p.employeeNo, name: p.name, days_present: Number(r["present"]), days_absent: Number(r["absent"]), days_leave: Number(r["leave"]), late_minutes: r["late"], undertime_minutes: r["under"], ot_minutes_approved: r["ot"], nd_minutes: r["nd"] };
      });
    },
  },
  {
    key: "late_over_limit",
    title: "Late beyond the limit",
    summary: [{ label: "People", rows: true }, { label: "Times late", sum: "times_late" }, { label: "Late minutes in all", sum: "late_minutes" }],
    description:
      "People who were late more times, or for more minutes in all, than the limit you set, between two dates, worst first. Late minutes are after the shift's grace period, from computed attendance days. The limits are your company's own policy; with no limit set, everyone late at least once is listed.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "department", label: "Department", type: "text" },
      { key: "times_late", label: "Times late", type: "number" }, { key: "late_minutes", label: "Late minutes in all", type: "number" },
      { key: "longest_late_minutes", label: "Longest (minutes)", type: "number" }, { key: "average_late_minutes", label: "Average when late (minutes)", type: "number" },
      { key: "last_late_date", label: "Last late", type: "date" }, { key: "over_limit", label: "Over the limit", type: "text" },
    ],
    params: [
      { name: "from", description: "default the first of this month" }, { name: "to", description: "default today" },
      { name: "maxTimes", description: "times late allowed in the dates, for example 3; more than this is listed" },
      { name: "maxMinutes", description: "late minutes allowed in all, for example 60; more than this is listed" },
    ],
    async run(c) {
      const { from, to } = range(c, `${c.today.slice(0, 8)}01`);
      const limit = (name: string): number | null => {
        const v = c.params[name];
        if (v === undefined || v === null || String(v).trim() === "") return null;
        if (!/^\d{1,6}$/.test(String(v).trim())) throw Object.assign(new Error(`${name} must be a whole number like 3.`), { badParam: true });
        return Number(String(v).trim());
      };
      const maxTimes = limit("maxTimes");
      const maxMinutes = limit("maxMinutes");
      const ids = c.people.map((p) => p.id);
      const agg = ids.length === 0 ? [] : await c.tx.query(
        `SELECT employee_id, count(*)::int AS times, sum(late_minutes)::int AS minutes, max(late_minutes)::int AS longest, to_char(max(work_date),'YYYY-MM-DD') AS last
           FROM attendance_day WHERE employee_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date AND late_minutes > 0 AND deleted_at IS NULL GROUP BY employee_id`,
        [ids, from, to],
      );
      const by = new Map(agg.map((r) => [r["employee_id"] as string, r]));
      const rows: Row[] = [];
      for (const p of c.people) {
        const r = by.get(p.id);
        if (!r) continue;
        const times = Number(r["times"]);
        const minutes = Number(r["minutes"]);
        const over: string[] = [];
        if (maxTimes !== null && times > maxTimes) over.push(`times late ${times} (limit ${maxTimes})`);
        if (maxMinutes !== null && minutes > maxMinutes) over.push(`late minutes ${minutes} (limit ${maxMinutes})`);
        if ((maxTimes !== null || maxMinutes !== null) && over.length === 0) continue;
        const reason = over.length > 0 ? over.join("; ") : "late at least once (no limit set)";
        rows.push({
          employee_no: p.employeeNo, name: p.name, department: p.department, times_late: times, late_minutes: minutes, longest_late_minutes: Number(r["longest"]),
          average_late_minutes: new Decimal(minutes).div(times).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1), last_late_date: r["last"],
          over_limit: reason.charAt(0).toUpperCase() + reason.slice(1),
        });
      }
      return rows.sort((x, y) => y["late_minutes"] - x["late_minutes"] || y["times_late"] - x["times_late"] || String(x["name"]).localeCompare(String(y["name"])));
    },
  },
  {
    key: "leave_summary",
    title: "Leave summary",
    summary: [{ label: "People", distinct: "employee_no" }, { label: "Leave types", distinct: "leave_type" }, { label: "Days used this year", sum: "used_ytd" }, { label: "Days left", sum: "balance" }],
    description: "Leave balance as of a date, and days accrued and used in that year, per person and leave type, from the leave ledger.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "leave_type", label: "Leave type", type: "text" },
      { key: "balance", label: "Balance (days)", type: "number" }, { key: "accrued_ytd", label: "Accrued this year", type: "number" }, { key: "used_ytd", label: "Used this year", type: "number" },
    ],
    params: [{ name: "asOf", description: "default today" }],
    async run(c) {
      const asOf = dateParam(c, "asOf", c.today);
      const yearStart = `${asOf.slice(0, 4)}-01-01`;
      const ids = c.people.map((p) => p.id);
      const agg = ids.length === 0 ? [] : await c.tx.query(
        `SELECT l.employee_id, t.code, COALESCE(sum(l.days),0) AS balance,
                COALESCE(sum(l.days) FILTER (WHERE l.entry_type = 'accrual' AND l.effective_date >= $3::date), 0) AS accrued,
                COALESCE(-sum(l.days) FILTER (WHERE l.entry_type IN ('use', 'reversal') AND l.effective_date >= $3::date), 0) AS used
           FROM leave_ledger l JOIN leave_type t ON t.id = l.leave_type_id
          WHERE l.employee_id = ANY($1::uuid[]) AND l.effective_date <= $2::date GROUP BY l.employee_id, t.code ORDER BY t.code`,
        [ids, asOf, yearStart],
      );
      const byEmp = new Map(c.people.map((p) => [p.id, p]));
      return agg.map((r) => { const p = byEmp.get(r["employee_id"])!; return { employee_no: p.employeeNo, name: p.name, leave_type: r["code"], balance: d2(r["balance"]), accrued_ytd: d2(r["accrued"]), used_ytd: d2(r["used"]) }; })
        .sort((a, b) => a.employee_no.localeCompare(b.employee_no) || a.leave_type.localeCompare(b.leave_type));
    },
  },
  {
    key: "leave_min_use",
    title: "Leave still to be used",
    summary: [{ label: "People", distinct: "employee_no" }, { label: "Days still to use", sum: "shortfall" }],
    description: "Per person and leave type: the days the policy requires to be used in the year, the days used, and the days still to use before 31 December (never more than the balance). What happens to the unused days is the policy's action: remind, or forfeit on 1 January.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "leave_type", label: "Leave type", type: "text" },
      { key: "required", label: "Required", type: "number" }, { key: "used", label: "Used", type: "number" }, { key: "balance", label: "Balance", type: "number" },
      { key: "shortfall", label: "Still to use", type: "number" }, { key: "action", label: "If unused", type: "text" }, { key: "deadline", label: "By", type: "date" },
    ],
    params: [{ name: "year", description: "default this year" }, { name: "onlyShort", description: "true to list only people with days still to use" }],
    async run(c) {
      if (!c.minUse) return [];
      const year = c.params["year"] === undefined || c.params["year"] === "" ? Number(c.today.slice(0, 4)) : Number(c.params["year"]);
      if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error("year must be a year like 2030.");
      const onlyShort = c.params["onlyShort"] === true || c.params["onlyShort"] === "true";
      const visible = new Set(c.people.map((p) => p.id));
      return (await c.minUse(c.tx, year, c.today))
        .filter((r) => visible.has(r["employeeId"]) && (!onlyShort || Number(r["shortfall"]) > 0))
        .map((r) => ({
          employee_no: r["employeeNo"], name: r["name"], leave_type: r["leaveType"], required: r["required"], used: r["used"], balance: r["balance"], shortfall: r["shortfall"],
          action: r["action"] === "forfeit" ? "Forfeited on 1 January" : "Reminder only", deadline: r["deadline"],
        }));
    },
  },
  {
    key: "payroll_cost_by_department",
    title: "Payroll cost by department",
    summary: [{ label: "Gross pay", sum: "gross" }, { label: "Net pay", sum: "net" }, { label: "Employer cost", sum: "employer_cost" }, { label: "Employees", sum: "employees" }],
    description: "Gross pay, deductions, net pay and employer cost by department, from locked, paid and posted runs whose period ends in the range.",
    permission: "payroll.read",
    columns: [
      { key: "department", label: "Department", type: "text" }, { key: "employees", label: "Employees", type: "number" }, { key: "gross", label: "Gross pay", type: "money" },
      { key: "deductions", label: "Deductions", type: "money" }, { key: "net", label: "Net pay", type: "money" }, { key: "employer_cost", label: "Employer cost", type: "money" },
    ],
    params: [{ name: "from", description: "default the first of this year" }, { name: "to", description: "default today" }],
    async run(c) {
      const { from, to } = range(c, `${c.today.slice(0, 4)}-01-01`);
      return payrollByDepartment(c, from, to);
    },
  },
  {
    key: "statutory_summary",
    title: "Statutory summary",
    summary: [{ label: "Amount", sum: "amount" }, { label: "Agencies", distinct: "agency" }, { label: "Months", distinct: "month" }],
    description: "What was withheld or contributed for each agency (SSS, PhilHealth, Pag-IBIG, BIR) by month and part, from locked, paid and posted runs, for the components marked for remittance.",
    permission: "payroll.read",
    columns: [
      { key: "month", label: "Month", type: "text" }, { key: "agency", label: "Agency", type: "text" }, { key: "part", label: "Part", type: "text" },
      { key: "employees", label: "Employees", type: "number" }, { key: "amount", label: "Amount", type: "money" },
    ],
    params: [{ name: "from", description: "default the first of this year" }, { name: "to", description: "default today" }],
    async run(c) {
      const { from, to } = range(c, `${c.today.slice(0, 4)}-01-01`);
      const ids = c.people.map((p) => p.id);
      if (ids.length === 0) return [];
      const rows = await c.tx.query(
        `SELECT to_char(r.period_end, 'YYYY-MM') AS month, pc.remit_agency AS agency, pc.remit_part AS part, count(DISTINCT l.employee_id) AS employees, sum(l.amount) AS amount
           FROM payroll_line l JOIN payroll_run r ON r.id = l.run_id JOIN pay_component pc ON pc.code = l.component_code AND pc.deleted_at IS NULL AND pc.remit_agency IS NOT NULL
           JOIN payroll_run_employee re ON re.id = l.run_employee_id AND re.status = 'computed'
          WHERE r.status IN ('locked', 'paid', 'posted') AND r.period_end BETWEEN $1::date AND $2::date AND l.employee_id = ANY($3::uuid[])
          GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        [from, to, ids],
      );
      return rows.map((r) => ({ month: r["month"], agency: r["agency"], part: r["part"], employees: Number(r["employees"]), amount: d2(r["amount"]) }));
    },
  },
  {
    key: "statutory_benefits",
    title: "Statutory benefits",
    summary: [{ label: "People", rows: true }, { label: "Outstanding loans", sum: "loans_outstanding" }, { label: "Per-period deduction", sum: "loan_deduction" }],
    description:
      "Each person's SSS, PhilHealth, Pag-IBIG and TIN numbers and their active loans (number of loans, what is still to be deducted, the next deduction of each, and one line per loan). " +
      "The numbers are sensitive fields: a column is filled only for someone who holds that field right, and each read is logged. Loans are filled only for someone with the payroll right.",
    permission: "report.read",
    columns: [
      { key: "employee_no", label: "Employee no.", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "department", label: "Department", type: "text" },
      { key: "employment_type", label: "Employment type", type: "text" }, { key: "status", label: "Status", type: "text" },
      { key: "sss_no", label: "SSS no.", type: "text", sensitive: "sss_no" }, { key: "philhealth_no", label: "PhilHealth no.", type: "text", sensitive: "philhealth_no" },
      { key: "pagibig_no", label: "Pag-IBIG no.", type: "text", sensitive: "pagibig_no" }, { key: "tin", label: "TIN", type: "text", sensitive: "tin" },
      { key: "active_loans", label: "Active loans", type: "number" }, { key: "loans_outstanding", label: "Loans still to pay", type: "money" },
      { key: "loan_deduction", label: "Next deduction of all loans", type: "money" }, { key: "loan_details", label: "Loans", type: "text" },
    ],
    params: [
      { name: "includeSeparated", description: "true to include people who have left" }, { name: "department", description: "only this department (name)" },
      { name: "employmentType", description: "only this employment type, for example regular or ojt" }, { name: "loanOnly", description: "true to list only people with an active loan" },
    ],
    async run(c) {
      const incl = c.params["includeSeparated"] === true;
      const dept = typeof c.params["department"] === "string" ? c.params["department"].trim().toLowerCase() : "";
      const etype = typeof c.params["employmentType"] === "string" ? c.params["employmentType"].trim().toLowerCase() : "";
      const people = c.people.filter((p) => (incl || employedOn(p, c.today)) && (!dept || p.department.toLowerCase() === dept) && (!etype || p.employmentType.toLowerCase() === etype));
      if (people.length === 0) return [];
      const ids = people.map((p) => p.id);
      const canLoans = c.principal.grants.some((g) => g.permission === "payroll.read");
      const loans = new Map<string, Array<{ description: string; left: number; outstanding: Decimal; next: Decimal }>>();
      if (canLoans) {
        const rows = await c.tx.query(
          `SELECT l.employee_id, l.description, count(i.id) AS left_n, COALESCE(sum(i.amount), 0) AS outstanding, COALESCE((array_agg(i.amount ORDER BY i.seq))[1], 0) AS next_amount
             FROM loan l LEFT JOIN loan_installment i ON i.loan_id = l.id AND i.status = 'scheduled' AND i.deleted_at IS NULL
            WHERE l.status = 'active' AND l.deleted_at IS NULL AND l.employee_id = ANY($1::uuid[]) GROUP BY l.id, l.employee_id, l.description, l.created_at ORDER BY l.created_at, l.id`,
          [ids],
        );
        for (const r of rows) {
          const list = loans.get(r["employee_id"]) ?? [];
          list.push({ description: r["description"], left: Number(r["left_n"]), outstanding: new Decimal(r["outstanding"]), next: new Decimal(r["next_amount"]) });
          loans.set(r["employee_id"], list);
        }
      }
      const GOV: Array<[string, string]> = [["sss_no", "sss_no_enc"], ["philhealth_no", "philhealth_no_enc"], ["pagibig_no", "pagibig_no_enc"], ["tin", "tin_enc"]];
      const wanted = GOV.filter(([k]) => c.selected.has(k) && fieldVisible(c.principal, k));
      const blobs = new Map<string, Row>();
      if (wanted.length > 0) for (const r of await c.tx.query(`SELECT id, sss_no_enc, philhealth_no_enc, pagibig_no_enc, tin_enc FROM employee WHERE id = ANY($1::uuid[])`, [ids])) blobs.set(r["id"], r);
      const rows: Row[] = [];
      for (const p of people) {
        const mine = loans.get(p.id) ?? [];
        if (c.params["loanOnly"] === true && mine.length === 0) continue;
        const row: Row = { employee_no: p.employeeNo, name: p.name, department: p.department, employment_type: p.employmentType, status: p.status, sss_no: null, philhealth_no: null, pagibig_no: null, tin: null };
        const b = blobs.get(p.id);
        const present = b ? wanted.filter(([, col]) => b[col]) : [];
        if (b && present.length > 0) {
          const s = await c.sensitive.read(c.tx, { principal: c.principal, reason: "report statutory_benefits" }, { entity: "employee", entityId: p.id },
            present.map(([k, col]) => ({ key: k, blob: b[col], aad: `employee.${col}.${p.id}` })));
          for (const [k] of present) row[k] = s[k] ?? null;
        }
        if (canLoans) {
          row["active_loans"] = mine.length;
          row["loans_outstanding"] = d2(mine.reduce((n, l) => n.plus(l.outstanding), new Decimal(0)));
          row["loan_deduction"] = d2(mine.reduce((n, l) => n.plus(l.next), new Decimal(0)));
          row["loan_details"] = mine.map((l) => `${l.description}: ${d2(l.outstanding)} to pay, ${l.left} left, ${d2(l.next)} next`).join("; ");
        } else {
          row["active_loans"] = null; row["loans_outstanding"] = null; row["loan_deduction"] = null; row["loan_details"] = null;
        }
        rows.push(row);
      }
      return rows;
    },
  },
];

async function payrollByDepartment(c: ReportContext, from: string, to: string): Promise<Row[]> {
  const ids = c.people.map((p) => p.id);
  if (ids.length === 0) return [];
  const rows = await c.tx.query(
    `SELECT re.employee_id, re.gross, re.total_deductions, re.net, re.employer_cost
       FROM payroll_run_employee re JOIN payroll_run r ON r.id = re.run_id
      WHERE r.status IN ('locked', 'paid', 'posted') AND r.period_end BETWEEN $1::date AND $2::date AND re.status = 'computed' AND re.employee_id = ANY($3::uuid[])`,
    [from, to, ids],
  );
  const dept = new Map(c.people.map((p) => [p.id, p.department]));
  const by = new Map<string, { people: Set<string>; gross: Decimal; ded: Decimal; net: Decimal; er: Decimal }>();
  for (const r of rows) {
    const k = dept.get(r["employee_id"]) ?? "(no department)";
    const e = by.get(k) ?? { people: new Set<string>(), gross: new Decimal(0), ded: new Decimal(0), net: new Decimal(0), er: new Decimal(0) };
    e.people.add(r["employee_id"]);
    e.gross = e.gross.plus(r["gross"]); e.ded = e.ded.plus(r["total_deductions"]); e.net = e.net.plus(r["net"]); e.er = e.er.plus(r["employer_cost"]);
    by.set(k, e);
  }
  return [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([department, e]) => ({ department, employees: e.people.size, gross: d2(e.gross), deductions: d2(e.ded), net: d2(e.net), employer_cost: d2(e.er) }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard metrics (BRS 12): each carries its definition string, which the screen shows
// ---------------------------------------------------------------------------------------------------------------------

export interface MetricDef {
  key: string;
  label: string;
  definition: string;
  unit: "people" | "percent" | "years" | "pesos";
  permission: string;
  compute(c: ReportContext, f: { from: string; to: string }): Promise<{ value: string | number; breakdown?: Row[] }>;
}

export const METRICS: MetricDef[] = [
  {
    key: "headcount", label: "Headcount", unit: "people", permission: "report.read",
    definition: "People employed today: hired on or before today and not yet separated.",
    async compute(c) { return { value: c.people.filter((p) => employedOn(p, c.today)).length }; },
  },
  {
    key: "active_employees", label: "Active employees", unit: "people", permission: "report.read",
    definition: "People whose employment status is active (not pre-hire, on leave or separated) and who are employed today.",
    async compute(c) { return { value: c.people.filter((p) => p.status === "active" && employedOn(p, c.today)).length }; },
  },
  {
    key: "attrition_rate", label: "Attrition rate", unit: "percent", permission: "report.read",
    definition: "Separations in the period divided by the average of the headcount at the start and at the end of the period, as a percentage.",
    async compute(c, f) {
      const seps = c.people.filter((p) => p.separated !== null && p.separated > f.from && p.separated <= f.to).length;
      const avg = (c.people.filter((p) => employedOn(p, f.from)).length + c.people.filter((p) => employedOn(p, f.to)).length) / 2;
      return { value: avg === 0 ? "0.00" : d2(new Decimal(seps).div(avg).times(100)) };
    },
  },
  {
    key: "avg_tenure", label: "Average tenure", unit: "years", permission: "report.read",
    definition: "The average length of service, in years, of people employed today (days since hire divided by 365.25).",
    async compute(c) {
      const here = c.people.filter((p) => employedOn(p, c.today));
      if (here.length === 0) return { value: "0.00" };
      const days = here.reduce((n, p) => n + (Date.parse(`${c.today}T00:00:00Z`) - Date.parse(`${p.hired}T00:00:00Z`)) / 86_400_000, 0);
      return { value: d2(new Decimal(days).div(here.length).div(365.25)) };
    },
  },
  {
    key: "absenteeism_rate", label: "Absenteeism rate", unit: "percent", permission: "report.read",
    definition: "Absent days divided by days a person was scheduled to work (present, absent and on-leave days), over the period, as a percentage. Days without a computed attendance record are not counted.",
    async compute(c, f) {
      const ids = c.people.map((p) => p.id);
      if (ids.length === 0) return { value: "0.00" };
      const [r] = await c.tx.query(
        `SELECT count(*) FILTER (WHERE status = 'absent') AS absent, count(*) FILTER (WHERE status IN ('present', 'absent', 'leave')) AS scheduled
           FROM attendance_day WHERE employee_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date AND deleted_at IS NULL`,
        [ids, f.from, f.to],
      );
      const scheduled = Number(r?.["scheduled"] ?? 0);
      return { value: scheduled === 0 ? "0.00" : d2(new Decimal(Number(r!["absent"])).div(scheduled).times(100)) };
    },
  },
  {
    key: "leave_utilization", label: "Leave utilization", unit: "percent", permission: "report.read",
    definition: "Leave days used in the period divided by days accrued in the period plus days carried in at its start, as a percentage.",
    async compute(c, f) {
      const ids = c.people.map((p) => p.id);
      if (ids.length === 0) return { value: "0.00" };
      const [r] = await c.tx.query(
        `SELECT COALESCE(-sum(days) FILTER (WHERE entry_type IN ('use', 'reversal') AND effective_date BETWEEN $2::date AND $3::date), 0) AS used,
                COALESCE(sum(days) FILTER (WHERE entry_type IN ('accrual', 'carry_over') AND effective_date BETWEEN $2::date AND $3::date), 0)
                + COALESCE(sum(days) FILTER (WHERE effective_date < $2::date), 0) AS available
           FROM leave_ledger WHERE employee_id = ANY($1::uuid[])`,
        [ids, f.from, f.to],
      );
      const avail = new Decimal(r?.["available"] ?? 0);
      return { value: avail.lte(0) ? "0.00" : d2(new Decimal(r!["used"]).div(avail).times(100)) };
    },
  },
  {
    key: "payroll_cost_by_department", label: "Payroll cost by department", unit: "pesos", permission: "payroll.read",
    definition: "Gross pay of locked, paid and posted runs whose period ends in the range, by the department each person was in; the value is the total.",
    async compute(c, f) {
      const rows = await payrollByDepartment(c, f.from, f.to);
      return { value: d2(rows.reduce<Decimal>((n, r) => n.plus(r["gross"]), new Decimal(0))), breakdown: rows.map((r) => ({ department: r["department"], gross: r["gross"] })) };
    },
  },
];

export { addDays, addYears };
