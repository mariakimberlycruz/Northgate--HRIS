import { useEffect, useMemo, useState } from "react";
import { request, type Me } from "../api";
import { Confirm, SelectField, SubNav, TextField, statusLabel, useAction, StatusPill } from "../kit";
import { Card, DataTable, ErrorNote, Loading, PageHeading, Status, useLoad } from "../ui";
import { EmployeePicker, usePeople } from "./shared";

// Approval workflows you set yourself (D199): for each kind of request, the steps in order (who approves, only when, how long, what
// happens when time runs out), saved as a new version and published; a named approver for any employee, who takes the place of their
// manager; and the approval tree, which shows who approves whom with the same rules a real request uses.

interface DefinitionRow {
  id: string;
  key: string;
  version: number;
  status: string;
}
interface Approver {
  type: "direct_manager" | "n_level_manager" | "department_head" | "role" | "user";
  level?: number;
  role?: string;
  user_id?: string;
}
interface Step {
  id: string;
  approver: Approver;
  sla_hours?: number;
  on_timeout?: "escalate" | "none" | "auto_approve" | "auto_reject" | string;
  condition?: string;
  parallel_group?: string;
}
interface Definition {
  key: string;
  steps: Step[];
  on_approve?: string;
  on_reject?: string;
  [k: string]: unknown;
}
interface UserRow {
  id: string;
  email: string;
  displayName: string;
  status: string;
  roles: string[];
}
interface RoleRow {
  key: string;
  name: string;
}

const FLOW: Record<string, { label: string; field?: { name: string; unit: string } }> = {
  leave_request: { label: "Leave", field: { name: "days", unit: "days" } },
  overtime_request: { label: "Overtime", field: { name: "minutes", unit: "minutes" } },
  attendance_correction: { label: "Punch correction" },
};
const flowLabel = (k: string) => FLOW[k]?.label ?? statusLabel(k);
const WHO: Array<{ value: Approver["type"]; label: string }> = [
  { value: "direct_manager", label: "Their direct manager (or their named approver)" },
  { value: "n_level_manager", label: "A manager higher up" },
  { value: "department_head", label: "The head of their department" },
  { value: "role", label: "Everyone with a role" },
  { value: "user", label: "A specific person" },
];

/** "request.days > 5" -> { op: ">", n: "5" }; anything else is a custom condition shown as text. */
const simpleCondition = (c: string | undefined, field?: string): { op: string; n: string } | null => {
  if (!c || !field) return null;
  const m = new RegExp(`^\\s*request\\.${field}\\s*(>=|>)\\s*(\\d+(?:\\.\\d+)?)\\s*$`).exec(c);
  return m ? { op: m[1]!, n: m[2]! } : null;
};

export function WorkflowsHomePage({ me }: { me: Me }) {
  const defs = useLoad(() => request<{ definitions: DefinitionRow[] }>("GET", "/v1/workflows/definitions"), []);
  const published = (defs.data?.definitions ?? []).filter((d) => d.status === "published");
  return (
    <>
      <PageHeading>Approval workflows</PageHeading>
      <SubNav label="Approval workflows" current="steps" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <p className="muted">Who approves each kind of request, step by step. Open one to change it; the change applies to requests made after you publish it (requests already waiting keep their steps).</p>
      {defs.loading ? <Loading what="workflows" /> : <ErrorNote error={defs.error} />}
      {defs.data ? (
        <DataTable caption="Approval workflows in use">
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col">Version in use</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {published.map((d) => (
              <tr key={d.id}>
                <th scope="row">
                  <a href={`#/workflows/${d.id}`}>{flowLabel(d.key)}</a>
                </th>
                <td>{d.version}</td>
                <td>
                  <StatusPill status={d.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {!me.permissions.includes("workflow.manage") ? <p className="hint">Only people who manage workflows can change them.</p> : null}
    </>
  );
}

export function WorkflowEditPage({ id }: { id: string }) {
  const d = useLoad(() => request<DefinitionRow & { definition: Definition }>("GET", `/v1/workflows/definitions/${id}`), [id]);
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users").catch(() => ({ users: [] as UserRow[] })), []);
  const roles = useLoad(() => request<{ roles: RoleRow[] }>("GET", "/v1/roles").catch(() => ({ roles: [] as RoleRow[] })), []);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const act = useAction();
  useEffect(() => {
    if (d.data) setSteps(d.data.definition.steps.map((s) => ({ ...s })));
  }, [d.data]);

  if (!d.data || !steps) return <>{d.loading ? <Loading what="the workflow" /> : <ErrorNote error={d.error} />}</>;
  const def = d.data.definition;
  const field = FLOW[def.key]?.field;
  const people = (users.data?.users ?? []).filter((u) => u.status === "active");
  const set = (i: number, patch: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s!);
    setSteps(next);
  };
  const usedIds = new Set(steps.map((s) => s.id));
  const add = () => {
    let n = steps.length + 1;
    while (usedIds.has(`step${n}`)) n++;
    setSteps([...steps, { id: `step${n}`, approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" }]);
  };

  async function publish() {
    const body: Definition = { ...def, steps: steps!.map((s) => {
      const out: Step = { id: s.id, approver: s.approver };
      if (s.sla_hours) out.sla_hours = s.sla_hours;
      if (s.sla_hours && s.on_timeout) out.on_timeout = s.on_timeout;
      if (s.condition) out.condition = s.condition;
      if (s.parallel_group) out.parallel_group = s.parallel_group;
      return out;
    }) };
    const r = await act.run(async () => {
      const draft = await request<DefinitionRow>("POST", "/v1/workflows/definitions", body);
      return request<DefinitionRow>("POST", `/v1/workflows/definitions/${draft.id}/publish`);
    });
    setConfirm(false);
    if (r) {
      setDone(`Published as version ${r.version}. New ${flowLabel(def.key).toLowerCase()} requests follow these steps.`);
      window.location.hash = `#/workflows/${r.id}`;
    }
  }

  return (
    <>
      <PageHeading>{flowLabel(def.key)} approval</PageHeading>
      <SubNav label="Approval workflows" current="" items={[{ key: "steps", label: "All workflows", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: `#/workflows/tree?key=${def.key}` }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <p className="muted">
        Version {d.data.version} ({statusLabel(d.data.status)}). Steps run in order; a step whose condition is not met is skipped. Changes are saved as a new version when you publish.
      </p>
      <Status message={done} />
      {steps.map((s, i) => {
        const simple = simpleCondition(s.condition, field?.name);
        const custom = s.condition && !simple;
        return (
          <Card key={`${s.id}-${i}`} title={`Step ${i + 1}`}>
            <div className="wf-step">
              <SelectField label="Who approves" value={s.approver.type} onChange={(v) => set(i, { approver: { type: v as Approver["type"], ...(v === "n_level_manager" ? { level: 2 } : {}), ...(v === "role" ? { role: "hr_admin" } : {}), ...(v === "user" && people[0] ? { user_id: people[0].id } : {}) } })} options={WHO} />
              {s.approver.type === "n_level_manager" ? (
                <SelectField label="How far up" value={String(s.approver.level ?? 2)} onChange={(v) => set(i, { approver: { type: "n_level_manager", level: Number(v) } })} options={[2, 3, 4, 5].map((n) => ({ value: String(n), label: n === 2 ? "Their manager's manager" : `${n} levels up` }))} />
              ) : null}
              {s.approver.type === "role" ? (
                <SelectField label="Role" value={s.approver.role ?? ""} onChange={(v) => set(i, { approver: { type: "role", role: v } })} options={(roles.data?.roles ?? []).map((r) => ({ value: r.key, label: r.name }))} />
              ) : null}
              {s.approver.type === "user" ? (
                <SelectField label="Person" value={s.approver.user_id ?? ""} onChange={(v) => set(i, { approver: { type: "user", user_id: v } })} options={people.map((u) => ({ value: u.id, label: `${u.displayName} (${u.email})` }))} empty="Choose a person" />
              ) : null}
              {field ? (
                <div className="wf-cond">
                  <SelectField
                    label="Only when"
                    value={custom ? "custom" : simple ? simple.op : "always"}
                    onChange={(v) => set(i, { condition: v === "always" ? undefined : v === "custom" ? s.condition : `request.${field.name} ${v} ${simple?.n ?? "5"}` })}
                    options={[{ value: "always", label: "Always" }, { value: ">", label: `More than … ${field.unit}` }, { value: ">=", label: `At least … ${field.unit}` }, ...(custom ? [{ value: "custom", label: "Custom condition" }] : [])]}
                  />
                  {simple ? <TextField label={`Number of ${field.unit}`} value={simple.n} onChange={(v) => set(i, { condition: `request.${field.name} ${simple.op} ${v.replace(/[^\d.]/g, "") || "0"}` })} inputMode="decimal" /> : null}
                </div>
              ) : null}
              {custom ? <p className="hint">Custom condition: <code>{s.condition}</code> (set through the API; choose “Always” to remove it).</p> : null}
              <TextField label="Hours allowed to decide" value={s.sla_hours ? String(s.sla_hours) : ""} onChange={(v) => set(i, { sla_hours: v ? Math.min(720, Number(v.replace(/\D/g, "")) || 0) || undefined : undefined })} inputMode="numeric" hint="Empty = no time limit" />
              {s.sla_hours ? (
                <SelectField label="If time runs out" value={s.on_timeout ?? "escalate"} onChange={(v) => set(i, { on_timeout: v })} options={[{ value: "escalate", label: "Pass it up to the next manager, then HR" }, { value: "none", label: "Keep waiting" }]} />
              ) : null}
              <div className="file-actions">
                <button type="button" className="small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move step ${i + 1} up`}>
                  Move up
                </button>
                <button type="button" className="small" onClick={() => move(i, 1)} disabled={i === steps.length - 1} aria-label={`Move step ${i + 1} down`}>
                  Move down
                </button>
                <button type="button" className="small" onClick={() => setSteps(steps.filter((_, j) => j !== i))} disabled={steps.length === 1} aria-label={`Remove step ${i + 1}`}>
                  Remove step
                </button>
              </div>
            </div>
          </Card>
        );
      })}
      <div className="file-actions">
        <button type="button" onClick={add} disabled={steps.length >= 20}>
          Add a step
        </button>
        <button type="button" className="primary" onClick={() => setConfirm(true)}>
          Publish these steps
        </button>
      </div>
      <ErrorNote error={act.error} />
      {confirm ? (
        <Confirm title={`Publish the new ${flowLabel(def.key).toLowerCase()} approval?`} confirmLabel="Publish" busy={act.busy} error={act.error} onCancel={() => setConfirm(false)} onConfirm={() => void publish()}>
          <p>New requests will follow these {steps.length} step{steps.length === 1 ? "" : "s"}. Requests already waiting keep the steps they started with.</p>
        </Confirm>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Approver per employee
// ---------------------------------------------------------------------------------------------------------------------

interface Override {
  id: string;
  employeeId: string;
  approverUserId: string;
  workflowKey: string | null;
  note: string | null;
}

export function ApproversPage() {
  const list = useLoad(() => request<{ items: Override[] }>("GET", "/v1/workflows/approvers"), []);
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users").catch(() => ({ users: [] as UserRow[] })), []);
  const people = usePeople();
  const [f, setF] = useState({ employeeId: "", approverUserId: "", workflowKey: "" });
  const [done, setDone] = useState<string | null>(null);
  const [remove, setRemove] = useState<Override | null>(null);
  const act = useAction();
  const userName = useMemo(() => new Map((users.data?.users ?? []).map((u) => [u.id, u.displayName || u.email])), [users.data]);
  const active = (users.data?.users ?? []).filter((u) => u.status === "active");

  async function save() {
    const r = await act.run(() => request<{ id: string }>("POST", "/v1/workflows/approvers", { employeeId: f.employeeId, approverUserId: f.approverUserId, ...(f.workflowKey ? { workflowKey: f.workflowKey } : {}) }));
    if (r) {
      setDone(`${people.nameOf(f.employeeId)} now goes to ${userName.get(f.approverUserId) ?? "the chosen approver"}${f.workflowKey ? ` for ${flowLabel(f.workflowKey).toLowerCase()}` : ""}, instead of their manager.`);
      setF({ employeeId: "", approverUserId: "", workflowKey: "" });
      list.reload();
    }
  }
  return (
    <>
      <PageHeading>Approver per employee</PageHeading>
      <SubNav label="Approval workflows" current="people" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <p className="muted">By default a request goes to the person's manager (People &gt; employee &gt; Employment). Name someone else here and they approve instead wherever a step says “direct manager”. If they do not decide in time, it passes up their own reporting line.</p>
      <Status message={done} />
      <Card title="Set an approver">
        <div className="wf-step">
          <EmployeePicker value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} people={people.list} />
          <SelectField label="Approver" value={f.approverUserId} onChange={(v) => setF({ ...f, approverUserId: v })} options={active.map((u) => ({ value: u.id, label: `${u.displayName} (${u.email})` }))} empty="Choose the approver" />
          <SelectField label="For" value={f.workflowKey} onChange={(v) => setF({ ...f, workflowKey: v })} options={[{ value: "", label: "Every kind of request" }, ...Object.entries(FLOW).map(([k, v]) => ({ value: k, label: `${v.label} only` }))]} />
          <ErrorNote error={act.error} />
          <button type="button" className="primary" disabled={act.busy || !f.employeeId || !f.approverUserId} onClick={() => void save()}>
            Save approver
          </button>
        </div>
      </Card>
      <Card title="Employees with a named approver">
        {list.loading ? <Loading what="approvers" /> : <ErrorNote error={list.error} />}
        {list.data ? (
          list.data.items.length === 0 ? (
            <p className="muted">Nobody yet: every request goes to the person's manager.</p>
          ) : (
            <DataTable caption="Named approvers">
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  <th scope="col">Approved by</th>
                  <th scope="col">For</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((o) => (
                  <tr key={o.id}>
                    <th scope="row">{people.nameOf(o.employeeId) || "Employee"}</th>
                    <td>{userName.get(o.approverUserId) ?? "A user"}</td>
                    <td>{o.workflowKey ? flowLabel(o.workflowKey) : "Every kind of request"}</td>
                    <td>
                      <button type="button" className="small" onClick={() => setRemove(o)} aria-label={`Remove the named approver of ${people.nameOf(o.employeeId)}`}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )
        ) : null}
      </Card>
      {remove ? (
        <Confirm
          title="Remove this approver?"
          confirmLabel="Remove"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRemove(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("DELETE", `/v1/workflows/approvers/${remove.id}`);
              return true;
            });
            if (ok) {
              setRemove(null);
              setDone(`${people.nameOf(remove.employeeId)}'s requests go to their manager again.`);
              list.reload();
            }
          }}
        >
          <p>{people.nameOf(remove.employeeId)}'s requests will go to their manager again.</p>
        </Confirm>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Approval tree
// ---------------------------------------------------------------------------------------------------------------------

interface MapView {
  key: string;
  version: number;
  steps: Array<{ id: string; approver: Approver; condition: string | null }>;
  people: Array<{ employeeId: string; userId: string; name: string; employeeNo: string; steps: Array<{ stepId: string; approvers: Array<{ userId: string; name: string }>; via: string }> }>;
}

const VIA: Record<string, string> = { named: "named approver", direct_manager: "manager", n_level_manager: "higher manager", department_head: "department head", role: "role", user: "named person", nobody: "nobody available: goes to HR" };

export function ApprovalTreePage({ initialKey }: { initialKey?: string }) {
  const [key, setKey] = useState(initialKey && FLOW[initialKey] ? initialKey : "leave_request");
  const map = useLoad(() => request<MapView>("GET", `/v1/workflows/approval-map/${key}`), [key]);
  const [q, setQ] = useState("");
  const first = map.data?.steps[0];

  // the tree: step 1's approver at the top, the people they approve under them; later steps shown on each person
  const groups = useMemo(() => {
    const g = new Map<string, { approver: string; people: MapView["people"] }>();
    for (const p of map.data?.people ?? []) {
      if (q && !p.name.toLowerCase().includes(q.toLowerCase())) continue;
      const s = p.steps[0];
      const label = s && s.approvers.length > 0 ? s.approvers.map((a) => a.name).join(", ") : "Nobody available (goes to HR)";
      const entry = g.get(label) ?? { approver: label, people: [] };
      entry.people.push(p);
      g.set(label, entry);
    }
    return [...g.values()].sort((a, b) => b.people.length - a.people.length || a.approver.localeCompare(b.approver));
  }, [map.data, q]);

  return (
    <>
      <PageHeading>Approval tree</PageHeading>
      <SubNav label="Approval workflows" current="tree" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <p className="muted">Who approves whom, worked out exactly as a real request would be: named approvers first, then managers, department heads, roles and named people.</p>
      <div className="wf-tools">
        <SelectField label="Request" value={key} onChange={setKey} options={Object.entries(FLOW).map(([k, v]) => ({ value: k, label: v.label }))} />
        <TextField label="Find a person" value={q} onChange={setQ} />
      </div>
      {map.loading ? <Loading what="the approval tree" /> : <ErrorNote error={map.error} />}
      {map.data ? (
        <>
          <p className="muted">
            Steps (version {map.data.version}):{" "}
            {map.data.steps.map((s, i) => `${i + 1}. ${WHO.find((w) => w.value === s.approver.type)?.label.replace(" (or their named approver)", "") ?? s.approver.type}${s.condition ? ` (only when ${s.condition.replace("request.", "")})` : ""}`).join("  →  ")}
          </p>
          <ul className="wf-tree" aria-label={`Who approves ${flowLabel(key).toLowerCase()} requests`}>
            {groups.map((g) => (
              <li key={g.approver}>
                <div className="wf-node wf-approver">
                  <strong>{g.approver}</strong>
                  <span className="muted"> approves {g.people.length} {g.people.length === 1 ? "person" : "people"}{first ? ` at step 1` : ""}</span>
                </div>
                <ul>
                  {g.people.map((p) => (
                    <li key={p.employeeId}>
                      <div className="wf-node">
                        <span>
                          {p.name} <span className="muted">({p.employeeNo})</span>
                        </span>
                        <span className="wf-chain">
                          {p.steps.map((s, i) => (
                            <span key={s.stepId} className={`wf-chip${s.via === "named" ? " named" : ""}${s.via === "nobody" ? " none" : ""}`}>
                              {i + 1}. {s.approvers.length ? s.approvers.slice(0, 3).map((a) => a.name).join(", ") + (s.approvers.length > 3 ? ` +${s.approvers.length - 3}` : "") : "—"}{" "}
                              <span className="muted">({VIA[s.via] ?? s.via}{map.data!.steps[i]?.condition ? ", if condition met" : ""})</span>
                            </span>
                          ))}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}
