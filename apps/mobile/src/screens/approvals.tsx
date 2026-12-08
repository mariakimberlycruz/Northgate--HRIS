import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { download, leaveAmount, request, type Correction, type LeaveFile, type LeaveRequest, type Overtime, type Task } from "../lib/api";
import { fmtDate, fmtRange, fmtTime, mins, statusLabel, todayIso } from "../lib/format";
import { go } from "../lib/nav";
import { Avatar, Badge, Body, Button, Card, Empty, ErrorNote, Facts, FormSheet, Item, List, LoadState, Note, Segments, Sheet, Split, T, TextField, useAction, useLoad, buzz, type Tone } from "../ui/kit";
import { Intro } from "../ui/intro";
import { useLayout, useTheme } from "../ui/theme";
import { useDirectoryNames } from "../ui/shared";
import { invalidateQueue } from "../ui/shell";
import { ApproverList, ApproverSummary, loadInstance } from "../ui/approvers";

// The approvals queue for every kind of request (leave, overtime, punch corrections, and any flow added later), and a read-only viewer
// of the approval workflow definitions. The workflow engine decides who may decide: the screen only shows the buttons.

export const FLOW_LABEL: Record<string, string> = { leave_request: "Leave request", overtime_request: "Overtime request", attendance_correction: "Punch correction", schedule_change: "Schedule change" };
const flowName = (key: string) => FLOW_LABEL[key] ?? statusLabel(key);
const KIND: Record<string, { text: string; tone: Tone }> = { leave_request: { text: "Leave", tone: "info" }, overtime_request: { text: "Overtime", tone: "warn" }, attendance_correction: { text: "Correction", tone: "info" }, schedule_change_request: { text: "Schedule", tone: "info" } };
type Filter = "all" | "leave_request" | "overtime_request" | "attendance_correction" | "schedule_change_request";

export interface Described {
  task: Task;
  who: string;
  title: string;
  lines: string[];
  /** Files attached to a leave request (D322). */
  files?: LeaveFile[];
  due: "today" | "overdue" | null;
}

/** Loads the queue and the details behind each task, and describes each in words. */
export function useQueue() {
  const tasks = useLoad(() => request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks"), []);
  const name = useDirectoryNames();
  const details = useLoad(async () => {
    const t = tasks.data?.tasks ?? [];
    const leave: Record<string, LeaveRequest> = {};
    await Promise.all(
      t.filter((k) => k.entityType === "leave_request").map(async (x) => {
        try {
          leave[x.entityId] = await request<LeaveRequest>("GET", `/v1/leave/requests/${x.entityId}`);
        } catch {
          /* shown without detail */
        }
      }),
    );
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
  const today = todayIso();
  const describe = (t: Task): Described => {
    const d = details.data;
    const due = t.dueAt ? (t.dueAt.slice(0, 10) < today ? "overdue" : t.dueAt.slice(0, 10) === today ? "today" : null) : null;
    if (t.entityType === "leave_request" && d?.leave[t.entityId]) {
      const r = d.leave[t.entityId]!;
      const who = name(r.employeeId) || "A team member";
      return { task: t, who, title: who, lines: [`${r.leaveType} · ${fmtRange(r.startDate, r.endDate)}${r.startTime && r.endTime ? `, ${r.startTime} to ${r.endTime}` : ""} · ${leaveAmount(r.days, r.unit)}`, ...(r.reason ? [`Reason: ${r.reason}`] : [])], ...(r.attachments?.length ? { files: r.attachments } : {}), due };
    }
    if (t.entityType === "overtime_request" && d?.overtime[t.entityId]) {
      const o = d.overtime[t.entityId]!;
      const who = name(o.employeeId) || "A team member";
      return { task: t, who, title: who, lines: [`${fmtDate(o.workDate)} · ${mins(o.minutes)}${o.creditAs === "offset" ? " · as offset hours, not paid" : ""}`, ...(o.reason ? [`Reason: ${o.reason}`] : [])], due };
    }
    if (t.entityType === "attendance_correction" && d?.corrections[t.entityId]) {
      const c = d.corrections[t.entityId]!;
      const who = name(c.employeeId) || "A team member";
      return { task: t, who, title: who, lines: [`Time ${c.direction === "in" ? "in" : "out"} set to ${fmtTime(c.correctedAt)} · ${fmtDate(c.workDate)}`, `Reason: ${c.reason}`], due };
    }
    return { task: t, who: "", title: flowName(t.definitionKey), lines: ["Open the details to see where this request is."], due };
  };
  return { tasks, details, describe, reload: () => { invalidateQueue(); tasks.reload(); } };
}

/** One request with Approve and Decline (decline asks for the reason). */
export function QueueItem({ d, onDone, compact }: { d: Described; onDone: (msg: string) => void; compact?: boolean }) {
  const [declining, setDeclining] = useState(false);
  const [details, setDetails] = useState(false);
  const [reason, setReason] = useState("");
  const act = useAction();
  const kind = KIND[d.task.entityType] ?? { text: statusLabel(d.task.definitionKey), tone: "muted" as Tone };
  async function decide(verb: "approve" | "reject") {
    const ok = await act.run(() => request("POST", `/v1/workflows/instances/${d.task.instanceId}/${verb}`, verb === "approve" ? {} : { reason: reason.trim() }));
    if (ok) {
      buzz();
      setDeclining(false);
      onDone(verb === "approve" ? `Approved: ${d.title}.` : `Declined: ${d.title}.`);
    }
  }
  return (
    <View>
      <Item
        left={<Avatar name={d.who || d.title} />}
        badge={<><Badge text={kind.text} tone={kind.tone} />{d.due ? <Badge text={d.due === "today" ? "Due today" : "Overdue"} tone="danger" /> : null}</>}
        title={d.title}
        lines={compact ? [d.lines[0]] : d.lines}
        accent={d.due ? "danger" : undefined}
        extra={<ApproverSummary instanceId={d.task.instanceId} myStep={d.task.stepKey} />}
      />
      <View style={{ flexDirection: "row", gap: 8, paddingBottom: 10, paddingLeft: d.due ? 11 : 0 }}>
        <Button small kind="primary" label="Approve" a11y={`Approve: ${d.title}, ${kind.text}`} busy={act.busy} onPress={() => void decide("approve")} style={{ flex: 1 }} />
        <Button small label="Decline" a11y={`Decline: ${d.title}, ${kind.text}`} onPress={() => setDeclining(true)} style={{ flex: 1 }} />
        {compact ? null : <Button small kind="ghost" label="Details" a11y={`Details of ${d.title}`} onPress={() => setDetails(true)} />}
      </View>
      {d.files?.map((f) => (
        <Button key={f.id} small kind="ghost" label={`Open ${f.fileName}`} a11y={`Open attached file ${f.fileName}`} onPress={() => void act.run(() => download(`/v1/leave/files/${f.id}`, f.fileName))} />
      ))}
      {!declining ? <ErrorNote error={act.error} /> : null}
      {declining ? (
        <FormSheet title={`Decline: ${d.title}`} submit="Decline" danger busy={act.busy} error={act.error} disabled={!reason.trim()} onClose={() => setDeclining(false)} onSubmit={() => void decide("reject")}>
          <T v="muted">{d.lines.join("\n")}</T>
          <TextField label="Reason" hint="Needed to decline. The person sees it." value={reason} onChange={setReason} multiline maxLength={300} />
        </FormSheet>
      ) : null}
      {details ? <DetailsSheet task={d.task} title={d.title} onClose={() => setDetails(false)} /> : null}
    </View>
  );
}

export function ApprovalsScreen({ instance }: { instance?: string } = {}) {
  const q = useQueue();
  const { wide } = useLayout();
  const [done, setDone] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string | null>(null);
  // the request a notification pointed at (D301) comes first, then the most urgent
  const rank = (d: Described) => (instance && d.task.instanceId === instance ? -1 : d.due === "overdue" ? 0 : d.due ? 1 : 2);
  const all = (q.tasks.data?.tasks ?? []).map(q.describe).sort((a, b) => rank(a) - rank(b));
  const list = filter === "all" ? all : all.filter((d) => d.task.entityType === filter);
  const count = (f: Filter) => (f === "all" ? all.length : all.filter((d) => d.task.entityType === f).length);
  const filters = (["all", "leave_request", "overtime_request", "attendance_correction", "schedule_change_request"] as Filter[]).filter((f) => f === "all" || count(f) > 0).map((f) => ({ key: f, label: `${f === "all" ? "All" : KIND[f]!.text} ${count(f)}` }));
  const finished = (m: string) => {
    setDone(m);
    setSel(null);
    q.reload();
  };

  if (!wide) {
    return (
      <Body>
        <Note message={done} />
        <Segments items={filters} value={filter} onChange={setFilter} />
        <Card>
          <LoadState l={q.tasks} what="requests" empty="Nothing is waiting for you. New requests from your team appear here." isEmpty={(d) => d.tasks.length === 0} />
          <List>
            {list.map((d) => (
              <QueueItem key={d.task.taskId} d={d} onDone={finished} />
            ))}
          </List>
        </Card>
      </Body>
    );
  }
  // tablet and web: the list on the left, the request on the right
  const selected = list.find((d) => d.task.taskId === sel) ?? list.find((d) => d.task.instanceId === instance) ?? list[0];
  return (
    <Split
      list={
        <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
          <Segments items={filters} value={filter} onChange={setFilter} />
          <Note message={done} />
          <LoadState l={q.tasks} what="requests" empty="Nothing is waiting for you." isEmpty={(d) => d.tasks.length === 0} />
          <View>
            {list.map((d) => (
              <QueueRow key={d.task.taskId} d={d} selected={d === selected} onPress={() => setSel(d.task.taskId)} />
            ))}
          </View>
          {list.length ? <T v="small">Sorted by due date. Every decision is checked again by the server: the workflow decides who may approve.</T> : null}
        </ScrollView>
      }
      detail={selected ? <DecisionPanel key={selected.task.taskId} d={selected} onDone={finished} /> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}><Empty text={q.tasks.loading ? "Loading…" : "Nothing selected."} /></View>}
    />
  );
}

function QueueRow({ d, selected, onPress }: { d: Described; selected: boolean; onPress: () => void }) {
  const { c } = useTheme();
  const kind = KIND[d.task.entityType] ?? { text: statusLabel(d.task.definitionKey), tone: "muted" as Tone };
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${d.title}, ${kind.text}${d.due ? `, ${d.due === "today" ? "due today" : "overdue"}` : ""}`}
      style={(s) => ({ flexDirection: "row", gap: 10, alignItems: "center", padding: 12, borderRadius: 8, marginBottom: 4, backgroundColor: selected ? c.accentSoft : (s as { hovered?: boolean }).hovered ? c.surface2 : "transparent", borderLeftWidth: 3, borderLeftColor: selected ? c.accent : "transparent" })}
    >
      <Avatar name={d.who || d.title} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: c.text, fontWeight: "600", fontSize: 14 }}>
          {d.title}
        </Text>
        <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12.5 }}>
          {d.lines[0]}
        </Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        {d.due ? <Badge text={d.due === "today" ? "Due today" : "Overdue"} tone="danger" /> : <Badge text={kind.text} tone={kind.tone} />}
      </View>
    </Pressable>
  );
}

/** The selected request on a wide screen: what it is, where the workflow stands, and the decision. */
function DecisionPanel({ d, onDone }: { d: Described; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  const kind = KIND[d.task.entityType] ?? { text: statusLabel(d.task.definitionKey), tone: "muted" as Tone };
  async function decide(verb: "approve" | "reject") {
    const ok = await act.run(() => request("POST", `/v1/workflows/instances/${d.task.instanceId}/${verb}`, verb === "approve" ? {} : { reason: reason.trim() }));
    if (ok) {
      buzz();
      onDone(verb === "approve" ? `Approved: ${d.title}.` : `Declined: ${d.title}.`);
    }
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 28, gap: 18, maxWidth: 760 }}>
      <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
        <Avatar name={d.who || d.title} size={52} />
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Badge text={`${kind.text} request`} tone={kind.tone} />
            {d.due ? <Badge text={d.due === "today" ? "Due today" : "Overdue"} tone="danger" /> : null}
          </View>
          <T v="h1">{d.title}</T>
        </View>
      </View>
      <Facts rows={d.lines.map((l, i) => { const k = l.match(/^Reason: /) ? "Reason" : i === 0 ? "Request" : "Details"; return [k, l.replace(/^Reason: /, "")] as [string, string]; })} />
      <InstanceDetails task={d.task} />
      <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: "rgba(127,127,127,0.18)", paddingTop: 16 }}>
        <TextField label="Reason (needed to decline)" hint="The person sees it." value={reason} onChange={setReason} multiline rows={2} maxLength={300} />
        <ErrorNote error={act.error} />
        <View style={{ flexDirection: "row", gap: 10, justifyContent: "flex-end" }}>
          <Button label="Decline" kind="danger" a11y={`Decline: ${d.title}`} disabled={!reason.trim()} busy={act.busy} onPress={() => void decide("reject")} style={{ minWidth: 140 }} />
          <Button label="Approve" kind="primary" icon="checkmark" a11y={`Approve: ${d.title}`} busy={act.busy} onPress={() => void decide("approve")} style={{ minWidth: 160 }} />
        </View>
      </View>
    </ScrollView>
  );
}

function InstanceDetails({ task }: { task: Task }) {
  const inst = useLoad(() => loadInstance(task.instanceId), [task.instanceId]);
  return (
    <View style={{ gap: 10 }}>
      <LoadState l={inst} what="the request" />
      {inst.data ? (
        <>
          <T v="muted">
            {flowName(inst.data.definitionKey)} (version {inst.data.definitionVersion}), now {statusLabel(inst.data.status).toLowerCase()}.
          </T>
          <T v="label">Approvers</T>
          <ApproverList instanceId={task.instanceId} myStep={task.stepKey} data={inst.data} />
          <T v="label">What has happened</T>
          <List>
            {inst.data.actions.map((a, i) => (
              <Item key={i} title={statusLabel(a.action)} sub={`${fmtDate(a.occurredAt)}${a.stepKey ? ` · ${a.stepKey}` : ""}`} lines={[a.reason ? statusLabel(a.reason) : null]} />
            ))}
          </List>
        </>
      ) : null}
    </View>
  );
}

function DetailsSheet({ task, title, onClose }: { task: Task; title: string; onClose: () => void }) {
  return (
    <Sheet title={`Request details: ${title}`} onClose={onClose}>
      <InstanceDetails task={task} />
      <Button kind="primary" label="Close" onPress={onClose} />
    </Sheet>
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
}
const APPROVER: Record<string, string> = { direct_manager: "Direct manager", department_head: "Head of the department", role: "A role", user: "A named person", skip_level_manager: "The manager's manager" };
const approverText = (a: StepDef["approver"]): string => {
  if (!a?.type) return "Not set";
  const base = APPROVER[a.type] ?? statusLabel(a.type);
  const extra = Object.entries(a).filter(([k]) => k !== "type").map(([k, v]) => `${k}: ${String(v)}`).join(", ");
  return extra ? `${base} (${extra})` : base;
};

export function WorkflowsScreen() {
  const defs = useLoad(() => request<{ definitions: DefinitionRow[] }>("GET", "/v1/workflows/definitions"), []);
  return (
    <Body>
      <Intro v="muted" text={"How each kind of request is approved. Read only: definitions are changed through the API by someone who manages workflows, and a published version never changes."} />
      <Card>
        <LoadState l={defs} what="workflows" empty="No workflows yet." isEmpty={(d) => d.definitions.length === 0} />
        <List>
          {defs.data?.definitions.map((d) => (
            <Item key={d.id} title={flowName(d.key)} sub={`Version ${d.version} · ${statusLabel(d.status)}`} onPress={() => go(`/workflows/${d.id}`)} />
          ))}
        </List>
      </Card>
    </Body>
  );
}

export function WorkflowScreen({ id }: { id: string }) {
  const d = useLoad(() => request<DefinitionRow & { definition: { steps?: StepDef[]; on_approve?: string; on_reject?: string } }>("GET", `/v1/workflows/definitions/${id}`), [id]);
  return (
    <Body>
      <LoadState l={d} what="the workflow" />
      {d.data ? (
        <>
          <T v="h1">{flowName(d.data.key)}</T>
          <T v="muted">
            Version {d.data.version}, {statusLabel(d.data.status)}.
          </T>
          {(d.data.definition.steps ?? []).map((s, i) => (
            <Card key={s.id} title={`Step ${i + 1} · ${s.id}`}>
              <Facts rows={[["Who decides", approverText(s.approver)], ["Time allowed", s.sla_hours ? `${s.sla_hours} hours` : "No limit"], ["If time runs out", s.on_timeout ? statusLabel(s.on_timeout) : ""], ["Only when", s.condition ?? "Always"]]} />
            </Card>
          ))}
          {(d.data.definition.steps ?? []).length === 0 ? <Empty text="No steps." /> : null}
          <T>
            When approved: {d.data.definition.on_approve ? statusLabel(d.data.definition.on_approve) : "nothing further"}. When declined: {d.data.definition.on_reject ? statusLabel(d.data.definition.on_reject) : "nothing further"}.
          </T>
        </>
      ) : null}
    </Body>
  );
}
