import { useState } from "react";
import { View } from "react-native";
import type { Me } from "../lib/access";
import { request, saveText } from "../lib/api";
import { fmtDate, fmtInstant, qs, statusLabel } from "../lib/format";
import { go } from "../lib/nav";
import { MyDetailsCard } from "./mydetails";
import { Badge, Banner, Body, Button, Card, Check, Confirm, DateField, Empty, ErrorNote, Facts, FormSheet, Item, List, LoadState, Note, Pager, RowWrap, Segments, SelectField, statusTone, T, TextField, useAction, useLoad, AddButton } from "../ui/kit";
import { Intro } from "../ui/intro";

// Privacy tooling for the data protection officer, HR and the owner (BRS 7.5): data subject requests, retention and purge, consent and
// legal basis, and the breach register with its 72-hour clock; plus "My data" for everyone. No screen shows a government number, bank
// account or salary: staff only ever see "on file", and a person sees their own values in their own export.

const short = (id: string | null) => (id ? id.slice(0, 8) : "");
const hours = (h: number) => `${Math.abs(Math.round(h * 10) / 10)} hours`;
/** "YYYY-MM-DD HH:MM" typed in Manila time -> an instant. */
const toIso = (local: string): string | undefined => (local ? new Date(`${local.replace(" ", "T")}:00+08:00`).toISOString() : undefined);

type Section = "requests" | "retention" | "consent" | "breaches";
export function PrivacyNav({ current }: { current: Section }) {
  return <Segments<Section> items={[{ key: "requests", label: "Requests" }, { key: "retention", label: "Retention" }, { key: "consent", label: "Consent" }, { key: "breaches", label: "Breaches" }]} value={current} onChange={(k) => go(k === "requests" ? "/privacy" : `/privacy/${k}`)} />;
}

interface Overview {
  requests: { open: number; overdue: number };
  breaches: { open: number; overdue: number };
  consentActions: { open: number };
  fileRemovals: { pending: number; failed: number };
  ledger: { pending: number; failed: number };
  lastScheduledCheck: null | { at: string; totalPurgeable: number; totalReportOnly: number; reviewed: boolean };
}
function OverviewStrip() {
  const o = useLoad(() => request<Overview>("GET", "/v1/privacy/overview"), []);
  if (!o.data) return o.error ? <ErrorNote error={o.error} /> : null;
  const d = o.data;
  return (
    <Card title="Needs attention">
      <List>
        <Item title={`Requests: ${d.requests.open} open`} sub={d.requests.overdue ? `${d.requests.overdue} overdue` : null} accent={d.requests.overdue ? "danger" : undefined} />
        <Item title={`Breaches: ${d.breaches.open} open`} sub={d.breaches.overdue ? `${d.breaches.overdue} past the 72 hours` : null} accent={d.breaches.overdue ? "danger" : undefined} onPress={() => go("/privacy/breaches")} />
        <Item title={`Consent withdrawals waiting: ${d.consentActions.open}`} onPress={() => go("/privacy/consent")} />
        <Item title={`Stored files waiting to be removed: ${d.fileRemovals.pending}`} sub={d.fileRemovals.failed ? `${d.fileRemovals.failed} failed and will be retried` : null} />
        <Item title={`Erasure ledger entries waiting: ${d.ledger.pending}`} sub={d.ledger.failed ? `${d.ledger.failed} failed and will be retried` : "The record that lets a restore be repaired."} />
        <Item title="Weekly retention check" sub={d.lastScheduledCheck ? `${fmtInstant(d.lastScheduledCheck.at)}: ${d.lastScheduledCheck.totalPurgeable} could be purged, ${d.lastScheduledCheck.totalReportOnly} more never purged by the job. Nothing was purged. ${d.lastScheduledCheck.reviewed ? "Reviewed." : "Not reviewed yet."}` : "Has not run yet."} onPress={() => go("/privacy/retention")} />
      </List>
    </Card>
  );
}

interface Person {
  id: string;
  employeeNo: string;
  name: string;
  status: string;
}
function PersonPicker({ value, onChange }: { value: string; onChange: (id: string, label: string) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Person[] | null>(null);
  const search = useAction();
  const label = (p: Person) => `${p.name} (${p.employeeNo})`;
  return (
    <View style={{ gap: 8 }}>
      <TextField label="Find a person" hint="Employee number or name, at least two letters. People who have left are included." value={q} onChange={setQ} />
      <Button small icon="search" label="Search" busy={search.busy} disabled={q.trim().length < 2} onPress={() => void search.run(async () => { const r = await request<{ items: Person[] }>("GET", `/v1/privacy/people${qs({ q: q.trim() })}`); setFound(r.items); if (r.items.length === 1) onChange(r.items[0]!.id, label(r.items[0]!)); })} />
      <ErrorNote error={search.error} />
      {found ? found.length === 0 ? <T v="muted">Nobody matches.</T> : <SelectField label="Person" value={value} onChange={(id) => { const p = found.find((x) => x.id === id); onChange(id, p ? label(p) : ""); }} options={found.map((p) => ({ value: p.id, label: `${p.name}, ${p.employeeNo} (${statusLabel(p.status)})` }))} empty="Choose a person" /> : null}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------------------------------

interface RequestRow {
  id: string;
  employeeNo: string;
  employeeName: string;
  requestType: "access" | "correction" | "erasure";
  status: string;
  channel: string;
  receivedOn: string;
  dueOn: string;
  overdue: boolean;
  details: string;
  handlerUserId: string | null;
  identityVerifiedAt: string | null;
  holds: { holds: Array<{ kind: string; blocking: boolean; reason: string; until: string | null }>; blocking: boolean } | null;
  decision: string | null;
  decisionReason: string | null;
}
const TYPE_LABEL = { access: "Access (a copy of my data)", correction: "Correction", erasure: "Erasure" } as const;
const typeOpts = Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }));
const CHANNELS = [{ value: "email", label: "E-mail" }, { value: "in_person", label: "In person" }, { value: "self_service", label: "Self-service" }, { value: "other", label: "Other" }];

export function PrivacyRequestsScreen({ me }: { me: Me }) {
  const [f, setF] = useState({ status: "", type: "", overdue: false });
  const [offset, setOffset] = useState(0);
  const list = useLoad(() => request<{ items: RequestRow[]; total: number }>("GET", `/v1/privacy/requests${qs({ status: f.status, type: f.type, overdue: f.overdue ? "true" : "", limit: 25, offset })}`), [f, offset]);
  const [creating, setCreating] = useState(false);
  const canManage = me.permissions.includes("privacy.manage");
  return (
    <Body>
      <PrivacyNav current="requests" />
      <Intro v="muted" text={"Requests from people to see, correct or erase their data. Each has a due date, a handler and a timeline. Erasure is refused while a legal retention hold applies."} />
      <OverviewStrip />
      {canManage ? <View style={{ alignItems: "flex-end" }}><AddButton label="New privacy request" onPress={() => setCreating(true)} /></View> : null}
      <SelectField label="Status" value={f.status} onChange={(v) => { setOffset(0); setF({ ...f, status: v }); }} options={["received", "in_progress", "completed", "refused", "withdrawn"].map((s) => ({ value: s, label: statusLabel(s) }))} empty="Any status" />
      <SelectField label="Type" value={f.type} onChange={(v) => { setOffset(0); setF({ ...f, type: v }); }} options={typeOpts} empty="Any type" />
      <Check label="Only overdue" value={f.overdue} onChange={(v) => { setOffset(0); setF({ ...f, overdue: v }); }} />
      <Card title="Requests, by due date">
        <LoadState l={list} what="requests" empty="No requests match." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((r) => (
            <Item key={r.id} title={r.employeeName} sub={`${statusLabel(r.requestType)} · due ${fmtDate(r.dueOn)}`} lines={[`${r.employeeNo} · received ${fmtDate(r.receivedOn)} · ${r.handlerUserId ? `handler ${short(r.handlerUserId)}` : "not assigned"}`]} accent={r.overdue ? "danger" : undefined} right={<Badge text={r.overdue ? "overdue" : statusLabel(r.status)} tone={r.overdue ? "danger" : statusTone(r.status)} />} onPress={() => go(`/privacy/requests/${r.id}`)} />
          ))}
        </List>
        {list.data ? <Pager total={list.data.total} limit={25} offset={offset} onOffset={setOffset} /> : null}
      </Card>
      {creating ? <NewRequest onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); go(`/privacy/requests/${id}`); }} /> : null}
    </Body>
  );
}

function NewRequest({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [v, setV] = useState({ employeeId: "", requestType: "access", channel: "email", details: "", receivedOn: "", dueOn: "" });
  const act = useAction();
  return (
    <FormSheet title="New privacy request" submit="Open request" busy={act.busy} error={act.error} disabled={!v.employeeId || v.details.trim().length < 3} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<{ id: string }>("POST", "/v1/privacy/requests", { employeeId: v.employeeId, requestType: v.requestType, channel: v.channel, details: v.details, ...(v.receivedOn ? { receivedOn: v.receivedOn } : {}), ...(v.dueOn ? { dueOn: v.dueOn } : {}) })); if (r && typeof r === "object") onDone(r.id); }}>
      <PersonPicker value={v.employeeId} onChange={(id) => setV({ ...v, employeeId: id })} />
      <SelectField label="What is asked" value={v.requestType} onChange={(x) => setV({ ...v, requestType: x })} options={typeOpts} />
      <SelectField label="How it arrived" value={v.channel} onChange={(x) => setV({ ...v, channel: x })} options={CHANNELS} />
      <TextField label="What the person asked" hint="In words. Do not type a government number, bank account or salary." value={v.details} onChange={(x) => setV({ ...v, details: x })} multiline />
      <DateField label="Received on" hint="Today if left empty" value={v.receivedOn} onChange={(x) => setV({ ...v, receivedOn: x })} optional />
      <DateField label="Due on" hint="30 days after it was received if left empty" value={v.dueOn} onChange={(x) => setV({ ...v, dueOn: x })} optional />
    </FormSheet>
  );
}

/** A sheet with one text box that posts { [field]: text }. */
function NoteSheet({ title, label, hint, submit, path, field = "note", danger, onClose, onDone }: { title: string; label: string; hint?: string; submit: string; path: string; field?: "note" | "reason"; danger?: boolean; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const act = useAction();
  return (
    <FormSheet title={title} submit={submit} danger={danger} busy={act.busy} error={act.error} disabled={text.trim().length < 3} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", path, { [field]: text }))) onDone(); }}>
      <TextField label={label} hint={hint} value={text} onChange={setText} multiline />
    </FormSheet>
  );
}

export function PrivacyRequestScreen({ me, id }: { me: Me; id: string }) {
  const r = useLoad(() => request<RequestRow & { events: Array<{ id: string; eventType: string; note: string | null; actorUserId: string | null; occurredAt: string }> }>("GET", `/v1/privacy/requests/${id}`), [id]);
  const [dialog, setDialog] = useState<null | "verify" | "note" | "correction" | "decision" | "withdraw" | "erase" | "export">(null);
  const act = useAction();
  const manage = me.permissions.includes("privacy.manage");
  const purge = me.permissions.includes("privacy.purge");
  const d = r.data;
  const open = d ? ["received", "in_progress"].includes(d.status) : false;
  const done = () => {
    setDialog(null);
    r.reload();
  };
  const base = `/v1/privacy/requests/${id}`;
  return (
    <Body>
      <PrivacyNav current="requests" />
      <LoadState l={r} what="the request" />
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      {d ? (
        <>
          <T v="h1">{`${TYPE_LABEL[d.requestType]}: ${d.employeeName}`}</T>
          <Card title="The request">
            <Facts rows={[["Status", statusLabel(d.status)], ["Person", `${d.employeeName} (${d.employeeNo})`], ["Received", `${fmtDate(d.receivedOn)} by ${statusLabel(d.channel).toLowerCase()}`], ["Due", `${fmtDate(d.dueOn)}${d.overdue ? " — overdue" : ""}`], ["Handler", d.handlerUserId ? short(d.handlerUserId) : "Not assigned"], ["Identity", d.identityVerifiedAt ? `Verified ${fmtInstant(d.identityVerifiedAt)}` : "Not yet verified"], ...(d.decision ? [["Decision", `${statusLabel(d.decision)}: ${d.decisionReason ?? ""}`] as [string, string]] : [])]} />
            <T>{d.details}</T>
          </Card>
          {manage && open ? (
            <Card title="What can be done">
              <Button label="Assign to me" busy={act.busy} onPress={() => void act.run(async () => { await request("POST", `${base}/assign`, {}); r.reload(); }, "Assigned to you.")} />
              <Button label="Verify identity…" onPress={() => setDialog("verify")} />
              <Button label="Add a note…" onPress={() => setDialog("note")} />
              {d.requestType === "access" ? <Button label="Produce the data export…" onPress={() => setDialog("export")} /> : null}
              {d.requestType === "correction" ? <Button label="Record the correction…" onPress={() => setDialog("correction")} /> : null}
              {d.requestType === "erasure" ? <Button label="Check retention holds" busy={act.busy} onPress={() => void act.run(async () => { await request("POST", `${base}/holds`, {}); r.reload(); }, "Retention holds checked.")} /> : null}
              {d.requestType === "erasure" && purge ? <Button kind="danger" label="Erase…" onPress={() => setDialog("erase")} /> : null}
              <Button kind="primary" label="Record the decision…" onPress={() => setDialog("decision")} />
              <Button kind="ghost" label="Withdraw…" onPress={() => setDialog("withdraw")} />
            </Card>
          ) : null}
          {d.holds ? (
            <Card title="What legal retention requires to be kept">
              {d.holds.holds.length === 0 ? <Empty text="Nothing is kept by law." /> : null}
              <List>
                {d.holds.holds.map((h) => (
                  <Item key={h.kind} title={statusLabel(h.kind)} sub={`${h.blocking ? "Stops erasure" : "Does not stop erasure"} · until ${h.until ? fmtDate(h.until) : h.kind === "employee_record" ? "while employed" : "its own period"}`} lines={[h.reason]} accent={h.blocking ? "danger" : undefined} />
                ))}
              </List>
            </Card>
          ) : null}
          <Card title="Timeline">
            <List>
              {d.events.map((e) => (
                <Item key={e.id} title={statusLabel(e.eventType)} sub={`${fmtInstant(e.occurredAt)}${e.actorUserId ? ` · ${short(e.actorUserId)}` : ""}`} lines={[e.note]} />
              ))}
            </List>
          </Card>
        </>
      ) : null}
      {dialog === "verify" ? <NoteSheet title="Verify identity" label="How was identity checked?" hint="For example: through their own signed-in session and HR's file. Do not type an ID number." submit="Record verification" path={`${base}/verify-identity`} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "note" ? <NoteSheet title="Add a note" label="Note" submit="Add note" path={`${base}/notes`} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "correction" ? <NoteSheet title="Record the correction" label="What was corrected" hint="Name the fields, not the values. The change itself is made on the employee's profile and is in the audit log." submit="Record correction" path={`${base}/corrections`} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "withdraw" ? <NoteSheet title="Withdraw the request" label="Reason" field="reason" submit="Withdraw request" path={`${base}/withdraw`} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "export" ? <ExportSheet id={id} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "decision" && d ? <DecisionSheet id={id} type={d.requestType} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "erase" && d ? <EraseSheet id={id} employeeNo={d.employeeNo} onClose={() => setDialog(null)} onDone={done} /> : null}
    </Body>
  );
}

function ExportSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [format, setFormat] = useState("text");
  const act = useAction();
  return (
    <FormSheet title="Produce the data export" submit="Produce and share" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { const r = await act.run(async () => { const x = await request<{ filename: string; content: string; format: string }>("POST", `/v1/privacy/requests/${id}/export`, { format }); await saveText(x.filename, x.content, x.format === "json" ? "application/json" : "text/plain"); return true; }); if (r) onDone(); }}>
      <T>The file lists everything the product holds about the person. Government numbers, bank account and salary are shown only as "on file". The person gets those values in their own export (My data) when they sign in.</T>
      <SelectField label="Format" value={format} onChange={setFormat} options={[{ value: "text", label: "Readable text" }, { value: "json", label: "JSON" }]} />
    </FormSheet>
  );
}

function DecisionSheet({ id, type, onClose, onDone }: { id: string; type: string; onClose: () => void; onDone: () => void }) {
  const [decision, setDecision] = useState(type === "erasure" ? "refused" : "fulfilled");
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <FormSheet title="Record the decision" submit="Record decision" busy={act.busy} error={act.error} disabled={reason.trim().length < 3} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", `/v1/privacy/requests/${id}/decision`, { decision, reason }))) onDone(); }}>
      {type === "erasure" ? <T v="muted">An erasure is carried out with Erase, after the retention check. Here, record what is kept because the law requires it.</T> : null}
      <SelectField label="Decision" value={decision} onChange={setDecision} options={[...(type === "erasure" ? [] : [{ value: "fulfilled", label: "Fulfilled" }]), { value: "fulfilled_in_part", label: "Fulfilled in part" }, { value: "refused", label: "Refused" }]} />
      <TextField label="Reason" hint="Said so the person can be told. Name the law or the policy; no values." value={reason} onChange={setReason} multiline />
    </FormSheet>
  );
}

function EraseSheet({ id, employeeNo, onClose, onDone }: { id: string; employeeNo: string; onClose: () => void; onDone: () => void }) {
  const [no, setNo] = useState("");
  const act = useAction();
  return (
    <Confirm danger title="Erase this person's data?" confirmLabel="Erase permanently" busy={act.busy} error={act.error} onCancel={onClose} onConfirm={async () => { if (no.trim() !== employeeNo) return act.setError(`Type ${employeeNo} to confirm.`); if (await act.run(() => request("POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: no }))) onDone(); }}>
      <T>This replaces the person's name, contact details, birth date, government numbers, pay and bank values with placeholders, signs them out and archives their documents. It cannot be undone. The system checks legal retention first and refuses if anything must be kept. Identity must have been verified on this request.</T>
      <TextField label={`Type the employee number (${employeeNo}) to confirm`} value={no} onChange={setNo} autoCapitalize="none" />
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention and purge
// ---------------------------------------------------------------------------------------------------------------------

interface Policy {
  dataClass: string;
  label: string;
  describes: string;
  periodValue: number | null;
  periodUnit: string | null;
  isDefault: boolean;
  protected: boolean;
  protectedWhy: string | null;
  note: string | null;
  counselConfirmed: { by: string; at: string; ref: string } | null;
}
interface PurgeRun {
  id: string;
  label: string;
  mode: "dry_run" | "execute";
  periodText: string;
  protected: boolean;
  eligibleCount: number;
  purgedCount: number;
  sampleIds: string[];
  reason: string;
  requestedBy: string | null;
  approvedBy: string | null;
  scheduled: boolean;
  reviewedBy: string | null;
  used: boolean;
  runAt: string;
}
const periodLabel = (p: Policy) => (p.periodValue && p.periodUnit ? `${p.periodValue} ${p.periodUnit}` : "Not set");

export function RetentionScreen({ me }: { me: Me }) {
  const pol = useLoad(() => request<{ classes: Policy[]; productionMode: boolean }>("GET", "/v1/privacy/retention"), []);
  const [offset, setOffset] = useState(0);
  const runs = useLoad(() => request<{ items: PurgeRun[]; total: number }>("GET", `/v1/privacy/purge-runs${qs({ limit: 15, offset })}`), [offset]);
  const [dry, setDry] = useState<PurgeRun[] | null>(null);
  const [edit, setEdit] = useState<null | { kind: "set" | "confirm"; p: Policy }>(null);
  const [approve, setApprove] = useState<PurgeRun | null>(null);
  const [review, setReview] = useState<PurgeRun | null>(null);
  const act = useAction();
  const manage = me.permissions.includes("privacy.manage");
  const purge = me.permissions.includes("privacy.purge");
  const canApprove = (x: PurgeRun) => purge && x.mode === "dry_run" && !x.used && !x.protected && x.eligibleCount > 0 && (x.scheduled ? x.reviewedBy !== null && x.reviewedBy !== me.userId : x.requestedBy !== me.userId);
  const canReview = (x: PurgeRun) => manage && x.mode === "dry_run" && !x.used && !x.protected && x.eligibleCount > 0 && x.scheduled && !x.reviewedBy;
  return (
    <Body>
      <PrivacyNav current="retention" />
      <Banner>{`These periods are the defaults from the BRS (section 8.5). They are not a legal finding: counsel confirms them. ${pol.data?.productionMode ? "This company is in production mode, so a purge is refused until counsel's confirmation is recorded for its class." : "In production mode a purge is refused until counsel's confirmation is recorded."} Payroll, time records and the audit log are never purged by this job.`}</Banner>
      <ErrorNote error={act.error} />
      <Card title="Retention schedule">
        <LoadState l={pol} what="the schedule" />
        <List>
          {pol.data?.classes.map((p) => (
            <View key={p.dataClass}>
              <Item title={p.label} sub={p.describes} lines={[`${periodLabel(p)} · ${p.isDefault ? "BRS default" : "set by the company"} · counsel ${p.counselConfirmed ? `confirmed (${p.counselConfirmed.ref})` : "not confirmed"}`, p.protected ? `Never purged. ${p.protectedWhy ?? ""}` : "May purge, with a second person's approval"]} />
              {manage ? (
                <RowWrap style={{ paddingBottom: 8 }}>
                  <Button small label="Set period…" a11y={`Set period for ${p.label}`} onPress={() => setEdit({ kind: "set", p })} />
                  {p.periodValue ? <Button small kind="ghost" label="Counsel's confirmation…" a11y={`Record counsel's confirmation for ${p.label}`} onPress={() => setEdit({ kind: "confirm", p })} /> : null}
                </RowWrap>
              ) : null}
            </View>
          ))}
        </List>
      </Card>
      <Card title="Dry run">
        <Intro v="small" text={"Shows what would be purged, by class, without deleting anything. A purge is approved from a dry run by someone other than the person who ran it, within 7 days."} />
        {manage ? <Button kind="primary" label="Run a dry run" busy={act.busy} onPress={() => void act.run(async () => { setDry((await request<{ runs: PurgeRun[] }>("POST", "/v1/privacy/purge/dry-run", {})).runs); runs.reload(); }, "Dry run finished. Nothing was deleted.")} /> : null}
        <Note message={act.done} />
        <List>
          {dry?.map((x) => (
            <Item key={x.id} title={x.label} sub={`${x.periodText} · ${x.eligibleCount} past it${x.protected ? " (never purged)" : ""}`} lines={[x.sampleIds.length ? `First ids: ${x.sampleIds.map(short).join(", ")}` : null]} right={canApprove(x) || (purge && !x.protected && x.eligibleCount > 0) ? <Button small kind="danger" label="Purge…" onPress={() => setApprove(x)} /> : null} />
          ))}
        </List>
      </Card>
      <Card title="Purge log">
        <LoadState l={runs} what="the purge log" empty="Nothing has been run." isEmpty={(d) => d.items.length === 0} />
        <List>
          {runs.data?.items.map((x) => (
            <Item key={x.id} title={x.label} sub={`${fmtInstant(x.runAt)} · ${x.mode === "execute" ? "Purge" : x.scheduled ? "Dry run (weekly check)" : "Dry run"}`} lines={[`${x.eligibleCount} past period · ${x.purgedCount} purged`, x.reason, `Run by ${x.scheduled && x.mode === "dry_run" ? (x.reviewedBy ? `schedule, reviewed by ${short(x.reviewedBy)}` : "schedule") : short(x.requestedBy)}${x.approvedBy ? ` · approved by ${short(x.approvedBy)}` : ""}`]} right={canReview(x) ? <Button small label="Review…" onPress={() => setReview(x)} /> : canApprove(x) ? <Button small kind="danger" label="Purge…" onPress={() => setApprove(x)} /> : null} />
          ))}
        </List>
        {runs.data ? <Pager total={runs.data.total} limit={15} offset={offset} onOffset={setOffset} /> : null}
      </Card>
      {edit?.kind === "set" ? <SetPeriodSheet p={edit.p} onClose={() => setEdit(null)} onDone={() => { setEdit(null); pol.reload(); }} /> : null}
      {edit?.kind === "confirm" ? <ConfirmPeriodSheet p={edit.p} onClose={() => setEdit(null)} onDone={() => { setEdit(null); pol.reload(); }} /> : null}
      {review ? <ReviewSheet run={review} onClose={() => setReview(null)} onDone={() => { setReview(null); runs.reload(); }} /> : null}
      {approve ? <PurgeSheet run={approve} onClose={() => setApprove(null)} onDone={() => { setApprove(null); setDry(null); runs.reload(); pol.reload(); }} /> : null}
    </Body>
  );
}

function SetPeriodSheet({ p, onClose, onDone }: { p: Policy; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(p.periodValue ? String(p.periodValue) : "");
  const [unit, setUnit] = useState(p.periodUnit ?? "years");
  const [note, setNote] = useState(p.note ?? "");
  const act = useAction();
  return (
    <FormSheet title={`Set the period: ${p.label}`} submit="Save period" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { const n = value.trim() === "" ? null : Number(value); if (await act.run(() => request("PUT", `/v1/privacy/retention/${p.dataClass}`, { periodValue: n, periodUnit: n === null ? null : unit, ...(note.trim() ? { note: note.trim() } : {}) }))) onDone(); }}>
      <T v="muted">Changing the period clears counsel's confirmation. Leave the length empty for "not set" (nothing of this class is purged).</T>
      <TextField label="Length" value={value} onChange={setValue} keyboard="number-pad" />
      <SelectField label="Unit" value={unit} onChange={setUnit} options={[{ value: "days", label: "Days" }, { value: "months", label: "Months" }, { value: "years", label: "Years" }]} />
      <TextField label="Note" value={note} onChange={setNote} />
    </FormSheet>
  );
}

function ConfirmPeriodSheet({ p, onClose, onDone }: { p: Policy; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState("");
  const act = useAction();
  return (
    <FormSheet title={`Counsel's confirmation: ${p.label}`} submit="Record confirmation" busy={act.busy} error={act.error} disabled={ref.trim().length < 3} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", `/v1/privacy/retention/${p.dataClass}/confirm`, { ref }))) onDone(); }}>
      <T>{`Record that counsel has confirmed the ${periodLabel(p)} period, and where the advice is kept. The system does not judge it.`}</T>
      <TextField label="Reference to the advice" hint="A memo, a date, a name. Not the advice itself." value={ref} onChange={setRef} />
    </FormSheet>
  );
}

function ReviewSheet({ run, onClose, onDone }: { run: PurgeRun; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const act = useAction();
  return (
    <FormSheet title={`Review the weekly check: ${run.label}`} submit="Record my review" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", `/v1/privacy/purge-runs/${run.id}/review`, note.trim() ? { note: note.trim() } : {}))) onDone(); }}>
      <T>{`The weekly check found ${run.eligibleCount} records past ${run.periodText}. Nothing has been deleted. A purge from it then needs a different person to approve; you cannot approve it yourself.`}</T>
      <TextField label="Note (optional)" value={note} onChange={setNote} />
    </FormSheet>
  );
}

function PurgeSheet({ run, onClose, onDone }: { run: PurgeRun; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Confirm danger title={`Purge ${run.label}?`} confirmLabel="Purge permanently" busy={act.busy} error={act.error} onCancel={onClose} onConfirm={async () => { if (await act.run(() => request("POST", "/v1/privacy/purge/execute", { dryRunId: run.id, reason }))) onDone(); }}>
      <T>{`${run.eligibleCount} records past ${run.periodText} will be removed for good. The purge is refused if what is eligible changed since the dry run, if you ran the dry run yourself, or if it is more than 7 days old.`}</T>
      <TextField label="Reason" hint="Recorded in the purge log" value={reason} onChange={setReason} />
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Consent and legal basis
// ---------------------------------------------------------------------------------------------------------------------

interface Statement {
  id: string;
  purposeLabel: string;
  legalBasis: string;
  status: string;
  source: string;
  evidenceRef: string | null;
  note: string | null;
  effectiveOn: string;
  recordedAt: string;
  recordedBy: string;
}
interface ConsentAction {
  id: string;
  employeeNo: string;
  employeeName: string;
  purposeLabel: string;
  handling: "enforced" | "staff";
  instruction: string;
  createdAt: string;
}
const BASES = ["consent", "contract", "legal_obligation", "vital_interest", "public_function", "legitimate_interest"];
const SOURCES = [{ value: "signed_form", label: "Signed form" }, { value: "in_product", label: "In the product" }, { value: "verbal_noted", label: "Verbal, noted by staff" }, { value: "contract", label: "The employment contract" }, { value: "other", label: "Other" }];

export function ConsentScreen({ me }: { me: Me }) {
  const [emp, setEmp] = useState({ id: "", label: "" });
  const state = useLoad(() => (emp.id ? Promise.all([request<{ current: Statement[]; missing: string[] }>("GET", `/v1/privacy/consent${qs({ employeeId: emp.id })}`), request<{ items: Statement[] }>("GET", `/v1/privacy/consent/history${qs({ employeeId: emp.id })}`)]) : Promise.resolve(null)), [emp.id]);
  const purposes = useLoad(() => request<{ purposes: Array<{ key: string; label: string; suggestedBasis: string }> }>("GET", "/v1/privacy/consent/purposes"), []);
  const actions = useLoad(() => request<{ items: ConsentAction[] }>("GET", "/v1/privacy/consent-actions?status=open"), []);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [closing, setClosing] = useState<ConsentAction | null>(null);
  const manage = me.permissions.includes("privacy.manage");
  const label = (k: string) => purposes.data?.purposes.find((p) => p.key === k)?.label ?? k;
  return (
    <Body>
      <PrivacyNav current="consent" />
      <Intro v="muted" text={"For each person and purpose, the legal basis the company relies on and, where it is consent, whether it was given or withdrawn. Statements are never edited: a change is a new statement. A withdrawal never deletes anything."} />
      <Note message={notice} />
      {actions.data && actions.data.items.length > 0 ? (
        <Card title="Withdrawals waiting for a person">
          <List>
            {actions.data.items.map((a) => (
              <Item key={a.id} title={`${a.employeeName} · ${a.purposeLabel}`} sub={a.instruction} lines={[`Since ${fmtInstant(a.createdAt)}`]} right={manage ? <Button small label="Done…" a11y={`Record that it was done: ${a.purposeLabel} for ${a.employeeName}`} onPress={() => setClosing(a)} /> : null} />
            ))}
          </List>
        </Card>
      ) : null}
      <Card title="A person">
        <PersonPicker value={emp.id} onChange={(id, l) => setEmp({ id, label: l })} />
      </Card>
      {emp.id ? <LoadState l={state} what="the statements" /> : null}
      {state.data ? (
        <>
          <T v="h2">{emp.label || "This person"}</T>
          {manage ? <Button kind="primary" label="Record a statement…" onPress={() => setRecording(true)} /> : null}
          <Card title="Current basis, by purpose">
            {state.data[0].current.length === 0 ? <Empty text="Nothing is recorded yet." /> : null}
            <List>
              {state.data[0].current.map((c) => (
                <Item key={c.id} title={c.purposeLabel} sub={`${statusLabel(c.legalBasis)} · ${c.status === "not_required" ? "no consent needed" : statusLabel(c.status)}`} lines={[`Since ${fmtDate(c.effectiveOn)} · ${statusLabel(c.source)}${c.evidenceRef ? ` · ${c.evidenceRef}` : ""}`]} />
              ))}
            </List>
            {state.data[0].missing.length > 0 ? <Note tone="warn" message={`Nothing recorded for: ${state.data[0].missing.map(label).join(", ")}.`} /> : null}
          </Card>
          <Card title="History, newest first">
            <List>
              {state.data[1].items.map((h) => (
                <Item key={h.id} title={h.purposeLabel} sub={`${statusLabel(h.legalBasis)} · ${statusLabel(h.status)}`} lines={[`${fmtInstant(h.recordedAt)} by ${short(h.recordedBy)}`, h.note]} />
              ))}
            </List>
          </Card>
        </>
      ) : null}
      {recording && purposes.data ? <RecordConsentSheet employeeId={emp.id} purposes={purposes.data.purposes} onClose={() => setRecording(false)} onDone={(r) => { setRecording(false); state.reload(); actions.reload(); setNotice(r.action ? `Withdrawal recorded. ${r.action.handling === "enforced" ? r.action.instruction : `A follow-up was raised for staff: ${r.action.instruction}`}` : "Statement recorded."); }} /> : null}
      {closing ? <NoteSheet title="Record that it was done" label="What was done" hint="Say what was stopped. No personal data values." submit="Record" path={`/v1/privacy/consent-actions/${closing.id}/resolve`} onClose={() => setClosing(null)} onDone={() => { setClosing(null); actions.reload(); }} /> : null}
    </Body>
  );
}

function RecordConsentSheet({ employeeId, purposes, onClose, onDone }: { employeeId: string; purposes: Array<{ key: string; label: string; suggestedBasis: string }>; onClose: () => void; onDone: (r: { action: ConsentAction | null }) => void }) {
  const first = purposes[0]!;
  const [v, setV] = useState({ purpose: first.key, legalBasis: first.suggestedBasis, status: first.suggestedBasis === "consent" ? "given" : "not_required", source: "signed_form", evidenceRef: "", note: "" });
  const act = useAction();
  const isConsent = v.legalBasis === "consent";
  return (
    <FormSheet title="Record a statement" submit="Record statement" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<{ action: ConsentAction | null }>("POST", "/v1/privacy/consent", { employeeId, purpose: v.purpose, legalBasis: v.legalBasis, status: isConsent ? v.status : "not_required", source: v.source, ...(v.evidenceRef.trim() ? { evidenceRef: v.evidenceRef.trim() } : {}), ...(v.note.trim() ? { note: v.note.trim() } : {}) })); if (r && typeof r === "object") onDone(r); }}>
      <SelectField label="Purpose" value={v.purpose} onChange={(x) => { const p = purposes.find((q) => q.key === x)!; setV({ ...v, purpose: x, legalBasis: p.suggestedBasis, status: p.suggestedBasis === "consent" ? "given" : "not_required" }); }} options={purposes.map((p) => ({ value: p.key, label: p.label }))} />
      <SelectField label="Legal basis" value={v.legalBasis} onChange={(x) => setV({ ...v, legalBasis: x, status: x === "consent" ? "given" : "not_required" })} options={BASES.map((b) => ({ value: b, label: statusLabel(b) }))} />
      {isConsent ? <SelectField label="Consent" value={v.status} onChange={(x) => setV({ ...v, status: x })} options={[{ value: "given", label: "Given" }, { value: "withdrawn", label: "Withdrawn" }]} /> : <T v="muted">No consent is needed for this basis; the statement records that the company relies on it.</T>}
      <SelectField label="How it was obtained" value={v.source} onChange={(x) => setV({ ...v, source: x })} options={SOURCES} />
      <TextField label="Where the evidence is kept" hint="A reference, such as a form number or file. Not the document." value={v.evidenceRef} onChange={(x) => setV({ ...v, evidenceRef: x })} />
      <TextField label="Note" value={v.note} onChange={(x) => setV({ ...v, note: x })} />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Breach register
// ---------------------------------------------------------------------------------------------------------------------

interface Breach {
  id: string;
  title: string;
  description: string;
  breachKind: string;
  status: string;
  discoveredAt: string;
  npcDueAt: string;
  fullReportDueAt: string;
  hoursRemaining: number | null;
  overdue: boolean;
  affectedCount: number | null;
  hundredOrMore: boolean;
  dataCategories: string[];
  sensitiveInvolved: boolean | null;
  acquiredByUnauthorised: boolean | null;
  realRiskSeriousHarm: boolean | null;
  likelyNotifiable: boolean | null;
  notifiableNote: string | null;
  npcNotifiedAt: string | null;
  npcLate: boolean;
  subjectsNotifiedAt: string | null;
  fullReportFiledAt: string | null;
  closedAt: string | null;
  closedReason: string | null;
}
const clockText = (b: Breach): string => (b.npcNotifiedAt ? `Commission notified ${fmtInstant(b.npcNotifiedAt)}${b.npcLate ? " (late)" : ""}` : b.status === "closed" ? "Closed" : b.overdue ? `Overdue by ${hours(b.hoursRemaining ?? 0)}` : b.hoursRemaining !== null ? `${hours(b.hoursRemaining)} left` : "");
const NPC_NOTE = "The Commission is to be notified within 72 hours of knowledge, or reasonable belief, that a personal data breach has occurred, and the full report within 5 days (NPC Circular 16-03; the Commission's own pages and Advisory 2026-02, checked 2026-11-13). Not every breach is notifiable: the three conditions in the assessment decide, and the DPO or counsel confirms.";

export function BreachesScreen({ me }: { me: Me }) {
  const [f, setF] = useState({ status: "", overdue: false });
  const list = useLoad(() => request<{ items: Breach[] }>("GET", `/v1/privacy/breaches${qs({ status: f.status, overdue: f.overdue ? "true" : "" })}`), [f]);
  const [creating, setCreating] = useState(false);
  const manage = me.permissions.includes("privacy.manage");
  return (
    <Body>
      <PrivacyNav current="breaches" />
      <Banner tone="info">{NPC_NOTE}</Banner>
      {manage ? <Button kind="danger" icon="warning-outline" label="Report a breach" onPress={() => setCreating(true)} /> : null}
      <SelectField label="Status" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={["open", "assessing", "contained", "closed"].map((s) => ({ value: s, label: statusLabel(s) }))} empty="Any status" />
      <Check label="Only overdue" value={f.overdue} onChange={(v) => setF({ ...f, overdue: v })} />
      <Card title="Breaches, newest first">
        <LoadState l={list} what="breaches" empty="No breaches are recorded." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((b) => (
            <Item key={b.id} title={b.title} sub={`Discovered ${fmtInstant(b.discoveredAt)}`} lines={[`72-hour clock: ${clockText(b)}`, `Likely notifiable: ${b.likelyNotifiable === null ? "not assessed" : b.likelyNotifiable ? "yes" : "no"}`]} accent={b.overdue ? "danger" : undefined} right={<Badge text={b.status} tone={statusTone(b.status)} />} onPress={() => go(`/privacy/breaches/${b.id}`)} />
          ))}
        </List>
      </Card>
      {creating ? <NewBreach onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); go(`/privacy/breaches/${id}`); }} /> : null}
    </Body>
  );
}

function NewBreach({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [v, setV] = useState({ title: "", description: "", breachKind: "confidentiality", discoveredAt: "", occurredAt: "", affectedCount: "", categories: "" });
  const act = useAction();
  return (
    <FormSheet title="Report a breach" submit="Report breach" busy={act.busy} error={act.error} disabled={v.title.trim().length < 3 || v.description.trim().length < 3} onClose={onClose} onSubmit={async () => {
      const body = { title: v.title, description: v.description, breachKind: v.breachKind, ...(v.discoveredAt ? { discoveredAt: toIso(v.discoveredAt) } : {}), ...(v.occurredAt ? { occurredAt: toIso(v.occurredAt) } : {}), ...(v.affectedCount.trim() ? { affectedCount: Number(v.affectedCount) } : {}), ...(v.categories.trim() ? { dataCategories: v.categories.split(",").map((s) => s.trim()).filter(Boolean) } : {}) };
      const r = await act.run(() => request<{ id: string }>("POST", "/v1/privacy/breaches", body));
      if (r && typeof r === "object") onDone(r.id);
    }}>
      <T v="muted">The 72-hour clock starts when the company knew, or reasonably believed, that the breach occurred. Leave "Discovered at" empty for now.</T>
      <TextField label="Title" value={v.title} onChange={(x) => setV({ ...v, title: x })} />
      <TextField label="What happened" hint="In words. Never paste the personal data involved." value={v.description} onChange={(x) => setV({ ...v, description: x })} multiline />
      <SelectField label="Kind" value={v.breachKind} onChange={(x) => setV({ ...v, breachKind: x })} options={[{ value: "confidentiality", label: "Confidentiality (disclosed or accessed)" }, { value: "integrity", label: "Integrity (altered)" }, { value: "availability", label: "Availability (lost or destroyed)" }]} />
      <DateField mode="datetime" label="Discovered at (Manila)" hint="Now if left empty" value={v.discoveredAt} onChange={(x) => setV({ ...v, discoveredAt: x })} />
      <DateField mode="datetime" label="Happened at (Manila)" hint="If known" value={v.occurredAt} onChange={(x) => setV({ ...v, occurredAt: x })} />
      <TextField label="People affected (estimate)" value={v.affectedCount} onChange={(x) => setV({ ...v, affectedCount: x })} keyboard="number-pad" />
      <TextField label="Kinds of data involved" hint="Comma separated: names, government identifiers…" value={v.categories} onChange={(x) => setV({ ...v, categories: x })} />
    </FormSheet>
  );
}

const TRI = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];
const triOf = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");
const triTo = (s: string): boolean | null => (s === "" ? null : s === "yes");

export function BreachScreen({ me, id }: { me: Me; id: string }) {
  const b = useLoad(() => request<Breach & { events: Array<{ id: string; eventType: string; note: string | null; happenedAt: string; actorUserId: string | null }> }>("GET", `/v1/privacy/breaches/${id}`), [id]);
  const [dialog, setDialog] = useState<null | "event" | "npc" | "subjects" | "report" | "close">(null);
  const manage = me.permissions.includes("privacy.manage");
  const d = b.data;
  const open = d ? d.status !== "closed" : false;
  const done = () => {
    setDialog(null);
    b.reload();
  };
  return (
    <Body>
      <PrivacyNav current="breaches" />
      <LoadState l={b} what="the breach" />
      {d ? (
        <>
          <T v="h1">{d.title}</T>
          <Banner tone={d.overdue ? "danger" : "info"}>{`72-hour clock: ${clockText(d)}. Due ${fmtInstant(d.npcDueAt)}. Full report due ${fmtInstant(d.fullReportDueAt)}.`}</Banner>
          <Card title="The breach">
            <Facts rows={[["Status", statusLabel(d.status)], ["Kind", statusLabel(d.breachKind)], ["Discovered", fmtInstant(d.discoveredAt)], ["People affected", `${d.affectedCount ?? "Not estimated"}${d.hundredOrMore ? " (100 or more: tell the Commission within the 72 hours on what is known)" : ""}`], ["Kinds of data", d.dataCategories.length ? d.dataCategories.join(", ") : "Not recorded"], ["Likely notifiable", d.likelyNotifiable === null ? "Not assessed" : d.likelyNotifiable ? "Yes" : "No"], ["People told", d.subjectsNotifiedAt ? fmtInstant(d.subjectsNotifiedAt) : "Not yet"], ["Full report", d.fullReportFiledAt ? `Filed ${fmtInstant(d.fullReportFiledAt)}` : "Not yet filed"], ...(d.closedAt ? [["Closed", `${fmtInstant(d.closedAt)}: ${d.closedReason ?? ""}`] as [string, string]] : [])]} />
            <T>{d.description}</T>
          </Card>
          {manage && open ? (
            <>
              <AssessCard b={d} onSaved={() => b.reload()} />
              <Card title="What can be done">
                <Button label="Add to the timeline…" onPress={() => setDialog("event")} />
                {!d.npcNotifiedAt ? <Button kind="primary" label="Record that the Commission was notified…" onPress={() => setDialog("npc")} /> : null}
                {!d.subjectsNotifiedAt ? <Button label="Record that the people were told…" onPress={() => setDialog("subjects")} /> : null}
                {!d.fullReportFiledAt ? <Button label="Record the full report filed…" onPress={() => setDialog("report")} /> : null}
                <Button kind="ghost" label="Close the breach…" onPress={() => setDialog("close")} />
              </Card>
            </>
          ) : null}
          <Card title="Timeline">
            <List>
              {d.events.map((e) => (
                <Item key={e.id} title={statusLabel(e.eventType)} sub={`${fmtInstant(e.happenedAt)}${e.actorUserId ? ` · ${short(e.actorUserId)}` : ""}`} lines={[e.note]} />
              ))}
            </List>
          </Card>
          <T v="small">{NPC_NOTE}</T>
        </>
      ) : null}
      {dialog === "event" ? <BreachEventSheet id={id} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "npc" && d ? <WhenSheet id={id} kind="npc" late={new Date() > new Date(d.npcDueAt)} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "subjects" ? <WhenSheet id={id} kind="subjects" onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "report" ? <WhenSheet id={id} kind="report" onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "close" ? <NoteSheet title="Close the breach" label="Reason" field="reason" submit="Close breach" path={`/v1/privacy/breaches/${id}/close`} onClose={() => setDialog(null)} onDone={done} /> : null}
    </Body>
  );
}

function AssessCard({ b, onSaved }: { b: Breach; onSaved: () => void }) {
  const [v, setV] = useState({ sensitive: triOf(b.sensitiveInvolved), acquired: triOf(b.acquiredByUnauthorised), harm: triOf(b.realRiskSeriousHarm), count: b.affectedCount === null ? "" : String(b.affectedCount), cats: b.dataCategories.join(", "), status: b.status, note: b.notifiableNote ?? "" });
  const act = useAction();
  return (
    <Card title="Assessment">
      <Intro v="small" text={"The Commission needs to be told when all three are so: sensitive personal information (or data that could enable identity fraud) is involved, it is reasonably believed to have been acquired by an unauthorised person, and the breach is likely to give rise to a real risk of serious harm."} />
      <SelectField label="Sensitive information, or data that could enable identity fraud, involved" value={v.sensitive} onChange={(x) => setV({ ...v, sensitive: x })} options={TRI} empty="Not answered" />
      <SelectField label="Reasonably believed acquired by an unauthorised person" value={v.acquired} onChange={(x) => setV({ ...v, acquired: x })} options={TRI} empty="Not answered" />
      <SelectField label="Likely to give rise to a real risk of serious harm" value={v.harm} onChange={(x) => setV({ ...v, harm: x })} options={TRI} empty="Not answered" />
      <TextField label="People affected (estimate)" value={v.count} onChange={(x) => setV({ ...v, count: x })} keyboard="number-pad" />
      <TextField label="Kinds of data involved" hint="Comma separated" value={v.cats} onChange={(x) => setV({ ...v, cats: x })} />
      <SelectField label="Where the breach stands" value={v.status} onChange={(x) => setV({ ...v, status: x })} options={["open", "assessing", "contained"].map((s) => ({ value: s, label: statusLabel(s) }))} />
      <TextField label="Note on the notification decision" value={v.note} onChange={(x) => setV({ ...v, note: x })} />
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      <Button kind="primary" label="Save assessment" busy={act.busy} onPress={() => void act.run(async () => { await request("PATCH", `/v1/privacy/breaches/${b.id}`, { sensitiveInvolved: triTo(v.sensitive), acquiredByUnauthorised: triTo(v.acquired), realRiskSeriousHarm: triTo(v.harm), affectedCount: v.count.trim() ? Number(v.count) : null, dataCategories: v.cats.split(",").map((s) => s.trim()).filter(Boolean), status: v.status, notifiableNote: v.note.trim() || null }); onSaved(); }, "Assessment saved.")} />
    </Card>
  );
}

function BreachEventSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ eventType: "note", note: "", at: "" });
  const act = useAction();
  return (
    <FormSheet title="Add to the timeline" submit="Add entry" busy={act.busy} error={act.error} disabled={!v.note.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", `/v1/privacy/breaches/${id}/events`, { eventType: v.eventType, note: v.note, ...(v.at ? { happenedAt: toIso(v.at) } : {}) }))) onDone(); }}>
      <SelectField label="Kind of entry" value={v.eventType} onChange={(x) => setV({ ...v, eventType: x })} options={[{ value: "note", label: "Note" }, { value: "assessed", label: "Assessed" }, { value: "contained", label: "Contained" }, { value: "remediated", label: "Remediated" }, { value: "extension_requested", label: "Extension requested from the Commission" }]} />
      <TextField label="What happened" hint="No personal data values." value={v.note} onChange={(x) => setV({ ...v, note: x })} multiline />
      <DateField mode="datetime" label="When it happened (Manila)" hint="Now if left empty" value={v.at} onChange={(x) => setV({ ...v, at: x })} />
    </FormSheet>
  );
}

function WhenSheet({ id, kind, late, onClose, onDone }: { id: string; kind: "npc" | "subjects" | "report"; late?: boolean; onClose: () => void; onDone: () => void }) {
  const [at, setAt] = useState("");
  const [lateReason, setLateReason] = useState("");
  const act = useAction();
  const titles = { npc: "The Commission was notified", subjects: "The people affected were told", report: "The full report was filed" } as const;
  const paths = { npc: "notify-npc", subjects: "notify-subjects", report: "file-report" } as const;
  return (
    <FormSheet title={titles[kind]} submit="Record" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { const body = { ...(at ? { [kind === "report" ? "filedAt" : "notifiedAt"]: toIso(at) } : {}), ...(kind === "npc" && lateReason.trim() ? { lateReason: lateReason.trim() } : {}) }; if (await act.run(() => request("POST", `/v1/privacy/breaches/${id}/${paths[kind]}`, body))) onDone(); }}>
      {kind === "npc" && late ? <Note tone="warn" message="The 72 hours have passed. Say why notification was late." /> : null}
      <DateField mode="datetime" label="When (Manila)" hint="Now if left empty" value={at} onChange={setAt} />
      {kind === "npc" ? <TextField label="Why it was late (only if it was)" value={lateReason} onChange={setLateReason} multiline /> : null}
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// My data
// ---------------------------------------------------------------------------------------------------------------------

export function MyDataScreen() {
  const mine = useLoad(() => request<{ items: Array<{ id: string; requestType: string; status: string; receivedOn: string; dueOn: string; decision: string | null; decisionReason: string | null }> }>("GET", "/v1/me/privacy-requests"), []);
  const consent = useLoad(() => request<{ current: Statement[] }>("GET", "/v1/me/consent"), []);
  const [format, setFormat] = useState("text");
  const [ask, setAsk] = useState({ requestType: "access", details: "" });
  const dl = useAction();
  const send = useAction();
  return (
    <Body>
      <Intro v="muted" text={"What the company holds about you, and how to ask for a copy, a correction or an erasure. Erasure is not possible where the law requires the company to keep a record, and you will be told which."} />
      <MyDetailsCard />
      <Card title="Download my data">
        <Intro title="Download my data" text="A copy of everything the company holds about you. The file holds your profile, employment history, pay details, government numbers, documents list, leave, attendance, payslips, notices, consent statements and requests. Reading them is logged as read by you. Keep the file somewhere safe." />
        <SelectField label="Format" value={format} onChange={setFormat} options={[{ value: "text", label: "Readable text" }, { value: "json", label: "JSON" }]} />
        <ErrorNote error={dl.error} />
        <Button kind="primary" icon="download-outline" label="Download my data" busy={dl.busy} onPress={() => void dl.run(async () => { const r = await request<{ filename: string; content: string; format: string }>("GET", `/v1/me/data-export${qs({ format })}`); await saveText(r.filename, r.content, r.format === "json" ? "application/json" : "text/plain"); })} />
      </Card>
      <Card title="Ask about my data">
        <SelectField label="What do you want" value={ask.requestType} onChange={(x) => setAsk({ ...ask, requestType: x })} options={typeOpts} />
        <TextField label="Tell us what you need" hint="Do not type a government number, bank account or salary." value={ask.details} onChange={(x) => setAsk({ ...ask, details: x })} multiline />
        <ErrorNote error={send.error} />
        <Note message={send.done} />
        <Button kind="primary" label="Send request" busy={send.busy} disabled={ask.details.trim().length < 3} onPress={async () => { if (await send.run(() => request("POST", "/v1/me/privacy-requests", ask), "Your request was sent. You will see its status below.")) { setAsk({ ...ask, details: "" }); mine.reload(); } }} />
      </Card>
      <Card title="My requests">
        <LoadState l={mine} what="your requests" empty="You have not asked anything yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {mine.data?.items.map((r) => (
            <Item key={r.id} title={statusLabel(r.requestType)} sub={`Asked ${fmtDate(r.receivedOn)} · due ${fmtDate(r.dueOn)}`} lines={[r.decision ? `${statusLabel(r.decision)}: ${r.decisionReason ?? ""}` : null]} right={<Badge text={statusLabel(r.status)} tone={statusTone(r.status)} />} />
          ))}
        </List>
      </Card>
      <Card title="Why the company holds my data, and my consent">
        <LoadState l={consent} what="consent" empty="Nothing is recorded yet. Ask HR or the data protection officer." isEmpty={(d) => d.current.length === 0} />
        <List>
          {consent.data?.current.map((c) => (
            <Item key={c.id} title={c.purposeLabel} sub={`${statusLabel(c.legalBasis)} · ${c.status === "not_required" ? "no consent needed" : statusLabel(c.status)}`} lines={[`Since ${fmtDate(c.effectiveOn)}`]} />
          ))}
        </List>
      </Card>
    </Body>
  );
}
