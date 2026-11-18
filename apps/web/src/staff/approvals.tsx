import { useEffect, useMemo, useState } from "react";
import { request, type DirectoryItem, type LeaveRequest, type Task } from "../api";
import { Dialog, SubNav, statusLabel } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, messageOf, PageHeading, Status, useLoad } from "../ui";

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
interface InstanceView {
  id: string;
  status: string;
  definitionKey: string;
  definitionVersion: number;
  entityType: string;
  steps: Array<{ key: string; position: number; status: string; skipReason: string | null; dueAt: string | null; escalationLevel: number }>;
  tasks: Array<{ id: string; stepKey: string; status: string; source: string }>;
  actions: Array<{ action: string; stepKey: string | null; reason: string | null; occurredAt: string; details?: Record<string, unknown> }>;
}

export const FLOW_LABEL: Record<string, string> = {
  leave_request: "Leave request",
  overtime_request: "Overtime request",
  attendance_correction: "Punch correction",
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
    return { leave, overtime, corrections };
  }, [tasks.data]);
  const [comment, setComment] = useState<Record<string, string>>({});
  const [need, setNeed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [open, setOpen] = useState<Task | null>(null);
  // opened from an e-mail's "Review and approve" button (D194): show that request, or say it no longer waits for this person
  const [linkNote, setLinkNote] = useState<string | null>(null);
  useEffect(() => {
    if (!instance || !tasks.data) return;
    const hit = tasks.data.tasks.find((t) => t.instanceId === instance);
    if (hit) setOpen(hit);
    else setLinkNote("The request in that e-mail is no longer waiting for your decision: it was already decided, withdrawn, or passed to someone else.");
  }, [instance, tasks.data]);
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);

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

  const describe = (t: Task): { title: string; lines: string[] } => {
    const d = details.data;
    if (t.entityType === "leave_request" && d?.leave[t.entityId]) {
      const r = d.leave[t.entityId]!;
      return { title: `${name.get(r.employeeId) ?? "A team member"}: ${r.leaveType} leave`, lines: [`${fmtRange(r.startDate, r.endDate)}, ${r.days} ${Number(r.days) === 1 ? "day" : "days"}`, ...(r.reason ? [`Reason: ${r.reason}`] : [])] };
    }
    if (t.entityType === "overtime_request" && d?.overtime[t.entityId]) {
      const o = d.overtime[t.entityId]!;
      return { title: `${name.get(o.employeeId) ?? "A team member"}: overtime`, lines: [`${fmtDate(o.workDate)}, ${o.minutes} minutes`, ...(o.reason ? [`Reason: ${o.reason}`] : [])] };
    }
    if (t.entityType === "attendance_correction" && d?.corrections[t.entityId]) {
      const c = d.corrections[t.entityId]!;
      const at = new Date(c.correctedAt).toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" });
      return { title: `${name.get(c.employeeId) ?? "A team member"}: punch correction`, lines: [`${fmtDate(c.workDate)}, time ${c.direction === "in" ? "in" : "out"} set to ${at}`, `Reason: ${c.reason}`] };
    }
    return { title: flowName(t.definitionKey), lines: ["Open the details to see where this request is."] };
  };

  return (
    <>
      <PageHeading>Approvals</PageHeading>
      <ErrorNote error={error ?? tasks.error} />
      <Status message={done} />
      <Status message={linkNote} />
      {tasks.loading ? <Loading what="requests" /> : null}
      {tasks.data && tasks.data.tasks.length === 0 ? <p className="muted">Nothing is waiting for you.</p> : null}
      <ul className="plain cards">
        {tasks.data?.tasks.map((t) => {
          const { title, lines } = describe(t);
          return (
            <li key={t.taskId} className="card">
              <h2 className="h3">{title}</h2>
              <p className="muted">{flowName(t.definitionKey)}</p>
              {lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
              {t.dueAt ? <p className="muted">Please decide by {fmtDate(t.dueAt)}.</p> : null}
              <Field label="Comment (optional for approval, needed to decline)" error={need === t.taskId ? "Give a reason to decline." : null}>
                {(p) => <input {...p} value={comment[t.taskId] ?? ""} onChange={(e) => setComment({ ...comment, [t.taskId]: e.target.value })} maxLength={300} />}
              </Field>
              <div className="row">
                <button type="button" className="primary" onClick={() => void decide(t, "approve")} aria-label={`Approve: ${title}`}>
                  Approve
                </button>
                <button type="button" onClick={() => void decide(t, "reject")} aria-label={`Decline: ${title}`}>
                  Decline
                </button>
                <button type="button" onClick={() => setOpen(t)} aria-label={`Details of ${title}`}>
                  Details
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {open ? <DetailsDialog task={open} title={describe(open).title} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function DetailsDialog({ task, title, onClose }: { task: Task; title: string; onClose: () => void }) {
  const inst = useLoad(() => request<InstanceView>("GET", `/v1/workflows/instances/${task.instanceId}`), [task.instanceId]);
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
                <th scope="col">State</th>
                <th scope="col">Due</th>
              </tr>
            </thead>
            <tbody>
              {inst.data.steps.map((s) => (
                <tr key={s.key}>
                  <th scope="row">{s.key}</th>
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
      <PageHeading>Approval workflows</PageHeading>
      <p className="muted">How each kind of request is approved. This is a read-only view: definitions are changed through the API by someone who manages workflows, and a published version never changes.</p>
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
                <td>{statusLabel(d.status)}</td>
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
