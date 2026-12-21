import { useEffect, useMemo, useState } from "react";
import { request, type Me } from "../api";
import { Confirm, SelectField, SubNav, TextField, statusLabel, useAction, StatusPill, IconAction } from "../kit";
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
  type: "direct_manager" | "n_level_manager" | "department_head" | "role" | "user" | "manager_at_level";
  level?: number;
  /** "manager_at_level" (D260): the lowest level group that may approve, and optionally the lowest level number in that group */
  min_category?: "rank_and_file" | "supervisory" | "managerial" | "executive";
  min_rank?: number;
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
  attendance_correction_hr: { label: "Punch correction (HR route)" },
  // D225: "days" is how many particular days are asked for (0 for a regular shift change)
  schedule_change: { label: "Schedule change", field: { name: "days", unit: "days" } },
};
const flowLabel = (k: string) => FLOW[k]?.label ?? statusLabel(k);
/** Level groups for a "manager at level" step (D260), junior to senior. */
const LEVEL_MIN: Array<{ value: NonNullable<Approver["min_category"]>; label: string }> = [
  { value: "rank_and_file", label: "Rank and file or above" },
  { value: "supervisory", label: "Supervisory or above" },
  { value: "managerial", label: "Managerial or above" },
  { value: "executive", label: "Executive" },
];
const WHO: Array<{ value: Approver["type"]; label: string }> = [
  { value: "direct_manager", label: "Their direct manager (or their named approver)" },
  { value: "n_level_manager", label: "A manager higher up" },
  { value: "department_head", label: "The head of their department" },
  { value: "manager_at_level", label: "The first manager up the line at a level" },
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
      <PageHeading
        info={<p>Who approves each kind of request, step by step. Open one to change it; the change applies to requests made after you publish it (requests already waiting keep their steps).</p>}
      >
        Approval workflows
      </PageHeading>
      <SubNav label="Approval workflows" current="steps" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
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
      <PageHeading
        info={<p>Steps run in order; a step whose condition is not met is skipped. Changes are saved as a new version when you publish.</p>}
        infoLabel={`About ${flowLabel(def.key)} approval`}
      >
        {flowLabel(def.key)} approval
      </PageHeading>
      <SubNav label="Approval workflows" current="" items={[{ key: "steps", label: "All workflows", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: `#/workflows/tree?key=${def.key}` }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <p className="muted">
        Version {d.data.version} ({statusLabel(d.data.status)}).
      </p>
      <Status message={done} />
      {steps.map((s, i) => {
        const simple = simpleCondition(s.condition, field?.name);
        const custom = s.condition && !simple;
        return (
          <Card key={`${s.id}-${i}`} title={`Step ${i + 1}`}>
            <div className="wf-step">
              <SelectField label="Who approves" value={s.approver.type} onChange={(v) => set(i, { approver: { type: v as Approver["type"], ...(v === "n_level_manager" ? { level: 2 } : {}), ...(v === "manager_at_level" ? { min_category: "supervisory" as const } : {}), ...(v === "role" ? { role: "hr_admin" } : {}), ...(v === "user" && people[0] ? { user_id: people[0].id } : {}) } })} options={WHO} />
              {s.approver.type === "n_level_manager" ? (
                <SelectField label="How far up" value={String(s.approver.level ?? 2)} onChange={(v) => set(i, { approver: { type: "n_level_manager", level: Number(v) } })} options={[2, 3, 4, 5].map((n) => ({ value: String(n), label: n === 2 ? "Their manager's manager" : `${n} levels up` }))} />
              ) : null}
              {s.approver.type === "manager_at_level" ? (
                <>
                  <SelectField
                    label="Level"
                    value={s.approver.min_category ?? "supervisory"}
                    onChange={(v) => set(i, { approver: { type: "manager_at_level", min_category: v as NonNullable<Approver["min_category"]>, ...(s.approver.min_rank !== undefined ? { min_rank: s.approver.min_rank } : {}) } })}
                    options={LEVEL_MIN}
                  />
                  <TextField
                    label="Level number at least (optional)"
                    value={s.approver.min_rank === undefined ? "" : String(s.approver.min_rank)}
                    onChange={(v) => {
                      const n = v.trim() === "" ? undefined : Number(v);
                      set(i, { approver: { type: "manager_at_level", min_category: s.approver.min_category ?? "supervisory", ...(n !== undefined && Number.isInteger(n) && n >= 0 ? { min_rank: n } : {}) } });
                    }}
                    inputMode="numeric"
                    hint="Within the same group, e.g. 3 for Supervisory 3 or above. A higher group always qualifies. Leave empty for any."
                  />
                </>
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
  position: number;
}
/** One employee's approvers in order, for every kind of request or one kind (D242). */
interface Chain {
  employeeId: string;
  workflowKey: string | null;
  approvers: string[];
}
const ORDINAL = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th"];
const MAX_APPROVERS = 10;

export function ApproversPage() {
  const list = useLoad(() => request<{ items: Override[] }>("GET", "/v1/workflows/approvers"), []);
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users").catch(() => ({ users: [] as UserRow[] })), []);
  const people = usePeople();
  const [employeeId, setEmployeeId] = useState("");
  const [workflowKey, setWorkflowKey] = useState("");
  const [chain, setChain] = useState<string[]>([""]);
  const [done, setDone] = useState<string | null>(null);
  const [remove, setRemove] = useState<Chain | null>(null);
  const act = useAction();
  // an account linked to an employee goes by the employee's current name: the account's own name can be older (for example after the
  // employee's name was corrected), and HR knows people by their employee record
  const empOfUser = useMemo(() => new Map(people.list.filter((p) => p.userId).map((p) => [p.userId!, p])), [people.list]);
  const nameOfUser = (u: UserRow) => {
    const e = empOfUser.get(u.id);
    return e ? `${e.firstName} ${e.lastName}` : u.displayName || u.email;
  };
  const userName = useMemo(() => new Map((users.data?.users ?? []).map((u) => [u.id, nameOfUser(u)])), [users.data, empOfUser]);
  const ownUser = people.list.find((p) => p.id === employeeId)?.userId ?? null;
  const active = (users.data?.users ?? []).filter((u) => u.status === "active" && u.id !== ownUser).sort((a, b) => nameOfUser(a).localeCompare(nameOfUser(b)));
  // the saved chains, one per employee and kind, people in order
  const chains = useMemo(() => {
    const m = new Map<string, Chain>();
    for (const o of [...(list.data?.items ?? [])].sort((a, b) => a.position - b.position)) {
      const k = `${o.employeeId}|${o.workflowKey ?? ""}`;
      const c = m.get(k) ?? { employeeId: o.employeeId, workflowKey: o.workflowKey, approvers: [] };
      c.approvers.push(o.approverUserId);
      m.set(k, c);
    }
    return [...m.values()].sort((a, b) => people.nameOf(a.employeeId).localeCompare(people.nameOf(b.employeeId)));
  }, [list.data, people]);
  /** Loads what is saved for this employee and kind into the form, or one empty place. */
  function load(emp: string, key: string) {
    const saved = chains.find((c) => c.employeeId === emp && (c.workflowKey ?? "") === key);
    setChain(saved ? [...saved.approvers] : [""]);
  }
  const filled = chain.filter(Boolean);
  const dupes = filled.length !== new Set(filled).size;
  const move = (i: number, d: -1 | 1) => {
    const next = [...chain];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setChain(next);
  };

  async function save() {
    const r = await act.run(() => request<{ ids: string[] }>("PUT", "/v1/workflows/approvers/chain", { employeeId, approverUserIds: filled, ...(workflowKey ? { workflowKey } : {}) }));
    if (r) {
      const names = filled.map((u) => userName.get(u) ?? "an approver");
      setDone(`${people.nameOf(employeeId)}'s ${workflowKey ? flowLabel(workflowKey).toLowerCase() : "requests"} now go to ${names.join(", then ")}${names.length > 1 ? ", one after the other" : ""}.`);
      setEmployeeId("");
      setWorkflowKey("");
      setChain([""]);
      list.reload();
    }
  }
  return (
    <>
      <PageHeading
        info={
          <p>
            By default a request goes to the person's manager (People &gt; employee &gt; Employment). Set approvers here and they approve instead, in the order you choose, wherever a step says “direct manager”: the
            2nd only sees the request after the 1st approves, and so on. Steps after that (for example HR) still follow. If an approver does not decide in time, it passes up their own reporting line.
          </p>
        }
      >
        Approver per employee
      </PageHeading>
      <SubNav label="Approval workflows" current="people" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <Status message={done} />
      <Card title="Set approvers, in order">
        <div className="wf-step">
          <EmployeePicker
            value={employeeId}
            onChange={(v) => {
              setEmployeeId(v);
              load(v, workflowKey);
            }}
            people={people.list}
          />
          <SelectField
            label="For"
            value={workflowKey}
            onChange={(v) => {
              setWorkflowKey(v);
              load(employeeId, v);
            }}
            options={[{ value: "", label: "Every kind of request" }, ...Object.entries(FLOW).map(([k, v]) => ({ value: k, label: `${v.label} only` }))]}
          />
          <ol className="chain-edit" aria-label="Approvers in order">
            {chain.map((u, i) => (
              <li key={i} className="chain-row">
                <span className="chain-no" aria-hidden="true">
                  {i + 1}
                </span>
                <SelectField
                  label={`${ORDINAL[i]} approver${i === 0 ? "" : ` (after the ${ORDINAL[i - 1]} approves)`}`}
                  value={u}
                  onChange={(v) => setChain(chain.map((x, j) => (j === i ? v : x)))}
                  options={active.map((x) => ({ value: x.id, label: `${nameOfUser(x)} (${x.email})` }))}
                  empty="Choose the approver"
                />
                <span className="chain-tools">
                  <button type="button" className="ib ib-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move the ${ORDINAL[i]} approver up`}>
                    ↑
                  </button>
                  <button type="button" className="ib ib-sm" onClick={() => move(i, 1)} disabled={i === chain.length - 1} aria-label={`Move the ${ORDINAL[i]} approver down`}>
                    ↓
                  </button>
                  <button type="button" className="ib ib-sm" onClick={() => setChain(chain.length === 1 ? [""] : chain.filter((_, j) => j !== i))} aria-label={`Remove the ${ORDINAL[i]} approver`}>
                    ×
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <div className="row">
            <button type="button" onClick={() => setChain([...chain, ""])} disabled={chain.length >= MAX_APPROVERS || chain.some((x) => !x)}>
              + Add another approver
            </button>
            <span className="muted">{chain.length >= MAX_APPROVERS ? `Up to ${MAX_APPROVERS}.` : "Each one sees the request only after the one above approves."}</span>
          </div>
          {dupes ? <p className="note note-error">The same person is in the list twice.</p> : null}
          <ErrorNote error={act.error} />
          <button type="button" className="primary" disabled={act.busy || !employeeId || filled.length === 0 || dupes} onClick={() => void save()}>
            Save approvers
          </button>
        </div>
      </Card>
      <Card title="Employees with their own approvers">
        {list.loading ? <Loading what="approvers" /> : <ErrorNote error={list.error} />}
        {list.data ? (
          chains.length === 0 ? (
            <p className="muted">Nobody yet: every request goes to the person's manager.</p>
          ) : (
            <DataTable caption="Approvers per employee">
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  <th scope="col">Approved by, in order</th>
                  <th scope="col">For</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {chains.map((c) => (
                  <tr key={`${c.employeeId}|${c.workflowKey ?? ""}`}>
                    <th scope="row">{people.nameOf(c.employeeId) || "Employee"}</th>
                    <td>
                      <ol className="chain-view">
                        {c.approvers.map((u, i) => (
                          <li key={u}>
                            <span className="chain-no sm" aria-hidden="true">
                              {i + 1}
                            </span>
                            {userName.get(u) ?? "A user"}
                          </li>
                        ))}
                      </ol>
                    </td>
                    <td>{c.workflowKey ? flowLabel(c.workflowKey) : "Every kind of request"}</td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="small"
                          onClick={() => {
                            setEmployeeId(c.employeeId);
                            setWorkflowKey(c.workflowKey ?? "");
                            setChain([...c.approvers]);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                          aria-label={`Change the approvers of ${people.nameOf(c.employeeId)}`}
                        >
                          Change
                        </button>
                        <IconAction icon="trash" tip="Remove" label={`Remove the approvers of ${people.nameOf(c.employeeId)}`} onClick={() => setRemove(c)} danger />
                      </div>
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
          title="Remove these approvers?"
          confirmLabel="Remove"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRemove(null)}
          onConfirm={async () => {
            const ok = await act.run(() => request("PUT", "/v1/workflows/approvers/chain", { employeeId: remove.employeeId, approverUserIds: [], ...(remove.workflowKey ? { workflowKey: remove.workflowKey } : {}) }));
            if (ok !== undefined) {
              setRemove(null);
              setDone(`${people.nameOf(remove.employeeId)}'s requests go to their manager again.`);
              list.reload();
            }
          }}
        >
          <p>{people.nameOf(remove.employeeId)}'s requests will go to their manager again. Requests already waiting keep their approvers.</p>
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

const VIA: Record<string, string> = { manager_at_level: "by level", named_instead: "covered by their own approvers", chain: "in this order, one after the other", named: "named approver", direct_manager: "manager", n_level_manager: "higher manager", department_head: "department head", role: "role", user: "named person", nobody: "nobody available: goes to HR" };

export function ApprovalTreePage({ initialKey }: { initialKey?: string }) {
  const [key, setKey] = useState(initialKey && FLOW[initialKey] ? initialKey : "leave_request");
  const map = useLoad(() => request<MapView>("GET", `/v1/workflows/approval-map/${key}`), [key]);
  const [q, setQ] = useState("");
  const [view, setView] = useState<"diagram" | "list">("diagram");
  const first = map.data?.steps[0];
  const shownPeople = (map.data?.people ?? []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));

  // the tree: step 1's approver at the top, the people they approve under them; later steps shown on each person
  const groups = useMemo(() => {
    const g = new Map<string, { approver: string; people: MapView["people"] }>();
    for (const p of map.data?.people ?? []) {
      if (q && !p.name.toLowerCase().includes(q.toLowerCase())) continue;
      const s = p.steps[0];
      const label = s && s.approvers.length > 0 ? s.approvers.map((a) => a.name).join(s.via === "chain" ? " → " : ", ") : "Nobody available (goes to HR)";
      const entry = g.get(label) ?? { approver: label, people: [] };
      entry.people.push(p);
      g.set(label, entry);
    }
    return [...g.values()].sort((a, b) => b.people.length - a.people.length || a.approver.localeCompare(b.approver));
  }, [map.data, q]);

  return (
    <>
      <PageHeading info={<p>Who approves whom, worked out exactly as a real request would be: named approvers first, then managers, department heads, roles and named people.</p>}>Approval tree</PageHeading>
      <SubNav label="Approval workflows" current="tree" items={[{ key: "steps", label: "Steps", href: "#/workflows" }, { key: "tree", label: "Approval tree", href: "#/workflows/tree" }, { key: "people", label: "Approver per employee", href: "#/workflows/approvers" }]} />
      <div className="wf-tools">
        <SelectField label="Request" value={key} onChange={setKey} options={Object.entries(FLOW).map(([k, v]) => ({ value: k, label: v.label }))} />
        <TextField label="Find a person" value={q} onChange={setQ} />
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === "diagram"} onClick={() => setView("diagram")}>
            Diagram
          </button>
          <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>
            List
          </button>
        </div>
      </div>
      {map.loading ? <Loading what="the approval tree" /> : <ErrorNote error={map.error} />}
      {map.data ? (
        <>
          <p className="muted">
            Steps (version {map.data.version}):{" "}
            {map.data.steps.map((s, i) => `${i + 1}. ${WHO.find((w) => w.value === s.approver.type)?.label.replace(" (or their named approver)", "") ?? s.approver.type}${s.condition ? ` (only when ${s.condition.replace("request.", "")})` : ""}`).join("  →  ")}
          </p>
          {view === "diagram" ? <ApprovalDiagram map={map.data} people={shownPeople} /> : null}
          {view === "list" ? (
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
                            <span key={s.stepId} className={`wf-chip${s.via === "named" || s.via === "chain" ? " named" : ""}${s.via === "nobody" ? " none" : ""}`}>
                              {i + 1}. {s.via === "chain" ? s.approvers.map((a) => a.name).join(" → ") : s.approvers.length ? s.approvers.slice(0, 3).map((a) => a.name).join(", ") + (s.approvers.length > 3 ? ` +${s.approvers.length - 3}` : "") : "—"}{" "}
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
          ) : null}
        </>
      ) : null}
    </>
  );
}

// ---- the approval tree as a diagram (D245) ----------------------------------------------------------------------------

/** One box in the diagram: an approver at one step. Under it, the approvers before them, and at the bottom the people who start there. */
interface TreeNode {
  key: string;
  label: string;
  step: number;
  /** Place within a chain step (D242): 1st, 2nd, ...; 0 when the step is not a chain. */
  sub: number;
  via: string;
  condition: string | null;
  children: Map<string, TreeNode>;
  people: MapView["people"];
}
const conditionWords = (c: string) => c.replace(/request\./g, "").replace(/>=/g, "at least").replace(/>/g, "more than").replace(/<=/g, "at most").replace(/</g, "less than").replace(/==/g, "is");

/**
 * Each person's approvers, last first, merged where they are the same: the final approver at the top, the person at the bottom. A
 * chain step (D242) is one box per person in it, in order.
 */
function buildTree(m: MapView, people: MapView["people"]): TreeNode[] {
  const roots = new Map<string, TreeNode>();
  for (const p of people) {
    const path: Array<Omit<TreeNode, "key" | "children" | "people">> = [];
    p.steps.forEach((s, i) => {
      const condition = m.steps[i]?.condition ?? null;
      // a level step their own approvers stand in for (D260) is not a box of its own
      if (s.via === "named_instead") return;
      if (s.via === "chain") s.approvers.forEach((a, j) => path.push({ label: a.name, step: i + 1, sub: j + 1, via: "chain", condition }));
      else path.push({ label: s.approvers.length ? s.approvers.map((a) => a.name).join(", ") : "Nobody available (goes to HR)", step: i + 1, sub: 0, via: s.via, condition });
    });
    let level = roots;
    let node: TreeNode | null = null;
    for (const box of [...path].reverse()) {
      const k = `${box.step}.${box.sub}|${box.label}|${box.condition ?? ""}`;
      let n = level.get(k);
      if (!n) {
        n = { ...box, key: (node ? `${node.key}/` : "") + k, children: new Map(), people: [] };
        level.set(k, n);
      }
      node = n;
      level = n.children;
    }
    if (node) node.people.push(p);
  }
  return [...roots.values()];
}
const countPeople = (n: TreeNode): number => n.people.length + [...n.children.values()].reduce((t, c) => t + countPeople(c), 0);

function PeopleChips({ people }: { people: MapView["people"] }) {
  const [all, setAll] = useState(false);
  const shown = all ? people : people.slice(0, 6);
  return (
    <div className="ad-people">
      <span className="ad-people-h">
        {people.length} {people.length === 1 ? "person starts here" : "people start here"}
      </span>
      <ul>
        {shown.map((p) => (
          <li key={p.employeeId}>{p.name}</li>
        ))}
      </ul>
      {people.length > 6 ? (
        <button type="button" className="linkish" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `+${people.length - 6} more`}
        </button>
      ) : null}
    </div>
  );
}

function TreeBranch({ node }: { node: TreeNode }) {
  const kids = [...node.children.values()].sort((a, b) => countPeople(b) - countPeople(a));
  return (
    <li>
      <div className={`ad-node ad-s${Math.min(node.step, 5)}${node.condition ? " ad-cond" : ""}${node.via === "nobody" ? " ad-none" : ""}`}>
        <span className="ad-step">
          Step {node.step}
          {node.sub ? ` · ${ORDINAL[node.sub - 1] ?? node.sub}` : ""}
        </span>
        <strong>{node.label}</strong>
        <span className="ad-via">
          {VIA_SHORT[node.via] ?? node.via}
          {node.condition ? ` · only when ${conditionWords(node.condition)}` : ""}
        </span>
      </div>
      {kids.length > 0 || node.people.length > 0 ? (
        <ul>
          {kids.map((c) => (
            <TreeBranch key={c.key} node={c} />
          ))}
          {node.people.length > 0 ? (
            <li className="ad-leaf">
              <PeopleChips people={node.people} />
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
const VIA_SHORT: Record<string, string> = { manager_at_level: "by level", named_instead: "covered by their own approvers", chain: "set for the person", named: "named approver", direct_manager: "their manager", n_level_manager: "higher manager", department_head: "department head", role: "by role", user: "named person", nobody: "nobody available" };

/** The diagram: one tree per final approver, side by side, scrolling sideways when wide. */
function ApprovalDiagram({ map, people }: { map: MapView; people: MapView["people"] }) {
  const trees = buildTree(map, people).sort((a, b) => countPeople(b) - countPeople(a));
  if (people.length === 0) return <p className="muted">Nobody matches.</p>;
  return (
    <div className="ad-wrap" tabIndex={0} role="region" aria-label="Approval diagram. Read from the bottom up: a request starts with the person and goes up one box at a time.">
      <p className="ad-legend">
        <span>Read from the bottom up: a request starts with the person and goes up one box at a time.</span>
        <span className="ad-key">
          <i className="ad-s1" /> step 1 <i className="ad-s2" /> step 2 <i className="ad-s3" /> step 3+ <i className="ad-cond-key" /> only sometimes
        </span>
      </p>
      <div className="ad-forest">
        {trees.map((t) => (
          <ul key={t.key} className="ad-tree">
            <TreeBranch node={t} />
          </ul>
        ))}
      </div>
    </div>
  );
}
