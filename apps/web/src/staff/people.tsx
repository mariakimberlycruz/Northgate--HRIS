import { useEffect, useId, useState } from "react";
import { Icon } from "../icons";
import { request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, Pager, SelectField, SubNav, TextField, statusLabel, useAction, StatusPill, AddButton, IconAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, todayIso, useLoad } from "../ui";
import { nameIn, orgLabel, readBase64, useDebounced, useOrg, useTimeout, type OrgItem, type OrgLists } from "./shared";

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
  /** Whether the person clocks in and out (D194); missing means yes. */
  clocksInOut?: boolean;
  /** Overtime paid, taken as offset hours, or their choice per request (D270); missing means paid. */
  overtimeHandling?: "paid" | "offset" | "choice";
}
const OT_HANDLING: Record<string, string> = {
  paid: "Paid",
  offset: "Offset hours only, never paid",
  choice: "Their choice each time (pay or offset)",
};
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

const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual", "ojt"];
const STATUSES = ["pre_hire", "active", "on_leave", "separated"];
/** One word for someone who has left, everywhere on these screens: "Inactive" (the stored status stays "separated"). Not for civil status. */
const staffLabel = (s: string): string => (s === "separated" || s === "separation" ? "Inactive" : statusLabel(s));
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

  const searchId = useId();
  const initialsOf = (e: Employee) => `${e.firstName[0] ?? ""}${e.lastName[0] ?? ""}`.toUpperCase();

  // concept 03: the heading with its actions, then one card holding the search, the status chips, the table and the pager
  return (
    <>
      <div className="ph">
        <div>
          <PageHeading>Employees</PageHeading>
          <p className="muted">{list.data ? `${list.data.total} ${list.data.total === 1 ? "employee" : "employees"}${status ? ` · ${staffLabel(status).toLowerCase()}` : ""}` : "Everyone in the company"}</p>
        </div>
        {me.permissions.includes("employee.manage") ? (
          <div className="ph-a">
            <a className="button" href="#/people/import">
              <Icon name="upload" />
              Import from CSV
            </a>
            <AddButton label="New employee" href="#/people/new" />
          </div>
        ) : null}
      </div>
      <section className="card flush" aria-label="Employee list">
        <form role="search" aria-label="Find employees" className="tb" onSubmit={(e) => e.preventDefault()}>
          <div className="tb-s">
            <Icon name="search" />
            <label className="sr-only" htmlFor={searchId}>
              Search
            </label>
            <input id={searchId} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, number or work email…" autoComplete="off" />
          </div>
          <div className="chips" role="group" aria-label="Status">
            {["", ...STATUSES].map((v) => (
              <button key={v || "all"} type="button" className="chip" aria-pressed={status === v} onClick={() => setStatus(v)}>
                {v ? staffLabel(v) : "All"}
              </button>
            ))}
          </div>
          {org.data && org.data.departments.length > 0 ? (
            <div className="tb-f">
              <SelectField label="Department (this page)" value={department} onChange={setDepartment} options={orgOpts(org.data.departments)} empty="All" />
            </div>
          ) : null}
        </form>
        {list.loading ? (
          <div className="tw:px-4">
            <Loading what="employees" />
          </div>
        ) : (
          <ErrorNote error={list.error} />
        )}
        {list.data ? (
          <>
            <DataTable caption="Employees" filter={false}>
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  <th scope="col">Position</th>
                  <th scope="col">Department</th>
                  <th scope="col">Status</th>
                  <th scope="col">Hired</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>No employees match.</td>
                  </tr>
                ) : (
                  rows.map((e) => (
                    <tr key={e.id}>
                      <th scope="row">
                        <a className="person" href={`#/people/${e.id}`}>
                          <span className="av" aria-hidden="true">
                            {initialsOf(e)}
                          </span>
                          <span>
                            <strong>{fullName(e)}</strong>
                            <span className="muted sm num">{e.employeeNo}</span>
                          </span>
                        </a>
                      </th>
                      <td>{nameIn(org.data?.positions, e.employment?.positionId)}</td>
                      <td>{nameIn(org.data?.departments, e.employment?.departmentId)}</td>
                      <td>
                        <StatusPill status={e.status} />
                      </td>
                      <td className="num">{fmtDate(e.dateHired)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
            <div className="pg">
              <Pager total={list.data.total} limit={limit} offset={offset} onOffset={setOffset} />
            </div>
          </>
        ) : null}
      </section>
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
  const [clocks, setClocks] = useState(true);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  // a department or position that does not exist yet can be added from here (D241); the new one is chosen at once
  const canAddOrg = me.permissions.includes("org.manage");
  const [adding, setAdding] = useState<null | "department" | "position">(null);
  // whether a sign-in account is made with the hire (D239), and the choice to skip it for this person
  const accounts = useLoad(() => (me.permissions.includes("user.manage") ? request<{ autoCreate: boolean; validDays: number }>("GET", "/v1/employee-accounts/settings").catch(() => null) : Promise.resolve(null)), []);
  const [createLogin, setCreateLogin] = useState(true);

  async function save() {
    const body: Record<string, unknown> = { firstName: f.firstName.trim(), lastName: f.lastName.trim(), birthDate: f.birthDate, sex: f.sex, emailWork: f.emailWork.trim(), dateHired: f.dateHired, employmentType: f.employmentType, clocksInOut: clocks };
    for (const k of ["middleName", "mobile", "companyId", "departmentId", "positionId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId"] as const) if (f[k].trim()) body[k] = f[k].trim();
    for (const [k, v] of Object.entries(gov)) if (v.trim()) body[k] = v.trim();
    if (accounts.data?.autoCreate && !createLogin) body["createLogin"] = false;
    const created = await act.run(() => request<Employee>("POST", "/v1/employees", body));
    if (created) {
      setGov({ sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" });
      window.location.hash = `#/people/${created.id}`;
    }
  }

  const addLink = (kind: "department" | "position") =>
    canAddOrg ? (
      <IconAction icon="plus" label={kind === "department" ? "New department" : "New position"} onClick={() => setAdding(kind)} />
    ) : null;
  const managers = (people.data?.items ?? []).map((p) => ({ value: p.id, label: `${fullName(p)} (${p.employeeNo})` }));
  const loginOn = Boolean(accounts.data?.autoCreate);

  return (
    <>
      <PageHeading>New employee</PageHeading>
      <p className="muted nef-lead">Add a person to the company. Fields marked as required must be filled in; everything else can be added later from their profile.</p>
      <Form label="New employee" onSubmit={save}>
        <div className="nef">
          <Card title="Personal details">
            <div className="nef-grid">
              <TextField label="First name" value={f.firstName} onChange={set("firstName")} required autoComplete="off" />
              <TextField label="Middle name" value={f.middleName} onChange={set("middleName")} autoComplete="off" />
              <TextField label="Last name" value={f.lastName} onChange={set("lastName")} required autoComplete="off" />
              <TextField label="Birth date" type="date" value={f.birthDate} onChange={set("birthDate")} required />
              <SelectField label="Sex" value={f.sex} onChange={set("sex")} options={[{ value: "F", label: "Female" }, { value: "M", label: "Male" }]} />
            </div>
          </Card>

          <Card title="Contact">
            <div className="nef-grid nef-grid-2">
              <TextField label="Work email" type="email" value={f.emailWork} onChange={set("emailWork")} required autoComplete="off" hint={loginOn ? "Also their sign-in name." : "Used for notices and, later, their sign-in."} />
              <TextField label="Mobile" value={f.mobile} onChange={set("mobile")} autoComplete="off" hint="For example +63 917 123 4567." />
            </div>
          </Card>

          <Card title="Job">
            <div className="nef-grid">
              <TextField label="Date hired" type="date" value={f.dateHired} onChange={set("dateHired")} required />
              <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={opts(EMPLOYMENT_TYPES)} />
              {org.data ? <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={orgOpts(org.data.companies)} empty="Default" /> : null}
            </div>
            {org.data ? (
              <div className="nef-grid">
                <div className="field-with-add">
                  <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={orgOpts(org.data.departments)} empty="None" />
                  {addLink("department")}
                </div>
                <div className="field-with-add">
                  <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={orgOpts(org.data.positions)} empty="None" />
                  {addLink("position")}
                </div>
                <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={orgOpts(org.data["job-grades"])} empty="None" />
                <SelectField label="Branch" value={f.branchId} onChange={set("branchId")} options={orgOpts(org.data.branches)} empty="None" />
                <SelectField label="Cost centre" value={f.costCenterId} onChange={set("costCenterId")} options={orgOpts(org.data["cost-centers"])} empty="None" />
              </div>
            ) : null}
            <div className="nef-grid nef-grid-2">
              <SelectField label="Manager" value={f.managerEmployeeId} onChange={set("managerEmployeeId")} options={managers} empty="None" hint="Their requests go to this person first. The manager gets the Manager role if they do not have it." />
            </div>
          </Card>

          <Card title="Time and access">
            <div className="nef-opts">
              <label className="nef-opt">
                <input type="checkbox" checked={clocks} onChange={(e) => setClocks(e.target.checked)} />
                <span>
                  <b>Clocks in and out (uses the time clock)</b>
                  <span className="muted sm">Turn off for people who do not keep time. Their clock is hidden and a punch is refused; leave, overtime and fixes still work.</span>
                </span>
              </label>
              {loginOn ? (
                <label className="nef-opt">
                  <input type="checkbox" checked={createLogin} onChange={(e) => setCreateLogin(e.target.checked)} />
                  <span>
                    <b>Create a sign-in account</b>
                    <span className="muted sm">
                      {createLogin
                        ? `They sign in with their work e-mail and the company's starting password, then choose their own. The starting password works for ${accounts.data!.validDays} days.`
                        : "No account is made now. You can give them one later from Users and roles."}
                    </span>
                  </span>
                </label>
              ) : null}
            </div>
          </Card>

          <Card title="Government numbers (optional)">
            <p className="muted sm nef-note">Stored encrypted. They are not shown again unless someone with the right reveals them and gives a reason.</p>
            <div className="nef-grid nef-grid-4">
              {Object.keys(gov).map((k) => (
                <TextField key={k} label={GOV_LABELS[k] ?? k} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoComplete="off" />
              ))}
            </div>
          </Card>
        </div>
        <ErrorNote error={act.error} />
        <div className="nef-bar">
          <p className="muted sm">Pay rate and bank account are set on the Compensation tab once the employee is created.</p>
          <div className="nef-bar-a">
            <a className="button" href="#/people">
              Cancel
            </a>
            <button type="submit" className="primary" disabled={act.busy}>
              {act.busy ? "Saving…" : "Create employee"}
            </button>
          </div>
        </div>
      </Form>
      {adding && org.data ? (
        <NewOrgDialog
          kind={adding}
          org={org.data}
          departmentId={f.departmentId}
          onClose={() => setAdding(null)}
          onSaved={(item) => {
            setF((s) => ({ ...s, [adding === "department" ? "departmentId" : "positionId"]: item.id }));
            setAdding(null);
            org.reload();
          }}
        />
      ) : null}
    </>
  );
}

/** A code from a name: "Customer Service" becomes CUSTOMER_SERVICE (the person can change it). */
const codeFrom = (name: string) => name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);

/** A new department or position from the New employee form (D241). The same rules as on the Organization page; the new one is chosen at once. */
function NewOrgDialog(props: { kind: "department" | "position"; org: OrgLists; departmentId: string; onClose: () => void; onSaved: (item: OrgItem) => void }) {
  return (
    <Dialog title={props.kind === "department" ? "New department" : "New position"} onClose={props.onClose}>
      <NewOrgForm {...props} />
    </Dialog>
  );
}

/** The fields of a new department or position, without a dialog of its own, so the change form can show it in its place (D244). */
function NewOrgForm({ kind, org, departmentId, onClose, onSaved }: { kind: "department" | "position"; org: OrgLists; departmentId: string; onClose: () => void; onSaved: (item: OrgItem) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [dept, setDept] = useState(kind === "position" ? departmentId : "");
  const act = useAction();
  const shownCode = codeTouched ? code : codeFrom(name);
  const title = kind === "department" ? "New department" : "New position";
  async function save() {
    const body: Record<string, unknown> = kind === "department" ? { code: shownCode, name: name.trim(), ...(dept ? { parentId: dept } : {}) } : { code: shownCode, title: name.trim(), ...(dept ? { departmentId: dept } : {}) };
    const r = await act.run(() => request<OrgItem>("POST", kind === "department" ? "/v1/org/departments" : "/v1/org/positions", body));
    if (r) onSaved(r);
  }
  return (
    <>
      <Form label={title} onSubmit={save}>
        <TextField label={kind === "department" ? "Name" : "Title"} value={name} onChange={setName} required autoComplete="off" />
        <TextField label="Code" value={shownCode} onChange={(v) => { setCode(v); setCodeTouched(true); }} required autoComplete="off" hint="Letters, digits, hyphen and underscore. Used in import files." />
        <SelectField
          label={kind === "department" ? "Part of (optional)" : "Department (optional)"}
          value={dept}
          onChange={setDept}
          options={orgOpts(org.departments)}
          empty={kind === "department" ? "None (top level)" : "None"}
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !name.trim() || !shownCode}>
            {act.busy ? "Saving…" : `Add ${kind}`}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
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
  // quick way to make someone inactive, at the top of every tab: the same separation dialog as the Employment history tab
  const canManage = me.permissions.includes("employee.manage");
  const [inactivating, setInactivating] = useState(false);
  const items = [
    { key: "personal", label: "Personal", href: `#/people/${id}` },
    { key: "employment", label: "Employment history", href: `#/people/${id}/employment` },
    ...(canComp ? [{ key: "compensation", label: "Compensation", href: `#/people/${id}/compensation` }] : []),
    { key: "documents", label: "Documents", href: `#/people/${id}/documents` },
  ];
  // the manager's name for the header; someone who may not read that record just does not see it
  const mgrId = emp.data?.employment?.managerEmployeeId ?? null;
  const mgr = useLoad(() => (mgrId ? request<Employee>("GET", `/v1/employees/${mgrId}`).catch(() => null) : Promise.resolve(null)), [mgrId]);
  if (!emp.data) {
    return (
      <>
        <PageHeading>Employee</PageHeading>
        {emp.loading ? <Loading what="the employee" /> : <ErrorNote error={emp.error} />}
      </>
    );
  }
  const d = emp.data;
  const e = d.employment;
  const position = nameIn(org.data?.positions, e?.positionId);
  const department = nameIn(org.data?.departments, e?.departmentId);
  const tone = d.status === "separated" ? "danger" : d.status === "active" ? "ok" : "info";
  return (
    <>
      <a className="pf-back" href="#/people">
        ← All people
      </a>
      <section className="pf-hero" aria-label="Employee summary">
        <div className="pf-top">
          <span className="pf-av" aria-hidden="true">
            {`${d.firstName[0] ?? ""}${d.lastName[0] ?? ""}`.toUpperCase()}
          </span>
          <div className="pf-id">
            <PageHeading>{fullName(d)}</PageHeading>
            <p className="pf-role">{[position, department].filter(Boolean).join(" · ") || "No position or department yet"}</p>
            <div className="pf-tags">
              <span className={`badge badge-${tone}`}>{staffLabel(d.status)}</span>
              {e ? <span className="badge badge-info">{statusLabel(e.employmentType)}</span> : null}
              {d.clocksInOut === false ? <span className="badge badge-warn">No time clock</span> : null}
            </div>
          </div>
          {canManage && d.status !== "separated" ? (
            <div className="pf-top-actions">
              <button type="button" className="danger-quiet" onClick={() => setInactivating(true)}>
                Inactive
              </button>
            </div>
          ) : null}
        </div>
        <dl className="pf-meta">
          <div>
            <dt>Employee no.</dt>
            <dd className="num">{d.employeeNo}</dd>
          </div>
          <div>
            <dt>{d.separatedOn ? "Inactive since" : "Hired"}</dt>
            <dd>
              {fmtDate(d.separatedOn ?? d.dateHired)}
              {d.separatedOn ? null : <span className="muted sm"> · {tenure(d.dateHired)}</span>}
            </dd>
          </div>
          <div>
            <dt>Manager</dt>
            <dd>{mgr.data ? fullName(mgr.data) : mgrId ? <span className="muted">On file</span> : <span className="muted">None</span>}</dd>
          </div>
          <div>
            <dt>Work email</dt>
            <dd>
              <a href={`mailto:${d.emailWork}`}>{d.emailWork}</a>
            </dd>
          </div>
        </dl>
        <div className="pf-tabs">
          <SubNav label="Employee sections" items={items} current={tab} />
        </div>
      </section>
      {tab === "personal" ? <PersonalTab me={me} emp={d} org={org.data} reload={emp.reload} onOrgChanged={org.reload} /> : null}
      {tab === "employment" ? <EmploymentTab me={me} emp={d} org={org.data} reload={emp.reload} onOrgChanged={org.reload} /> : null}
      {tab === "compensation" ? <CompensationTab emp={d} /> : null}
      {tab === "documents" ? <DocumentsTab me={me} emp={d} /> : null}
      {inactivating ? <SeparateDialog emp={d} onClose={() => setInactivating(false)} onSaved={() => { setInactivating(false); emp.reload(); }} /> : null}
    </>
  );
}

/** How long since the hire date, in years and months: "2 yrs 3 mos", "5 mos", "New". */
function tenure(hired: string): string {
  const [y, m, day] = hired.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = todayIso().split("-").map(Number) as [number, number, number];
  let months = (ty - y) * 12 + (tm - m) - (td < day ? 1 : 0);
  if (months < 1) return "New";
  const yrs = Math.floor(months / 12);
  months %= 12;
  const part = (n: number, w: string) => (n ? `${n} ${w}${n === 1 ? "" : "s"}` : "");
  return [part(yrs, "yr"), part(months, "mo")].filter(Boolean).join(" ");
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

function PersonalTab({ me, emp, org, reload, onOrgChanged }: { me: Me; emp: Employee; org: OrgLists | null; reload: () => void; onOrgChanged?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [reveal, setReveal] = useState(false);
  // the employment can be changed from here too, not only on the Employment tab (D243); the people list is read only when the form opens
  const [changing, setChanging] = useState(false);
  const people = useLoad(() => (changing ? request<{ items: Employee[] }>("GET", "/v1/employees?limit=200") : Promise.resolve(null)), [changing]);
  const canManage = me.permissions.includes("employee.manage");
  const e = emp.employment;
  return (
    <>
      <div className="pf-grid">
        <Card title="Personal details">
          <Dl
            rows={[
              ["Full name", fullName(emp)],
              ["Birth date", emp.birthDate ? fmtDate(emp.birthDate) : null],
              ["Sex", emp.sex === "F" ? "Female" : emp.sex === "M" ? "Male" : null],
              ["Civil status", emp.civilStatus ? statusLabel(emp.civilStatus) : null],
              ["Work email", emp.emailWork],
              ["Mobile", emp.mobile],
              ["Clocks in and out", emp.clocksInOut === false ? "No, does not use the time clock" : "Yes"],
              ["Overtime", OT_HANDLING[emp.overtimeHandling ?? "paid"] ?? "Paid"],
            ]}
          />
          {canManage ? (
            <div className="pf-actions">
              <button type="button" onClick={() => setEditing(true)}>
                <Icon name="edit" /> Edit personal details
              </button>
            </div>
          ) : null}
        </Card>
        <Card title="Current employment">
          <Dl
            rows={[
              ["Position", nameIn(org?.positions, e?.positionId)],
              ["Department", nameIn(org?.departments, e?.departmentId)],
              ["Employment type", e ? statusLabel(e.employmentType) : null],
              ["Job grade", nameIn(org?.["job-grades"], e?.jobGradeId)],
              ["Branch", nameIn(org?.branches, e?.branchId)],
              ["Cost centre", nameIn(org?.["cost-centers"], e?.costCenterId)],
              ["In this role since", e ? fmtDate(e.effectiveFrom) : null],
            ]}
          />
          <div className="pf-actions">
            {canManage && emp.status !== "separated" ? (
              <button type="button" onClick={() => setChanging(true)}>
                Change employment…
              </button>
            ) : null}
            <a className="button" href={`#/people/${emp.id}/employment`}>
              See full history
            </a>
          </div>
        </Card>
      </div>
      <Card title="Government numbers">
        <p className="muted sm pf-note">
          <Icon name="lock" /> Hidden by default. Showing one needs a reason, and every showing is recorded with who, what and why.
        </p>
        <dl className="facts pf-gov">
          {Object.entries(GOV_LABELS).map(([k, label]) => (
            <div key={k}>
              <dt>{label}</dt>
              <dd>{emp.govIds?.[k] ? <span aria-label="Hidden">{emp.govIds[k]}</span> : <span className="muted">Not on file</span>}</dd>
            </div>
          ))}
        </dl>
        <div className="pf-actions">
          <button type="button" onClick={() => setReveal(true)}>
            Show hidden details…
          </button>
        </div>
      </Card>
      {reveal ? <RevealDialog employeeId={emp.id} onClose={() => setReveal(false)} /> : null}
      {editing ? <EditPersonalDialog emp={emp} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} /> : null}
      {changing && people.data ? <ChangeDialog emp={emp} org={org} people={people.data.items} canAddOrg={me.permissions.includes("org.manage")} onOrgChanged={onOrgChanged} onClose={() => setChanging(false)} onSaved={() => { setChanging(false); reload(); }} /> : null}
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
  const [clocks, setClocks] = useState(emp.clocksInOut !== false);
  const [otHandling, setOtHandling] = useState<string>(emp.overtimeHandling ?? "paid");
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> = {};
    if (clocks !== (emp.clocksInOut !== false)) body["clocksInOut"] = clocks;
    if (otHandling !== (emp.overtimeHandling ?? "paid")) body["overtimeHandling"] = otHandling;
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
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). Changes are saved to the record and the audit log.
          </p>
          <section className="chg-sec" aria-labelledby="epd-name">
            <h3 id="epd-name">Name</h3>
            <div className="chg-grid chg-grid-3">
              <TextField label="First name" value={f.firstName} onChange={(v) => setF({ ...f, firstName: v })} autoComplete="off" />
              <TextField label="Middle name" value={f.middleName} onChange={(v) => setF({ ...f, middleName: v })} autoComplete="off" />
              <TextField label="Last name" value={f.lastName} onChange={(v) => setF({ ...f, lastName: v })} autoComplete="off" />
            </div>
          </section>
          <section className="chg-sec" aria-labelledby="epd-contact">
            <h3 id="epd-contact">Contact and status</h3>
            <div className="chg-grid">
              <TextField label="Work email" type="email" value={f.emailWork} onChange={(v) => setF({ ...f, emailWork: v })} autoComplete="off" {...(emp.userId ? { hint: "Also their sign-in name." } : {})} />
              <TextField label="Mobile" value={f.mobile} onChange={(v) => setF({ ...f, mobile: v })} autoComplete="off" />
              <SelectField label="Civil status" value={f.civilStatus} onChange={(v) => setF({ ...f, civilStatus: v })} options={opts(["single", "married", "widowed", "separated"])} empty="Not set" />
            </div>
          </section>
          <section className="chg-sec chg-pad" aria-labelledby="epd-time">
            <h3 id="epd-time">Time clock</h3>
            <label className="nef-opt">
              <input type="checkbox" checked={clocks} onChange={(e) => setClocks(e.target.checked)} />
              <span>
                <b>Clocks in and out (uses the time clock)</b>
                <span className="muted sm">Turn off for people who do not keep time. Their clock is hidden and a punch is refused; leave, overtime and fixes still work.</span>
              </span>
            </label>
            <SelectField
              label="Overtime"
              value={otHandling}
              onChange={setOtHandling}
              options={Object.entries(OT_HANDLING).map(([value, label]) => ({ value, label }))}
              hint="Offset: approved overtime is added to their offset hours to take as time off, and is not paid. Needs a leave type marked as offset in Leave setup."
            />
          </section>
          <section className="chg-sec" aria-labelledby="epd-gov">
            <h3 id="epd-gov">Replace a government number</h3>
            <p className="muted sm pf-note">Type a new number only to replace the one on file. Empty boxes keep what is there.</p>
            <div className="chg-grid">
              {Object.keys(gov).map((k) => (
                <TextField key={k} label={`New ${GOV_LABELS[k] ?? k}`} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoComplete="off" />
              ))}
            </div>
          </section>
        </div>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy}>
            {act.busy ? "Saving…" : "Save"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Employment history, changes with effective dates, and separation
// ---------------------------------------------------------------------------------------------------------------------

function EmploymentTab({ me, emp, org, reload, onOrgChanged }: { me: Me; emp: Employee; org: OrgLists | null; reload: () => void; onOrgChanged?: () => void }) {
  const hist = useLoad(() => request<{ history: Employment[] }>("GET", `/v1/employees/${emp.id}/employment`), [emp.id, emp.status]);
  const people = useLoad(() => request<{ items: Employee[] }>("GET", "/v1/employees?limit=200"), []);
  const canManage = me.permissions.includes("employee.manage");
  const [change, setChange] = useState(false);
  // fixing a separation that was entered wrong: change its date and reason, or cancel it
  const [fixSep, setFixSep] = useState<{ mode: "edit" | "cancel"; entry: Employment } | null>(null);
  const [view, setView] = useState<"timeline" | "table">("timeline");
  const mgr = (id: string | null) => {
    const p = people.data?.items.find((x) => x.id === id);
    return p ? fullName(p) : id ? "Someone not in this list" : "";
  };
  const rows = hist.data?.history ?? [];
  // what each entry changed from the one before it (D256); the first entry shows everything it set
  const FIELDS: Array<{ label: string; of: (h: Employment) => string }> = [
    { label: "Position", of: (h) => nameIn(org?.positions, h.positionId) },
    { label: "Department", of: (h) => nameIn(org?.departments, h.departmentId) },
    { label: "Employment type", of: (h) => statusLabel(h.employmentType) },
    { label: "Manager", of: (h) => mgr(h.managerEmployeeId) },
    { label: "Job grade", of: (h) => nameIn(org?.["job-grades"], h.jobGradeId) },
    { label: "Branch", of: (h) => nameIn(org?.branches, h.branchId) },
    { label: "Cost centre", of: (h) => nameIn(org?.["cost-centers"], h.costCenterId) },
  ];
  const changesOf = (h: Employment, prev: Employment | undefined) =>
    FIELDS.map((f) => ({ label: f.label, was: prev ? f.of(prev) : "", now: f.of(h) })).filter((c) => (prev ? c.was !== c.now : Boolean(c.now)));
  const newestFirst = rows.map((h, i) => ({ h, prev: rows[i - 1] })).reverse();
  const changes = rows.filter((h) => h.eventType !== "hire").length;
  return (
    <>
      <section className="card eh" aria-labelledby="eh-title">
        <div className="eh-head">
          <div>
            <h2 id="eh-title">Employment history</h2>
            <p className="muted sm">
              {rows.length
                ? `${rows.length} ${rows.length === 1 ? "entry" : "entries"} · ${changes === 0 ? "no" : changes} ${changes === 1 ? "change" : "changes"} since hire · newest first`
                : "Every hire, move, promotion and change to inactive, with its effective date and reason."}
            </p>
          </div>
          <div className="eh-tools">
            <div className="seg" role="group" aria-label="Show the history as">
              <button type="button" aria-pressed={view === "timeline"} onClick={() => setView("timeline")}>
                Timeline
              </button>
              <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>
                Table
              </button>
            </div>
            {canManage && emp.status !== "separated" ? (
              <button type="button" className="primary" onClick={() => setChange(true)}>
                Record a change…
              </button>
            ) : null}
          </div>
        </div>
        {hist.loading ? <Loading what="history" /> : <ErrorNote error={hist.error} />}
        {hist.data && rows.length === 0 ? <p className="muted">No employment entries yet.</p> : null}
        {hist.data && rows.length > 0 && view === "timeline" ? (
          <ol className="eh-line" aria-label="Employment history, newest first">
            {newestFirst.map(({ h, prev }) => {
              const diff = changesOf(h, prev);
              const current = !h.effectiveTo && h.eventType !== "separation";
              return (
                <li key={h.id} className={`eh-item eh-${h.eventType}`}>
                  <span className="eh-dot" aria-hidden="true" />
                  <div className="eh-body">
                    <div className="eh-top">
                      <span className={`badge eh-ev eh-ev-${h.eventType}`}>{staffLabel(h.eventType)}</span>
                      {current ? <span className="badge badge-ok">Current</span> : null}
                      <span className="eh-when">
                        {h.eventType === "separation" ? `Effective ${fmtDate(h.effectiveFrom)}` : `${fmtDate(h.effectiveFrom)} – ${h.effectiveTo ? fmtDate(h.effectiveTo) : "now"}`}
                      </span>
                    </div>
                    {diff.length ? (
                      <dl className="eh-diff">
                        {diff.map((c) => (
                          <div key={c.label}>
                            <dt>{c.label}</dt>
                            <dd>
                              {prev ? (
                                <>
                                  <span className="eh-was">{c.was || "Not set"}</span>
                                  <span className="eh-arrow" aria-label="changed to">
                                    →
                                  </span>
                                </>
                              ) : null}
                              <span className="eh-now">{c.now || "Not set"}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : h.eventType !== "separation" ? (
                      <p className="muted sm eh-same">No details changed.</p>
                    ) : null}
                    {h.reason ? <p className="eh-reason">“{h.reason}”</p> : null}
                    {canManage && h.eventType === "separation" ? (
                      <div className="row">
                        <button type="button" onClick={() => setFixSep({ mode: "edit", entry: h })}>
                          <Icon name="edit" /> Edit
                        </button>
                        <button type="button" className="danger-quiet" onClick={() => setFixSep({ mode: "cancel", entry: h })}>
                          Reactivate
                        </button>
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : null}
        {hist.data && rows.length > 0 && view === "table" ? (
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
              {rows.map((h) => (
                <tr key={h.id}>
                  <td>{fmtDate(h.effectiveFrom)}</td>
                  <td>{h.effectiveTo ? fmtDate(h.effectiveTo) : "Current"}</td>
                  <td>{staffLabel(h.eventType)}</td>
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
      </section>
      {change ? <ChangeDialog emp={emp} org={org} people={people.data?.items ?? []} canAddOrg={me.permissions.includes("org.manage")} onOrgChanged={onOrgChanged} onClose={() => setChange(false)} onSaved={() => { setChange(false); hist.reload(); reload(); }} /> : null}
      {fixSep?.mode === "edit" ? <EditSeparationDialog emp={emp} entry={fixSep.entry} onClose={() => setFixSep(null)} onSaved={() => { setFixSep(null); hist.reload(); reload(); }} /> : null}
      {fixSep?.mode === "cancel" ? <CancelSeparationDialog emp={emp} entry={fixSep.entry} onClose={() => setFixSep(null)} onSaved={() => { setFixSep(null); hist.reload(); reload(); }} /> : null}
    </>
  );
}

function ChangeDialog({ emp, org: orgIn, people, canAddOrg = false, onClose, onSaved, onOrgChanged }: { emp: Employee; org: OrgLists | null; people: Employee[]; canAddOrg?: boolean; onClose: () => void; onSaved: () => void; onOrgChanged?: () => void }) {
  // departments and positions added from this form (D244), shown until the page's own lists are read again
  const [added, setAdded] = useState<{ departments: OrgItem[]; positions: OrgItem[] }>({ departments: [], positions: [] });
  const [adding, setAdding] = useState<null | "department" | "position">(null);
  const org: OrgLists | null = orgIn
    ? { ...orgIn, departments: [...orgIn.departments, ...added.departments.filter((d) => !orgIn.departments.some((x) => x.id === d.id))], positions: [...orgIn.positions, ...added.positions.filter((d) => !orgIn.positions.some((x) => x.id === d.id))] }
    : null;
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
  if (adding && org)
    return (
      <Dialog title={adding === "department" ? "New department" : "New position"} onClose={() => setAdding(null)}>
        <p className="muted">It is added to the organization, then you are back at your change with it chosen.</p>
        <NewOrgForm
          kind={adding}
          org={org}
          departmentId={f.departmentId}
          onClose={() => setAdding(null)}
          onSaved={(item) => {
            setAdded((a) => (adding === "department" ? { ...a, departments: [...a.departments, item] } : { ...a, positions: [...a.positions, item] }));
            setF((s) => ({ ...s, [adding === "department" ? "departmentId" : "positionId"]: item.id }));
            setAdding(null);
            onOrgChanged?.();
          }}
        />
      </Dialog>
    );
  if (note)
    return (
      <Dialog title="Change recorded" onClose={onSaved}>
        <p>{note}</p>
        <button type="button" className="primary" onClick={onSaved}>
          OK
        </button>
      </Dialog>
    );
  // what the person has now, under each field, so it is clear what changes from what (D246)
  const cur = emp.employment;
  const now = (label: string | null | undefined) => `Now: ${label || "not set"}`;
  const managerNow = cur?.managerEmployeeId ? people.find((p) => p.id === cur.managerEmployeeId) : undefined;
  const addLink = (kind: "department" | "position") =>
    canAddOrg ? (
      <IconAction icon="plus" label={kind === "department" ? "New department" : "New position"} onClick={() => setAdding(kind)} />
    ) : null;
  return (
    <Dialog title="Record a change" onClose={onClose}>
      <Form label="Record an employment change" onSubmit={save}>
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). Only what you choose changes; anything left on "No change" carries forward, and the history keeps the old details.
          </p>
          <section className="chg-sec" aria-labelledby="chg-when">
            <h3 id="chg-when">The change</h3>
            <div className="chg-grid">
              <SelectField label="What happened" value={f.eventType} onChange={set("eventType")} options={opts(["transfer", "promotion", "regularization", "correction"])} hint={EVENT_HINT[f.eventType] ?? ""} />
              <TextField label="Effective from" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} required hint="Past dates are allowed; attendance is worked out again from then." />
            </div>
          </section>
          {org ? (
            <section className="chg-sec" aria-labelledby="chg-org">
              <h3 id="chg-org">Organization</h3>
              <div className="chg-grid">
                <div className="field-with-add">
                  <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={orgOpts(org.departments)} empty="No change" hint={now(nameIn(org.departments, cur?.departmentId))} />
                  {addLink("department")}
                </div>
                <div className="field-with-add">
                  <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={orgOpts(org.positions)} empty="No change" hint={now(nameIn(org.positions, cur?.positionId))} />
                  {addLink("position")}
                </div>
                <SelectField label="Branch" value={f.branchId} onChange={set("branchId")} options={orgOpts(org.branches)} empty="No change" hint={now(nameIn(org.branches, cur?.branchId))} />
                <SelectField label="Cost centre" value={f.costCenterId} onChange={set("costCenterId")} options={orgOpts(org["cost-centers"])} empty="No change" hint={now(nameIn(org["cost-centers"], cur?.costCenterId))} />
                <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={orgOpts(org["job-grades"])} empty="No change" hint={now(nameIn(org["job-grades"], cur?.jobGradeId))} />
                <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={opts(EMPLOYMENT_TYPES)} empty="No change" hint={now(cur ? statusLabel(cur.employmentType) : null)} />
              </div>
            </section>
          ) : null}
          <section className="chg-sec" aria-labelledby="chg-mgr">
            <h3 id="chg-mgr">Reporting line</h3>
            <SelectField
              label="Manager"
              value={f.managerEmployeeId}
              onChange={set("managerEmployeeId")}
              options={people.filter((p) => p.id !== emp.id).map((p) => ({ value: p.id, label: `${fullName(p)} (${p.employeeNo})` }))}
              empty="No change"
              hint={now(managerNow ? fullName(managerNow) : cur?.managerEmployeeId ? "someone not in this list" : null)}
            />
          </section>
          <section className="chg-sec chg-why">
            <Field label="Reason" hint="Required. Kept in the employment history and the audit log.">
              {(p) => <textarea {...p} value={f.reason} onChange={(e) => set("reason")(e.target.value)} rows={3} maxLength={500} />}
            </Field>
          </section>
        </div>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy || !f.reason.trim()}>
            {act.busy ? "Saving…" : "Save change"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** One line under "What happened", so the kinds of change are told apart. */
const EVENT_HINT: Record<string, string> = {
  transfer: "A move to another department, branch or manager.",
  promotion: "A new position or job grade.",
  regularization: "From probationary (or another type) to regular.",
  correction: "Fixes details that were entered wrong.",
};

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
      <Confirm title={`Make ${fullName(emp)} inactive?`} confirmLabel="Yes, make inactive" busy={act.busy} error={act.error} onConfirm={go} onCancel={() => setSure(false)}>
        <p>
          Their last day will be before {fmtDate(date)}. Their sign-in account is switched off, their sessions end, and their seat is freed. If it was a mistake, you can edit it or reactivate them afterwards from the Employment history tab.
        </p>
      </Confirm>
    );
  return (
    <Dialog title="Inactive" onClose={onClose}>
      <Form label="Inactive" onSubmit={() => setSure(true)}>
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). You are asked to confirm on the next step.
          </p>
          <section className="chg-sec" aria-labelledby="sep-when">
            <h3 id="sep-when">Inactive</h3>
            <div className="chg-grid">
              <TextField label="Inactive from" type="date" value={date} onChange={setDate} required hint="The first day they are no longer employed" />
            </div>
            <Field label="Reason" hint="Required. Kept in the employment history and the audit log.">
              {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />}
            </Field>
          </section>
          <p className="banner banner-warn sep-warn">Their sign-in account is switched off, their sessions end and their seat is freed.</p>
        </div>
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!reason.trim() || !date}>
            Continue…
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** Changes the date and reason of a separation that was entered wrong. The old entry is set aside and the change is audited. */
function EditSeparationDialog({ emp, entry, onClose, onSaved }: { emp: Employee; entry: Employment; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(entry.effectiveFrom);
  const [reason, setReason] = useState(entry.reason ?? "");
  const act = useAction();
  async function go() {
    const r = await act.run(() => request("POST", `/v1/employees/${emp.id}/separation/correct`, { effectiveFrom: date, reason: reason.trim() }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Edit inactive date" onClose={onClose}>
      <Form label="Edit inactive date" onSubmit={go}>
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). Correct the date or the reason.
          </p>
          <section className="chg-sec" aria-labelledby="sepedit-when">
            <h3 id="sepedit-when">Inactive</h3>
            <div className="chg-grid">
              <TextField label="Inactive from" type="date" value={date} onChange={setDate} required hint="The first day they are no longer employed" />
            </div>
            <Field label="Reason" hint="Required. Kept in the employment history and the audit log.">
              {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />}
            </Field>
          </section>
          <ErrorNote error={act.error} />
        </div>
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy || !reason.trim() || !date || (date === entry.effectiveFrom && reason.trim() === (entry.reason ?? ""))}>
            Save changes
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** Takes back a separation entered by mistake: the person is active again, their sign-in account is back on, and they take a seat. */
function CancelSeparationDialog({ emp, entry, onClose, onSaved }: { emp: Employee; entry: Employment; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const act = useAction();
  async function go() {
    const r = await act.run(() => request("POST", `/v1/employees/${emp.id}/separation/cancel`, { reason: reason.trim() }));
    if (r !== undefined) onSaved();
  }
  const already = emp.status === "separated";
  if (sure)
    return (
      <Confirm title={`Reactivate ${fullName(emp)}?`} confirmLabel="Yes, reactivate" busy={act.busy} error={act.error} onConfirm={go} onCancel={() => setSure(false)}>
        <p>
          {already
            ? "They become active again, take a seat, and their sign-in account is switched back on if going inactive was what switched it off."
            : "The planned inactive date is removed and they stay employed."}
        </p>
      </Confirm>
    );
  return (
    <Dialog title="Reactivate" onClose={onClose}>
      <Form label="Reactivate" onSubmit={() => setSure(true)}>
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). Use this when they were made inactive (from {fmtDate(entry.effectiveFrom)}) by mistake.
          </p>
          <Field label="Why is it being reactivated?" hint="Required. Kept in the audit log.">
            {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />}
          </Field>
        </div>
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Back
          </button>
          <button type="submit" className="primary" disabled={!reason.trim()}>
            Continue…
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
  const rows = hist.data?.history ?? [];
  const cur = rows.find((c) => !c.effectiveTo) ?? rows[rows.length - 1];
  return (
    <>
      <section className="card eh" aria-labelledby="cp-title">
        <div className="eh-head">
          <div>
            <h2 id="cp-title">Current pay</h2>
            <p className="muted sm">{cur ? `In force since ${fmtDate(cur.effectiveFrom)}. Amounts stay hidden until someone gives a reason to see them.` : "No compensation has been set yet."}</p>
          </div>
          <div className="eh-tools">
            <button type="button" onClick={() => setReveal(true)}>
              <Icon name="lock" /> Show salary or bank account…
            </button>
            <button type="button" className="primary" onClick={() => setForm(true)}>
              Set new compensation…
            </button>
          </div>
        </div>
        {hist.loading ? <Loading what="compensation" /> : <ErrorNote error={hist.error} />}
        {cur ? (
          <dl className="cp-tiles">
            <div>
              <dt>Basic rate</dt>
              <dd className="cp-hidden">
                <Icon name="lock" /> Hidden
              </dd>
            </div>
            <div>
              <dt>Pay basis</dt>
              <dd>{statusLabel(cur.payBasis)}</dd>
            </div>
            <div>
              <dt>Working days per year</dt>
              <dd className="num">{cur.dailyRateFactor}</dd>
            </div>
            <div>
              <dt>Minimum wage earner</dt>
              <dd>{cur.isMinimumWageEarner ? "Yes" : "No"}</dd>
            </div>
            <div>
              <dt>Bank account</dt>
              <dd>{cur.hasBankAccount ? <span className="badge badge-ok">On file</span> : <span className="badge badge-warn">Not on file</span>}</dd>
            </div>
            <div>
              <dt>Allowances</dt>
              <dd>{cur.allowances?.length ? cur.allowances.map((a) => a.component).join(", ") : <span className="muted">None</span>}</dd>
            </div>
          </dl>
        ) : null}
      </section>
      <Card title="Compensation history">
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
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>{fmtDate(c.effectiveFrom)}</td>
                  <td>{c.effectiveTo ? fmtDate(c.effectiveTo) : <span className="badge badge-ok">Current</span>}</td>
                  <td>{statusLabel(c.payBasis)}</td>
                  <td className="num">{c.dailyRateFactor}</td>
                  <td>{c.isMinimumWageEarner ? "Yes" : "No"}</td>
                  <td>{c.hasBankAccount ? "On file" : "Not on file"}</td>
                  <td>{c.reason}</td>
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7}>No compensation has been set yet.</td>
                </tr>
              ) : null}
            </tbody>
          </DataTable>
        ) : null}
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
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}). The pay on file now ends the day before this one starts; the history keeps it.
          </p>
          <section className="chg-sec" aria-labelledby="cd-pay">
            <h3 id="cd-pay">Pay</h3>
            <div className="chg-grid">
              <TextField label="Effective from" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} required />
              <SelectField label="Pay basis" value={f.payBasis} onChange={set("payBasis")} options={opts(["monthly", "daily", "hourly"])} />
              <TextField label={`Basic rate (${f.payBasis})`} value={f.basicRate} onChange={set("basicRate")} inputMode="decimal" autoComplete="off" required hint="Pesos, for example 30000.00" />
              <TextField label="Working days per year" value={f.dailyRateFactor} onChange={set("dailyRateFactor")} inputMode="numeric" required hint="Used to work out the daily rate, for example 261" />
            </div>
            <label className="nef-opt cd-opt">
              <input type="checkbox" checked={f.mwe} onChange={(e) => setF((s) => ({ ...s, mwe: e.target.checked }))} />
              <span>
                <b>Minimum wage earner</b>
                <span className="muted sm">Tick when the basic rate is the minimum wage for their area.</span>
              </span>
            </label>
          </section>
          <section className="chg-sec" aria-labelledby="cd-bank">
            <h3 id="cd-bank">Bank</h3>
            <div className="chg-grid">
              <TextField label="Bank account number (optional)" value={f.bankAccount} onChange={set("bankAccount")} autoComplete="off" hint="Stored encrypted. Leave empty to keep the one on file." />
            </div>
          </section>
          <section className="chg-sec chg-pad" aria-labelledby="cd-allow">
            <h3 id="cd-allow">Monthly allowances (optional)</h3>
            {allow.map((a, i) => (
              <div className="cd-allow" key={i}>
                <TextField label={`Allowance ${i + 1} code`} value={a.component} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, component: v } : x)))} hint="Capital letters, like RICE" />
                <TextField label={`Allowance ${i + 1} amount`} value={a.amount} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, amount: v } : x)))} inputMode="decimal" />
                <button type="button" className="danger-quiet" onClick={() => setAllow((s) => s.filter((_, j) => j !== i))}>
                  Remove allowance {i + 1}
                </button>
              </div>
            ))}
            <button type="button" onClick={() => setAllow((s) => [...s, { component: "", amount: "" }])}>
              <Icon name="plus" /> Add an allowance
            </button>
          </section>
          <section className="chg-sec" aria-labelledby="cd-why">
            <h3 id="cd-why">Reason</h3>
            <Field label="Reason" hint="Required. Kept in the history.">
              {(p) => <textarea {...p} value={f.reason} onChange={(e) => set("reason")(e.target.value)} rows={2} />}
            </Field>
          </section>
        </div>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy || !f.reason.trim() || !f.basicRate.trim()}>
            {act.busy ? "Saving…" : "Save compensation"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------------------------------

/** Days until a date (negative once past), by the calendar. */
const daysUntil = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / 86_400_000);

function DocumentsTab({ me, emp }: { me: Me; emp: Employee }) {
  const docs = useLoad(() => request<{ documents: DocRow[] }>("GET", `/v1/employees/${emp.id}/documents`), [emp.id]);
  const canManage = me.permissions.includes("employee.manage");
  const [upload, setUpload] = useState<{ versionOf?: DocRow } | null>(null);
  const [open, setOpen] = useState<DocRow | null>(null);
  const list = docs.data?.documents ?? [];
  const expiring = list.filter((d) => d.expiresOn && daysUntil(d.expiresOn) <= 30).length;
  return (
    <>
      <section className="card eh" aria-labelledby="doc-title">
        <div className="eh-head">
          <div>
            <h2 id="doc-title">Documents</h2>
            <p className="muted sm">
              {list.length ? `${list.length} ${list.length === 1 ? "document" : "documents"}${expiring ? ` · ${expiring} expired or expiring within 30 days` : ""}` : "Contracts, ID copies and certificates. Stored encrypted; every download asks for a reason."}
            </p>
          </div>
          {canManage ? (
            <div className="eh-tools">
              <button type="button" className="primary" onClick={() => setUpload({})}>
                <Icon name="upload" /> Upload a document…
              </button>
            </div>
          ) : null}
        </div>
        {docs.loading ? <Loading what="documents" /> : <ErrorNote error={docs.error} />}
        {docs.data && list.length === 0 ? (
          <div className="doc-empty">
            <Icon name="directory" />
            <p>No documents yet.</p>
          </div>
        ) : null}
        {list.length ? (
          <ul className="doc-list" aria-label="Employee documents">
            {list.map((d) => {
              const left = d.expiresOn ? daysUntil(d.expiresOn) : null;
              return (
                <li key={d.id} className="doc-item">
                  <span className={`doc-ic doc-ic-${d.docType}`} aria-hidden="true">
                    <Icon name="directory" />
                  </span>
                  <div className="doc-main">
                    <strong>{d.title}</strong>
                    <span className="doc-sub">
                      <span className="badge badge-info">{statusLabel(d.docType)}</span>
                      <span className="muted sm">Version {d.currentVersion} · added {fmtDate(d.createdAt.slice(0, 10))}</span>
                      {d.expiresOn ? (
                        <span className={`badge ${left! < 0 ? "badge-danger" : left! <= 30 ? "badge-warn" : "badge-ok"}`}>
                          {left! < 0 ? `Expired ${fmtDate(d.expiresOn)}` : `Expires ${fmtDate(d.expiresOn)}`}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="doc-acts">
                    <button type="button" onClick={() => setOpen(d)} aria-label={`Download ${d.title}`}>
                      <Icon name="download" /> Download
                    </button>
                    {canManage ? (
                      <button type="button" onClick={() => setUpload({ versionOf: d })} aria-label={`Upload a new version of ${d.title}`}>
                        New version
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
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
        <div className="chg">
          <p className="chg-lead">
            For <strong>{fullName(emp)}</strong> ({emp.employeeNo}).{versionOf ? ` The current version (${versionOf.currentVersion}) is kept in the history.` : ""}
          </p>
          <section className="chg-sec" aria-labelledby="up-file">
            <h3 id="up-file">File</h3>
            <Field label="File" hint="PDF, PNG, JPEG or Word (.docx), up to 10 MB. It is checked for viruses and stored encrypted.">
              {(p) => <input {...p} className="up-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
            </Field>
          </section>
          {!versionOf ? (
            <section className="chg-sec" aria-labelledby="up-about">
              <h3 id="up-about">About the document</h3>
              <div className="chg-grid">
                <SelectField label="Type" value={docType} onChange={setDocType} options={opts(["contract", "id_copy", "certificate", "medical", "other"])} />
                <TextField label="Title" value={title} onChange={setTitle} hint="Defaults to the file name" />
                <TextField label="Expires on (optional)" type="date" value={expires} onChange={setExpires} hint="For IDs, permits and certificates." />
              </div>
            </section>
          ) : null}
        </div>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!file || act.busy}>
            {act.busy ? "Uploading…" : "Upload"}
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
          <div className="chg">
            <p className="chg-lead">
              <Icon name="lock" /> Every download is recorded with who, when and why. The link works for 5 minutes.
            </p>
            <section className="chg-sec" aria-labelledby="dl-why">
              <h3 id="dl-why">Reason</h3>
              <Field label="Reason" hint="Required. Kept with the record of who opened the document.">
                {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
              </Field>
            </section>
          </div>
          <ErrorNote error={act.error} />
          <div className="row chg-foot">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!reason.trim() || act.busy}>
              {act.busy ? "Preparing…" : "Get download link"}
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

