import { useEffect, useState } from "react";
import { request, saveText, type Me } from "../api";
import { Dialog, Form, SelectField, TextField, useAction, IconAction, StatusPill } from "../kit";
import { Card, DataTable, ErrorNote, Field, Loading, PageHeading } from "../ui";
import { Icon } from "../icons";
import { InfoTip } from "./infotip";
import { ChartCard } from "./orgchart";
import { OrgUploadCard } from "./orgupload";
import { JOB_LEVELS, levelLabel, orgLabel, SpreadsheetField, useOrg, type OrgItem, type OrgKindPath, type OrgLists } from "./shared";

type Editable = "departments" | "positions" | "job-grades";
const EDITABLE: readonly OrgKindPath[] = ["departments", "positions", "job-grades"];
/** A job grade in a picker, with its level: "Supervisor 3 (G3) — Supervisory · Level 3" (D249). */
const gradeOption = (g: OrgItem) => ({ value: g.id, label: `${orgLabel(g)} — ${levelLabel(g.category, g.rank)}` });
/** A position's level, through its job grade. */
const positionLevel = (org: OrgLists, p: OrgItem): string => {
  const g = org["job-grades"].find((x) => x.id === p.jobGradeId);
  return g ? levelLabel(g.category, g.rank) : "";
};

// 13b-1: the organisation structure (companies, branches, departments, cost centres, job grades, positions) and the org chart, and the
// CSV import with a dry run and a downloadable error report.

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
  const [editing, setEditing] = useState<{ path: Editable; item: OrgItem } | null>(null);
  const [version, setVersion] = useState(0); // a finished upload redraws the chart
  // one part of the organization at a time (D291): the chart, the structure lists, the positions, or the upload
  const [view, setView] = useState<"chart" | "structure" | "positions" | "import">("chart");
  const VIEWS: Array<{ key: typeof view; label: string }> = [
    { key: "chart", label: "Org chart" },
    { key: "structure", label: "Structure" },
    { key: "positions", label: "Positions" },
    ...(canManage ? [{ key: "import" as const, label: "Import" }] : []),
  ];
  const shown = KINDS.filter((k) => (view === "positions" ? k.path === "positions" : view === "structure" ? k.path !== "positions" : false));
  return (
    <>
      <div className="org-head">
        <PageHeading>Organization</PageHeading>
        <div className="seg" role="group" aria-label="Show">
          {VIEWS.map((v) => (
            <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => setView(v.key)}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {org.loading ? <Loading what="the organization" /> : <ErrorNote error={org.error} />}
      {view === "chart" ? <ChartCard key={version} org={org.data} canMove={me.permissions.includes("employee.manage")} /> : null}
      {view === "import" && canManage ? <OrgUploadCard onApplied={() => { org.reload(); setVersion((v) => v + 1); }} /> : null}
      {/* the lists two to a row on a wide screen; departments and positions, which have the most columns, take the whole row (D236) */}
      <div className="org-lists">
      {org.data
        ? shown.map((k) => (
            <div key={k.path} className={k.path === "departments" || k.path === "positions" ? "org-list org-list-wide" : "org-list"}>
            <Card title={k.label}>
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
                        <th scope="col">Level</th>
                        <th scope="col">Headcount</th>
                        <th scope="col">Status</th>
                      </>
                    ) : null}
                    {k.path === "job-grades" ? <th scope="col">Level</th> : null}
                    {canManage && EDITABLE.includes(k.path) ? <th scope="col">Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {org.data![k.path].length === 0 ? (
                    <tr>
                      <td colSpan={7}>None yet.</td>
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
                            <td>{positionLevel(org.data!, i)}</td>
                            <td>{i.headcount ?? ""}</td>
                            <td>{i.status ? <StatusPill status={i.status} /> : ""}</td>
                          </>
                        ) : null}
                        {k.path === "job-grades" ? <td>{levelLabel(i.category, i.rank)}</td> : null}
                        {canManage && EDITABLE.includes(k.path) ? (
                          <td>
                            <IconAction icon="edit" tip="Edit" label={`Edit ${i.title ?? i.name}`} onClick={() => setEditing({ path: k.path as Editable, item: i })} />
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
            </div>
          ))
        : null}
      </div>
      {adding && org.data ? <AddDialog path={adding} org={org.data} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); org.reload(); }} /> : null}
      {editing && org.data ? <EditDialog {...editing} org={org.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); org.reload(); }} /> : null}
    </>
  );
}

function AddDialog({ path, org, onClose, onSaved }: { path: OrgKindPath; org: OrgLists; onClose: () => void; onSaved: () => void }) {
  const kind = KINDS.find((k) => k.path === path)!;
  const [f, setF] = useState({ code: "", name: "", companyId: "", parentId: "", departmentId: "", jobGradeId: "", rank: "0", category: "", headcount: "" });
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
    if (path === "job-grades") {
      body["rank"] = Number(f.rank);
      if (f.category) body["category"] = f.category;
    }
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
        {path === "job-grades" ? (
          <>
            <SelectField label="Level group" value={f.category} onChange={set("category")} options={JOB_LEVELS} empty="Not set" hint="Shown on the org chart with the level number" />
            <TextField label="Level number" value={f.rank} onChange={set("rank")} inputMode="numeric" hint="A higher number is a more senior level, e.g. 3 for Level 3" />
          </>
        ) : null}
        {path === "positions" ? (
          <>
            <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={org.departments.map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None" />
            <SelectField label="Job grade (level)" value={f.jobGradeId} onChange={set("jobGradeId")} options={org["job-grades"].map(gradeOption)} empty="None" hint="The position's level; add a job grade first if the level is not listed" />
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

function EditDialog({ path, item, org, onClose, onSaved }: { path: Editable; item: OrgItem; org: OrgLists; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(item.title ?? item.name ?? "");
  const [parentId, setParentId] = useState(item.parentId ?? "");
  const [headcount, setHeadcount] = useState(item.headcount ? String(item.headcount) : "");
  const [status, setStatus] = useState(item.status ?? "active");
  const [jobGradeId, setJobGradeId] = useState(item.jobGradeId ?? "");
  const [category, setCategory] = useState<string>(item.category ?? "");
  const [rank, setRank] = useState(String(item.rank ?? 0));
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> =
      path === "departments"
        ? { name: name.trim(), parentId: parentId || null }
        : path === "job-grades"
          ? { name: name.trim(), rank: Number(rank), category: category || null }
          : { title: name.trim(), jobGradeId: jobGradeId || null, headcount: headcount.trim() ? Number(headcount) : null, status };
    const r = await act.run(() => request("PATCH", `/v1/org/${path}/${item.id}`, body));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Edit ${item.title ?? item.name}`} onClose={onClose}>
      <Form label="Edit" onSubmit={save}>
        <TextField label={path === "positions" ? "Title" : "Name"} value={name} onChange={setName} required />
        {path === "departments" ? (
          <SelectField label="Parent department" value={parentId} onChange={setParentId} options={org.departments.filter((d) => d.id !== item.id).map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None (top level)" />
        ) : path === "job-grades" ? (
          <>
            <SelectField label="Level group" value={category} onChange={setCategory} options={JOB_LEVELS} empty="Not set" />
            <TextField label="Level number" value={rank} onChange={setRank} inputMode="numeric" hint="A higher number is a more senior level" />
          </>
        ) : (
          <>
            <SelectField label="Job grade (level)" value={jobGradeId} onChange={setJobGradeId} options={org["job-grades"].map(gradeOption)} empty="None" />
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
  rows: Array<{ line: number; employeeNo?: string; name?: string; errors: string[] }>;
  /** Department and position codes in the file that are not on file yet (D233). */
  newCodes?: { department: NewCode[]; position: NewCode[] };
}
interface NewCode {
  code: string;
  lines: number[];
}
type NewKind = "department" | "position";
/** HR's choice for one new code: add it with this name, or use an existing one. */
interface Choice {
  mode: "create" | "use";
  name: string;
  id: string;
}
type Choices = Record<NewKind, Record<string, Choice>>;
type Resolve = Record<NewKind, Record<string, { action: "create"; name: string } | { action: "use"; id: string }>>;
const NEW_KINDS: readonly NewKind[] = ["department", "position"];
const NEW_KIND_LABEL: Record<NewKind, { one: string; list: "departments" | "positions" }> = { department: { one: "department", list: "departments" }, position: { one: "position", list: "positions" } };
/** What goes to the server: only codes with a complete choice. */
function resolveOf(c: Choices): Resolve {
  const out: Resolve = { department: {}, position: {} };
  for (const kind of NEW_KINDS) {
    for (const [code, x] of Object.entries(c[kind])) {
      if (x.mode === "create" && x.name.trim()) out[kind][code] = { action: "create", name: x.name.trim() };
      if (x.mode === "use" && x.id) out[kind][code] = { action: "use", id: x.id };
    }
  }
  return out;
}

// D253: level and approvers in the same file, so one upload sets up a new hire completely
const TEMPLATE = [
  "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,employee_no,department_code,position_code,level,manager_employee_no,approver_1,approver_2,clocks_in_out,shift_code",
  "Maria,Santos,1988-09-02,F,maria.example@company.test,2025-01-06,regular,EMP-100001,IT,DBA,Supervisory 3,,,,yes,DAY",
  "Juan,Dela Cruz,1992-04-18,M,juan.example@company.test,2025-01-06,regular,EMP-100002,IT,DBA-ASST,Rank and file 1,EMP-100001,EMP-100001,hr.example@company.test,yes,DAY",
].join("\n") + "\n";
const CLOCKING_TEMPLATE = "employee_no,clocks_in_out\nEMP-000001,yes\nEMP-000002,no\n";
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

const REQUIRED_COLS = ["first_name", "last_name", "birth_date", "sex", "email_work", "date_hired", "employment_type"];
const OPTIONAL_COLS = [
  "employee_no", "middle_name", "civil_status", "mobile", "company_code", "department_code", "position_code", "branch_code", "cost_center_code", "job_grade_code",
  "level", "manager_employee_no", "approver_1", "approver_2", "approver_3", "approver_4", "approver_5",
  "sss_no", "philhealth_no", "pagibig_no", "tin", "clocks_in_out", "shift_code", "shift_effective_from",
];

export function ImportPage() {
  const [csv, setCsv] = useState("");
  // the check and the import run in a guided window (D237): new departments and positions, then a plain review, then the result
  const [open, setOpen] = useState(false);
  function freshFile(text: string) {
    setCsv(text);
    setOpen(false);
  }

  return (
    <>
      <PageHeading>Import employees from CSV</PageHeading>
      <Card title="1. Choose the file">
        {/* the column guide sits behind an "i", so the step itself stays short (D234) */}
        <InfoTip label="What goes in the file" text="Column guide" className="card-info">
          <h3>What goes in the file</h3>
          <p className="muted sm">One row per employee; row 1 holds the column names. Dates are written like 2025-01-06.</p>
          <p className="info-h">Required</p>
          <ul className="col-chips">
            {REQUIRED_COLS.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <p className="info-h">Optional</p>
          <ul className="col-chips optional">
            {OPTIONAL_COLS.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <dl className="info-notes">
            <dt>Supervisor and manager</dt>
            <dd>manager_employee_no is the employee number of the person they report to, already on file or anywhere in the same file. Their requests go to that person first.</dd>
            <dt>Level</dt>
            <dd>
              level is the position's level, like Supervisory 3, Rank and file 1 or Managerial Level 5. It shows on the org chart. A level that is not on file yet is added as a
              job grade; a position with no level yet takes it.
            </dd>
            <dt>Approvers</dt>
            <dd>
              approver_1 approves first, then approver_2, up to approver_5. Write an employee number (on file or in the same file) or the e-mail of a staff user. They replace the
              manager as approver for every kind of request. Leave them out to use the manager.
            </dd>
            <dt>Time in, time out and rest days</dt>
            <dd>
              shift_code is a shift on <a href="#/shifts">Shifts and schedules</a>. It starts on the hire date, or on shift_effective_from. Without it, no lates or absences are worked out.
            </dd>
            <dt>Clocks in and out</dt>
            <dd>clocks_in_out is yes or no; yes when left out.</dd>
          </dl>
        </InfoTip>
        <p className="muted import-lead">One row per employee. Start from the template, fill it in, then choose the file. Nothing is imported until you have checked it.</p>
        <div className="row">
          <button type="button" onClick={() => saveText("employee-import-template.csv", TEMPLATE)}>
            <Icon name="download" />
            Download a template
          </button>
        </div>
        <div className="import-drop">
          <SpreadsheetField label="Employee file" hint="Excel (.xlsx), OpenDocument (.ods) or CSV. The first sheet with data is used." onText={freshFile} />
        </div>
        <Field label="Or paste the CSV text">
          {(p) => <textarea {...p} rows={4} value={csv} onChange={(e) => freshFile(e.target.value)} />}
        </Field>
      </Card>
      <Card title="2. Check and add the people">
        <p className="muted import-lead">We look through the file first and show you, in plain words, anything that needs your decision. Nobody is added until you say so.</p>
        <div className="row">
          <button type="button" className="primary" onClick={() => setOpen(true)} disabled={!csv.trim()}>
            <Icon name="check" />
            Check my file
          </button>
          {!csv.trim() ? <span className="muted">Choose a file first.</span> : null}
        </div>
      </Card>
      {open ? <ImportWizard csv={csv} onClose={() => setOpen(false)} /> : null}
      <ClockingImportCard />
      <ApproversImportCard />
    </>
  );
}

// ---- plain words for the import's findings (D237) ------------------------------------------------------------------

/** What each column is called for people who never saw the file's headings. */
const COLUMN_WORDS: Record<string, string> = {
  first_name: "First name", middle_name: "Middle name", last_name: "Last name", birth_date: "Birth date", sex: "Sex", civil_status: "Civil status",
  email_work: "Work email", mobile: "Mobile number", date_hired: "Hire date", employment_type: "Employment type", employee_no: "Employee number",
  company_code: "Company", department_code: "Department", position_code: "Position", branch_code: "Branch", cost_center_code: "Cost center",
  job_grade_code: "Job grade", manager_employee_no: "Manager", sss_no: "SSS number", philhealth_no: "PhilHealth number", pagibig_no: "Pag-IBIG number",
  tin: "TIN", clocks_in_out: "Clocks in and out", shift_code: "Shift", shift_effective_from: "Shift start date",
  level: "Level", approver_1: "1st approver", approver_2: "2nd approver", approver_3: "3rd approver", approver_4: "4th approver", approver_5: "5th approver",
};
/** One finding from the check, in plain words: what it is about, and what to do. */
export function plainProblem(raw: string): { topic: string; text: string } {
  const m = /^([a-z][a-z0-9_]*): (.*)$/.exec(raw);
  const col = m && COLUMN_WORDS[m[1]!] ? m[1]! : null;
  const rest = col ? m![2]! : raw;
  const topic = col ? COLUMN_WORDS[col]! : "Row";
  const rewrites: Array<[RegExp, string]> = [
    [/another employee already has that work email \(duplicate\)/, "Someone already in the system uses this work email."],
    [/that employee number is already in use \(duplicate\)/, "This employee number already belongs to someone else."],
    [/^possible duplicate: same name and birth date as line (\d+) in this file$/, "The same person (same name and birth date) appears twice in your file. The first one, on line $1, will be added."],
    [/^possible duplicate: looks like (.+), already on file.*$/, "This person may already be in the system: $1 has the same name and birth date, or the same government ID."],
    [/^possible duplicate: .*$/, "This person may already be in the system (same name and birth date, or the same government ID)."],
    [/^the row has (\d+) columns, the header has (\d+)$/, "This row has $1 cells but the heading row has $2. Look for an extra comma or a missing cell."],
    [/^"(.+)" is a new (department|position); choose.*$/, 'The $2 "$1" is not set up yet. Choose what to do with it in the first step.'],
    [/^unknown (.+) "(.+)"$/, 'There is no $1 "$2" in the system. Check the spelling, or add it first.'],
    [/^no employee has the number "(.+)"$/, 'No one has the employee number "$1". The manager must already be in the system or higher up in the file.'],
    [/^write yes or no$/, "Write yes or no."],
  ];
  for (const [re, to] of rewrites) if (re.test(rest)) return { topic: col ? topic : re.source.includes("duplicate") ? "Possible duplicate" : topic, text: rest.replace(re, to) };
  const sentence = rest.charAt(0).toUpperCase() + rest.slice(1);
  return { topic, text: /[.!?]$/.test(sentence) ? sentence : `${sentence}.` };
}

interface ProblemGroup {
  topic: string;
  text: string;
  people: Array<{ line: number; employeeNo?: string; name?: string }>;
}
/** The rows that cannot be added, grouped by what is wrong, biggest group first. */
function groupProblems(rows: ImportReport["rows"]): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>();
  for (const r of rows) {
    for (const e of r.errors) {
      const p = plainProblem(e);
      const k = `${p.topic}\u0000${p.text}`;
      const g = groups.get(k) ?? { ...p, people: [] };
      if (!g.people.some((x) => x.line === r.line)) g.people.push({ line: r.line, ...(r.employeeNo ? { employeeNo: r.employeeNo } : {}), ...(r.name ? { name: r.name } : {}) });
      groups.set(k, g);
    }
  }
  return [...groups.values()].sort((a, b) => b.people.length - a.people.length);
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The guided import (D237), in a window: (1) new departments and positions, if the file has any, each created or matched to one on
 * file; (2) a plain review of who is ready and who is not, grouped by the reason; (3) the result. The people who are ready can be added
 * while the others are fixed later; a row with a problem is never added.
 */
function ImportWizard({ csv, onClose }: { csv: string; onClose: () => void }) {
  const [step, setStep] = useState<"checking" | "codes" | "review" | "done">("checking");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [result, setResult] = useState<ImportReport | null>(null);
  const [found, setFound] = useState<Record<NewKind, NewCode[]>>({ department: [], position: [] });
  const [choices, setChoices] = useState<Choices>({ department: {}, position: {} });
  const act = useAction();
  const resolve = resolveOf(choices);
  const undecided = NEW_KINDS.flatMap((k) => found[k].filter((c) => !resolve[k][c.code]).map((c) => c.code));

  async function check(withResolve: Resolve) {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/import", { csv, dryRun: true, resolve: withResolve }));
    if (!r) {
      setStep((s) => (s === "checking" ? "review" : s));
      return;
    }
    setReport(r);
    const nc = r.newCodes ?? { department: [], position: [] };
    if (nc.department.length + nc.position.length > 0) {
      setFound((f) => {
        const merge = (old: NewCode[], add: NewCode[]) => [...old.filter((o) => !add.some((a) => a.code.toLowerCase() === o.code.toLowerCase())), ...add];
        return { department: merge(f.department, nc.department), position: merge(f.position, nc.position) };
      });
      setChoices((c) => {
        const next: Choices = { department: { ...c.department }, position: { ...c.position } };
        for (const kind of NEW_KINDS) for (const x of nc[kind]) next[kind][x.code] ??= { mode: "create", name: x.code, id: "" };
        return next;
      });
      setStep("codes");
    } else setStep("review");
  }
  async function addPeople() {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/import", { csv, dryRun: false, resolve }));
    if (r) {
      setResult(r);
      setStep("done");
    }
  }
  function downloadList(rows: ImportReport["rows"]) {
    const lines = ["line,employee_no,name,about,what_to_fix", ...rows.flatMap((r) => r.errors.map((e) => { const p = plainProblem(e); return [String(r.line), r.employeeNo ?? "", r.name ?? "", p.topic, p.text].map(csvCell).join(","); }))];
    saveText("people-to-fix.csv", `${lines.join("\n")}\n`);
  }
  useEffect(() => {
    void check({ department: {}, position: {} });
    // the first check runs once, when the window opens
  }, []);

  const creating = NEW_KINDS.flatMap((k) => Object.entries(resolve[k]).filter(([, v]) => v.action === "create").map(([code, v]) => ({ kind: k, code, name: (v as { name: string }).name })));
  const steps = [...(found.department.length + found.position.length > 0 ? [["codes", "New departments and positions"] as const] : []), ["review", "Review"] as const, ["done", "Done"] as const];
  const stepIndex = steps.findIndex(([k]) => k === step);

  return (
    <Dialog title="Check and add employees" onClose={onClose}>
      <div className="iw">
        <ol className="iw-steps" aria-label="Steps">
          {steps.map(([k, label], i) => (
            <li key={k} className={i < stepIndex ? "done" : i === stepIndex ? "now" : ""} aria-current={i === stepIndex ? "step" : undefined}>
              <span className="iw-dot" aria-hidden="true">
                {i < stepIndex ? "✓" : i + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
        <ErrorNote error={act.error} />

        {step === "checking" ? <Loading what="your file" /> : null}

        {step === "codes" ? (
          <CodesStep found={found} choices={choices} onChange={setChoices} undecided={undecided.length} busy={act.busy} onNext={() => void check(resolve)} onCancel={onClose} />
        ) : null}

        {step === "review" && report ? (
          <ReviewStep report={report} creating={creating} busy={act.busy} onBack={found.department.length + found.position.length > 0 ? () => setStep("codes") : null} onAdd={() => void addPeople()} onFix={onClose} onDownload={() => downloadList(report.rows)} />
        ) : null}

        {step === "done" && result ? (
          <div className="iw-body" role="status">
            <div className="iw-hero ok">
              <span className="iw-hero-n">{result.imported}</span>
              <span>{result.imported === 1 ? "person added" : "people added"}</span>
            </div>
            {creating.length > 0 && result.imported > 0 ? <p>Also set up: {creating.map((c) => `${c.name} (new ${c.kind})`).join(", ")}.</p> : null}
            {result.rejected > 0 ? (
              <p>
                {plural(result.rejected, "person was", "people were")} not added. Fix them in your file and import just those rows again.{" "}
                <button type="button" className="linkish" onClick={() => downloadList(result.rows)}>
                  Download the list to fix
                </button>
              </p>
            ) : (
              <p>Everyone in the file was added.</p>
            )}
            <div className="row iw-actions">
              <a className="button primary" href="#/people" onClick={onClose}>
                See the employees
              </a>
              <button type="button" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Step 1 (D237): each department or position the file names that is not set up yet. */
function CodesStep({ found, choices, onChange, undecided, busy, onNext, onCancel }: { found: Record<NewKind, NewCode[]>; choices: Choices; onChange: (c: Choices) => void; undecided: number; busy: boolean; onNext: () => void; onCancel: () => void }) {
  const org = useOrg();
  const set = (kind: NewKind, code: string, patch: Partial<Choice>) =>
    onChange({ ...choices, [kind]: { ...choices[kind], [code]: { ...(choices[kind][code] ?? { mode: "create", name: code, id: "" }), ...patch } } });
  const total = found.department.length + found.position.length;
  return (
    <div className="iw-body">
      <p className="iw-lead">
        Your file mentions {total === 1 ? "a department or position that is" : `${total} departments or positions that are`} not set up yet. For each one, tell us whether it is new, or the
        same as one you already have (for example the file says &ldquo;Mktg&rdquo; but you have Marketing).
      </p>
      {NEW_KINDS.map((kind) =>
        found[kind].length === 0 ? null : (
          <section key={kind} className="nc-group" aria-labelledby={`nc-${kind}`}>
            <h3 id={`nc-${kind}`} className="h3">
              {found[kind].length === 1 ? `New ${NEW_KIND_LABEL[kind].one}` : `New ${NEW_KIND_LABEL[kind].list}`}
            </h3>
            <ul className="nc-list">
              {found[kind].map((c) => {
                const ch = choices[kind][c.code] ?? { mode: "create", name: c.code, id: "" };
                const options = (org.data?.[NEW_KIND_LABEL[kind].list] ?? []).map((i) => ({ value: i.id, label: orgLabel(i) }));
                const group = `nc-${kind}-${c.code}`;
                return (
                  <li key={c.code} className="nc-item">
                    <div className="nc-head">
                      <span>
                        The file says <strong className="nc-code">{c.code}</strong>
                      </span>
                      <span className="muted">{plural(c.lines.length, "person", "people")}</span>
                    </div>
                    <fieldset className="nc-choice">
                      <legend className="sr-only">
                        What is {c.code}?
                      </legend>
                      <label className={`nc-opt${ch.mode === "create" ? " on" : ""}`}>
                        <input type="radio" name={group} checked={ch.mode === "create"} onChange={() => set(kind, c.code, { mode: "create" })} />
                        <span>It is new: set it up</span>
                      </label>
                      <label className={`nc-opt${ch.mode === "use" ? " on" : ""}`}>
                        <input type="radio" name={group} checked={ch.mode === "use"} onChange={() => set(kind, c.code, { mode: "use" })} disabled={options.length === 0} />
                        <span>
                          It is one we have
                          {options.length === 0 ? ` (no ${NEW_KIND_LABEL[kind].list} yet)` : ""}
                        </span>
                      </label>
                    </fieldset>
                    {ch.mode === "create" ? (
                      <TextField label={kind === "department" ? `Name of the new department ${c.code}` : `Title of the new position ${c.code}`} value={ch.name} onChange={(v) => set(kind, c.code, { name: v })} hint={kind === "department" ? "For example: Marketing" : "For example: Software Developer"} required />
                    ) : (
                      <SelectField label={`Use instead of ${c.code}`} value={ch.id} onChange={(v) => set(kind, c.code, { id: v })} options={options} empty={`Choose a ${NEW_KIND_LABEL[kind].one}`} required />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ),
      )}
      <p className="muted">New ones are only set up when the people are added, never on their own.</p>
      <div className="row iw-actions">
        <button type="button" className="primary" onClick={onNext} disabled={busy || undecided > 0}>
          {busy ? "Checking…" : "Next: review the people"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {undecided > 0 ? <span className="muted">{undecided === 1 ? "One choice is" : `${undecided} choices are`} still empty.</span> : null}
      </div>
    </div>
  );
}

/** Step 2 (D237): how many are ready, and the ones that are not, grouped by the reason in plain words. */
function ReviewStep({ report, creating, busy, onBack, onAdd, onFix, onDownload }: { report: ImportReport; creating: Array<{ kind: NewKind; code: string; name: string }>; busy: boolean; onBack: (() => void) | null; onAdd: () => void; onFix: () => void; onDownload: () => void }) {
  const ready = report.total - report.rejected;
  const groups = groupProblems(report.rows);
  return (
    <div className="iw-body">
      <div className="iw-stats" role="status">
        <div className="iw-stat">
          <span className="iw-n">{report.total}</span>
          <span>in your file</span>
        </div>
        <div className="iw-stat ok">
          <span className="iw-n">{ready}</span>
          <span>ready to add</span>
        </div>
        <div className={`iw-stat ${report.rejected > 0 ? "warn" : ""}`}>
          <span className="iw-n">{report.rejected}</span>
          <span>need fixing</span>
        </div>
      </div>
      {creating.length > 0 ? <p className="iw-note">Adding them also sets up: {creating.map((c) => `${c.name} (new ${c.kind})`).join(", ")}.</p> : null}
      {groups.length > 0 ? (
        <>
          <h3 className="h3">What needs fixing</h3>
          <ul className="iw-groups">
            {groups.map((g) => (
              <li key={`${g.topic}-${g.text}`} className="iw-group">
                <details>
                  <summary>
                    <span className="iw-count">{g.people.length}</span>
                    <span className="iw-what">
                      <strong>{g.topic}</strong>
                      <span>{g.text}</span>
                    </span>
                    <span className="iw-more">See who</span>
                  </summary>
                  <ul className="iw-people">
                    {g.people.map((p) => (
                      <li key={p.line}>
                        <span>{p.name ?? "No name given"}</span>
                        <span className="muted">
                          {p.employeeNo ? `${p.employeeNo} · ` : ""}row {p.line}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
          <button type="button" className="linkish" onClick={onDownload}>
            <Icon name="download" /> Download the list to fix
          </button>
        </>
      ) : (
        <p className="iw-note ok">Everything looks good. Everyone in the file can be added.</p>
      )}
      <div className="row iw-actions">
        {ready > 0 ? (
          <button type="button" className="primary" onClick={onAdd} disabled={busy}>
            {busy ? "Adding…" : report.rejected > 0 ? `Add the ${plural(ready, "ready person", "ready people")}` : `Add ${plural(ready, "person", "people")}`}
          </button>
        ) : null}
        <button type="button" onClick={onFix}>
          {report.rejected > 0 ? "Fix my file first" : "Cancel"}
        </button>
        {onBack ? (
          <button type="button" className="linkish" onClick={onBack}>
            Back
          </button>
        ) : null}
      </div>
      {report.rejected > 0 && ready > 0 ? <p className="muted">The {plural(report.rejected, "person", "people")} who need fixing are skipped. Fix them in your file and import just those rows again later.</p> : null}
    </div>
  );
}

/** Who clocks in and out, for people already on file, in bulk (D194): employee_no and clocks_in_out (yes / no). Check first, then apply. */
function ClockingImportCard() {
  const [csv, setCsv] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  const reset = (text: string) => {
    setCsv(text);
    setReport(null);
    setChecked(null);
  };
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/clocking-import", { csv, dryRun }));
    if (r) {
      setReport(r);
      setChecked(dryRun && r.rejected === 0 ? csv : null);
    }
  }
  return (
    <Card title="Who clocks in and out, in bulk">
      <InfoTip label="What goes in the clocking file" text="Column guide" className="card-info">
        <h3>What goes in the clocking file</h3>
        <p className="info-h">Columns</p>
        <ul className="col-chips">
          <li>employee_no</li>
          <li>clocks_in_out</li>
        </ul>
        <dl className="info-notes">
          <dt>Yes or no</dt>
          <dd>People set to no do not see the time clock and cannot punch; their leave, overtime and punch fixes still work.</dd>
          <dt>One person at a time</dt>
          <dd>You can also change one person on their record (Personal details).</dd>
        </dl>
      </InfoTip>
      <p className="muted import-lead">For people already on file: say who uses the time clock. Nothing changes until you have checked the file.</p>
      <div className="row">
        <button type="button" onClick={() => saveText("clocking-template.csv", CLOCKING_TEMPLATE)}>
          <Icon name="download" />
          Download a template
        </button>
      </div>
      <div className="import-drop">
        <SpreadsheetField label="Clocking file" onText={(text) => reset(text)} />
      </div>
      <Field label="Or paste the clocking CSV text">{(p) => <textarea {...p} rows={4} value={csv} onChange={(e) => reset(e.target.value)} />}</Field>
      <div className="row">
        <button type="button" onClick={() => void run(true)} disabled={!csv.trim() || act.busy}>
          Check the file (dry run)
        </button>
        <button type="button" className="primary" onClick={() => void run(false)} disabled={checked !== csv || !csv.trim() || act.busy}>
          Apply
        </button>
      </div>
      <ErrorNote error={act.error} />
      {report ? (
        <div role="status">
          <p>
            <strong>{report.dryRun ? "Check finished." : "Changes applied."}</strong> {report.total} rows read, {report.dryRun ? `${report.imported} would be set` : `${report.imported} set`}, {report.rejected} with problems.
          </p>
          {report.rows.length > 0 ? (
            <DataTable caption="Clocking rows with problems">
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
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Approvers and position levels for people already on file, in bulk (D254): download everyone as they are now, change the cells,
 * check, apply. Empty approver cells keep a person's approvers; "none" in approver_1 removes them.
 */
function ApproversImportCard() {
  const [csv, setCsv] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  const dl = useAction();
  const reset = (text: string) => {
    setCsv(text);
    setReport(null);
    setChecked(null);
  };
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/approvers-import", { csv, dryRun }));
    if (r) {
      setReport(r);
      setChecked(dryRun && r.rejected === 0 ? csv : null);
    }
  }
  const download = () =>
    void dl.run(async () => {
      const r = await request<{ csv: string }>("GET", "/v1/employees/approvers-export");
      saveText("approvers-and-levels.csv", r.csv);
      return true;
    });
  return (
    <Card title="Approvers and levels, in bulk">
      <InfoTip label="What goes in the approvers file" text="Column guide" className="card-info">
        <h3>What goes in the approvers file</h3>
        <p className="info-h">Columns</p>
        <ul className="col-chips">
          <li>employee_no</li>
        </ul>
        <ul className="col-chips optional">
          {["name", "level", "approver_1", "approver_2", "approver_3", "approver_4", "approver_5"].map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <dl className="info-notes">
          <dt>Approvers</dt>
          <dd>approver_1 approves first, then approver_2, up to approver_5: an employee number or a staff user&apos;s e-mail. Empty keeps the person&apos;s approvers; none in approver_1 removes them, so their manager approves again.</dd>
          <dt>Level</dt>
          <dd>Like Supervisory 3. It is the level of the person&apos;s position, so everyone in that position shows it on the org chart. A position that already has another level is not changed here.</dd>
          <dt>name</dt>
          <dd>Only for you to read; it is not changed.</dd>
        </dl>
      </InfoTip>
      <p className="muted import-lead">For people already on file. Download everyone as they are now, change what you need, then check and apply.</p>
      <div className="row">
        <button type="button" onClick={download} disabled={dl.busy}>
          <Icon name="download" />
          {dl.busy ? "Preparing…" : "Download current approvers and levels"}
        </button>
      </div>
      <ErrorNote error={dl.error} />
      <div className="import-drop">
        <SpreadsheetField label="Approvers file" onText={(text) => reset(text)} />
      </div>
      <Field label="Or paste the approvers CSV text">{(p) => <textarea {...p} rows={4} value={csv} onChange={(e) => reset(e.target.value)} />}</Field>
      <div className="row">
        <button type="button" onClick={() => void run(true)} disabled={!csv.trim() || act.busy}>
          Check the approvers file
        </button>
        <button type="button" className="primary" onClick={() => void run(false)} disabled={checked !== csv || !csv.trim() || act.busy}>
          Apply approvers and levels
        </button>
      </div>
      <ErrorNote error={act.error} />
      {report ? (
        <div role="status">
          <p>
            <strong>{report.dryRun ? "Check finished." : "Changes applied."}</strong> {report.total} rows read, {report.dryRun ? `${report.imported} ready` : `${report.imported} done`}, {report.rejected} with problems.
          </p>
          {report.rows.length > 0 ? (
            <DataTable caption="Approver rows with problems">
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Employee</th>
                  <th scope="col">Problems</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{[r.employeeNo, r.name].filter(Boolean).join(" · ")}</td>
                    <td>{r.errors.map((e) => plainProblem(e).topic + ": " + plainProblem(e).text).join("; ")}</td>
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
