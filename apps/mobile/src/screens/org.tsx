import * as DocumentPicker from "expo-document-picker";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { Me } from "../lib/access";
import { readPicked, request, saveText } from "../lib/api";
import { go } from "../lib/nav";
import { Body, Button, Card, Empty, ErrorNote, FormSheet, Item, List, LoadState, Note, RowWrap, Segments, SelectField, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";
import { Intro } from "../ui/intro";
import { orgLabel, useOrg, type OrgItem, type OrgKindPath, type OrgLists } from "../ui/shared";
import { MONO, useTheme } from "../ui/theme";

// The organisation structure and the org chart, and the employee CSV import with a dry run and a shareable error report.

interface ChartPerson {
  employeeId: string;
  employeeNo: string;
  name: string;
  managerEmployeeId: string | null;
  departmentId: string | null;
  positionTitle: string | null;
  /** The position's level through its job grade (D249). */
  level?: { grade: string; rank: number; category: string | null } | null;
}
const LEVEL_WORDS: Record<string, string> = { rank_and_file: "Rank and file", supervisory: "Supervisory", managerial: "Managerial", executive: "Executive" };
const LEVEL_OPTIONS = Object.entries(LEVEL_WORDS).map(([value, label]) => ({ value, label }));
type Editable = "departments" | "positions" | "job-grades";
const isEditable = (k: string): k is Editable => k === "departments" || k === "positions" || k === "job-grades";
/** A job grade in a picker, with its level (D249). */
const gradeOption = (g: OrgItem) => ({ value: g.id, label: `${orgLabel(g)} — ${levelText(g.category, g.rank)}` });
/** "Supervisory · Level 3"; "Level 3" when the group is not set. */
const levelText = (category: string | null | undefined, rank: number | null | undefined): string =>
  [category ? LEVEL_WORDS[category] : null, rank !== null && rank !== undefined ? `Level ${rank}` : null].filter(Boolean).join(" · ");
const KINDS: Array<{ path: OrgKindPath; label: string; one: string }> = [
  { path: "companies", label: "Companies", one: "company" },
  { path: "branches", label: "Branches", one: "branch" },
  { path: "departments", label: "Departments", one: "department" },
  { path: "cost-centers", label: "Cost centres", one: "cost centre" },
  { path: "job-grades", label: "Job grades", one: "job grade" },
  { path: "positions", label: "Positions", one: "position" },
];

export function OrgScreen({ me }: { me: Me }) {
  const org = useOrg(true);
  const canManage = me.permissions.includes("org.manage");
  const [kind, setKind] = useState<OrgKindPath | "chart">("chart");
  const [adding, setAdding] = useState<OrgKindPath | null>(null);
  const [editing, setEditing] = useState<{ path: Editable; item: OrgItem } | null>(null);
  const k = KINDS.find((x) => x.path === kind);
  const sub = (i: OrgItem): string => {
    const d = org.data!;
    if (kind === "branches" || kind === "departments") return [d.companies.find((c) => c.id === i.companyId)?.name, kind === "departments" ? d.departments.find((x) => x.id === i.parentId)?.name : null].filter(Boolean).join(" · under ");
    if (kind === "positions") {
      const g = d["job-grades"].find((x) => x.id === i.jobGradeId);
      return [d.departments.find((x) => x.id === i.departmentId)?.name, g ? levelText(g.category, g.rank) : null, i.headcount ? `headcount ${i.headcount}` : null, i.status].filter(Boolean).join(" · ");
    }
    if (kind === "job-grades") return levelText(i.category, i.rank ?? 0);
    return "";
  };
  return (
    <Body>
      <Segments items={[{ key: "chart" as const, label: "Org chart" }, ...KINDS.map((x) => ({ key: x.path, label: x.label }))]} value={kind} onChange={setKind} />
      <LoadState l={org} what="the organization" />
      {kind === "chart" ? <ChartCard org={org.data} /> : null}
      {k && org.data ? (
        <Card title={k.label} right={canManage ? <Button small icon="add" label={`Add ${k.one}`} onPress={() => setAdding(k.path)} /> : null}>
          {org.data[k.path].length === 0 ? <Empty text="None yet." /> : null}
          <List>
            {org.data[k.path].map((i) => (
              <Item key={i.id} title={i.title ?? i.name ?? i.code} sub={[i.code, sub(i)].filter(Boolean).join(" · ")} right={canManage && isEditable(kind) ? <IconButton icon="create-outline" label={`Edit ${i.title ?? i.name}`} onPress={() => setEditing({ path: kind, item: i })} /> : null} />
            ))}
          </List>
        </Card>
      ) : null}
      {adding && org.data ? <AddSheet path={adding} org={org.data} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); org.reload(); }} /> : null}
      {editing && org.data ? <EditSheet {...editing} org={org.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); org.reload(); }} /> : null}
    </Body>
  );
}

function ChartCard({ org }: { org: OrgLists | null }) {
  const { c } = useTheme();
  const chart = useLoad(() => request<{ people: ChartPerson[] }>("GET", "/v1/org/chart"), []);
  const people = chart.data?.people ?? [];
  const byManager = new Map<string | null, ChartPerson[]>();
  for (const p of people) {
    const key = p.managerEmployeeId && people.some((x) => x.employeeId === p.managerEmployeeId) ? p.managerEmployeeId : null;
    byManager.set(key, [...(byManager.get(key) ?? []), p]);
  }
  const branch = (parent: string | null, seen: Set<string>, depth: number): ReactNode => {
    const kids = (byManager.get(parent) ?? []).filter((k) => !seen.has(k.employeeId));
    return kids.map((k) => (
      <View key={k.employeeId}>
        <Pressable onPress={() => go(`/people/${k.employeeId}`)} accessibilityRole="link" accessibilityLabel={`${k.name}, ${k.positionTitle ?? "no position"}${k.level ? `, ${levelText(k.level.category, k.level.rank)}` : ""}, tier ${depth + 1} of the chart`} style={{ flexDirection: "row", paddingVertical: 6, paddingLeft: depth * 16, gap: 8, alignItems: "center" }}>
          {depth > 0 ? <Text style={{ color: c.faint, fontFamily: MONO }}>└</Text> : null}
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.accent, fontWeight: "600" }}>{k.name}</Text>
            <T v="small">
              {k.positionTitle ?? "no position"}
              {k.level ? ` · ${levelText(k.level.category, k.level.rank)}` : ""}
              {org?.departments.find((d) => d.id === k.departmentId) ? ` · ${org.departments.find((d) => d.id === k.departmentId)!.name}` : ""}
            </T>
          </View>
        </Pressable>
        {branch(k.employeeId, new Set([...seen, k.employeeId]), depth + 1)}
      </View>
    ));
  };
  return (
    <Card title="Org chart · reporting lines">
      <LoadState l={chart} what="the org chart" empty="No employees yet." isEmpty={(d) => d.people.length === 0} />
      {people.length ? branch(null, new Set(), 0) : null}
    </Card>
  );
}

function AddSheet({ path, org, onClose, onSaved }: { path: OrgKindPath; org: OrgLists; onClose: () => void; onSaved: () => void }) {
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
    if (await act.run(() => request("POST", `/v1/org/${path}`, body))) onSaved();
  }
  return (
    <FormSheet title={`Add ${kind.one}`} submit="Add" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim() || (path === "branches" && !f.companyId)} onClose={onClose} onSubmit={() => void save()}>
      <TextField label="Code" hint="Letters, digits, hyphen and underscore, up to 32" value={f.code} onChange={set("code")} autoCapitalize="characters" />
      <TextField label={path === "positions" ? "Title" : "Name"} value={f.name} onChange={set("name")} />
      {path === "branches" ? <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={companies} empty="Choose a company" /> : null}
      {path === "departments" ? (
        <>
          <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={companies} empty="Default" />
          <SelectField label="Parent department" value={f.parentId} onChange={set("parentId")} options={org.departments.map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None (top level)" />
        </>
      ) : null}
      {path === "job-grades" ? (
        <>
          <SelectField label="Level group" value={f.category} onChange={set("category")} options={LEVEL_OPTIONS} empty="Not set" />
          <TextField label="Level number" hint="A higher number is a more senior level, e.g. 3 for Level 3" value={f.rank} onChange={set("rank")} keyboard="number-pad" />
        </>
      ) : null}
      {path === "positions" ? (
        <>
          <SelectField label="Department" value={f.departmentId} onChange={set("departmentId")} options={org.departments.map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None" />
          <SelectField label="Job grade (level)" value={f.jobGradeId} onChange={set("jobGradeId")} options={org["job-grades"].map(gradeOption)} empty="None" />
          <TextField label="Headcount (optional)" value={f.headcount} onChange={set("headcount")} keyboard="number-pad" />
        </>
      ) : null}
    </FormSheet>
  );
}

function EditSheet({ path, item, org, onClose, onSaved }: { path: Editable; item: OrgItem; org: OrgLists; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(item.title ?? item.name ?? "");
  const [parentId, setParentId] = useState(item.parentId ?? "");
  const [headcount, setHeadcount] = useState(item.headcount ? String(item.headcount) : "");
  const [status, setStatus] = useState(item.status ?? "active");
  const [jobGradeId, setJobGradeId] = useState(item.jobGradeId ?? "");
  const [category, setCategory] = useState(item.category ?? "");
  const [rank, setRank] = useState(String(item.rank ?? 0));
  const act = useAction();
  async function save() {
    const body =
      path === "departments"
        ? { name: name.trim(), parentId: parentId || null }
        : path === "job-grades"
          ? { name: name.trim(), rank: Number(rank), category: category || null }
          : { title: name.trim(), jobGradeId: jobGradeId || null, headcount: headcount.trim() ? Number(headcount) : null, status };
    if (await act.run(() => request("PATCH", `/v1/org/${path}/${item.id}`, body))) onSaved();
  }
  return (
    <FormSheet title={`Edit ${item.title ?? item.name}`} submit="Save" busy={act.busy} error={act.error} disabled={!name.trim()} onClose={onClose} onSubmit={() => void save()}>
      <TextField label={path === "positions" ? "Title" : "Name"} value={name} onChange={setName} />
      {path === "departments" ? (
        <SelectField label="Parent department" value={parentId} onChange={setParentId} options={org.departments.filter((d) => d.id !== item.id).map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="None (top level)" />
      ) : path === "job-grades" ? (
        <>
          <SelectField label="Level group" value={category} onChange={setCategory} options={LEVEL_OPTIONS} empty="Not set" />
          <TextField label="Level number" value={rank} onChange={setRank} keyboard="number-pad" />
        </>
      ) : (
        <>
          <SelectField label="Job grade (level)" value={jobGradeId} onChange={setJobGradeId} options={org["job-grades"].map(gradeOption)} empty="None" />
          <TextField label="Headcount" value={headcount} onChange={setHeadcount} keyboard="number-pad" />
          <SelectField label="Status" value={status} onChange={setStatus} options={[{ value: "active", label: "Active" }, { value: "closed", label: "Closed" }]} />
        </>
      )}
    </FormSheet>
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

/** Pick a CSV file from the phone (Files, Drive, e-mail attachment) and return its text. */
export async function pickCsv(): Promise<string | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ["text/csv", "text/comma-separated-values", "text/plain", "application/vnd.ms-excel"], copyToCacheDirectory: true });
  if (r.canceled || !r.assets[0]) return null;
  return readPicked(r.assets[0], "text");
}

export function ImportScreen() {
  const [csv, setCsv] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const act = useAction();
  async function run(dryRun: boolean) {
    const r = await act.run(() => request<ImportReport>("POST", "/v1/employees/import", { csv, dryRun }));
    if (r && typeof r === "object") {
      setReport(r);
      setChecked(dryRun && r.rejected === 0 ? csv : null);
    }
  }
  return (
    <Body>
      <Card title="1. Choose the file">
        <Intro v="muted" text={"One row per employee. Required columns: first_name, last_name, birth_date, sex, email_work, date_hired, employment_type. Optional: employee_no, middle_name, civil_status, mobile, company_code, department_code, position_code, branch_code, cost_center_code, job_grade_code, level (like Supervisory 3), manager_employee_no, approver_1 to approver_5 (in order; employee number or staff e-mail), sss_no, philhealth_no, pagibig_no, tin. Dates are written like 2025-01-06."} />
        <RowWrap>
          <Button small icon="share-outline" label="Get a template" onPress={() => void act.run(() => saveText("employee-import-template.csv", TEMPLATE))} />
          <Button small icon="document-outline" label="Choose a CSV file" onPress={() => void act.run(async () => { const t = await pickCsv(); if (t !== null) { setCsv(t); setReport(null); setChecked(null); } })} />
        </RowWrap>
        <TextField label="Or paste the CSV text" value={csv} onChange={(v) => { setCsv(v); setReport(null); setChecked(null); }} multiline rows={5} autoCapitalize="none" mono />
      </Card>
      <Card title="2. Check, then import">
        <RowWrap>
          <Button label="Check (dry run)" disabled={!csv.trim()} busy={act.busy} onPress={() => void run(true)} />
          <Button kind="primary" label="Import" disabled={checked !== csv || !csv.trim()} busy={act.busy} onPress={() => void run(false)} />
        </RowWrap>
        <T v="small">Import is available after a check that finds no problems.</T>
        <ErrorNote error={act.error} />
        {report ? (
          <>
            <Note tone={report.rejected ? "warn" : "accent"} message={`${report.dryRun ? "Check finished." : "Import finished."} ${report.total} rows read, ${report.dryRun ? `${report.total - report.rejected} would be imported` : `${report.imported} imported`}, ${report.rejected} with problems.`} />
            <List>
              {report.rows.map((r) => (
                <Item key={r.line} title={`Line ${r.line}${r.employeeNo ? ` · ${r.employeeNo}` : ""}`} lines={r.errors} />
              ))}
            </List>
            {report.rows.length > 0 ? <Button small icon="share-outline" label="Share the error report" onPress={() => void saveText("import-errors.csv", `${["line,employee_no,problem", ...report.rows.flatMap((r) => r.errors.map((e) => [String(r.line), r.employeeNo ?? "", e].map(csvCell).join(",")))].join("\n")}\n`)} /> : null}
          </>
        ) : null}
      </Card>
    </Body>
  );
}
