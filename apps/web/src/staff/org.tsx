import { useState, type ReactNode } from "react";
import { request, saveText, type Me } from "../api";
import { Dialog, Form, SelectField, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, Loading, PageHeading, useLoad } from "../ui";
import { orgLabel, readText, useOrg, type OrgItem, type OrgKindPath, type OrgLists } from "./shared";

// 13b-1: the organisation structure (companies, branches, departments, cost centres, job grades, positions) and the org chart, and the
// CSV import with a dry run and a downloadable error report.

interface ChartPerson {
  employeeId: string;
  employeeNo: string;
  name: string;
  managerEmployeeId: string | null;
  departmentId: string | null;
  positionTitle: string | null;
}

const KINDS: Array<{ path: OrgKindPath; label: string; one: string }> = [
  { path: "companies", label: "Companies", one: "company" },
  { path: "branches", label: "Branches", one: "branch" },
  { path: "departments", label: "Departments", one: "department" },
  { path: "cost-centers", label: "Cost centres", one: "cost centre" },
  { path: "job-grades", label: "Job grades", one: "job grade" },
  { path: "positions", label: "Positions", one: "position" },
];

export function OrgPage({ me }: { me: Me }) {
  const org = useOrg(true);
  const canManage = me.permissions.includes("org.manage");
  const [adding, setAdding] = useState<OrgKindPath | null>(null);
  const [editing, setEditing] = useState<{ path: "departments" | "positions"; item: OrgItem } | null>(null);
  return (
    <>
      <PageHeading>Organization</PageHeading>
      {org.loading ? <Loading what="the organization" /> : <ErrorNote error={org.error} />}
      <ChartCard org={org.data} />
      {org.data
        ? KINDS.map((k) => (
            <Card key={k.path} title={k.label}>
              <DataTable caption={`${k.label} list`}>
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Name</th>
                    {k.path === "branches" || k.path === "departments" ? <th scope="col">Company</th> : null}
                    {k.path === "departments" ? <th scope="col">Parent</th> : null}
                    {k.path === "positions" ? (
                      <>
                        <th scope="col">Department</th>
                        <th scope="col">Headcount</th>
                        <th scope="col">Status</th>
                      </>
                    ) : null}
                    {k.path === "job-grades" ? <th scope="col">Rank</th> : null}
                    {canManage && (k.path === "departments" || k.path === "positions") ? <th scope="col">Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {org.data![k.path].length === 0 ? (
                    <tr>
                      <td colSpan={6}>None yet.</td>
                    </tr>
                  ) : (
                    org.data![k.path].map((i) => (
                      <tr key={i.id}>
                        <td>{i.code}</td>
                        <th scope="row">{i.title ?? i.name}</th>
                        {k.path === "branches" || k.path === "departments" ? <td>{org.data!.companies.find((c) => c.id === i.companyId)?.name ?? ""}</td> : null}
                        {k.path === "departments" ? <td>{org.data!.departments.find((d) => d.id === i.parentId)?.name ?? ""}</td> : null}
                        {k.path === "positions" ? (
                          <>
                            <td>{org.data!.departments.find((d) => d.id === i.departmentId)?.name ?? ""}</td>
                            <td>{i.headcount ?? ""}</td>
                            <td>{i.status ?? ""}</td>
                          </>
                        ) : null}
                        {k.path === "job-grades" ? <td>{i.rank}</td> : null}
                        {canManage && (k.path === "departments" || k.path === "positions") ? (
                          <td>
                            <button type="button" onClick={() => setEditing({ path: k.path as "departments" | "positions", item: i })} aria-label={`Edit ${i.title ?? i.name}`}>
                              Edit
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    ))
                  )}
                </tbody>
              </DataTable>
              {canManage ? (
                <button type="button" onClick={() => setAdding(k.path)}>
                  Add {k.one}…
                </button>
              ) : null}
            </Card>
          ))
        : null}
      {adding && org.data ? <AddDialog path={adding} org={org.data} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); org.reload(); }} /> : null}
      {editing && org.data ? <EditDialog {...editing} org={org.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); org.reload(); }} /> : null}
    </>
  );
}

function ChartCard({ org }: { org: OrgLists | null }) {
  const chart = useLoad(() => request<{ people: ChartPerson[] }>("GET", "/v1/org/chart"), []);
  const people = chart.data?.people ?? [];
  const byManager = new Map<string | null, ChartPerson[]>();
  for (const p of people) {
    const key = p.managerEmployeeId && people.some((x) => x.employeeId === p.managerEmployeeId) ? p.managerEmployeeId : null;
    byManager.set(key, [...(byManager.get(key) ?? []), p]);
  }
  const branch = (parent: string | null, seen: Set<string>, label?: string): ReactNode => {
    const kids = (byManager.get(parent) ?? []).filter((k) => !seen.has(k.employeeId));
    if (kids.length === 0) return null;
    return (
      <ul {...(label ? { "aria-label": label } : {})}>
        {kids.map((k) => (
          <li key={k.employeeId}>
            <a href={`#/people/${k.employeeId}`}>{k.name}</a>
            <span className="muted">
              {" "}
              · {k.positionTitle ?? "no position"}
              {org?.departments.find((d) => d.id === k.departmentId) ? ` · ${org.departments.find((d) => d.id === k.departmentId)!.name}` : ""}
            </span>
            {branch(k.employeeId, new Set([...seen, k.employeeId]))}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <Card title="Org chart">
      {chart.loading ? <Loading what="the org chart" /> : <ErrorNote error={chart.error} />}
      {chart.data ? people.length === 0 ? <p className="muted">No employees yet.</p> : <div className="tree">{branch(null, new Set(), "Reporting lines")}</div> : null}
    </Card>
  );
}

function AddDialog({ path, org, onClose, onSaved }: { path: OrgKindPath; org: OrgLists; onClose: () => void; onSaved: () => void }) {
  const kind = KINDS.find((k) => k.path === path)!;
  const [f, setF] = useState({ code: "", name: "", companyId: "", parentId: "", departmentId: "", jobGradeId: "", rank: "0", headcount: "" });
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const companies = org.companies.map((i) => ({ value: i.id, label: orgLabel(i) }));
  async function save() {
    const body: Record<string, unknown> = { code: f.code.trim() };
    if (path === "positions") {
      body["title"] = f.name.trim();
      if (f.departmentId) body["departmentId"] = f.departmentId;
      if (f.jobGradeId) body["jobGradeId"] = f.jobGradeId;
      if (f.headcount.trim()) body["headcount"] = Number(f.headcount);
    } else body["name"] = f.name.trim();
    if (path === "branches") body["companyId"] = f.companyId;
    if (path === "departments") {
      if (f.companyId) body["companyId"] = f.companyId;
      if (f.parentId) body["parentId"] = f.parentId;
    }
    if (path === "job-grades") body["rank"] = Number(f.rank);
    const r = await act.run(() => request("POST", `/v1/org/${path}`, body));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Add ${kind.one}`} onClose={onClose}>
      <Form label={`Add ${kind.one}`} onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={set("code")} required hint="Letters, digits, hyphen and underscore, up to 32" autoComplete="off" />
        <TextField label={path === "positions" ? "Title" : "Name"} value={f.name} onChange={set("name")} required autoComplete="off" />
        {path === "branches" ? <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={companies} empty="Choose a company" required /> : null}
        {path === "departments" ? (
          <>
            <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={companies} empty="Default" />
            <SelectField label="Parent department" value={f.parentId} onChange={set("parentId")} options={org.departments.map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None (top level)" />
          </>
        ) : null}
        {path === "job-grades" ? <TextField label="Rank" value={f.rank} onChange={set("rank")} inputMode="numeric" hint="A higher number is a more senior grade" /> : null}
        {path === "positions" ? (
          <>
            <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={org.departments.map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None" />
            <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={org["job-grades"].map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None" />
            <TextField label="Headcount (optional)" value={f.headcount} onChange={set("headcount")} inputMode="numeric" />
          </>
        ) : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim()}>
            {act.busy ? "Saving…" : "Add"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function EditDialog({ path, item, org, onClose, onSaved }: { path: "departments" | "positions"; item: OrgItem; org: OrgLists; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(item.title ?? item.name ?? "");
  const [parentId, setParentId] = useState(item.parentId ?? "");
  const [headcount, setHeadcount] = useState(item.headcount ? String(item.headcount) : "");
  const [status, setStatus] = useState(item.status ?? "active");
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> =
      path === "departments"
        ? { name: name.trim(), parentId: parentId || null }
        : { title: name.trim(), headcount: headcount.trim() ? Number(headcount) : null, status };
    const r = await act.run(() => request("PATCH", `/v1/org/${path}/${item.id}`, body));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Edit ${item.title ?? item.name}`} onClose={onClose}>
      <Form label="Edit" onSubmit={save}>
        <TextField label={path === "positions" ? "Title" : "Name"} value={name} onChange={setName} required />
        {path === "departments" ? (
          <SelectField label="Parent department" value={parentId} onChange={setParentId} options={org.departments.filter((d) => d.id !== item.id).map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None (top level)" />
        ) : (
          <>
            <TextField label="Headcount" value={headcount} onChange={setHeadcount} inputMode="numeric" />
            <SelectField label="Status" value={status} onChange={setStatus} options={[{ value: "active", label: "Active" }, { value: "closed", label: "Closed" }]} />
          </>
        )}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !name.trim()}>
            {act.busy ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------------------------------------------------

interface ImportReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
}

const TEMPLATE = "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,employee_no,department_code,position_code\nJuan,Dela Cruz,1992-04-18,M,juan.example@company.test,2025-01-06,regular,,OPS,ANL\n";
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function ImportPage() {
  const [csv, setCsv] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();

  async function readFile(f: File | undefined) {
    if (!f) return;
    setCsv(await readText(f));
    setReport(null);
    setChecked(null);
  }
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/import", { csv, dryRun }));
    if (r) {
      setReport(r);
      setChecked(dryRun && r.rejected === 0 ? csv : null);
    }
  }
  function errorReport() {
    if (!report) return;
    const lines = ["line,employee_no,problem", ...report.rows.flatMap((r) => r.errors.map((e) => [String(r.line), r.employeeNo ?? "", e].map(csvCell).join(",")))];
    saveText("import-errors.csv", `${lines.join("\n")}\n`);
  }

  return (
    <>
      <PageHeading>Import employees from CSV</PageHeading>
      <Card title="1. Choose the file">
        <p>
          One row per employee. Required columns: first_name, last_name, birth_date, sex, email_work, date_hired, employment_type. Optional: employee_no, middle_name, civil_status, mobile, company_code, department_code, position_code, branch_code, cost_center_code, job_grade_code, manager_employee_no, sss_no, philhealth_no, pagibig_no, tin. Dates are written like 2025-01-06.
        </p>
        <div className="row">
          <button type="button" onClick={() => saveText("employee-import-template.csv", TEMPLATE)}>
            Download a template
          </button>
        </div>
        <Field label="CSV file" hint="Up to 5 MB. Nothing is imported until you have checked it.">
          {(p) => <input {...p} type="file" accept=".csv,text/csv" onChange={(e) => void readFile(e.target.files?.[0])} />}
        </Field>
        <Field label="Or paste the CSV text">
          {(p) => (
            <textarea
              {...p}
              rows={5}
              value={csv}
              onChange={(e) => {
                setCsv(e.target.value);
                setReport(null);
                setChecked(null);
              }}
            />
          )}
        </Field>
      </Card>
      <Card title="2. Check, then import">
        <div className="row">
          <button type="button" onClick={() => void run(true)} disabled={!csv.trim() || act.busy}>
            Check the file (dry run)
          </button>
          <button type="button" className="primary" onClick={() => void run(false)} disabled={checked !== csv || !csv.trim() || act.busy}>
            Import
          </button>
        </div>
        <p className="muted">Import is available after a check that finds no problems.</p>
        <ErrorNote error={act.error} />
        {report ? (
          <div role="status">
            <p>
              <strong>{report.dryRun ? "Check finished." : "Import finished."}</strong> {report.total} rows read, {report.dryRun ? `${report.total - report.rejected} would be imported` : `${report.imported} imported`}, {report.rejected} with problems.
            </p>
            {report.rows.length > 0 ? (
              <>
                <DataTable caption="Rows with problems">
                  <thead>
                    <tr>
                      <th scope="col">Line</th>
                      <th scope="col">Employee number</th>
                      <th scope="col">Problems</th>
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
                  Download the error report
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </Card>
    </>
  );
}
