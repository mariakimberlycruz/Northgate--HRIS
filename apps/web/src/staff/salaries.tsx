import { useState } from "react";
import { request, saveText, qs, type Me } from "../api";
import { TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, PageHeading } from "../ui";
import { PayrollFrame } from "./payroll";
import { SpreadsheetField } from "./shared";

// Salaries in bulk: download a list of everyone, type the rates in a spreadsheet, check it, save it. The same rules as
// "Set new compensation" on a profile apply to every row (the API runs each row through it).

interface Report {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  skipped: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
}
interface ListItem {
  employeeNo: string;
  firstName: string;
  lastName: string;
  dateHired: string | null;
  status: string;
}

const COLUMNS = ["employee_no", "name", "date_hired", "effective_from", "pay_basis", "basic_rate", "working_days_per_year", "minimum_wage_earner", "bank_account"];
const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Everyone not yet separated, 200 at a time (the list API's page size). */
async function everyone(): Promise<ListItem[]> {
  const out: ListItem[] = [];
  for (let offset = 0; offset < 20_000; offset += 200) {
    const page = await request<{ items: ListItem[]; total: number }>("GET", `/v1/employees${qs({ limit: "200", offset: String(offset) })}`);
    out.push(...page.items);
    if (page.items.length < 200 || out.length >= page.total) break;
  }
  return out.filter((p) => p.status !== "separated").sort((a, b) => a.employeeNo.localeCompare(b.employeeNo));
}

export function SalariesPage({ me }: { me: Me }) {
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [reason, setReason] = useState("");
  const [from, setFrom] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  const tpl = useAction();
  const key = `${csv}|${reason}|${from}`;
  const reset = () => {
    setReport(null);
    setChecked(null);
  };

  async function template() {
    const people = await tpl.run(everyone);
    if (!people) return;
    const lines = [COLUMNS.join(","), ...people.map((p) => [p.employeeNo, `${p.firstName} ${p.lastName}`, p.dateHired ?? "", "", "", "", "", "", ""].map(cell).join(","))];
    saveText("salaries.csv", `${lines.join("\n")}\n`);
  }
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<Report>("POST", "/v1/employees/compensation-import", { csv, reason: reason.trim(), ...(from ? { effectiveFrom: from } : {}), dryRun }));
    if (r) {
      setReport(r);
      setChecked(dryRun && r.rejected === 0 && r.total - r.skipped > 0 ? key : null);
      if (!dryRun) {
        setCsv("");
        setFileName("");
      }
    }
  }
  function errorReport() {
    if (!report) return;
    const lines = ["line,employee_no,problem", ...report.rows.flatMap((r) => r.errors.map((e) => [String(r.line), r.employeeNo ?? "", e].map(cell).join(",")))];
    saveText("salary-errors.csv", `${lines.join("\n")}\n`);
  }

  return (
    <PayrollFrame me={me}>
      <PageHeading info={<p>Set or change the salary of many employees at once, from one spreadsheet. Each row is saved exactly as if it were typed on the employee's Compensation page.</p>}>Salaries in bulk</PageHeading>

      <Card
        title="1. Download the list of employees"
        info={
          <>
            <p>The file has one row per employee, with the number, name and hire date already filled in. Leave a row's basic_rate empty to skip that person.</p>
            <p>What goes in each column:</p>
            <ul>
              <li><b>basic_rate</b> (needed): the amount in pesos, like 30000 or 30,000.00.</li>
              <li><b>pay_basis</b>: monthly, daily or hourly. Empty means monthly.</li>
              <li><b>effective_from</b>: the date the salary starts, like 2026-12-01. Empty means the hire date for someone with no salary yet; for a raise, give a date here or one date for the whole file below.</li>
              <li><b>working_days_per_year</b>: used to work out the daily rate. Empty means 261.</li>
              <li><b>minimum_wage_earner</b>: yes or no. Empty means no.</li>
              <li><b>bank_account</b>: empty keeps the account already on file.</li>
              <li>Allowances: add a column named <b>allowance_</b> and the pay component code, like <b>allowance_RICE</b>, with the monthly amount. A file with no allowance columns keeps everyone's current allowances.</li>
              <li><b>name</b> and <b>date_hired</b> are only there to help you; they are not changed.</li>
            </ul>
          </>
        }
      >
        <p>Open it in Excel or Google Sheets and type the salary in <b>basic_rate</b>.</p>
        <div className="row">
          <button type="button" className="primary" onClick={() => void template()} disabled={tpl.busy}>
            {tpl.busy ? "Preparing…" : "Download the list (CSV)"}
          </button>
        </div>
        <ErrorNote error={tpl.error} />
      </Card>

      <Card title="2. Upload the filled-in file">
        <SpreadsheetField
          label="Salary file"
          hint="The template filled in, as Excel (.xlsx), OpenDocument (.ods) or CSV."
          onText={(text, name) => {
            setCsv(text);
            setFileName(name);
            reset();
          }}
        />
        {fileName ? <p className="muted sm">Chosen: {fileName}</p> : null}
        <TextField label="Start date for every row (optional)" type="date" value={from} onChange={(v) => { setFrom(v); reset(); }} hint="Used for rows whose effective_from is empty. Leave empty to use each person's hire date for a first salary." />
        <Field label="Reason" hint="Required. Kept in each employee's salary history, for example: 2027 salary increase.">
          {(p) => <textarea {...p} rows={2} value={reason} onChange={(e) => { setReason(e.target.value); reset(); }} />}
        </Field>
      </Card>

      <Card title="3. Check, then save">
        <div className="row">
          <button type="button" onClick={() => void run(true)} disabled={!csv.trim() || !reason.trim() || act.busy}>
            Check the file
          </button>
          <button type="button" className="primary" onClick={() => void run(false)} disabled={checked !== key || act.busy}>
            Save salaries
          </button>
        </div>
        <p className="muted">Save is available after a check that finds no problems. Nothing is changed by the check.</p>
        <ErrorNote error={act.error} />
        {report ? (
          <div role="status">
            <p>
              <strong>{report.dryRun ? "Check finished." : "Saved."}</strong> {report.total} rows read: {report.dryRun ? `${report.imported} ready to save` : `${report.imported} salaries saved`}, {report.skipped} skipped (no rate), {report.rejected} with problems.
            </p>
            {report.rows.length > 0 ? (
              <>
                <DataTable caption="Rows with problems">
                  <thead>
                    <tr>
                      <th scope="col">Line</th>
                      <th scope="col">Employee number</th>
                      <th scope="col">Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.line}>
                        <td>{r.line}</td>
                        <td>{r.employeeNo ?? ""}</td>
                        <td>{r.errors.join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
                <button type="button" onClick={errorReport}>
                  Download the problems
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </Card>
    </PayrollFrame>
  );
}
