import { useEffect, useState } from "react";
import { request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, Pager, SelectField, SubNav, TextField, statusLabel, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, todayIso, useLoad } from "../ui";
import { nameIn, orgLabel, readBase64, useDebounced, useOrg, useTimeout, type OrgLists } from "./shared";

// 13b-1: employees. The list, the profile (personal, employment history, compensation history, documents), create and edit with effective
// dates, separation, and the reveal of government IDs, bank account and salary through the logged reader. Sensitive values live only in
// component state: never in an address, browser storage, a log line or an error message, and they are cleared after a minute.

export interface Employment {
  id: string;
  eventType: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  positionId: string | null;
  departmentId: string | null;
  branchId: string | null;
  costCenterId: string | null;
  jobGradeId: string | null;
  managerEmployeeId: string | null;
  employmentType: string;
  reason: string | null;
}
export interface Employee {
  id: string;
  employeeNo: string;
  companyId: string | null;
  userId: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  emailWork: string;
  mobile: string | null;
  status: string;
  dateHired: string;
  employment: Employment | null;
  birthDate?: string;
  sex?: string;
  civilStatus?: string | null;
  separatedOn?: string | null;
  govIds?: Record<string, string | null>;
}
interface CompRow {
  id: string;
  payBasis: string;
  dailyRateFactor: number;
  isMinimumWageEarner: boolean;
  hasBankAccount: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  reason: string | null;
  allowances?: Array<{ component: string; amount: string }> | null;
}
interface DocRow {
  id: string;
  docType: string;
  title: string;
  currentVersion: number;
  status: string;
  expiresOn: string | null;
  createdAt: string;
}

const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual"];
const STATUSES = ["pre_hire", "active", "on_leave", "separated"];
const fullName = (e: Pick<Employee, "firstName" | "middleName" | "lastName">) => [e.firstName, e.middleName, e.lastName].filter(Boolean).join(" ");
const opts = (list: string[]) => list.map((v) => ({ value: v, label: statusLabel(v) }));
const orgOpts = (list: OrgLists[keyof OrgLists]) => list.map((i) => ({ value: i.id, label: orgLabel(i) }));
const REVEAL_FIELDS: Array<{ key: string; label: string }> = [
  { key: "sss_no", label: "SSS number" },
  { key: "philhealth_no", label: "PhilHealth number" },
  { key: "pagibig_no", label: "Pag-IBIG number" },
  { key: "tin", label: "TIN" },
  { key: "bank_account", label: "Bank account" },
  { key: "salary", label: "Basic salary" },
];
const GOV_LABELS: Record<string, string> = { sssNo: "SSS number", philhealthNo: "PhilHealth number", pagibigNo: "Pag-IBIG number", tin: "TIN" };

// ---------------------------------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------------------------------

export function EmployeeListPage({ me }: { me: Me }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [department, setDepartment] = useState("");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q);
  const limit = 25;
  const org = useOrg(me.permissions.includes("org.read"));
  const list = useLoad(() => request<{ items: Employee[]; total: number }>("GET", `/v1/employees${qs({ q: dq, status, limit, offset })}`), [dq, status, offset]);
  useEffect(() => setOffset(0), [dq, status]);
  const rows = (list.data?.items ?? []).filter((e) => !department || e.employment?.departmentId === department);

  return (
    <>
      <PageHeading>Employees</PageHeading>
      <div className="row between">
        <form role="search" aria-label="Find employees" className="filters" onSubmit={(e) => e.preventDefault()}>
          <TextField label="Search" value={q} onChange={setQ} hint="Name, employee number or work email" />
          <SelectField label="Status" value={status} onChange={setStatus} options={opts(STATUSES)} empty="All" />
          {org.data && org.data.departments.length > 0 ? <SelectField label="Department (this page)" value={department} onChange={setDepartment} options={orgOpts(org.data.departments)} empty="All" /> : null}
        </form>
        {me.permissions.includes("employee.manage") ? (
          <div className="row">
            <a className="button primary" href="#/people/new">
              New employee
            </a>
            <a className="button" href="#/people/import">
              Import from CSV
            </a>
          </div>
        ) : null}
      </div>
      {list.loading ? <Loading what="employees" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <>
          <DataTable caption="Employees">
            <thead>
              <tr>
                <th scope="col">Number</th>
                <th scope="col">Name</th>
                <th scope="col">Position</th>
                <th scope="col">Department</th>
                <th scope="col">Status</th>
                <th scope="col">Hired</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6}>No employees match.</td>
                </tr>
              ) : (
                rows.map((e) => (
                  <tr key={e.id}>
                    <td>{e.employeeNo}</td>
                    <th scope="row">
                      <a href={`#/people/${e.id}`}>{fullName(e)}</a>
                    </th>
                    <td>{nameIn(org.data?.positions, e.employment?.positionId)}</td>
                    <td>{nameIn(org.data?.departments, e.employment?.departmentId)}</td>
                    <td>{statusLabel(e.status)}</td>
                    <td>{fmtDate(e.dateHired)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <Pager total={list.data.total} limit={limit} offset={offset} onOffset={setOffset} />
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------------------------------

export function EmployeeNewPage({ me }: { me: Me }) {
  const org = useOrg(me.permissions.includes("org.read"));
  const people = useLoad(() => request<{ items: Employee[] }>("GET", "/v1/employees?limit=200"), []);
  const [f, setF] = useState({ firstName: "", middleName: "", lastName: "", birthDate: "", sex: "F", emailWork: "", mobile: "", dateHired: todayIso(), employmentType: "regular", companyId: "", departmentId: "", positionId: "", branchId: "", costCenterId: "", jobGradeId: "", managerEmployeeId: "" });
  const [gov, setGov] = useState({ sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" });
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  async function save() {
    const body: Record<string, unknown> = { firstName: f.firstName.trim(), lastName: f.lastName.trim(), birthDate: f.birthDate, sex: f.sex, emailWork: f.emailWork.trim(), dateHired: f.dateHired, employmentType: f.employmentType };
    for (const k of ["middleName", "mobile", "companyId", "departmentId", "positionId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId"] as const) if (f[k].trim()) body[k] = f[k].trim();
    for (const [k, v] of Object.entries(gov)) if (v.trim()) body[k] = v.trim();
    const created = await act.run(() => request<Employee>("POST", "/v1/employees", body));
    if (created) {
      setGov({ sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" });
      window.location.hash = `#/people/${created.id}`;
    }
  }

  return (
    <>
      <PageHeading>New employee</PageHeading>
      <Form label="New employee" onSubmit={save}>
        <Card title="Personal details">
          <div className="row top">
            <TextField label="First name" value={f.firstName} onChange={set("firstName")} required autoComplete="off" />
            <TextField label="Middle name" value={f.middleName} onChange={set("middleName")} autoComplete="off" />
            <TextField label="Last name" value={f.lastName} onChange={set("lastName")} required autoComplete="off" />
          </div>
          <div className="row top">
            <TextField label="Birth date" type="date" value={f.birthDate} onChange={set("birthDate")} required />
            <SelectField label="Sex" value={f.sex} onChange={set("sex")} options={[{ value: "F", label: "Female" }, { value: "M", label: "Male" }]} />
          </div>
          <div className="row top">
            <TextField label="Work email" type="email" value={f.emailWork} onChange={set("emailWork")} required autoComplete="off" />
            <TextField label="Mobile" value={f.mobile} onChange={set("mobile")} autoComplete="off" />
          </div>
        </Card>
        <Card title="Employment">
          <div className="row top">
            <TextField label="Date hired" type="date" value={f.dateHired} onChange={set("dateHired")} required />
            <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={opts(EMPLOYMENT_TYPES)} />
          </div>
          {org.data ? (
            <div className="row top">
              <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={orgOpts(org.data.companies)} empty="Default" />
              <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={orgOpts(org.data.departments)} empty="None" />
              <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={orgOpts(org.data.positions)} empty="None" />
              <SelectField label="Branch" value={f.branchId} onChange={set("branchId")} options={orgOpts(org.data.branches)} empty="None" />
              <SelectField label="Cost centre" value={f.costCenterId} onChange={set("costCenterId")} options={orgOpts(org.data["cost-centers"])} empty="None" />
              <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={orgOpts(org.data["job-grades"])} empty="None" />
            </div>
          ) : null}
          <SelectField label="Manager" value={f.managerEmployeeId} onChange={set("managerEmployeeId")} options={(people.data?.items ?? []).map((p) => ({ value: p.id, label: `${fullName(p)} (${p.employeeNo})` }))} empty="None" />
        </Card>
        <Card title="Government numbers (optional)">
          <p className="muted">Stored encrypted. They are not shown again unless someone with the right reveals them and gives a reason.</p>
          <div className="row top">
            {Object.keys(gov).map((k) => (
              <TextField key={k} label={GOV_LABELS[k] ?? k} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoComplete="off" />
            ))}
          </div>
        </Card>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            {act.busy ? "Saving…" : "Create employee"}
          </button>
          <a className="button" href="#/people">
            Cancel
          </a>
        </div>
        <p className="muted">Compensation (pay rate, bank account) is set on the employee's compensation page after the employee is created.</p>
      </Form>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The profile
// ---------------------------------------------------------------------------------------------------------------------

export function EmployeeProfilePage({ me, id, tab }: { me: Me; id: string; tab: "personal" | "employment" | "compensation" | "documents" }) {
  const emp = useLoad(() => request<Employee>("GET", `/v1/employees/${id}`), [id]);
  const org = useOrg(me.permissions.includes("org.read"));
  const canComp = me.permissions.includes("compensation.manage");
  const items = [
    { key: "personal", label: "Personal", href: `#/people/${id}` },
    { key: "employment", label: "Employment history", href: `#/people/${id}/employment` },
    ...(canComp ? [{ key: "compensation", label: "Compensation", href: `#/people/${id}/compensation` }] : []),
    { key: "documents", label: "Documents", href: `#/people/${id}/documents` },
  ];
  return (
    <>
      <PageHeading>{emp.data ? fullName(emp.data) : "Employee"}</PageHeading>
      {emp.loading ? <Loading what="the employee" /> : <ErrorNote error={emp.error} />}
      {emp.data ? (
        <>
          <p className="muted">
            {emp.data.employeeNo} · {statusLabel(emp.data.status)} · hired {fmtDate(emp.data.dateHired)}
            {emp.data.separatedOn ? ` · separated ${fmtDate(emp.data.separatedOn)}` : ""}
          </p>
          <SubNav label="Employee sections" items={items} current={tab} />
          {tab === "personal" ? <PersonalTab me={me} emp={emp.data} org={org.data} reload={emp.reload} /> : null}
          {tab === "employment" ? <EmploymentTab me={me} emp={emp.data} org={org.data} reload={emp.reload} /> : null}
          {tab === "compensation" ? <CompensationTab emp={emp.data} /> : null}
          {tab === "documents" ? <DocumentsTab me={me} emp={emp.data} /> : null}
        </>
      ) : null}
    </>
  );
}

function Dl({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || <span className="muted">Not set</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

function PersonalTab({ me, emp, org, reload }: { me: Me; emp: Employee; org: OrgLists | null; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [reveal, setReveal] = useState(false);
  const canManage = me.permissions.includes("employee.manage");
  const e = emp.employment;
  return (
    <>
      <Card title="Personal details">
        <Dl
          rows={[
            ["Name", fullName(emp)],
            ["Work email", emp.emailWork],
            ["Mobile", emp.mobile],
            ["Birth date", emp.birthDate ? fmtDate(emp.birthDate) : null],
            ["Sex", emp.sex === "F" ? "Female" : emp.sex === "M" ? "Male" : null],
            ["Civil status", emp.civilStatus ? statusLabel(emp.civilStatus) : null],
          ]}
        />
        <div className="row">
          {canManage ? (
            <button type="button" onClick={() => setEditing(true)}>
              Edit personal details
            </button>
          ) : null}
        </div>
      </Card>
      <Card title="Current employment">
        <Dl
          rows={[
            ["Employment type", e ? statusLabel(e.employmentType) : null],
            ["Position", nameIn(org?.positions, e?.positionId)],
            ["Department", nameIn(org?.departments, e?.departmentId)],
            ["Branch", nameIn(org?.branches, e?.branchId)],
            ["Cost centre", nameIn(org?.["cost-centers"], e?.costCenterId)],
            ["Job grade", nameIn(org?.["job-grades"], e?.jobGradeId)],
          ]}
        />
      </Card>
      <Card title="Government numbers">
        <p className="muted">Hidden by default. Showing one needs a reason, and every showing is recorded with who, what and why.</p>
        <dl className="facts">
          {Object.entries(GOV_LABELS).map(([k, label]) => (
            <div key={k}>
              <dt>{label}</dt>
              <dd>{emp.govIds?.[k] ? <span aria-label="Hidden">{emp.govIds[k]}</span> : <span className="muted">Not on file</span>}</dd>
            </div>
          ))}
        </dl>
        <button type="button" onClick={() => setReveal(true)}>
          Show hidden details…
        </button>
      </Card>
      {reveal ? <RevealDialog employeeId={emp.id} onClose={() => setReveal(false)} /> : null}
      {editing ? <EditPersonalDialog emp={emp} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} /> : null}
    </>
  );
}

/** Asks for a reason, then reads the chosen hidden values through the logged reader. They stay in this dialog only, and are cleared after 60 seconds or when it closes. */
export function RevealDialog({ employeeId, onClose, only }: { employeeId: string; onClose: () => void; only?: string[] }) {
  const choices = REVEAL_FIELDS.filter((f) => !only || only.includes(f.key));
  const [fields, setFields] = useState<string[]>(only ?? []);
  const [reason, setReason] = useState("");
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const act = useAction();
  const timer = useTimeout();
  const ready = fields.length > 0 && reason.trim().length >= 5;

  async function show() {
    const r = await act.run(() => request<{ values: Record<string, string> }>("POST", `/v1/employees/${employeeId}/reveal`, { fields, reason: reason.trim() }));
    if (r) {
      setValues(r.values);
      timer.set(() => setValues(null), 60_000);
    }
  }
  return (
    <Dialog title="Show hidden details" onClose={onClose}>
      {values ? (
        <>
          <p className="muted">Shown for 60 seconds, then hidden again. This was recorded.</p>
          <dl className="facts" aria-label="Revealed details">
            {fields.map((k) => (
              <div key={k}>
                <dt>{REVEAL_FIELDS.find((f) => f.key === k)?.label ?? k}</dt>
                <dd>{values[k] ?? <span className="muted">Not on file</span>}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="primary" onClick={onClose}>
            Hide and close
          </button>
        </>
      ) : (
        <Form label="Reason for showing hidden details" onSubmit={show}>
          <fieldset>
            <legend>What do you need to see?</legend>
            {choices.map((c) => (
              <label key={c.key} className="check">
                <input type="checkbox" checked={fields.includes(c.key)} onChange={(e) => setFields((s) => (e.target.checked ? [...s, c.key] : s.filter((x) => x !== c.key)))} />
                {c.label}
              </label>
            ))}
          </fieldset>
          <Field label="Reason" hint="Required, at least 5 characters. It is kept with the record of who looked.">
            {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
          </Field>
          <ErrorNote error={act.error} />
          <div className="row">
            <button type="submit" className="primary" disabled={!ready || act.busy}>
              {act.busy ? "Checking…" : "Show"}
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

function EditPersonalDialog({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ firstName: emp.firstName, middleName: emp.middleName ?? "", lastName: emp.lastName, emailWork: emp.emailWork, mobile: emp.mobile ?? "", civilStatus: emp.civilStatus ?? "" });
  const [gov, setGov] = useState({ sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" });
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> = {};
    if (f.firstName.trim() !== emp.firstName) body["firstName"] = f.firstName.trim();
    if (f.lastName.trim() !== emp.lastName) body["lastName"] = f.lastName.trim();
    if (f.emailWork.trim() !== emp.emailWork) body["emailWork"] = f.emailWork.trim();
    if (f.middleName.trim() !== (emp.middleName ?? "")) body["middleName"] = f.middleName.trim() || null;
    if (f.mobile.trim() !== (emp.mobile ?? "")) body["mobile"] = f.mobile.trim() || null;
    if (f.civilStatus !== (emp.civilStatus ?? "")) body["civilStatus"] = f.civilStatus || null;
    for (const [k, v] of Object.entries(gov)) if (v.trim()) body[k] = v.trim();
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    const r = await act.run(() => request("PATCH", `/v1/employees/${emp.id}`, body));
    setGov({ sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" });
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Edit personal details" onClose={onClose}>
      <Form label="Edit personal details" onSubmit={save}>
        <TextField label="First name" value={f.firstName} onChange={(v) => setF({ ...f, firstName: v })} autoComplete="off" />
        <TextField label="Middle name" value={f.middleName} onChange={(v) => setF({ ...f, middleName: v })} autoComplete="off" />
        <TextField label="Last name" value={f.lastName} onChange={(v) => setF({ ...f, lastName: v })} autoComplete="off" />
        <TextField label="Work email" type="email" value={f.emailWork} onChange={(v) => setF({ ...f, emailWork: v })} autoComplete="off" />
        <TextField label="Mobile" value={f.mobile} onChange={(v) => setF({ ...f, mobile: v })} autoComplete="off" />
        <SelectField label="Civil status" value={f.civilStatus} onChange={(v) => setF({ ...f, civilStatus: v })} options={opts(["single", "married", "widowed", "separated"])} empty="Not set" />
        <p className="muted">To replace a government number, type the new one. Leave a box empty to keep what is on file.</p>
        {Object.keys(gov).map((k) => (
          <TextField key={k} label={`New ${GOV_LABELS[k] ?? k}`} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoComplete="off" />
        ))}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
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
// Employment history, changes with effective dates, and separation
// ---------------------------------------------------------------------------------------------------------------------

function EmploymentTab({ me, emp, org, reload }: { me: Me; emp: Employee; org: OrgLists | null; reload: () => void }) {
  const hist = useLoad(() => request<{ history: Employment[] }>("GET", `/v1/employees/${emp.id}/employment`), [emp.id, emp.status]);
  const people = useLoad(() => request<{ items: Employee[] }>("GET", "/v1/employees?limit=200"), []);
  const canManage = me.permissions.includes("employee.manage");
  const [change, setChange] = useState(false);
  const [separate, setSeparate] = useState(false);
  const mgr = (id: string | null) => {
    const p = people.data?.items.find((x) => x.id === id);
    return p ? fullName(p) : "";
  };
  return (
    <>
      <Card title="Employment history">
        {hist.loading ? <Loading what="history" /> : <ErrorNote error={hist.error} />}
        {hist.data ? (
          <DataTable caption="Employment history, oldest first">
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Event</th>
                <th scope="col">Type</th>
                <th scope="col">Position</th>
                <th scope="col">Department</th>
                <th scope="col">Manager</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {hist.data.history.map((h) => (
                <tr key={h.id}>
                  <td>{fmtDate(h.effectiveFrom)}</td>
                  <td>{h.effectiveTo ? fmtDate(h.effectiveTo) : "Current"}</td>
                  <td>{statusLabel(h.eventType)}</td>
                  <td>{statusLabel(h.employmentType)}</td>
                  <td>{nameIn(org?.positions, h.positionId)}</td>
                  <td>{nameIn(org?.departments, h.departmentId)}</td>
                  <td>{mgr(h.managerEmployeeId)}</td>
                  <td>{h.reason}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
        {canManage && emp.status !== "separated" ? (
          <div className="row">
            <button type="button" onClick={() => setChange(true)}>
              Record a change…
            </button>
            <button type="button" onClick={() => setSeparate(true)}>
              Record separation…
            </button>
          </div>
        ) : null}
      </Card>
      {change ? <ChangeDialog emp={emp} org={org} people={people.data?.items ?? []} onClose={() => setChange(false)} onSaved={() => { setChange(false); hist.reload(); reload(); }} /> : null}
      {separate ? <SeparateDialog emp={emp} onClose={() => setSeparate(false)} onSaved={() => { setSeparate(false); hist.reload(); reload(); }} /> : null}
    </>
  );
}

function ChangeDialog({ emp, org, people, onClose, onSaved }: { emp: Employee; org: OrgLists | null; people: Employee[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ eventType: "transfer", effectiveFrom: todayIso(), reason: "", departmentId: "", positionId: "", branchId: "", costCenterId: "", jobGradeId: "", managerEmployeeId: "", employmentType: "" });
  const act = useAction();
  const [note, setNote] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { eventType: f.eventType, effectiveFrom: f.effectiveFrom, reason: f.reason.trim() };
    for (const k of ["departmentId", "positionId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId", "employmentType"] as const) if (f[k]) body[k] = f[k];
    const r = await act.run(() => request<{ backdated: boolean }>("POST", `/v1/employees/${emp.id}/events`, body));
    if (r) {
      if (r.backdated) setNote("This change starts in the past. Payroll that has already been computed or locked is not recalculated.");
      else onSaved();
    }
  }
  if (note)
    return (
      <Dialog title="Change recorded" onClose={onSaved}>
        <p>{note}</p>
        <button type="button" className="primary" onClick={onSaved}>
          OK
        </button>
      </Dialog>
    );
  return (
    <Dialog title="Record a change" onClose={onClose}>
      <Form label="Record an employment change" onSubmit={save}>
        <SelectField label="What happened" value={f.eventType} onChange={set("eventType")} options={opts(["transfer", "promotion", "regularization", "correction"])} />
        <TextField label="Effective from" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} required />
        <p className="muted">Only the boxes you fill in change. Anything left as "No change" carries forward.</p>
        {org ? (
          <>
            <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={orgOpts(org.departments)} empty="No change" />
            <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={orgOpts(org.positions)} empty="No change" />
            <SelectField label="Branch" value={f.branchId} onChange={set("branchId")} options={orgOpts(org.branches)} empty="No change" />
            <SelectField label="Cost centre" value={f.costCenterId} onChange={set("costCenterId")} options={orgOpts(org["cost-centers"])} empty="No change" />
            <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={orgOpts(org["job-grades"])} empty="No change" />
          </>
        ) : null}
        <SelectField label="Manager" value={f.managerEmployeeId} onChange={set("managerEmployeeId")} options={people.filter((p) => p.id !== emp.id).map((p) => ({ value: p.id, label: `${fullName(p)} (${p.employeeNo})` }))} empty="No change" />
        <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={opts(EMPLOYMENT_TYPES)} empty="No change" />
        <Field label="Reason" hint="Required. Kept in the history.">
          {(p) => <textarea {...p} value={f.reason} onChange={(e) => set("reason")(e.target.value)} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.reason.trim()}>
            {act.busy ? "Saving…" : "Save change"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function SeparateDialog({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(todayIso());
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const act = useAction();
  async function go() {
    const r = await act.run(() => request("POST", `/v1/employees/${emp.id}/events`, { eventType: "separation", effectiveFrom: date, reason: reason.trim() }));
    if (r !== undefined) onSaved();
  }
  if (sure)
    return (
      <Confirm title={`Separate ${fullName(emp)}?`} confirmLabel="Record separation" busy={act.busy} error={act.error} onConfirm={go} onCancel={() => setSure(false)}>
        <p>
          Their last day will be before {fmtDate(date)}. Their sign-in account is switched off, their sessions end, and their seat is freed. This cannot be undone from this screen.
        </p>
      </Confirm>
    );
  return (
    <Dialog title="Record separation" onClose={onClose}>
      <Form label="Record separation" onSubmit={() => setSure(true)}>
        <TextField label="Separation effective" type="date" value={date} onChange={setDate} required hint="The first day they are no longer employed" />
        <Field label="Reason" hint="Required.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
        </Field>
        <div className="row">
          <button type="submit" className="primary" disabled={!reason.trim() || !date}>
            Continue…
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
// Compensation history
// ---------------------------------------------------------------------------------------------------------------------

function CompensationTab({ emp }: { emp: Employee }) {
  const hist = useLoad(() => request<{ history: CompRow[] }>("GET", `/v1/employees/${emp.id}/compensation`), [emp.id]);
  const [form, setForm] = useState(false);
  const [reveal, setReveal] = useState(false);
  return (
    <>
      <Card title="Compensation history">
        {hist.loading ? <Loading what="compensation" /> : <ErrorNote error={hist.error} />}
        {hist.data ? (
          <DataTable caption="Compensation history, oldest first. Amounts are hidden; use Show hidden details.">
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Pay basis</th>
                <th scope="col">Days per year</th>
                <th scope="col">Minimum wage</th>
                <th scope="col">Bank account</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {hist.data.history.map((c) => (
                <tr key={c.id}>
                  <td>{fmtDate(c.effectiveFrom)}</td>
                  <td>{c.effectiveTo ? fmtDate(c.effectiveTo) : "Current"}</td>
                  <td>{statusLabel(c.payBasis)}</td>
                  <td>{c.dailyRateFactor}</td>
                  <td>{c.isMinimumWageEarner ? "Yes" : "No"}</td>
                  <td>{c.hasBankAccount ? "On file" : "Not on file"}</td>
                  <td>{c.reason}</td>
                </tr>
              ))}
              {hist.data.history.length === 0 ? (
                <tr>
                  <td colSpan={7}>No compensation has been set yet.</td>
                </tr>
              ) : null}
            </tbody>
          </DataTable>
        ) : null}
        <div className="row">
          <button type="button" onClick={() => setForm(true)}>
            Set new compensation…
          </button>
          <button type="button" onClick={() => setReveal(true)}>
            Show salary or bank account…
          </button>
        </div>
      </Card>
      {reveal ? <RevealDialog employeeId={emp.id} only={["salary", "bank_account"]} onClose={() => setReveal(false)} /> : null}
      {form ? <CompensationDialog emp={emp} onClose={() => setForm(false)} onSaved={() => { setForm(false); hist.reload(); }} /> : null}
    </>
  );
}

function CompensationDialog({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ effectiveFrom: todayIso(), payBasis: "monthly", basicRate: "", dailyRateFactor: "261", mwe: false, bankAccount: "", reason: "" });
  const [allow, setAllow] = useState<Array<{ component: string; amount: string }>>([]);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = {
      effectiveFrom: f.effectiveFrom, payBasis: f.payBasis, basicRate: f.basicRate.trim(), dailyRateFactor: Number(f.dailyRateFactor), isMinimumWageEarner: f.mwe, reason: f.reason.trim(),
    };
    if (f.bankAccount.trim()) body["bankAccount"] = f.bankAccount.trim();
    const rows = allow.filter((a) => a.component.trim() && a.amount.trim());
    if (rows.length > 0) body["allowances"] = rows.map((a) => ({ component: a.component.trim().toUpperCase(), amount: a.amount.trim() }));
    const r = await act.run(() => request<unknown>("POST", `/v1/employees/${emp.id}/compensation`, body));
    setF((s) => ({ ...s, basicRate: "", bankAccount: "" }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Set new compensation" onClose={onClose}>
      <Form label="Set new compensation" onSubmit={save}>
        <TextField label="Effective from" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} required />
        <SelectField label="Pay basis" value={f.payBasis} onChange={set("payBasis")} options={opts(["monthly", "daily", "hourly"])} />
        <TextField label={`Basic rate (${f.payBasis})`} value={f.basicRate} onChange={set("basicRate")} inputMode="decimal" autoComplete="off" required hint="Pesos, for example 30000.00" />
        <TextField label="Working days per year" value={f.dailyRateFactor} onChange={set("dailyRateFactor")} inputMode="numeric" required hint="Used to work out the daily rate, for example 261" />
        <label className="check">
          <input type="checkbox" checked={f.mwe} onChange={(e) => setF((s) => ({ ...s, mwe: e.target.checked }))} />
          Minimum wage earner
        </label>
        <TextField label="Bank account number (optional)" value={f.bankAccount} onChange={set("bankAccount")} autoComplete="off" hint="Stored encrypted" />
        <fieldset>
          <legend>Monthly allowances (optional)</legend>
          {allow.map((a, i) => (
            <div className="row top" key={i}>
              <TextField label={`Allowance ${i + 1} code`} value={a.component} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, component: v } : x)))} hint="Capital letters, like RICE" />
              <TextField label={`Allowance ${i + 1} amount`} value={a.amount} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, amount: v } : x)))} inputMode="decimal" />
              <button type="button" onClick={() => setAllow((s) => s.filter((_, j) => j !== i))}>
                Remove allowance {i + 1}
              </button>
            </div>
          ))}
          <button type="button" onClick={() => setAllow((s) => [...s, { component: "", amount: "" }])}>
            Add an allowance
          </button>
        </fieldset>
        <Field label="Reason" hint="Required. Kept in the history.">
          {(p) => <textarea {...p} value={f.reason} onChange={(e) => set("reason")(e.target.value)} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.reason.trim() || !f.basicRate.trim()}>
            {act.busy ? "Saving…" : "Save compensation"}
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
// Documents
// ---------------------------------------------------------------------------------------------------------------------

function DocumentsTab({ me, emp }: { me: Me; emp: Employee }) {
  const docs = useLoad(() => request<{ documents: DocRow[] }>("GET", `/v1/employees/${emp.id}/documents`), [emp.id]);
  const canManage = me.permissions.includes("employee.manage");
  const [upload, setUpload] = useState<{ versionOf?: DocRow } | null>(null);
  const [open, setOpen] = useState<DocRow | null>(null);
  return (
    <>
      <Card title="Documents">
        {docs.loading ? <Loading what="documents" /> : <ErrorNote error={docs.error} />}
        {docs.data ? (
          <DataTable caption="Employee documents">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Type</th>
                <th scope="col">Version</th>
                <th scope="col">Expires</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {docs.data.documents.length === 0 ? (
                <tr>
                  <td colSpan={5}>No documents yet.</td>
                </tr>
              ) : (
                docs.data.documents.map((d) => (
                  <tr key={d.id}>
                    <th scope="row">{d.title}</th>
                    <td>{statusLabel(d.docType)}</td>
                    <td>{d.currentVersion}</td>
                    <td>{d.expiresOn ? fmtDate(d.expiresOn) : ""}</td>
                    <td>
                      <div className="row">
                        <button type="button" onClick={() => setOpen(d)} aria-label={`Download ${d.title}`}>
                          Download
                        </button>
                        {canManage ? (
                          <button type="button" onClick={() => setUpload({ versionOf: d })} aria-label={`Upload a new version of ${d.title}`}>
                            New version
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {canManage ? (
          <button type="button" onClick={() => setUpload({})}>
            Upload a document…
          </button>
        ) : null}
      </Card>
      {upload ? <UploadDialog emp={emp} versionOf={upload.versionOf} onClose={() => setUpload(null)} onSaved={() => { setUpload(null); docs.reload(); }} /> : null}
      {open ? <DownloadDialog doc={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function UploadDialog({ emp, versionOf, onClose, onSaved }: { emp: Employee; versionOf: DocRow | undefined; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState("contract");
  const [title, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const act = useAction();
  async function save() {
    if (!file) return;
    const contentBase64 = await readBase64(file);
    const r = await act.run(async () => {
      const common = { contentType: file.type || "application/octet-stream", filename: file.name, contentBase64 };
      return versionOf
        ? request<{ scanStatus: string; version: number }>("POST", `/v1/documents/${versionOf.id}/versions`, common)
        : request<{ scanStatus: string; version: number }>("POST", `/v1/employees/${emp.id}/documents`, { ...common, docType, title: title.trim() || file.name, ...(expires ? { expiresOn: expires } : {}) });
    });
    if (r) setResult(`Saved as version ${r.version}. Virus scan: ${r.scanStatus}.`);
  }
  if (result)
    return (
      <Dialog title="Document saved" onClose={onSaved}>
        <p role="status">{result}</p>
        <button type="button" className="primary" onClick={onSaved}>
          OK
        </button>
      </Dialog>
    );
  return (
    <Dialog title={versionOf ? `New version of ${versionOf.title}` : "Upload a document"} onClose={onClose}>
      <Form label="Upload a document" onSubmit={save}>
        <Field label="File" hint="PDF, PNG, JPEG or Word (.docx), up to 10 MB. It is checked for viruses and stored encrypted.">
          {(p) => <input {...p} type="file" accept=".pdf,.png,.jpg,.jpeg,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        {!versionOf ? (
          <>
            <SelectField label="Type" value={docType} onChange={setDocType} options={opts(["contract", "id_copy", "certificate", "medical", "other"])} />
            <TextField label="Title" value={title} onChange={setTitle} hint="Defaults to the file name" />
            <TextField label="Expires on (optional)" type="date" value={expires} onChange={setExpires} />
          </>
        ) : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={!file || act.busy}>
            {act.busy ? "Uploading…" : "Upload"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function DownloadDialog({ doc, onClose }: { doc: DocRow; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const act = useAction();
  async function ask() {
    const r = await act.run(() => request<{ url: string }>("POST", `/v1/documents/${doc.id}/download-link`, { reason: reason.trim() }));
    if (r) setLink(r.url);
  }
  return (
    <Dialog title={`Download ${doc.title}`} onClose={onClose}>
      {link ? (
        <>
          <p role="status">The link works for 5 minutes and was recorded.</p>
          <div className="row">
            <a className="button primary" href={link} download>
              Download the file
            </a>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : (
        <Form label="Reason for downloading" onSubmit={ask}>
          <Field label="Reason" hint="Required. Kept with the record of who opened the document.">
            {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
          </Field>
          <ErrorNote error={act.error} />
          <div className="row">
            <button type="submit" className="primary" disabled={!reason.trim() || act.busy}>
              {act.busy ? "Preparing…" : "Get download link"}
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

