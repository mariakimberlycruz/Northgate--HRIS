import * as DocumentPicker from "expo-document-picker";
import { useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import type { Me } from "../lib/access";
import { download, readPicked, request } from "../lib/api";
import { fmtDate, qs, statusLabel, todayIso } from "../lib/format";
import { go, swap } from "../lib/nav";
import { Badge, Body, Button, Card, Check, Confirm, DateField, Empty, ErrorNote, Facts, FormSheet, Item, List, LoadState, MultiCheck, Note, Pager, RowWrap, Segments, SelectField, Sheet, statusTone, T, TextField, useAction, useDebounced, useLoad } from "../ui/kit";
import { nameIn, orgOpts, useOrg, type OrgLists } from "../ui/shared";
import { file201Warning } from "../lib/file201";
import { File201Tab } from "./file201";

// Employees: the list, the profile (personal, employment history, compensation, documents), create and edit with effective dates,
// separation, and showing government IDs, bank account and salary through the logged reader. Revealed values live only in the sheet's
// state and are cleared after 60 seconds.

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
}
interface DocRow {
  id: string;
  docType: string;
  title: string;
  currentVersion: number;
  status: string;
  expiresOn: string | null;
}

const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual"];
const STATUSES = ["pre_hire", "active", "on_leave", "separated"];
export const fullName = (e: Pick<Employee, "firstName" | "middleName" | "lastName">) => [e.firstName, e.middleName, e.lastName].filter(Boolean).join(" ");
const opts = (list: string[]) => list.map((v) => ({ value: v, label: statusLabel(v) }));
const REVEAL_FIELDS = [
  { value: "sss_no", label: "SSS number" },
  { value: "philhealth_no", label: "PhilHealth number" },
  { value: "pagibig_no", label: "Pag-IBIG number" },
  { value: "tin", label: "TIN" },
  { value: "bank_account", label: "Bank account" },
  { value: "salary", label: "Basic salary" },
];
const GOV_LABELS: Record<string, string> = { sssNo: "SSS number", philhealthNo: "PhilHealth number", pagibigNo: "Pag-IBIG number", tin: "TIN" };
const blankGov = { sssNo: "", philhealthNo: "", pagibigNo: "", tin: "" };

// ---------------------------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------------------------

export function EmployeeListScreen({ me }: { me: Me }) {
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
    <Body>
      {me.permissions.includes("employee.manage") ? (
        <RowWrap>
          <Button kind="primary" icon="person-add-outline" label="New employee" onPress={() => go("/people/new")} />
          <Button icon="cloud-upload-outline" label="Import CSV" onPress={() => go("/people/import")} />
        </RowWrap>
      ) : null}
      <TextField label="Search" hint="Name, employee number or work email" value={q} onChange={setQ} autoCapitalize="none" />
      <RowWrap style={{ alignItems: "flex-start" }}>
        <View style={{ flex: 1, minWidth: 140 }}><SelectField label="Status" value={status} onChange={setStatus} options={opts(STATUSES)} empty="All" /></View>
        {org.data && org.data.departments.length > 0 ? <View style={{ flex: 1, minWidth: 140 }}><SelectField label="Department (this page)" value={department} onChange={setDepartment} options={orgOpts(org.data.departments)} empty="All" /></View> : null}
      </RowWrap>
      <Card>
        <LoadState l={list} what="employees" />
        {list.data && rows.length === 0 ? <Empty text="No employees match." /> : null}
        <List>
          {rows.map((e) => (
            <Item key={e.id} title={fullName(e)} sub={[e.employeeNo, nameIn(org.data?.positions, e.employment?.positionId), nameIn(org.data?.departments, e.employment?.departmentId)].filter(Boolean).join(" · ")} lines={[`Hired ${fmtDate(e.dateHired)}`]} right={<Badge text={statusLabel(e.status)} tone={statusTone(e.status)} />} onPress={() => go(`/people/${e.id}`)} />
          ))}
        </List>
        {list.data ? <Pager total={list.data.total} limit={limit} offset={offset} onOffset={setOffset} /> : null}
      </Card>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------------------------------

export function EmployeeNewScreen({ me }: { me: Me }) {
  const org = useOrg(me.permissions.includes("org.read"));
  const people = useLoad(() => request<{ items: Employee[] }>("GET", "/v1/employees?limit=200"), []);
  const [f, setF] = useState({ firstName: "", middleName: "", lastName: "", birthDate: "", sex: "F", emailWork: "", mobile: "", dateHired: todayIso(), employmentType: "regular", companyId: "", departmentId: "", positionId: "", branchId: "", costCenterId: "", jobGradeId: "", managerEmployeeId: "" });
  const [gov, setGov] = useState(blankGov);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { firstName: f.firstName.trim(), lastName: f.lastName.trim(), birthDate: f.birthDate, sex: f.sex, emailWork: f.emailWork.trim(), dateHired: f.dateHired, employmentType: f.employmentType };
    for (const k of ["middleName", "mobile", "companyId", "departmentId", "positionId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId"] as const) if (f[k].trim()) body[k] = f[k].trim();
    for (const [k, v] of Object.entries(gov)) if (v.trim()) body[k] = v.trim();
    const created = await act.run(() => request<Employee>("POST", "/v1/employees", body));
    setGov(blankGov);
    if (created && typeof created === "object") swap(`/people/${created.id}`);
  }
  return (
    <Body>
      <Card title="Personal details">
        <TextField label="First name" value={f.firstName} onChange={set("firstName")} autoCapitalize="words" />
        <TextField label="Middle name" value={f.middleName} onChange={set("middleName")} autoCapitalize="words" />
        <TextField label="Last name" value={f.lastName} onChange={set("lastName")} autoCapitalize="words" />
        <DateField label="Birth date" value={f.birthDate} onChange={set("birthDate")} />
        <SelectField label="Sex" value={f.sex} onChange={set("sex")} options={[{ value: "F", label: "Female" }, { value: "M", label: "Male" }]} />
        <TextField label="Work email" value={f.emailWork} onChange={set("emailWork")} keyboard="email-address" autoCapitalize="none" />
        <TextField label="Mobile" value={f.mobile} onChange={set("mobile")} keyboard="phone-pad" />
      </Card>
      <Card title="Employment">
        <DateField label="Date hired" value={f.dateHired} onChange={set("dateHired")} />
        <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={opts(EMPLOYMENT_TYPES)} />
        {org.data ? (
          <>
            <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={orgOpts(org.data.companies)} empty="Default" />
            <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={orgOpts(org.data.departments)} empty="None" />
            <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={orgOpts(org.data.positions)} empty="None" />
            <SelectField label="Branch" value={f.branchId} onChange={set("branchId")} options={orgOpts(org.data.branches)} empty="None" />
            <SelectField label="Cost centre" value={f.costCenterId} onChange={set("costCenterId")} options={orgOpts(org.data["cost-centers"])} empty="None" />
            <SelectField label="Job grade" value={f.jobGradeId} onChange={set("jobGradeId")} options={orgOpts(org.data["job-grades"])} empty="None" />
          </>
        ) : null}
        <SelectField label="Manager" value={f.managerEmployeeId} onChange={set("managerEmployeeId")} options={(people.data?.items ?? []).map((p) => ({ value: p.id, label: `${fullName(p)} (${p.employeeNo})` }))} empty="None" />
      </Card>
      <Card title="Government numbers (optional)">
        <T v="muted">Stored encrypted. They are not shown again unless someone with the right reveals them and gives a reason.</T>
        {Object.keys(gov).map((k) => (
          <TextField key={k} label={GOV_LABELS[k] ?? k} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoCapitalize="none" />
        ))}
      </Card>
      <ErrorNote error={act.error} />
      <Button kind="primary" label={act.busy ? "Saving…" : "Create employee"} busy={act.busy} disabled={!f.firstName.trim() || !f.lastName.trim() || !f.birthDate || !f.emailWork.trim()} onPress={() => void save()} />
      <T v="small">Compensation (pay rate, bank account) is set on the employee's compensation tab after the employee is created.</T>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------------------------------------------------

type Tab = "personal" | "employment" | "compensation" | "documents" | "file201";
export function EmployeeProfileScreen({ me, id, tab: initial }: { me: Me; id: string; tab: Tab }) {
  const emp = useLoad(() => request<Employee>("GET", `/v1/employees/${id}`), [id]);
  const org = useOrg(me.permissions.includes("org.read"));
  const [tab, setTab] = useState<Tab>(initial);
  const canComp = me.permissions.includes("compensation.manage");
  const can201 = me.permissions.includes("file201.manage");
  return (
    <Body>
      <LoadState l={emp} what="the employee" />
      {emp.data ? (
        <>
          <View style={{ gap: 4 }}>
            <T v="h1">{fullName(emp.data)}</T>
            <RowWrap>
              <Badge text={statusLabel(emp.data.status)} tone={statusTone(emp.data.status)} />
              <T v="mono">
                {emp.data.employeeNo} · hired {fmtDate(emp.data.dateHired)}
                {emp.data.separatedOn ? ` · separated ${fmtDate(emp.data.separatedOn)}` : ""}
              </T>
            </RowWrap>
          </View>
          <Segments<Tab> items={[{ key: "personal", label: "Personal" }, { key: "employment", label: "Employment" }, ...(canComp ? [{ key: "compensation" as Tab, label: "Compensation" }] : []), { key: "documents", label: "Documents" }, ...(can201 ? [{ key: "file201" as Tab, label: "201 file" }] : [])]} value={tab} onChange={setTab} />
          {tab === "personal" ? <PersonalTab me={me} emp={emp.data} org={org.data} reload={emp.reload} /> : null}
          {tab === "employment" ? <EmploymentTab me={me} emp={emp.data} org={org.data} reload={emp.reload} /> : null}
          {tab === "compensation" ? <CompensationTab emp={emp.data} /> : null}
          {tab === "documents" ? <DocumentsTab me={me} emp={emp.data} /> : null}
          {tab === "file201" && can201 ? <File201Tab me={me} employeeId={emp.data.id} employeeName={fullName(emp.data)} /> : null}
        </>
      ) : null}
    </Body>
  );
}

function PersonalTab({ me, emp, org, reload }: { me: Me; emp: Employee; org: OrgLists | null; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [reveal, setReveal] = useState(false);
  const e = emp.employment;
  return (
    <>
      <Card title="Personal details" right={me.permissions.includes("employee.manage") ? <Button small label="Edit" onPress={() => setEditing(true)} /> : null}>
        <Facts rows={[["Name", fullName(emp)], ["Work email", emp.emailWork], ["Mobile", emp.mobile], ["Birth date", emp.birthDate ? fmtDate(emp.birthDate) : null], ["Sex", emp.sex === "F" ? "Female" : emp.sex === "M" ? "Male" : null], ["Civil status", emp.civilStatus ? statusLabel(emp.civilStatus) : null]]} />
      </Card>
      <Card title="Current employment">
        <Facts rows={[["Employment type", e ? statusLabel(e.employmentType) : null], ["Position", nameIn(org?.positions, e?.positionId)], ["Department", nameIn(org?.departments, e?.departmentId)], ["Branch", nameIn(org?.branches, e?.branchId)], ["Cost centre", nameIn(org?.["cost-centers"], e?.costCenterId)], ["Job grade", nameIn(org?.["job-grades"], e?.jobGradeId)]]} />
      </Card>
      <Card title="Government numbers">
        <T v="muted">Hidden by default. Showing one needs a reason, and every showing is recorded with who, what and why.</T>
        <Facts rows={Object.entries(GOV_LABELS).map(([k, label]) => [label, emp.govIds?.[k] ?? "Not on file"])} />
        <Button icon="eye-outline" label="Show hidden details…" onPress={() => setReveal(true)} />
      </Card>
      {reveal ? <RevealSheet employeeId={emp.id} onClose={() => setReveal(false)} /> : null}
      {editing ? <EditPersonalSheet emp={emp} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} /> : null}
    </>
  );
}

/** Asks for a reason, then reads the chosen hidden values through the logged reader; cleared after 60 seconds or when closed. */
export function RevealSheet({ employeeId, onClose, only }: { employeeId: string; onClose: () => void; only?: string[] }) {
  const choices = REVEAL_FIELDS.filter((f) => !only || only.includes(f.value));
  const [fields, setFields] = useState<string[]>(only ?? []);
  const [reason, setReason] = useState("");
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const act = useAction();
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function show() {
    const r = await act.run(() => request<{ values: Record<string, string> }>("POST", `/v1/employees/${employeeId}/reveal`, { fields, reason: reason.trim() }));
    if (r && typeof r === "object") {
      setValues(r.values);
      timer.current = setTimeout(() => setValues(null), 60_000);
    }
  }
  if (values)
    return (
      <Sheet title="Hidden details" onClose={onClose}>
        <T v="muted">Shown for 60 seconds, then hidden again. This was recorded.</T>
        <Facts rows={fields.map((k) => [REVEAL_FIELDS.find((f) => f.value === k)?.label ?? k, values[k] ?? "Not on file"])} />
        <Button kind="primary" label="Hide and close" onPress={onClose} />
      </Sheet>
    );
  return (
    <FormSheet title="Show hidden details" submit={act.busy ? "Checking…" : "Show"} busy={act.busy} error={act.error} disabled={fields.length === 0 || reason.trim().length < 5} onClose={onClose} onSubmit={() => void show()}>
      <MultiCheck legend="What do you need to see?" options={choices} values={fields} onChange={setFields} />
      <TextField label="Reason" hint="Required, at least 5 characters. It is kept with the record of who looked." value={reason} onChange={setReason} multiline />
    </FormSheet>
  );
}

function EditPersonalSheet({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ firstName: emp.firstName, middleName: emp.middleName ?? "", lastName: emp.lastName, emailWork: emp.emailWork, mobile: emp.mobile ?? "", civilStatus: emp.civilStatus ?? "" });
  const [gov, setGov] = useState(blankGov);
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
    if (Object.keys(body).length === 0) return onClose();
    const r = await act.run(() => request("PATCH", `/v1/employees/${emp.id}`, body));
    setGov(blankGov);
    if (r) onSaved();
  }
  return (
    <FormSheet title="Edit personal details" submit="Save" busy={act.busy} error={act.error} onClose={onClose} onSubmit={() => void save()}>
      <TextField label="First name" value={f.firstName} onChange={(v) => setF({ ...f, firstName: v })} autoCapitalize="words" />
      <TextField label="Middle name" value={f.middleName} onChange={(v) => setF({ ...f, middleName: v })} autoCapitalize="words" />
      <TextField label="Last name" value={f.lastName} onChange={(v) => setF({ ...f, lastName: v })} autoCapitalize="words" />
      <TextField label="Work email" value={f.emailWork} onChange={(v) => setF({ ...f, emailWork: v })} keyboard="email-address" autoCapitalize="none" />
      <TextField label="Mobile" value={f.mobile} onChange={(v) => setF({ ...f, mobile: v })} keyboard="phone-pad" />
      <SelectField label="Civil status" value={f.civilStatus} onChange={(v) => setF({ ...f, civilStatus: v })} options={opts(["single", "married", "widowed", "separated"])} empty="Not set" />
      <T v="muted">To replace a government number, type the new one. Leave a box empty to keep what is on file.</T>
      {Object.keys(gov).map((k) => (
        <TextField key={k} label={`New ${GOV_LABELS[k] ?? k}`} value={gov[k as keyof typeof gov]} onChange={(v) => setGov((s) => ({ ...s, [k]: v }))} autoCapitalize="none" />
      ))}
    </FormSheet>
  );
}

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
        <LoadState l={hist} what="history" />
        <List>
          {[...(hist.data?.history ?? [])].reverse().map((h) => (
            <Item key={h.id} title={`${statusLabel(h.eventType)} · ${fmtDate(h.effectiveFrom)}`} sub={`${h.effectiveTo ? `to ${fmtDate(h.effectiveTo)}` : "Current"} · ${statusLabel(h.employmentType)}`} lines={[[nameIn(org?.positions, h.positionId), nameIn(org?.departments, h.departmentId)].filter(Boolean).join(" · ") || null, mgr(h.managerEmployeeId) ? `Manager: ${mgr(h.managerEmployeeId)}` : null, h.reason]} />
          ))}
        </List>
        {canManage && emp.status !== "separated" ? (
          <RowWrap>
            <Button label="Record a change…" onPress={() => setChange(true)} />
            <Button kind="danger" label="Record separation…" onPress={() => setSeparate(true)} />
          </RowWrap>
        ) : null}
      </Card>
      {change ? <ChangeSheet emp={emp} org={org} people={people.data?.items ?? []} onClose={() => setChange(false)} onSaved={() => { setChange(false); hist.reload(); reload(); }} /> : null}
      {separate ? <SeparateSheet emp={emp} onClose={() => setSeparate(false)} onSaved={() => { setSeparate(false); hist.reload(); reload(); }} /> : null}
    </>
  );
}

function ChangeSheet({ emp, org, people, onClose, onSaved }: { emp: Employee; org: OrgLists | null; people: Employee[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ eventType: "transfer", effectiveFrom: todayIso(), reason: "", departmentId: "", positionId: "", branchId: "", costCenterId: "", jobGradeId: "", managerEmployeeId: "", employmentType: "" });
  const [note, setNote] = useState<string | null>(null);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { eventType: f.eventType, effectiveFrom: f.effectiveFrom, reason: f.reason.trim() };
    for (const k of ["departmentId", "positionId", "branchId", "costCenterId", "jobGradeId", "managerEmployeeId", "employmentType"] as const) if (f[k]) body[k] = f[k];
    const r = await act.run(() => request<{ backdated: boolean; warnings?: Array<{ code: string; message: string }> }>("POST", `/v1/employees/${emp.id}/events`, body));
    if (r && typeof r === "object") {
      // a regularization with an incomplete 201 file is recorded, with a warning to show (D269)
      const notes = [r.backdated ? "This change starts in the past. Payroll that has already been computed or locked is not recalculated." : null, file201Warning(r)].filter(Boolean);
      if (notes.length > 0) setNote(notes.join(" "));
      else onSaved();
    }
  }
  if (note)
    return (
      <Sheet title="Change recorded" onClose={onSaved}>
        <Note message={note} tone="warn" />
        <Button kind="primary" label="OK" onPress={onSaved} />
      </Sheet>
    );
  return (
    <FormSheet title="Record a change" submit="Save change" busy={act.busy} error={act.error} disabled={!f.reason.trim()} onClose={onClose} onSubmit={() => void save()}>
      <SelectField label="What happened" value={f.eventType} onChange={set("eventType")} options={opts(["transfer", "promotion", "regularization", "correction"])} />
      <DateField label="Effective from" value={f.effectiveFrom} onChange={set("effectiveFrom")} />
      <T v="muted">Only the fields you fill in change. Anything left as "No change" carries forward.</T>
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
      <TextField label="Reason" hint="Required. Kept in the history." value={f.reason} onChange={set("reason")} multiline />
    </FormSheet>
  );
}

function SeparateSheet({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(todayIso());
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const act = useAction();
  if (sure)
    return (
      <Confirm danger title={`Separate ${fullName(emp)}?`} confirmLabel="Record separation" busy={act.busy} error={act.error} onCancel={() => setSure(false)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/employees/${emp.id}/events`, { eventType: "separation", effectiveFrom: date, reason: reason.trim() }))) onSaved(); }}>
        {`Their last day will be before ${fmtDate(date)}. Their sign-in account is switched off, their sessions end, and their seat is freed. This cannot be undone from this screen.`}
      </Confirm>
    );
  return (
    <FormSheet title="Record separation" submit="Continue…" disabled={!reason.trim() || !date} onClose={onClose} onSubmit={() => setSure(true)}>
      <DateField label="Separation effective" hint="The first day they are no longer employed" value={date} onChange={setDate} />
      <TextField label="Reason" hint="Required." value={reason} onChange={setReason} multiline />
    </FormSheet>
  );
}

function CompensationTab({ emp }: { emp: Employee }) {
  const hist = useLoad(() => request<{ history: CompRow[] }>("GET", `/v1/employees/${emp.id}/compensation`), [emp.id]);
  const [form, setForm] = useState(false);
  const [reveal, setReveal] = useState(false);
  return (
    <>
      <Card title="Compensation history">
        <T v="small">Amounts are hidden; use "Show salary or bank account".</T>
        <LoadState l={hist} what="compensation" empty="No compensation has been set yet." isEmpty={(d) => d.history.length === 0} />
        <List>
          {[...(hist.data?.history ?? [])].reverse().map((cRow) => (
            <Item key={cRow.id} title={`${statusLabel(cRow.payBasis)} · from ${fmtDate(cRow.effectiveFrom)}`} sub={cRow.effectiveTo ? `to ${fmtDate(cRow.effectiveTo)}` : "Current"} lines={[`${cRow.dailyRateFactor} days a year · minimum wage: ${cRow.isMinimumWageEarner ? "yes" : "no"} · bank account ${cRow.hasBankAccount ? "on file" : "not on file"}`, cRow.reason]} />
          ))}
        </List>
        <RowWrap>
          <Button kind="primary" label="Set new compensation…" onPress={() => setForm(true)} />
          <Button icon="eye-outline" label="Show salary or bank account…" onPress={() => setReveal(true)} />
        </RowWrap>
      </Card>
      {reveal ? <RevealSheet employeeId={emp.id} only={["salary", "bank_account"]} onClose={() => setReveal(false)} /> : null}
      {form ? <CompensationSheet emp={emp} onClose={() => setForm(false)} onSaved={() => { setForm(false); hist.reload(); }} /> : null}
    </>
  );
}

function CompensationSheet({ emp, onClose, onSaved }: { emp: Employee; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ effectiveFrom: todayIso(), payBasis: "monthly", basicRate: "", dailyRateFactor: "261", mwe: false, bankAccount: "", reason: "" });
  const [allow, setAllow] = useState<Array<{ component: string; amount: string }>>([]);
  const act = useAction();
  const set = (k: "effectiveFrom" | "payBasis" | "basicRate" | "dailyRateFactor" | "bankAccount" | "reason") => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { effectiveFrom: f.effectiveFrom, payBasis: f.payBasis, basicRate: f.basicRate.trim(), dailyRateFactor: Number(f.dailyRateFactor), isMinimumWageEarner: f.mwe, reason: f.reason.trim() };
    if (f.bankAccount.trim()) body["bankAccount"] = f.bankAccount.trim();
    const rows = allow.filter((a) => a.component.trim() && a.amount.trim());
    if (rows.length > 0) body["allowances"] = rows.map((a) => ({ component: a.component.trim().toUpperCase(), amount: a.amount.trim() }));
    const r = await act.run(() => request("POST", `/v1/employees/${emp.id}/compensation`, body));
    setF((s) => ({ ...s, basicRate: "", bankAccount: "" }));
    if (r) onSaved();
  }
  return (
    <FormSheet title="Set new compensation" submit="Save compensation" busy={act.busy} error={act.error} disabled={!f.reason.trim() || !f.basicRate.trim()} onClose={onClose} onSubmit={() => void save()}>
      <DateField label="Effective from" value={f.effectiveFrom} onChange={set("effectiveFrom")} />
      <SelectField label="Pay basis" value={f.payBasis} onChange={set("payBasis")} options={opts(["monthly", "daily", "hourly"])} />
      <TextField label={`Basic rate (${f.payBasis})`} hint="Pesos, for example 30000.00" value={f.basicRate} onChange={set("basicRate")} keyboard="decimal-pad" />
      <TextField label="Working days per year" hint="Used to work out the daily rate, for example 261" value={f.dailyRateFactor} onChange={set("dailyRateFactor")} keyboard="number-pad" />
      <Check label="Minimum wage earner" value={f.mwe} onChange={(v) => setF((s) => ({ ...s, mwe: v }))} />
      <TextField label="Bank account number (optional)" hint="Stored encrypted" value={f.bankAccount} onChange={set("bankAccount")} keyboard="number-pad" />
      <T v="h3">Monthly allowances (optional)</T>
      {allow.map((a, i) => (
        <View key={i} style={{ gap: 6 }}>
          <TextField label={`Allowance ${i + 1} code`} hint="Capital letters, like RICE" value={a.component} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, component: v } : x)))} autoCapitalize="characters" />
          <TextField label={`Allowance ${i + 1} amount`} value={a.amount} onChange={(v) => setAllow((s) => s.map((x, j) => (j === i ? { ...x, amount: v } : x)))} keyboard="decimal-pad" />
          <Button small kind="ghost" label={`Remove allowance ${i + 1}`} onPress={() => setAllow((s) => s.filter((_, j) => j !== i))} />
        </View>
      ))}
      <Button small icon="add" label="Add an allowance" onPress={() => setAllow((s) => [...s, { component: "", amount: "" }])} />
      <TextField label="Reason" hint="Required. Kept in the history." value={f.reason} onChange={set("reason")} multiline />
    </FormSheet>
  );
}

/** The company's own document types (D269): the upload picker and the type names on the list come from here, not a fixed list. */
interface DocTypeRow { code: string; name: string; category: string }
const useDocTypes = () => useLoad(() => request<{ documentTypes: DocTypeRow[] }>("GET", "/v1/document-types").then((r) => r.documentTypes), []);
const docTypeName = (types: DocTypeRow[] | null, code: string): string => types?.find((t) => t.code === code)?.name ?? statusLabel(code);

function DocumentsTab({ me, emp }: { me: Me; emp: Employee }) {
  const docs = useLoad(() => request<{ documents: DocRow[] }>("GET", `/v1/employees/${emp.id}/documents`), [emp.id]);
  const docTypes = useDocTypes();
  const canManage = me.permissions.includes("employee.manage");
  const [upload, setUpload] = useState<{ versionOf?: DocRow } | null>(null);
  const [open, setOpen] = useState<DocRow | null>(null);
  return (
    <>
      <Card title="Documents" right={canManage ? <Button small kind="primary" icon="cloud-upload-outline" label="Upload" onPress={() => setUpload({})} /> : null}>
        <LoadState l={docs} what="documents" empty="No documents yet." isEmpty={(d) => d.documents.length === 0} />
        <List>
          {docs.data?.documents.map((d) => (
            <Item key={d.id} title={d.title} sub={`${docTypeName(docTypes.data, d.docType)} · version ${d.currentVersion}${d.expiresOn ? ` · expires ${fmtDate(d.expiresOn)}` : ""}`} right={<View style={{ gap: 6 }}><Button small icon="download-outline" label="Get" a11y={`Download ${d.title}`} onPress={() => setOpen(d)} />{canManage ? <Button small kind="ghost" label="New version" a11y={`Upload a new version of ${d.title}`} onPress={() => setUpload({ versionOf: d })} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {upload ? <UploadSheet emp={emp} versionOf={upload.versionOf} onClose={() => setUpload(null)} onSaved={() => { setUpload(null); docs.reload(); }} /> : null}
      {open ? <DownloadSheet doc={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function UploadSheet({ emp, versionOf, onClose, onSaved }: { emp: Employee; versionOf: DocRow | undefined; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<{ uri: string; name: string; mimeType: string; blob?: Blob } | null>(null);
  const [docType, setDocType] = useState("contract");
  const [title, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const act = useAction();
  const docTypes = useDocTypes();
  async function pick() {
    const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], copyToCacheDirectory: true });
    if (!r.canceled && r.assets[0]) setFile({ uri: r.assets[0].uri, name: r.assets[0].name, mimeType: r.assets[0].mimeType ?? "application/octet-stream", ...(r.assets[0].file ? { blob: r.assets[0].file } : {}) });
  }
  async function save() {
    if (!file) return;
    const r = await act.run(async () => {
      const contentBase64 = await readPicked({ uri: file.uri, ...(file.blob ? { file: file.blob } : {}) }, "base64");
      const common = { contentType: file.mimeType, filename: file.name, contentBase64 };
      return versionOf
        ? request<{ scanStatus: string; version: number }>("POST", `/v1/documents/${versionOf.id}/versions`, common)
        : request<{ scanStatus: string; version: number }>("POST", `/v1/employees/${emp.id}/documents`, { ...common, docType, title: title.trim() || file.name, ...(expires ? { expiresOn: expires } : {}) });
    });
    if (r && typeof r === "object") setResult(`Saved as version ${r.version}. Virus scan: ${r.scanStatus}.`);
  }
  if (result)
    return (
      <Sheet title="Document saved" onClose={onSaved}>
        <Note message={result} />
        <Button kind="primary" label="OK" onPress={onSaved} />
      </Sheet>
    );
  return (
    <FormSheet title={versionOf ? `New version of ${versionOf.title}` : "Upload a document"} submit={act.busy ? "Uploading…" : "Upload"} busy={act.busy} error={act.error} disabled={!file} onClose={onClose} onSubmit={() => void save()}>
      <Button icon="document-attach-outline" label={file ? file.name : "Choose a file"} onPress={() => void pick()} />
      <T v="small">PDF, PNG, JPEG or Word (.docx), up to 10 MB. It is checked for viruses and stored encrypted.</T>
      {!versionOf ? (
        <>
          <SelectField label="Type" value={docType} onChange={setDocType} options={(docTypes.data ?? []).map((t) => ({ value: t.code, label: t.name }))} />
          <TextField label="Title" hint="Defaults to the file name" value={title} onChange={setTitle} />
          <DateField label="Expires on (optional)" value={expires} onChange={setExpires} optional />
        </>
      ) : null}
    </FormSheet>
  );
}

export function DownloadSheet({ doc, onClose }: { doc: Pick<DocRow, "id" | "title">; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  async function get() {
    const ok = await act.run(async () => {
      const { url } = await request<{ url: string }>("POST", `/v1/documents/${doc.id}/download-link`, { reason: reason.trim() });
      if (url.startsWith("/")) await download(url, doc.title);
      else await Linking.openURL(url);
      return true;
    });
    if (ok) onClose();
  }
  return (
    <FormSheet title={`Download ${doc.title}`} submit={act.busy ? "Preparing…" : "Download"} busy={act.busy} error={act.error} disabled={!reason.trim()} onClose={onClose} onSubmit={() => void get()}>
      <TextField label="Reason" hint="Required. Kept with the record of who opened the document. The link works for 5 minutes." value={reason} onChange={setReason} multiline />
    </FormSheet>
  );
}
