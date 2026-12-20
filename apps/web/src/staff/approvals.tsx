import { useCallback, useEffect, useMemo, useState } from "react";
import { leaveAmount, request, type DirectoryItem, type LeaveFile, type LeaveRequest, type Task } from "../api";
import { Dialog, SubNav, statusLabel, StatusPill } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, messageOf, PageHeading, Status, todayIso, useLoad } from "../ui";
import { Icon } from "../icons";
import { LeaveFileChips } from "../leavefiles";
import { hhmm } from "../ops";
import { DecidedList } from "./decided";
import { ApproveAll } from "./approve-all";
import { ApproverList, liveSteps, loadInstance, stepLine } from "../approvers";
import { loadScheduleChanges, scheduleWhat, type ScheduleChange, type ShiftLite } from "../schedule";

const KIND_TONE: Record<string, string> = { leave: "pill-info", overtime: "pill-warn", correction: "pill-muted", schedule: "pill-ok", other: "pill-accent" };

// 13b-2: the approvals inbox for every kind of request (leave, overtime, punch corrections, and any flow added later), and a read-only
// viewer for the approval workflow definitions. A decision is made by the workflow engine, which refuses the requester, anyone not
// assigned to the step, and anyone on a request they may not see: the screen only shows the buttons.

interface Overtime {
  id: string;
  employeeId: string;
  workDate: string;
  minutes: number;
  reason: string | null;
}
interface Correction {
  id: string;
  employeeId: string;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
}
export const FLOW_LABEL: Record<string, string> = {
  leave_request: "Leave request",
  overtime_request: "Overtime request",
  attendance_correction: "Punch correction",
  schedule_change: "Schedule change",
};
const flowName = (key: string) => FLOW_LABEL[key] ?? statusLabel(key);

export function ApprovalsInboxPage({ instance }: { instance?: string | null } = {}) {
  const tasks = useLoad(() => request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks"), []);
  const people = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200"), []);
  const details = useLoad(async () => {
    const t = tasks.data?.tasks ?? [];
    const leave: Record<string, LeaveRequest> = {};
    for (const x of t.filter((k) => k.entityType === "leave_request")) {
      try {
        leave[x.entityId] = await request<LeaveRequest>("GET", `/v1/leave/requests/${x.entityId}`);
      } catch {
        /* shown without detail */
      }
    }
    const overtime: Record<string, Overtime> = {};
    if (t.some((k) => k.entityType === "overtime_request")) {
      try {
        for (const o of (await request<{ items: Overtime[] }>("GET", "/v1/attendance/overtime")).items) overtime[o.id] = o;
      } catch {
        /* shown without detail */
      }
    }
    const corrections: Record<string, Correction> = {};
    if (t.some((k) => k.entityType === "attendance_correction")) {
      try {
        for (const c of (await request<{ items: Correction[] }>("GET", "/v1/attendance/corrections")).items) corrections[c.id] = c;
      } catch {
        /* shown without detail */
      }
    }
    const schedule = t.some((k) => k.entityType === "schedule_change_request") ? await loadScheduleChanges() : { changes: {} as Record<string, ScheduleChange>, shifts: new Map<string, ShiftLite>() };
    return { leave, overtime, corrections, schedule };
  }, [tasks.data]);
  const [comment, setComment] = useState<Record<string, string>>({});
  const [need, setNeed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [open, setOpen] = useState<Task | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // opened from an e-mail's "Review and approve" button (D194): select that request, or say it no longer waits for this person
  const [linkNote, setLinkNote] = useState<string | null>(null);
  useEffect(() => {
    if (!instance || !tasks.data) return;
    const hit = tasks.data.tasks.find((t) => t.instanceId === instance);
    if (hit) setPicked(hit.taskId);
    else setLinkNote("The request in that e-mail is no longer waiting for your decision: it was already decided, withdrawn, or passed to someone else.");
  }, [instance, tasks.data]);
  const [kind, setKind] = useState("all");
  const [q, setQ] = useState("");
  const [person, setPerson] = useState("");
  const [dueWhen, setDueWhen] = useState("");
  const [sortBy, setSortBy] = useState("due");
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);
  // "Waiting" (decide now) or "Decided by me" (what you decided, and changing your mind while the day is ahead, D223)
  const [view, setView] = useState<"waiting" | "decided">("waiting");
  const nameOf = useCallback((id: string) => name.get(id), [name]);

  async function decide(t: Task, verb: "approve" | "reject") {
    setError(null);
    setDone(null);
    setNeed(null);
    const text = comment[t.taskId]?.trim();
    if (verb === "reject" && !text) {
      setNeed(t.taskId);
      return;
    }
    try {
      await request("POST", `/v1/workflows/instances/${t.instanceId}/${verb}`, verb === "approve" ? { ...(text ? { comment: text } : {}) } : { reason: text });
      setDone(verb === "approve" ? "Approved." : "Declined.");
      tasks.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const describe = (t: Task): { who: string; kind: string; title: string; what: string; reason: string | null; lines: string[]; files?: LeaveFile[] } => {
    const d = details.data;
    if (t.entityType === "leave_request" && d?.leave[t.entityId]) {
      const r = d.leave[t.entityId]!;
      const who = name.get(r.employeeId) ?? "A team member";
      const what = `${fmtRange(r.startDate, r.endDate)}, ${leaveAmount(r.days, r.unit)}${r.startTime && r.endTime ? `, ${r.startTime} to ${r.endTime}` : ""}${r.filedLate ? ` · filed late (${r.lateDays ?? 0} day${r.lateDays === 1 ? "" : "s"} after it began)` : ""}`;
      return { who, kind: "leave", title: `${who}: ${r.leaveType} leave`, what: `${r.leaveType} leave · ${what}`, reason: r.reason ?? null, lines: [what], ...(r.attachments?.length ? { files: r.attachments } : {}) };
    }
    if (t.entityType === "overtime_request" && d?.overtime[t.entityId]) {
      const o = d.overtime[t.entityId]!;
      const who = name.get(o.employeeId) ?? "A team member";
      const what = `${fmtDate(o.workDate)}, ${o.minutes} minutes`;
      return { who, kind: "overtime", title: `${who}: overtime`, what: `Overtime · ${what}`, reason: o.reason, lines: [what] };
    }
    if (t.entityType === "attendance_correction" && d?.corrections[t.entityId]) {
      const c = d.corrections[t.entityId]!;
      const who = name.get(c.employeeId) ?? "A team member";
      const at = hhmm(c.correctedAt);
      const what = `${fmtDate(c.workDate)}, time ${c.direction === "in" ? "in" : "out"} set to ${at}`;
      return { who, kind: "correction", title: `${who}: punch correction`, what: `Punch correction · ${what}`, reason: c.reason, lines: [what] };
    }
    if (t.entityType === "schedule_change_request" && d?.schedule.changes[t.entityId]) {
      const c = d.schedule.changes[t.entityId]!;
      const who = name.get(c.employeeId) ?? "A team member";
      const what = scheduleWhat(c, d.schedule.shifts);
      return { who, kind: "schedule", title: `${who}: schedule change`, what: `Schedule change · ${what}`, reason: c.reason, lines: [what] };
    }
    return { who: flowName(t.definitionKey), kind: "other", title: flowName(t.definitionKey), what: "Open the details to see where this request is.", reason: null, lines: ["Open the details to see where this request is."] };
  };

  // concept 03: a list of requests on the left (filter chips by kind), the chosen request on the right with its decision
  const today = todayIso();
  const all = tasks.data?.tasks ?? [];
  const due = (t: Task) => {
    const day = t.dueAt ? t.dueAt.slice(0, 10) : null;
    if (!day) return null;
    return day < today ? { cls: "bad", w: 100, text: "Overdue" } : day === today ? { cls: "warn", w: 75, text: "Due today" } : { cls: "ok", w: 30, text: `Due ${fmtDate(day)}` };
  };
  // filters on top of the kind chips: words (name, request, reason), one person, when it is due, and the order
  const needle = q.trim().toLowerCase();
  const dueClass = (t: Task) => due(t)?.cls ?? "none";
  const passes = (t: Task) => {
    const x = describe(t);
    if (needle && !`${x.who} ${x.what} ${x.reason ?? ""} ${flowName(t.definitionKey)}`.toLowerCase().includes(needle)) return false;
    if (person && x.who !== person) return false;
    if (dueWhen === "overdue" && dueClass(t) !== "bad") return false;
    if (dueWhen === "today" && dueClass(t) !== "warn") return false;
    if (dueWhen === "later" && dueClass(t) !== "ok") return false;
    if (dueWhen === "none" && dueClass(t) !== "none") return false;
    return true;
  };
  const dueKey = (t: Task) => t.dueAt ?? "9999";
  const order = (a: Task, b: Task) =>
    sortBy === "due_late" ? dueKey(b).localeCompare(dueKey(a)) : sortBy === "name" ? describe(a).who.localeCompare(describe(b).who) || dueKey(a).localeCompare(dueKey(b)) : dueKey(a).localeCompare(dueKey(b));
  const matching = all.filter(passes);
  const shown = matching.filter((t) => kind === "all" || describe(t).kind === kind).sort(order);
  const sel = shown.find((t) => t.taskId === picked) ?? shown[0];
  const people_ = [...new Set(all.map((t) => describe(t).who))].sort((a, b) => a.localeCompare(b));
  const narrowed = needle !== "" || person !== "" || dueWhen !== "" || kind !== "all";
  const clearFilters = () => {
    setQ("");
    setPerson("");
    setDueWhen("");
    setKind("all");
  };
  const overdue = all.filter((t) => due(t)?.cls === "bad").length;
  const dueToday = all.filter((t) => due(t)?.cls === "warn").length;
  const kinds = ["leave", "overtime", "correction", "schedule", "other"].filter((k) => all.some((t) => describe(t).kind === k));
  const ini = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

  return (
    <>
      <div className="ph">
        <div>
          <PageHeading>Approvals</PageHeading>
          <p className="muted">{tasks.data ? `${all.length} waiting${overdue ? ` · ${overdue} overdue` : ""}${dueToday ? ` · ${dueToday} due today` : ""}` : "Requests that need your decision"}</p>
        </div>
        {view === "waiting" && shown.length > 1 ? <ApproveAll tasks={shown} label={narrowed ? "Approve all shown" : "Approve all"} onDone={() => tasks.reload()} /> : null}
        <div className="seg" role="group" aria-label="Show requests">
          <button type="button" aria-pressed={view === "waiting"} onClick={() => setView("waiting")}>
            Waiting{tasks.data ? ` (${all.length})` : ""}
          </button>
          <button type="button" aria-pressed={view === "decided"} onClick={() => setView("decided")}>
            Decided by me
          </button>
        </div>
      </div>
      {view === "decided" ? <DecidedList nameOf={nameOf} /> : (
      <>
      <ErrorNote error={error ?? tasks.error} />
      <Status message={done} />
      <Status message={linkNote} />
      {tasks.loading ? <Loading what="requests" /> : null}
      {tasks.data && all.length === 0 ? (
        <section className="card">
          <div className="empty">
            <span className="empty-ic" aria-hidden="true">
              <Icon name="inbox" />
            </span>
            <h2>You're all caught up</h2>
            <p className="muted">Nothing is waiting for you. New requests appear here and in your notifications.</p>
          </div>
        </section>
      ) : null}
      {all.length > 0 ? (
        <div className="split">
          <section className="card flush" aria-label="Requests">
            <div className="lp-h">
              <div className="chips" role="group" aria-label="Kind of request">
                {["all", ...kinds].map((k) => (
                  <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
                    {k === "all" ? "All" : statusLabel(k)} <span className="chip-n">{k === "all" ? matching.length : matching.filter((t) => describe(t).kind === k).length}</span>
                  </button>
                ))}
              </div>
              <div className="ap-filters" role="group" aria-label="Filter requests">
                <label className="ap-search">
                  <span className="sr-only">Search requests</span>
                  <Icon name="search" />
                  <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, request or reason" />
                </label>
                <label>
                  <span className="sr-only">Person</span>
                  <select value={person} onChange={(e) => setPerson(e.target.value)}>
                    <option value="">Everyone</option>
                    {people_.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="sr-only">Due</span>
                  <select value={dueWhen} onChange={(e) => setDueWhen(e.target.value)}>
                    <option value="">Any due</option>
                    <option value="overdue">Overdue</option>
                    <option value="today">Due today</option>
                    <option value="later">Due later</option>
                    <option value="none">No due date</option>
                  </select>
                </label>
                <label>
                  <span className="sr-only">Sort</span>
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                    <option value="due">Soonest</option>
                    <option value="due_late">Latest</option>
                    <option value="name">Name A–Z</option>
                  </select>
                </label>
              </div>
              <p className="ap-count muted sm" aria-live="polite">
                {narrowed ? (
                  <>
                    {`Showing ${shown.length} of ${all.length}`}
                    <button type="button" className="linkish" onClick={clearFilters}>
                      Clear filters
                    </button>
                  </>
                ) : null}
              </p>
            </div>
            {shown.length === 0 ? <p className="muted ap-none">No requests match these filters.</p> : null}
            <ul className="ap-list">
              {shown.map((t) => {
                const x = describe(t);
                const s = due(t);
                return (
                  <li key={t.taskId}>
                    <button type="button" className="ap-it" aria-pressed={sel?.taskId === t.taskId} onClick={() => { setPicked(t.taskId); setNeed(null); }}>
                      <span className="av" aria-hidden="true">
                        {ini(x.who) || "?"}
                      </span>
                      <span className="ap-b">
                        <strong>{x.who}</strong>
                        <span className="muted sm">{x.what}</span>
                        {x.reason ? <span className="muted sm ap-note">“{x.reason}”</span> : null}
                        {x.files?.length ? <span className="muted sm">{x.files.length === 1 ? "1 file attached" : `${x.files.length} files attached`}</span> : null}
                        <span className="ap-tags">
                          <span className={`pill ${KIND_TONE[x.kind] ?? "pill-muted"}`}>{statusLabel(x.kind)}</span>
                          {s ? <span className={`sla ${s.cls}`}>{s.text}</span> : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          {sel ? (
            (() => {
              const x = describe(sel);
              const s = due(sel);
              return (
                <section className="card detail" aria-labelledby="ap-detail-h">
                  <div className="dt-h">
                    <span className="av av-lg" aria-hidden="true">
                      {ini(x.who) || "?"}
                    </span>
                    <div>
                      <h2 id="ap-detail-h">{x.title}</h2>
                      <p className="muted">{flowName(sel.definitionKey)}</p>
                    </div>
                    <span className={`pill ${KIND_TONE[x.kind] ?? "pill-muted"}`}>{statusLabel(x.kind)}</span>
                  </div>
                  {s ? (
                    <div className={`dt-sla ${s.cls}`}>
                      <Icon name={s.cls === "bad" ? "alert" : "clock"} />
                      <span>{s.cls === "bad" ? `Overdue: the decision was due ${fmtDate(sel.dueAt!)}` : `Please decide by ${fmtDate(sel.dueAt!)}`}</span>
                    </div>
                  ) : null}
                  <dl className="facts">
                    {x.lines.map((l) => (
                      <div key={l}>
                        <dt>Request</dt>
                        <dd>{l}</dd>
                      </div>
                    ))}
                    <div>
                      <dt>Kind</dt>
                      <dd>{flowName(sel.definitionKey)}</dd>
                    </div>
                  </dl>
                  {x.reason ? (
                    <div className="quote">
                      <p className="muted sm">Reason given</p>
                      <p>{x.reason}</p>
                    </div>
                  ) : null}
                  {x.files?.length ? (
                    <div className="quote">
                      <p className="muted sm">Files attached</p>
                      <LeaveFileChips files={x.files} />
                    </div>
                  ) : null}
                  <ApprovalTrail key={sel.instanceId} instanceId={sel.instanceId} myStep={sel.stepKey} />
                  <Field label="Comment (optional for approval, needed to decline)" error={need === sel.taskId ? "Give a reason to decline." : null}>
                    {(p) => <textarea {...p} rows={2} value={comment[sel.taskId] ?? ""} onChange={(e) => setComment({ ...comment, [sel.taskId]: e.target.value })} maxLength={300} />}
                  </Field>
                  <div className="dt-a">
                    <button type="button" className="ghost tw:mr-auto" onClick={() => setOpen(sel)} aria-label={`Details of ${x.title}`}>
                      Details
                    </button>
                    <button type="button" onClick={() => void decide(sel, "reject")} aria-label={`Decline: ${x.title}`}>
                      Decline
                    </button>
                    <button type="button" className="primary" onClick={() => void decide(sel, "approve")} aria-label={`Approve: ${x.title}`}>
                      <Icon name="check" />
                      Approve
                    </button>
                  </div>
                </section>
              );
            })()
          ) : (
            <section className="card detail">
              <p className="muted">No request of this kind is waiting.</p>
            </section>
          )}
        </div>
      ) : null}
      {open ? <DetailsDialog task={open} title={describe(open).title} onClose={() => setOpen(null)} /> : null}
      </>
      )}
    </>
  );
}

/** Every approver of the request in order: who already approved, who it waits for now, and who still has to approve after (D264). */
function ApprovalTrail({ instanceId, myStep }: { instanceId: string; myStep: string }) {
  const inst = useLoad(() => loadInstance(instanceId), [instanceId]);
  if (inst.error) return null; // the request itself is still shown; this list is extra
  const steps = inst.data ? liveSteps(inst.data) : [];
  const after = steps.filter((s) => s.status === "waiting").length;
  return (
    <section className="ap-trail" aria-labelledby={`trail-${instanceId}`}>
      <p id={`trail-${instanceId}`} className="muted sm">
        Approvers{steps.length > 0 ? ` (${steps.length})` : ""}
        {after > 0 ? ` · ${after} more after this step` : steps.length > 0 ? " · this is the last approval" : ""}
      </p>
      {inst.loading && !inst.data ? <Loading what="the approvers" /> : null}
      {inst.data ? <ApproverList instanceId={instanceId} myStep={myStep} data={inst.data} /> : null}
    </section>
  );
}

function DetailsDialog({ task, title, onClose }: { task: Task; title: string; onClose: () => void }) {
  const inst = useLoad(() => loadInstance(task.instanceId), [task.instanceId]);
  return (
    <Dialog title={`Request details: ${title}`} onClose={onClose}>
      {inst.loading ? <Loading what="the request" /> : <ErrorNote error={inst.error} />}
      {inst.data ? (
        <>
          <p>
            {flowName(inst.data.definitionKey)} (version {inst.data.definitionVersion}), now <strong>{statusLabel(inst.data.status)}</strong>.
          </p>
          <DataTable caption="Steps of this request">
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Approver</th>
                <th scope="col">State</th>
                <th scope="col">Due</th>
              </tr>
            </thead>
            <tbody>
              {inst.data.steps.map((s) => (
                <tr key={s.key}>
                  <th scope="row">{s.key}</th>
                  <td>{stepLine(s, s.status === "active" && s.key === task.stepKey).who}</td>
                  <td>
                    {statusLabel(s.status)}
                    {s.skipReason ? ` (${statusLabel(s.skipReason)})` : ""}
                  </td>
                  <td>{s.dueAt ? fmtDate(s.dueAt) : ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <DataTable caption="What has happened to this request">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">What</th>
                <th scope="col">Step</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {inst.data.actions.map((a, i) => (
                <tr key={i}>
                  <td>{fmtDate(a.occurredAt)}</td>
                  <td>{statusLabel(a.action)}</td>
                  <td>{a.stepKey ?? ""}</td>
                  <td>{a.reason ? statusLabel(a.reason) : ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
      <button type="button" className="primary" onClick={onClose}>
        Close
      </button>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Workflow definitions (read only)
// ---------------------------------------------------------------------------------------------------------------------

interface DefinitionRow {
  id: string;
  key: string;
  version: number;
  status: string;
}
interface StepDef {
  id: string;
  approver?: { type?: string; [k: string]: unknown };
  sla_hours?: number;
  on_timeout?: string;
  condition?: string;
  parallel_group?: string;
}
interface DefinitionView extends DefinitionRow {
  definition: { key: string; steps?: StepDef[]; on_approve?: string; on_reject?: string; [k: string]: unknown };
}

const APPROVER: Record<string, string> = { direct_manager: "Direct manager", department_head: "Head of the department", role: "A role", user: "A named person", skip_level_manager: "The manager's manager" };
const approverText = (a: StepDef["approver"]): string => {
  if (!a?.type) return "Not set";
  const base = APPROVER[a.type] ?? statusLabel(a.type);
  const extra = Object.entries(a).filter(([k]) => k !== "type").map(([k, v]) => `${k}: ${String(v)}`).join(", ");
  return extra ? `${base} (${extra})` : base;
};

export function WorkflowsPage() {
  const defs = useLoad(() => request<{ definitions: DefinitionRow[] }>("GET", "/v1/workflows/definitions"), []);
  return (
    <>
      <PageHeading
        info={<p>How each kind of request is approved. This is a read-only view: definitions are changed through the API by someone who manages workflows, and a published version never changes.</p>}
      >
        Approval workflows
      </PageHeading>
      {defs.loading ? <Loading what="workflows" /> : <ErrorNote error={defs.error} />}
      {defs.data ? (
        <DataTable caption="Approval workflow definitions">
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col">Version</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {defs.data.definitions.map((d) => (
              <tr key={d.id}>
                <th scope="row">
                  <a href={`#/workflows/${d.id}`}>{flowName(d.key)}</a>
                </th>
                <td>{d.version}</td>
                <td><StatusPill status={d.status} /></td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
    </>
  );
}

export function WorkflowViewPage({ id }: { id: string }) {
  const d = useLoad(() => request<DefinitionView>("GET", `/v1/workflows/definitions/${id}`), [id]);
  const steps = d.data?.definition.steps ?? [];
  return (
    <>
      <PageHeading>{d.data ? flowName(d.data.key) : "Workflow"}</PageHeading>
      <SubNav label="Workflow views" items={[{ key: "all", label: "All workflows", href: "#/workflows" }]} current="" />
      {d.loading ? <Loading what="the workflow" /> : <ErrorNote error={d.error} />}
      {d.data ? (
        <>
          <p>
            Version {d.data.version}, {statusLabel(d.data.status)}.
          </p>
          <Card title="Steps, in order">
            <DataTable caption="Approval steps">
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col">Who decides</th>
                  <th scope="col">Time allowed</th>
                  <th scope="col">If time runs out</th>
                  <th scope="col">Only when</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">{s.id}</th>
                    <td>{approverText(s.approver)}</td>
                    <td>{s.sla_hours ? `${s.sla_hours} hours` : "No limit"}</td>
                    <td>{s.on_timeout ? statusLabel(s.on_timeout) : ""}</td>
                    <td>{s.condition ?? "Always"}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            <p>
              When approved: {d.data.definition.on_approve ? statusLabel(d.data.definition.on_approve) : "nothing further"}. When declined: {d.data.definition.on_reject ? statusLabel(d.data.definition.on_reject) : "nothing further"}.
            </p>
          </Card>
        </>
      ) : null}
    </>
  );
}
