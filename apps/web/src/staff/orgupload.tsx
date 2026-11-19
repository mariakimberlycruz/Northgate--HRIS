import { useState } from "react";
import { request, saveText } from "../api";
import { TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field } from "../ui";
import { SpreadsheetField } from "./shared";

// THE ORGANIZATION UPLOAD (D208): one CSV for the whole structure and the people already on file placed into it. Download a template or the
// organization as it stands (the same format), edit it, check it (nothing changes), then apply. Rows with problems are listed and skipped.

interface OrgImportReport {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  placed: number;
  rejected: number;
  rows: Array<{ line: number; kind?: string; code?: string; errors: string[] }>;
}

const COLUMNS =
  "kind,code,name,company_code,parent_code,head_employee_no,rank,level,department_code,job_grade_code,headcount,position_code,branch_code,cost_center_code,reports_to,employment_type,event_type,effective_from,reason";
const TEMPLATE = [
  COLUMNS,
  "job_grade,G3,Supervisor 3,,,,3,Supervisory,,,,,,,,,,,",
  "cost_center,CC-OPS,Operations costs,,,,,,,,,,,,,,,,",
  "department,OPS,Operations,,,,,,,,,,,,,,,,",
  "department,WH,Warehouse,,OPS,EMP-000001,,,,,,,,,,,,,",
  "position,WH-SUP,Warehouse Supervisor,,,,,,WH,G3,1,,,,,,,,",
  "employee,EMP-000002,Juan Dela Cruz (for reference only),,,,,,WH,G3,,WH-SUP,,CC-OPS,EMP-000001,,promotion,,Leads the warehouse team",
  "employee,EMP-000003,Maria Santos (for reference only),,,,,,WH,,,,,,EMP-000002,,,,",
  "employee,EMP-000004,Pedro Reyes (for reference only),,,,,,,,,,,,none,,,,",
].join("\n") + "\n";

export function OrgUploadCard({ onApplied }: { onApplied: () => void }) {
  const [csv, setCsv] = useState("");
  const [reason, setReason] = useState("");
  const [report, setReport] = useState<OrgImportReport | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  const download = useAction();
  const reset = (text: string) => {
    setCsv(text);
    setReport(null);
    setChecked(null);
  };
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<OrgImportReport>("POST", "/v1/org/import", { csv, dryRun, ...(reason.trim() ? { reason: reason.trim() } : {}) }));
    if (r) {
      setReport(r);
      setChecked(dryRun ? csv : null);
      if (!dryRun) onApplied();
    }
  }
  async function current() {
    const r = await download.run(() => request<{ csv: string }>("GET", "/v1/org/export"));
    if (r) saveText("organization.csv", r.csv);
  }
  const changes = (r: OrgImportReport) => r.created + r.updated + r.placed;
  return (
    <Card
      title="Upload the organization"
      info={
        <>
          <p>
            One file for the whole organization: companies, branches, departments, cost centres, job grades and positions, and the people already on file placed into them (their
            department, position, branch, cost centre, job grade and who they report to).
          </p>
          <ul>
            <li>Start from the current organization, change what you need, check it, then apply.</li>
            <li>New hires go through Import employees, which takes the same codes.</li>
          </ul>
        </>
      }
    >
      <details className="oc-help-cols">
        <summary>What goes in each column</summary>
        <ul>
          <li><b>kind</b>: company, branch, department, cost_center, job_grade, position or employee. <b>code</b>: the item's code, or the employee number for an employee.</li>
          <li><b>name</b>: the name (a position's title). For an employee it is only for you to read.</li>
          <li>Departments: <b>parent_code</b> (another department), <b>company_code</b>, <b>head_employee_no</b>. Branches need <b>company_code</b>. Job grades: <b>rank</b>.</li>
          <li>Positions: <b>department_code</b>, <b>job_grade_code</b>, <b>headcount</b>.</li>
          <li>
            Employees: <b>department_code</b>, <b>position_code</b>, <b>branch_code</b>, <b>cost_center_code</b>, <b>job_grade_code</b>, <b>reports_to</b> (the manager's employee
            number, or none), <b>employment_type</b>; and for the change itself <b>event_type</b> (transfer if empty; promotion, regularization, correction), <b>effective_from</b> (today
            if empty) and <b>reason</b> (the reason below if empty).
          </li>
          <li>An empty cell keeps what is on file. A code already on file is updated where the file differs; only changed people get a new entry in their history.</li>
          <li>Rows can be in any order: the structure is made first, departments before the ones under them, people last. Only the owner may add or change a company.</li>
        </ul>
      </details>
      <div className="row">
        <button type="button" onClick={() => void current()} disabled={download.busy}>
          {download.busy ? "Preparing…" : "Download the current organization"}
        </button>
        <button type="button" onClick={() => saveText("organization-template.csv", TEMPLATE)}>
          Download a template
        </button>
      </div>
      <ErrorNote error={download.error} />
      <SpreadsheetField label="Organization file" hint="Excel (.xlsx), OpenDocument (.ods) or CSV. Nothing changes until you have checked it and pressed Apply." onText={(text) => reset(text)} />
      <Field label="Or paste the organization CSV text">{(p) => <textarea {...p} rows={4} value={csv} onChange={(e) => reset(e.target.value)} />}</Field>
      <TextField label="Reason for the people's changes" value={reason} onChange={setReason} hint="Kept in each moved person's history when their row has no reason. Empty: “Organization upload”." />
      <div className="row">
        <button type="button" onClick={() => void run(true)} disabled={!csv.trim() || act.busy}>
          Check the file (dry run)
        </button>
        <button type="button" className="primary" onClick={() => void run(false)} disabled={checked !== csv || !csv.trim() || act.busy || (report !== null && changes(report) === 0)}>
          {report && report.dryRun && report.rejected > 0 ? "Apply the good rows" : "Apply"}
        </button>
      </div>
      <ErrorNote error={act.error} />
      {report ? (
        <div role="status">
          <p>
            <strong>{report.dryRun ? "Check finished: nothing has changed yet." : "Organization updated."}</strong> {report.total} rows read: {report.created} {report.dryRun ? "to create" : "created"},{" "}
            {report.updated} {report.dryRun ? "to update" : "updated"}, {report.placed} {report.placed === 1 ? "person" : "people"} {report.dryRun ? "to move" : "moved"}, {report.unchanged} already as in the file,{" "}
            {report.rejected} with problems{report.rejected > 0 ? (report.dryRun ? " (they would be skipped)" : " (skipped)") : ""}.
          </p>
          {report.rows.length > 0 ? (
            <DataTable caption="Organization rows with problems">
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Code</th>
                  <th scope="col">Problems</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{r.kind ?? ""}</td>
                    <td>{r.code ?? ""}</td>
                    <td>{r.errors.join("; ")}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
