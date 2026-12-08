import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { Me } from "../lib/access";
import { download, request, type PayGroup, type Run, type RunEmployee } from "../lib/api";
import { fmtDate, fmtRange, peso, statusLabel, sumMoney } from "../lib/format";
import { go } from "../lib/nav";
import { PIPELINE, pipelineIndex, runCode } from "../lib/ops";
import { Pipeline } from "../ui/charts";
import { Badge, Banner, Body, Button, Card, Confirm, DateField, ErrorNote, Facts, FormSheet, Item, Link, List, LoadState, Note, RowWrap, Segments, SelectField, Sheet, statusTone, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";
import { usePeople, useRulesStatus } from "../ui/shared";
import { NUM, useLayout, useTheme } from "../ui/theme";

// Pay runs: start a run, compute it, deal with exceptions, see every line with the rule version and formula behind it, review, approve,
// lock, pay and post, with separation of duties said plainly and a locked run read only. The API decides; the screen offers only what
// the signed-in person could do, and says why when something is not offered.

const STATUS_NOTE: Record<string, string> = {
  draft: "Started, not yet worked out.",
  computed: "Worked out. Look at anything that needs attention, then mark it as reviewed.",
  reviewed: "Reviewed. Another person must approve it.",
  approved: "Approved. It can now be locked.",
  locked: "Locked. It never changes. It can now be paid.",
  paid: "Paid. It can now be posted to the accounts.",
  posted: "Posted. This run is finished.",
  voided: "Cancelled.",
};

/** The standing warning whenever a Country Pack rule in use has not been verified by a payroll specialist. */
export function PayrollBanner() {
  const rules = useRulesStatus(true);
  const [open, setOpen] = useState(false);
  if (rules.data === undefined || rules.loading) return null;
  if (rules.data === null) return <Banner>Could not check whether the Country Pack rules in use are verified. Treat everything on these screens as development only until a payroll specialist has verified them.</Banner>;
  if (rules.data.length === 0) return null;
  // one short warning on every payroll screen (D287); the list of rules opens on request, so the screen's work comes first
  return (
    <View style={{ gap: 2 }}>
      <Banner>{`Country Pack rules in use are unverified (${rules.data.length} not yet checked by a payroll specialist). Development use only: do not use these figures to pay anyone.`}</Banner>
      <Link label={open ? "Hide the rules" : `Show the ${rules.data.length} ${rules.data.length === 1 ? "rule" : "rules"}`} onPress={() => setOpen((o) => !o)} />
      {open ? (
        <T v="small" selectable>
          {rules.data.join("\n")}
        </T>
      ) : null}
    </View>
  );
}
export const PayBody = ({ children }: { children: ReactNode }) => (
  <Body>
    <PayrollBanner />
    {children}
  </Body>
);
const who = (id: string | null, me: Me): string => (id === null ? "Not yet" : id === me.userId ? "You" : "Another person");

export function RunsScreen({ me }: { me: Me }) {
  const runs = useLoad(() => request<{ items: Run[] }>("GET", "/v1/payroll/runs"), []);
  const groups = useLoad(() => request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups"), []);
  const canPrepare = me.permissions.includes("payroll.prepare");
  const [starting, setStarting] = useState(false);
  const group = (id: string) => groups.data?.items.find((g) => g.id === id);
  return (
    <PayBody>
      {canPrepare ? <Button kind="primary" icon="add" label="Start a run" onPress={() => setStarting(true)} /> : null}
      <Card title="Runs, newest first">
        <LoadState l={runs} what="pay runs" empty="No pay runs yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {[...(runs.data?.items ?? [])].sort((a, b) => b.periodStart.localeCompare(a.periodStart)).map((r) => (
            <Item key={r.id} title={fmtRange(r.periodStart, r.periodEnd)} sub={`${runCode(r.periodStart, group(r.payGroupId)?.frequency)} · ${group(r.payGroupId)?.code ?? ""} · pay date ${fmtDate(r.payDate)}`} lines={[`${r.counts.employees} people${r.counts.errors ? ` · ${r.counts.errors} errors` : ""}`]} right={<Badge text={r.status} tone={statusTone(r.status)} />} onPress={() => go(`/payroll/runs/${r.id}`)} />
          ))}
        </List>
      </Card>
      {starting ? <StartSheet groups={groups.data?.items ?? []} onClose={() => setStarting(false)} /> : null}
    </PayBody>
  );
}

function StartSheet({ groups, onClose }: { groups: PayGroup[]; onClose: () => void }) {
  const [f, setF] = useState({ payGroupId: "", start: "", end: "", pay: "" });
  const act = useAction();
  return (
    <FormSheet title="Start a pay run" submit={act.busy ? "Starting…" : "Start run"} busy={act.busy} error={act.error} disabled={!f.payGroupId || !f.start || !f.end || !f.pay} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<Run>("POST", "/v1/payroll/runs", { payGroupId: f.payGroupId, periodStart: f.start, periodEnd: f.end, payDate: f.pay })); if (r && typeof r === "object") { onClose(); go(`/payroll/runs/${r.id}`); } }}>
      <SelectField label="Pay group" value={f.payGroupId} onChange={(v) => setF({ ...f, payGroupId: v })} options={groups.map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
      <DateField label="Period starts" value={f.start} onChange={(v) => setF({ ...f, start: v })} />
      <DateField label="Period ends" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
      <DateField label="Pay date" value={f.pay} onChange={(v) => setF({ ...f, pay: v })} />
    </FormSheet>
  );
}

type RunView = "summary" | "outputs" | "variance";
export function RunScreen({ me, id, view: initial = "summary", action }: { me: Me; id: string; view?: RunView; action?: string }) {
  const [view, setView] = useState<RunView>(initial);
  return (
    <PayBody>
      <Segments<RunView> items={[{ key: "summary", label: "Summary and people" }, { key: "outputs", label: "Outputs" }, { key: "variance", label: "Variance" }]} value={view} onChange={setView} />
      {view === "summary" ? <RunSummary me={me} id={id} action={action} /> : null}
      {view === "outputs" ? <RunOutputs me={me} id={id} /> : null}
      {view === "variance" ? <RunVariance id={id} /> : null}
    </PayBody>
  );
}

function RunSummary({ me, id, action }: { me: Me; id: string; action?: string | undefined }) {
  const run = useLoad(() => request<Run>("GET", `/v1/payroll/runs/${id}`), [id]);
  const emps = useLoad(() => request<{ items: RunEmployee[] }>("GET", `/v1/payroll/runs/${id}/employees`), [id]);
  const people = usePeople();
  const [dialog, setDialog] = useState<null | "review" | "lock" | "pay" | "void" | { leave: RunEmployee }>(action === "review" ? "review" : null);
  const [verify, setVerify] = useState<null | { employees: number; matched: number; mismatches: Array<Record<string, unknown>> }>(null);
  const act = useAction();
  const r = run.data;
  const { wide } = useLayout();
  const reload = () => {
    run.reload();
    emps.reload();
  };
  const can = (p: string) => me.permissions.includes(p);
  const preparer = r ? r.preparedBy === me.userId || r.computedBy === me.userId : false;
  const status = r?.status ?? "";
  const locked = ["locked", "paid", "posted"].includes(status);
  const editable = ["draft", "computed"].includes(status);
  const name = (eid: string) => people.nameOf(eid) || "Employee";
  async function call(path: string, body?: unknown, message?: string) {
    const ok = await act.run(() => request("POST", `/v1/payroll/runs/${id}/${path}`, body ?? {}), message);
    if (ok) reload();
    return ok;
  }
  const items = emps.data?.items ?? [];
  const attention = items.filter((e) => e.status === "error" || e.status === "excluded" || e.reviewFlags.length > 0);
  const included = items.filter((e) => e.status !== "excluded");
  return (
    <>
      <LoadState l={run} what="the run" />
      {r ? (
        <>
          {items.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
              <Total label="Gross" value={sumMoney(included.map((e) => e.gross))} />
              <Total label="Deductions" value={sumMoney(included.map((e) => e.totalDeductions))} />
              <Total label={`Net pay · ${included.length} people`} value={sumMoney(included.map((e) => e.net))} strong />
            </View>
          ) : null}
          <Card title="Where this run stands">
            <T v="h2">{fmtRange(r.periodStart, r.periodEnd)}</T>
            {pipelineIndex(status) >= 0 ? <Pipeline steps={PIPELINE.map(statusLabel)} current={pipelineIndex(status)} /> : <Badge text={status} tone="danger" />}
            <T>
              <T v="h3">Status: {statusLabel(status)}.</T> {STATUS_NOTE[status] ?? ""}
            </T>
            <Facts
              rows={[
                ["Pay date", fmtDate(r.payDate)],
                ["People", `${r.counts.computed} worked out, ${r.counts.errors} with errors, ${r.counts.excluded} left out`],
                ["Gross", items.length ? `₱${peso(sumMoney(included.map((e) => e.gross)))}` : null],
                ["Net", items.length ? `₱${peso(sumMoney(included.map((e) => e.net)))}` : null],
                ["Employer cost", items.length ? `₱${peso(sumMoney(included.map((e) => e.employerCost)))}` : null],
                ["Prepared by", who(r.preparedBy, me)],
                ["Reviewed by", who(r.reviewedBy, me)],
                ["Approved by", who(r.approvedBy, me)],
                ["Locked by", who(r.lockedBy, me)],
                ...(r.paymentReference ? [["Payment reference", r.paymentReference] as [string, string]] : []),
                ...(r.reviewComment ? [["Review comment", r.reviewComment] as [string, string]] : []),
                ...(r.voidReason ? [["Cancelled because", r.voidReason] as [string, string]] : []),
              ]}
            />
            {locked ? <Note tone="info" message="This run is locked. Nothing in it can be changed." /> : null}
            {preparer && ["reviewed", "approved", "locked", "paid"].includes(status) && can("payroll.prepare") ? <Note tone="info" message="You prepared or reviewed this run, so someone else must approve it. This keeps the person who works out the pay apart from the person who releases it." /> : null}
            <ErrorNote error={act.error} />
            <Note message={act.done} />
            <RowWrap>
              {editable && can("payroll.prepare") ? <Button kind={status === "draft" ? "primary" : "secondary"} label="Compute" busy={act.busy} onPress={() => void call("compute", {}, "Worked out.")} /> : null}
              {status === "computed" && can("payroll.prepare") ? <Button kind="primary" label="Mark as reviewed…" onPress={() => setDialog("review")} /> : null}
              {status === "reviewed" && can("payroll.approve") && !preparer ? <Button kind="primary" label="Approve" busy={act.busy} onPress={() => void call("approve", {}, "Approved.")} /> : null}
              {status === "approved" && can("payroll.approve") && !preparer ? <Button kind="primary" label="Lock run…" onPress={() => setDialog("lock")} /> : null}
              {status === "locked" && can("payroll.approve") && !preparer ? <Button kind="primary" label="Mark as paid…" onPress={() => setDialog("pay")} /> : null}
              {status === "paid" && can("payroll.approve") && !preparer ? <Button kind="primary" label="Post to accounts" busy={act.busy} onPress={() => void call("post", {}, "Posted.")} /> : null}
              {locked ? <Button label="Check the stored result" busy={act.busy} onPress={async () => { const v = await act.run(() => request<{ employees: number; matched: number; mismatches: Array<Record<string, unknown>> }>("POST", `/v1/payroll/runs/${id}/verify`, {})); if (v && typeof v === "object") setVerify(v); }} /> : null}
              {["draft", "computed", "reviewed", "approved"].includes(status) && (can("payroll.prepare") || can("payroll.approve")) ? <Button kind="danger" label="Cancel run…" onPress={() => setDialog("void")} /> : null}
            </RowWrap>
            {verify ? (
              <Note tone={verify.mismatches.length ? "warn" : "accent"} message={`${verify.matched} of ${verify.employees} people matched. The run was worked out again from its own saved data and compared line by line with what is stored.${verify.mismatches.length ? ` Differences: ${verify.mismatches.map((m) => JSON.stringify(m)).join("; ")}` : " Every figure matched."}`} />
            ) : null}
          </Card>
          <Card title="Needs attention">
            {emps.data && attention.length === 0 ? <T v="muted">Nothing needs attention.</T> : null}
            <List>
              {attention.map((e) => (
                <Item key={e.id} title={name(e.employeeId)} accent={e.status === "error" ? "danger" : "warn"} sub={e.status === "error" ? `Error: ${e.error ?? ""}` : e.status === "excluded" ? `Left out: ${e.exclusionReason ?? ""}` : "Flagged for a comment at review"} lines={[e.reviewFlags.length ? e.reviewFlags.map((f) => String(f["kind"] ?? f["message"] ?? "flag")).join(", ") : null]} />
              ))}
            </List>
          </Card>
          <Card title="People in this run">
            <LoadState l={emps} what="people" />
            {wide ? (
              <PeopleTable
                items={items}
                name={name}
                onOpen={(eid) => go(`/payroll/runs/${id}/people/${eid}`)}
                action={editable && can("payroll.prepare") ? (e) => (e.status !== "excluded" ? <Button small kind="ghost" label="Leave out…" a11y={`Leave out ${name(e.employeeId)}`} onPress={() => setDialog({ leave: e })} /> : <Button small kind="ghost" label="Put back" a11y={`Put back ${name(e.employeeId)}`} onPress={() => void call("include", { employeeId: e.employeeId })} />) : undefined}
              />
            ) : null}
            {wide ? null : <List>
              {items.map((e) => (
                <View key={e.id}>
                  <Item title={name(e.employeeId)} sub={`Net ₱${peso(e.net)} · gross ₱${peso(e.gross)}`} lines={[`Deductions ₱${peso(e.totalDeductions)} · employer cost ₱${peso(e.employerCost)}`]} right={<Badge text={e.status} tone={statusTone(e.status)} />} onPress={() => go(`/payroll/runs/${id}/people/${e.employeeId}`)} a11y={`View the lines of ${name(e.employeeId)}`} />
                  {editable && can("payroll.prepare") ? (
                    <View style={{ flexDirection: "row", paddingBottom: 8 }}>
                      {e.status !== "excluded" ? <Button small kind="ghost" label="Leave out…" a11y={`Leave out ${name(e.employeeId)}`} onPress={() => setDialog({ leave: e })} /> : <Button small kind="ghost" label="Put back" a11y={`Put back ${name(e.employeeId)}`} onPress={() => void call("include", { employeeId: e.employeeId })} />}
                    </View>
                  ) : null}
                </View>
              ))}
            </List>}
          </Card>
          {dialog === "review" ? <ReasonSheet title="Mark as reviewed" label="Comment" hint={r.counts.flagged > 0 ? "Required: some people have flags that need a comment." : "Optional. Kept with the run."} required={r.counts.flagged > 0} submit="Mark as reviewed" path={`/v1/payroll/runs/${id}/review`} field="comment" onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
          {dialog === "lock" ? (
            <Confirm title="Lock this run?" confirmLabel="Lock run" busy={act.busy} error={act.error} onCancel={() => setDialog(null)} onConfirm={async () => { if (await call("lock")) setDialog(null); }}>
              A locked run never changes. Payslips, bank files and the journal are made from it, and the attendance days it used are locked. A mistake found later is put right in a new run, not by changing this one.
            </Confirm>
          ) : null}
          {dialog === "pay" ? <ReasonSheet title="Mark as paid" label="Payment reference" hint="The bank batch or transfer reference, up to 100 characters" required submit="Mark as paid" path={`/v1/payroll/runs/${id}/pay`} field="paymentReference" multiline={false} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
          {dialog === "void" ? <ReasonSheet title="Cancel this run?" intro="A cancelled run cannot be used again. Start a new run for the same period if the pay still has to be worked out." label="Reason" hint="Required." required danger submit="Cancel the run" path={`/v1/payroll/runs/${id}/void`} field="reason" onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
          {typeof dialog === "object" && dialog && "leave" in dialog ? <ReasonSheet title={`Leave ${name(dialog.leave.employeeId)} out of this run`} label="Reason" hint="Required. It is kept with the run." required submit="Leave out of this run" path={`/v1/payroll/runs/${id}/exclude`} field="reason" extra={{ employeeId: dialog.leave.employeeId }} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
        </>
      ) : null}
    </>
  );
}

function Total({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const { c } = useTheme();
  return (
    <Card style={{ flexBasis: 180, flexGrow: 1, padding: 12, gap: 2 }}>
      <T v="small">{label}</T>
      <Text style={{ color: strong ? c.accent : c.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.4, ...NUM }}>₱{peso(value)}</Text>
    </Card>
  );
}

/** The run's people as a table on wide screens (tablet, web); the phone shows the same people as a list. */
function PeopleTable({ items, name, onOpen, action }: { items: RunEmployee[]; name: (id: string) => string; onOpen: (employeeId: string) => void; action?: ((e: RunEmployee) => ReactNode) | undefined }) {
  const { c } = useTheme();
  const cell = { flex: 1, textAlign: "right" as const, color: c.text, fontSize: 13.5, ...NUM };
  const head = { flex: 1, textAlign: "right" as const, color: c.muted, fontSize: 12, fontWeight: "600" as const };
  return (
    <View accessibilityRole="list">
      <View style={{ flexDirection: "row", paddingVertical: 8, paddingHorizontal: 8, backgroundColor: c.surface2, borderRadius: 8 }}>
        <Text style={[head, { flex: 2, textAlign: "left" }]}>Employee</Text>
        <Text style={head}>Gross</Text>
        <Text style={head}>Deductions</Text>
        <Text style={head}>Net</Text>
        <Text style={[head, { flex: 0.8 }]}>Status</Text>
        {action ? <View style={{ width: 110 }} /> : null}
      </View>
      {items.map((e) => (
        <Pressable key={e.id} onPress={() => onOpen(e.employeeId)} accessibilityRole="button" accessibilityLabel={`${name(e.employeeId)}: net ₱${peso(e.net)}. View the lines.`} style={(st) => ({ flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: (st as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
          <Text numberOfLines={1} style={{ flex: 2, color: c.text, fontSize: 13.5, fontWeight: "600" }}>
            {name(e.employeeId)}
            {e.reviewFlags.length ? <Text style={{ color: c.warn, fontWeight: "500" }}>{"  "}flagged</Text> : null}
          </Text>
          <Text style={cell}>{peso(e.gross)}</Text>
          <Text style={cell}>{peso(e.totalDeductions)}</Text>
          <Text style={[cell, { fontWeight: "600" }]}>{peso(e.net)}</Text>
          <View style={{ flex: 0.8, alignItems: "flex-end" }}>
            <Badge text={statusLabel(e.status)} tone={statusTone(e.status)} />
          </View>
          {action ? <View style={{ width: 110, alignItems: "flex-end" }}>{action(e)}</View> : null}
        </Pressable>
      ))}
    </View>
  );
}

/** A sheet with one text field that posts { [field]: text } (plus `extra`). Used by review, pay, cancel and leave-out. */
export function ReasonSheet({ title, intro, label, hint, required, submit, path, field, extra, multiline = true, danger, onClose, onDone }: { title: string; intro?: string; label: string; hint?: string; required?: boolean; submit: string; path: string; field: string; extra?: Record<string, unknown>; multiline?: boolean; danger?: boolean; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const act = useAction();
  return (
    <FormSheet title={title} submit={submit} danger={danger} busy={act.busy} error={act.error} disabled={required ? !text.trim() : false} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", path, { ...extra, [field]: text.trim() }))) onDone(); }}>
      {intro ? <T>{intro}</T> : null}
      <TextField label={label} hint={hint} value={text} onChange={setText} multiline={multiline} />
    </FormSheet>
  );
}

interface Line {
  id: string;
  seq: number;
  componentCode: string;
  description: string;
  kind: string;
  amount: string;
  quantity: string | null;
  rate: string | null;
  formulaRef: string | null;
  ruleVersionId: string | null;
}
export function BreakdownScreen({ id, employeeId }: { id: string; employeeId: string }) {
  const people = usePeople();
  const lines = useLoad(() => request<{ lines: Line[] }>("GET", `/v1/payroll/runs/${id}/lines?employeeId=${employeeId}`), [id, employeeId]);
  const formulas = useLoad(async () => {
    const out: Record<string, string> = {};
    for (const vid of new Set((lines.data?.lines ?? []).map((l) => l.ruleVersionId).filter((x): x is string => !!x))) {
      try {
        out[vid] = (await request<{ formula: string }>("GET", `/v1/rules/versions/${vid}`)).formula;
      } catch {
        out[vid] = "";
      }
    }
    return out;
  }, [lines.data]);
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <PayBody>
      <T v="h1">{people.nameOf(employeeId) || "Pay breakdown"}</T>
      <T v="muted">Every line of this person's pay, with the rule version and formula that produced it.</T>
      <Card>
        <LoadState l={lines} what="the lines" empty="No lines." isEmpty={(d) => d.lines.length === 0} />
        <List>
          {lines.data?.lines.map((l) => (
            <Item key={l.id} title={l.description} sub={`#${l.seq} · ${l.componentCode} · ${statusLabel(l.kind)}`} right={<T v="mono" tone={l.kind === "earning" ? "accent" : undefined}>{`₱${peso(l.amount)}`}</T>} onPress={() => setOpen(l)} />
          ))}
        </List>
      </Card>
      {open ? (
        <Sheet title={open.description} onClose={() => setOpen(null)}>
          <Facts rows={[["Component", open.componentCode], ["Kind", statusLabel(open.kind)], ["Amount", `₱${peso(open.amount)}`], ["Rule version", open.formulaRef ?? "None"]]} />
          <T v="label">Formula</T>
          <T v="mono" selectable>
            {open.ruleVersionId ? formulas.data?.[open.ruleVersionId] || "Loading the formula…" : open.quantity ? `${open.quantity} × ${open.rate ?? ""}` : "From the pay rate and the attendance record"}
          </T>
        </Sheet>
      ) : null}
    </PayBody>
  );
}

function RunVariance({ id }: { id: string }) {
  const v = useLoad(() => request<{ previousRunId: string | null; thresholdPercent: string; people: Array<{ employeeNo: string; status: string; net: string; previousNet?: string; changePercent?: string }>; flagged: number }>("GET", `/v1/payroll/runs/${id}/variance`), [id]);
  return (
    <Card title="Variance against the last run">
      <LoadState l={v} what="the comparison" />
      {v.data ? (
        <>
          <T v="muted">{v.data.previousRunId ? `People whose net pay moved by more than ${v.data.thresholdPercent}% are flagged (${v.data.flagged}).` : "No earlier run to compare with, so every person is new."}</T>
          <List>
            {v.data.people.map((p) => (
              <Item key={p.employeeNo} title={p.employeeNo} sub={`Net ₱${peso(p.net)}${p.previousNet ? ` · was ₱${peso(p.previousNet)}` : ""}`} right={<View style={{ alignItems: "flex-end", gap: 4 }}><Badge text={statusLabel(p.status)} tone={p.status === "flagged" ? "warn" : "muted"} />{p.changePercent ? <T v="mono">{`${p.changePercent}%`}</T> : null}</View>} />
            ))}
          </List>
        </>
      ) : null}
    </Card>
  );
}

interface Output {
  id: string;
  kind: string;
  label: string;
  contentType: string;
  sizeBytes: number;
  generatedAt: string;
}
export const extOf = (t: string) => (t === "application/pdf" ? ".pdf" : t === "text/csv" ? ".csv" : ".txt");

function RunOutputs({ me, id }: { me: Me; id: string }) {
  const run = useLoad(() => request<Run>("GET", `/v1/payroll/runs/${id}`), [id]);
  const outs = useLoad(() => request<{ items: Output[]; payslips?: { expected: number; made: number } }>("GET", `/v1/payroll/runs/${id}/outputs`), [id]);
  const templates = useLoad(() => request<{ items: Array<{ code: string; name: string }> }>("GET", "/v1/payroll/bank-templates"), []);
  const [dialog, setDialog] = useState<null | "payslips" | "bank">(null);
  const [tpl, setTpl] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const act = useAction();
  const locked = run.data ? ["locked", "paid", "posted"].includes(run.data.status) : false;
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");
  async function make(path: string, body: unknown, message: (r: { generated?: number; unchanged?: number }) => string) {
    const r = await act.run(() => request<{ generated?: number; unchanged?: number }>("POST", `/v1/payroll/runs/${id}/${path}`, body));
    if (r) {
      outs.reload();
      setNote(message(typeof r === "object" ? r : {}));
    }
    setDialog(null);
  }
  return (
    <>
      {run.data && !locked ? <Note tone="info" message={`Payslips, the register, the journal and the bank file are made from a locked run. This run is ${statusLabel(run.data.status).toLowerCase()}.`} /> : null}
      <ErrorNote error={act.error} />
      <Note message={note} />
      {locked && canMake ? (
        <RowWrap>
          <Button label="Release payslips…" onPress={() => setDialog("payslips")} />
          <Button label="Payroll register" busy={act.busy} onPress={() => void make("register", {}, () => "Register generated.")} />
          <Button label="Journal file" busy={act.busy} onPress={() => void make("journal", {}, () => "Journal file generated.")} />
          <Button label="Bank file…" disabled={!templates.data?.items.length} onPress={() => setDialog("bank")} />
        </RowWrap>
      ) : null}
      {outs.data?.payslips && outs.data.payslips.made < outs.data.payslips.expected ? (
        <Banner>{`Payslips are missing for ${outs.data.payslips.expected - outs.data.payslips.made} of ${outs.data.payslips.expected} people, so their payslip e-mails cannot go out yet. They are made automatically within about 10 minutes of locking.`}</Banner>
      ) : null}
      <Card title="Generated files">
        <LoadState l={outs} what="the files" empty="Nothing has been generated for this run yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {outs.data?.items.map((o) => (
            <Item key={o.id} title={o.label} sub={`${statusLabel(o.kind)} · ${Math.max(1, Math.round(o.sizeBytes / 1024))} KB · ${fmtDate(o.generatedAt)}`} right={<IconButton icon="download-outline" label={`Download ${o.label}`} onPress={() => void act.run(() => download(`/v1/payroll/outputs/${o.id}/download`, `${o.label}${extOf(o.contentType)}`))} />} />
          ))}
        </List>
      </Card>
      {dialog === "payslips" ? (
        <Confirm title="Release payslips?" confirmLabel="Generate payslips" busy={act.busy} error={act.error} onCancel={() => setDialog(null)} onConfirm={() => void make("payslips", {}, (r) => `${r.generated ?? 0} payslips generated (${r.unchanged ?? 0} already up to date).`)}>
          {`This makes a payslip for every person in the run. Each employee can open their own payslip once the pay date has come (${run.data ? fmtDate(run.data.payDate) : ""}).`}
        </Confirm>
      ) : null}
      {dialog === "bank" && templates.data ? (
        <FormSheet title="Bank file" submit="Generate bank file" busy={act.busy} error={act.error} disabled={!tpl} onClose={() => setDialog(null)} onSubmit={() => void make("bank-file", { templateCode: tpl }, () => "Bank file generated.")}>
          <SelectField label="Bank layout" value={tpl} onChange={setTpl} options={templates.data.items.map((t) => ({ value: t.code, label: `${t.name} (${t.code})` }))} empty="Choose a layout" />
        </FormSheet>
      ) : null}
    </>
  );
}
