import { useEffect, useState, type ReactNode } from "react";
import { download, request, type Me } from "../api";
import { Banner, Confirm, Dialog, Form, SelectField, SubNav, TextField, peso, statusLabel, useAction, StatusPill, IconAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { usePeople } from "./shared";
import { canCollectClocks, TimeClockCard } from "./timeclock-card";
import { InfoTip } from "./infotip";
import { PIPELINE, pipelineIndex, sumMoney } from "../ops";

// 13b-3: payroll runs. Start a run, compute it, deal with the exceptions, see every line with the rule version and formula that produced
// it, review, approve, lock, pay and post, with separation of duties shown plainly and a locked run read only. The API decides who may do
// what; the screen shows only what the signed-in person could do and says why when something is not offered.

export interface Run {
  id: string;
  payGroupId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: string;
  preparedBy: string;
  computedBy: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  postedAt: string | null;
  voidReason: string | null;
  reviewComment: string | null;
  counts: { employees: number; computed: number; errors: number; excluded: number; flagged: number };
}
interface RunEmployee {
  id: string;
  employeeId: string;
  status: string;
  gross: string;
  totalDeductions: string;
  net: string;
  employerCost: string;
  error: string | null;
  exclusionReason: string | null;
  reviewFlags: Array<Record<string, unknown>>;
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
  taxable: boolean;
  preTax: boolean;
  formulaRef: string | null;
  ruleVersionId: string | null;
}
interface PayGroup {
  id: string;
  code: string;
  name: string;
  frequency: string;
}
/** D339: a period from the group's pay calendar. */
interface CalendarPeriod {
  month: string;
  index: number;
  of: number;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  nominalEnd: string;
  moved: boolean;
  runId: string | null;
}

/** The month before today, as YYYY-MM: where the list of calendar periods starts, so the one just ended can still be picked. */
const previousMonth = (): string => {
  const d = new Date(`${todayIso()}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1, 1);
  return d.toISOString().slice(0, 7);
};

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

// ---------------------------------------------------------------------------------------------------------------------
// The standing banner: whenever a rule in use has not been verified by a payroll specialist
// ---------------------------------------------------------------------------------------------------------------------

const rulesCache = new Map<string, { at: number; unverified: string[] | null }>();

/** Rule keys of the active pay components that have a published version nobody has verified (one call). null: could not be checked. */
async function unverifiedRules(): Promise<string[] | null> {
  try {
    return (await request<{ unverified: string[] }>("GET", "/v1/payroll/rules-status")).unverified;
  } catch {
    return null;
  }
}

export function PayrollFrame({ me, children }: { me: Me; children: ReactNode }) {
  const [state, setState] = useState<string[] | null | undefined>(() => {
    const hit = rulesCache.get(me.userId);
    return hit && Date.now() - hit.at < 20_000 ? hit.unverified : undefined;
  });
  useEffect(() => {
    let live = true;
    void unverifiedRules().then((u) => {
      rulesCache.set(me.userId, { at: Date.now(), unverified: u });
      if (live) setState(u);
    });
    return () => {
      live = false;
    };
  }, [me.userId]);
  return (
    <>
      {state === null ? (
        <Banner>Could not check whether the Country Pack rules in use are verified. Treat everything on these screens as development only until a payroll specialist has verified them.</Banner>
      ) : state && state.length > 0 ? (
        // one line on every payroll screen (D287); which rules sits behind the "i", so the warning stays and the page is not pushed down
        <Banner>
          <span className="banner-text">
            Country Pack rules in use are unverified ({state.length} not yet checked by a payroll specialist). Development use only: do not use these figures to pay anyone.
          </span>
          <InfoTip label="Which Country Pack rules are unverified" text="Rules" className="banner-tip">
            <ul className="banner-list">
              {state.map((r) => (
                <li key={r}>
                  <code>{r}</code>
                </li>
              ))}
            </ul>
          </InfoTip>
        </Banner>
      ) : null}
      {children}
    </>
  );
}

const who = (id: string | null, me: Me): string => (id === null ? "" : id === me.userId ? "You" : "Another person");

// ---------------------------------------------------------------------------------------------------------------------
// The list of runs, and starting one
// ---------------------------------------------------------------------------------------------------------------------

export function RunsPage({ me }: { me: Me }) {
  const runs = useLoad(() => request<{ items: Run[] }>("GET", "/v1/payroll/runs"), []);
  const groups = useLoad(() => request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups"), []);
  const canPrepare = me.permissions.includes("payroll.prepare");
  const [f, setF] = useState({ payGroupId: "", start: "", end: "", pay: "" });
  const periods = useLoad(() => (f.payGroupId ? request<{ items: CalendarPeriod[] }>("GET", `/v1/payroll/groups/${f.payGroupId}/periods?from=${previousMonth()}&count=4`) : Promise.resolve(null)), [f.payGroupId]);
  const act = useAction();
  async function start() {
    const r = await act.run(() => request<Run>("POST", "/v1/payroll/runs", { payGroupId: f.payGroupId, periodStart: f.start, periodEnd: f.end, payDate: f.pay }));
    if (r) window.location.hash = `#/payroll/runs/${r.id}`;
  }
  return (
    <PayrollFrame me={me}>
      <PageHeading>Pay runs</PageHeading>
      {canPrepare ? (
        <Card title="Start a run">
          <Form label="Start a pay run" onSubmit={start}>
            <div className="row top">
              <SelectField label="Pay group" value={f.payGroupId} onChange={(v) => setF({ ...f, payGroupId: v })} options={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
              {periods.data ? (
                <SelectField
                  label="Period from the pay calendar" value={periods.data.items.find((p) => p.periodStart === f.start && p.periodEnd === f.end)?.periodStart ?? ""}
                  onChange={(v) => { const p = periods.data!.items.find((x) => x.periodStart === v); if (p) setF({ ...f, start: p.periodStart, end: p.periodEnd, pay: p.payDate }); }}
                  options={periods.data.items.filter((p) => !p.runId).map((p) => ({ value: p.periodStart, label: `${fmtRange(p.periodStart, p.periodEnd)}${p.moved ? ` (cut-off moved from ${fmtDate(p.nominalEnd)})` : ""}` }))} empty="Or type the dates"
                />
              ) : null}
              <TextField label="Period starts" type="date" value={f.start} onChange={(v) => setF({ ...f, start: v })} required />
              <TextField label="Period ends" type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} required />
              <TextField label="Pay date" type="date" value={f.pay} onChange={(v) => setF({ ...f, pay: v })} required />
            </div>
            <ErrorNote error={act.error} />
            <button type="submit" className="primary" disabled={act.busy || !f.payGroupId || !f.start || !f.end || !f.pay}>
              {act.busy ? "Starting…" : "Start run"}
            </button>
          </Form>
        </Card>
      ) : null}
      <Card title="Runs">
        {runs.loading ? <Loading what="pay runs" /> : <ErrorNote error={runs.error} />}
        {runs.data ? (
          <DataTable caption="Pay runs, newest first">
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Pay date</th>
                <th scope="col">Pay group</th>
                <th scope="col">Status</th>
                <th scope="col">People</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No pay runs yet.</td>
                </tr>
              ) : (
                [...runs.data.items]
                  .sort((a, b) => b.periodStart.localeCompare(a.periodStart))
                  .map((r) => (
                    <tr key={r.id}>
                      <th scope="row">
                        <a href={`#/payroll/runs/${r.id}`}>{fmtRange(r.periodStart, r.periodEnd)}</a>
                      </th>
                      <td>{fmtDate(r.payDate)}</td>
                      <td>{groups.data?.items.find((g) => g.id === r.payGroupId)?.code ?? ""}</td>
                      <td><StatusPill status={r.status} /></td>
                      <td>{r.counts.employees}</td>
                    </tr>
                  ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
    </PayrollFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------------------------------------------------

export function RunNav({ id, current }: { id: string; current: "summary" | "outputs" | "variance" }) {
  return (
    <SubNav
      label="Run views"
      current={current}
      items={[
        { key: "summary", label: "Summary and people", href: `#/payroll/runs/${id}` },
        { key: "outputs", label: "Outputs", href: `#/payroll/runs/${id}/outputs` },
        { key: "variance", label: "Variance", href: `#/payroll/runs/${id}/variance` },
      ]}
    />
  );
}

export function RunPage({ me, id }: { me: Me; id: string }) {
  const run = useLoad(() => request<Run>("GET", `/v1/payroll/runs/${id}`), [id]);
  const emps = useLoad(() => request<{ items: RunEmployee[] }>("GET", `/v1/payroll/runs/${id}/employees`), [id]);
  const people = usePeople();
  const [dialog, setDialog] = useState<null | "review" | "lock" | "pay" | "void" | { leave: RunEmployee }>(null);
  const [verify, setVerify] = useState<null | { employees: number; matched: number; mismatches: Array<Record<string, unknown>> }>(null);
  const act = useAction();
  const r = run.data;
  const reload = () => {
    run.reload();
    emps.reload();
  };
  const can = (p: string) => me.permissions.includes(p);
  // the engine refuses the person who prepared or computed a run to approve, lock, pay or post it: say so rather than just not offering it
  const preparer = r ? r.preparedBy === me.userId || r.computedBy === me.userId : false;
  const status = r?.status ?? "";
  const locked = ["locked", "paid", "posted"].includes(status);
  const editable = ["draft", "computed"].includes(status);

  async function call(path: string, body?: unknown, message?: string) {
    const ok = await act.run(async () => {
      await request("POST", `/v1/payroll/runs/${id}/${path}`, body ?? {});
      return true;
    }, message);
    if (ok) reload();
    return ok;
  }

  const attention = (emps.data?.items ?? []).filter((e) => e.status === "error" || e.status === "excluded" || e.reviewFlags.length > 0);
  const name = (eid: string) => people.nameOf(eid) || "Employee";

  return (
    <PayrollFrame me={me}>
      <PageHeading>{r ? `Pay run: ${fmtRange(r.periodStart, r.periodEnd)}` : "Pay run"}</PageHeading>
      {run.loading ? <Loading what="the run" /> : <ErrorNote error={run.error} />}
      {r ? (
        <>
          <RunNav id={id} current="summary" />
          <RunStages status={status} />
          {emps.data ? <RunTotals items={emps.data.items} /> : null}
          {editable && canCollectClocks(me) ? <TimeClockCard /> : null}
          <Card title="Where this run stands">
            <p>
              <strong>Status: {statusLabel(status)}.</strong> {STATUS_NOTE[status] ?? ""}
            </p>
            <dl className="facts">
              <div>
                <dt>Pay date</dt>
                <dd>{fmtDate(r.payDate)}</dd>
              </div>
              <div>
                <dt>People</dt>
                <dd>
                  {r.counts.computed} worked out, {r.counts.errors} with errors, {r.counts.excluded} left out
                </dd>
              </div>
              <div>
                <dt>Prepared by</dt>
                <dd>{who(r.preparedBy, me) || "Not yet"}</dd>
              </div>
              <div>
                <dt>Reviewed by</dt>
                <dd>{who(r.reviewedBy, me) || "Not yet"}</dd>
              </div>
              <div>
                <dt>Approved by</dt>
                <dd>{who(r.approvedBy, me) || "Not yet"}</dd>
              </div>
              <div>
                <dt>Locked by</dt>
                <dd>{who(r.lockedBy, me) || "Not yet"}</dd>
              </div>
              {r.paymentReference ? (
                <div>
                  <dt>Payment reference</dt>
                  <dd>{r.paymentReference}</dd>
                </div>
              ) : null}
              {r.reviewComment ? (
                <div>
                  <dt>Review comment</dt>
                  <dd>{r.reviewComment}</dd>
                </div>
              ) : null}
              {r.voidReason ? (
                <div>
                  <dt>Cancelled because</dt>
                  <dd>{r.voidReason}</dd>
                </div>
              ) : null}
            </dl>
            {locked ? <p role="note">This run is locked. Nothing in it can be changed.</p> : null}
            {preparer && ["reviewed", "approved", "locked", "paid"].includes(status) && can("payroll.prepare") ? (
              <p role="note">You prepared or reviewed this run, so someone else must approve it. This keeps the person who works out the pay apart from the person who releases it.</p>
            ) : null}
            <ErrorNote error={act.error} />
            <Status message={act.done} />
            <div className="row">
              {editable && can("payroll.prepare") ? (
                <button type="button" className={status === "draft" ? "primary" : ""} onClick={() => void call("compute", {}, "Worked out.")} disabled={act.busy}>
                  Compute
                </button>
              ) : null}
              {status === "computed" && can("payroll.prepare") ? (
                <button type="button" className="primary" onClick={() => setDialog("review")}>
                  Mark as reviewed…
                </button>
              ) : null}
              {status === "reviewed" && can("payroll.approve") && !preparer ? (
                <button type="button" className="primary" onClick={() => void call("approve", {}, "Approved.")} disabled={act.busy}>
                  Approve
                </button>
              ) : null}
              {status === "approved" && can("payroll.approve") && !preparer ? (
                <button type="button" className="primary" onClick={() => setDialog("lock")}>
                  Lock run…
                </button>
              ) : null}
              {status === "locked" && can("payroll.approve") && !preparer ? (
                <button type="button" className="primary" onClick={() => setDialog("pay")}>
                  Mark as paid…
                </button>
              ) : null}
              {status === "paid" && can("payroll.approve") && !preparer ? (
                <button type="button" className="primary" onClick={() => void call("post", {}, "Posted.")} disabled={act.busy}>
                  Post to accounts
                </button>
              ) : null}
              {locked ? (
                <button
                  type="button"
                  onClick={async () => {
                    const v = await act.run(() => request<{ employees: number; matched: number; mismatches: Array<Record<string, unknown>> }>("POST", `/v1/payroll/runs/${id}/verify`, {}));
                    if (v) setVerify(v);
                  }}
                  disabled={act.busy}
                >
                  Check the stored result
                </button>
              ) : null}
              {["draft", "computed", "reviewed", "approved"].includes(status) && (can("payroll.prepare") || can("payroll.approve")) ? (
                <button type="button" onClick={() => setDialog("void")}>
                  Cancel this run…
                </button>
              ) : null}
            </div>
            {verify ? (
              <div role="status">
                <p>
                  <strong>
                    {verify.matched} of {verify.employees} people matched.
                  </strong>{" "}
                  The run was worked out again from its own saved data and compared line by line with what is stored.
                  {verify.mismatches.length > 0 ? " The differences are listed below." : " Every figure matched."}
                </p>
                {verify.mismatches.length > 0 ? (
                  <ul>
                    {verify.mismatches.map((m, i) => (
                      <li key={i}>{JSON.stringify(m)}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </Card>

          <Card title="Needs attention">
            {emps.loading ? <Loading what="people" /> : null}
            {attention.length === 0 && emps.data ? <p>Nothing needs attention.</p> : null}
            {attention.length > 0 ? (
              <ul className="plain">
                {attention.map((e) => (
                  <li key={e.id}>
                    <strong>{name(e.employeeId)}</strong>: {e.status === "error" ? `error: ${e.error ?? ""}` : e.status === "excluded" ? `left out: ${e.exclusionReason ?? ""}` : "flagged for a comment at review"}
                    {e.reviewFlags.length > 0 ? <span className="muted"> ({e.reviewFlags.map((f) => String(f["kind"] ?? f["message"] ?? "flag")).join(", ")})</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>

          <Card title="People in this run">
            {emps.data ? (
              <DataTable caption="Pay for each person in this run">
                <thead>
                  <tr>
                    <th scope="col">Employee</th>
                    <th scope="col">Status</th>
                    <th scope="col">Gross</th>
                    <th scope="col">Deductions</th>
                    <th scope="col">Net</th>
                    <th scope="col">Employer cost</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {emps.data.items.map((e) => (
                    <tr key={e.id}>
                      <th scope="row">{name(e.employeeId)}</th>
                      <td><StatusPill status={e.status} /></td>
                      <td>{peso(e.gross)}</td>
                      <td>{peso(e.totalDeductions)}</td>
                      <td>{peso(e.net)}</td>
                      <td>{peso(e.employerCost)}</td>
                      <td>
                        <div className="row">
                          <a className="button" href={`#/payroll/runs/${id}/people/${e.employeeId}`} aria-label={`View the lines of ${name(e.employeeId)}`}>
                            Lines
                          </a>
                          {editable && can("payroll.prepare") && e.status !== "excluded" ? (
                            <button type="button" onClick={() => setDialog({ leave: e })} aria-label={`Leave out ${name(e.employeeId)}`}>
                              Leave out…
                            </button>
                          ) : null}
                          {editable && can("payroll.prepare") && e.status === "excluded" ? (
                            <button
                              type="button"
                              aria-label={`Put back ${name(e.employeeId)}`}
                              onClick={async () => {
                                await call("include", { employeeId: e.employeeId });
                              }}
                            >
                              Put back
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : null}
          </Card>

          {dialog === "review" ? <ReviewDialog flagged={r.counts.flagged > 0} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} id={id} /> : null}
          {dialog === "lock" ? (
            <Confirm title="Lock this run?" confirmLabel="Lock run" busy={act.busy} error={act.error} onCancel={() => setDialog(null)} onConfirm={async () => { if (await call("lock")) setDialog(null); }}>
              <p>A locked run never changes. Payslips, bank files and the journal are made from it, and the attendance days it used are locked. A mistake found later is put right in a new run, not by changing this one.</p>
            </Confirm>
          ) : null}
          {dialog === "void" ? <VoidDialog id={id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
          {dialog === "pay" ? <PayDialog id={id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
          {typeof dialog === "object" && dialog && "leave" in dialog ? <LeaveOutDialog id={id} name={name(dialog.leave.employeeId)} employeeId={dialog.leave.employeeId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} /> : null}
        </>
      ) : null}
    </PayrollFrame>
  );
}

function ReviewDialog({ id, flagged, onClose, onDone }: { id: string; flagged: boolean; onClose: () => void; onDone: () => void }) {
  const [comment, setComment] = useState("");
  const act = useAction();
  return (
    <Dialog title="Mark as reviewed" onClose={onClose}>
      <Form label="Mark the run as reviewed" onSubmit={async () => { if (await act.run(async () => { await request("POST", `/v1/payroll/runs/${id}/review`, { comment: comment.trim() }); return true; })) onDone(); }}>
        <Field label="Comment" hint={flagged ? "Required: some people have flags that need a comment." : "Optional. Kept with the run."}>
          {(p) => <textarea {...p} value={comment} onChange={(e) => setComment(e.target.value)} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || (flagged && !comment.trim())}>
            {act.busy ? "Saving…" : "Mark as reviewed"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function PayDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState("");
  const act = useAction();
  return (
    <Dialog title="Mark as paid" onClose={onClose}>
      <Form label="Mark the run as paid" onSubmit={async () => { if (await act.run(async () => { await request("POST", `/v1/payroll/runs/${id}/pay`, { paymentReference: ref.trim() }); return true; })) onDone(); }}>
        <TextField label="Payment reference" value={ref} onChange={setRef} required hint="The bank batch or transfer reference, up to 100 characters" autoComplete="off" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !ref.trim()}>
            {act.busy ? "Saving…" : "Mark as paid"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function VoidDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Dialog title="Cancel this run?" onClose={onClose}>
      <Form label="Cancel the run" onSubmit={async () => { if (await act.run(async () => { await request("POST", `/v1/payroll/runs/${id}/void`, { reason: reason.trim() }); return true; })) onDone(); }}>
        <p>A cancelled run cannot be used again. Start a new run for the same period if the pay still has to be worked out.</p>
        <Field label="Reason" hint="Required.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !reason.trim()}>
            Cancel the run
          </button>
          <button type="button" onClick={onClose}>
            Keep the run
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function LeaveOutDialog({ id, name, employeeId, onClose, onDone }: { id: string; name: string; employeeId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Dialog title={`Leave ${name} out of this run`} onClose={onClose}>
      <Form label="Leave a person out of the run" onSubmit={async () => { if (await act.run(async () => { await request("POST", `/v1/payroll/runs/${id}/exclude`, { employeeId, reason: reason.trim() }); return true; })) onDone(); }}>
        <Field label="Reason" hint="Required. It is kept with the run.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !reason.trim()}>
            Leave out of this run
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// One person's lines: every line with the rule version and the formula behind it
// ---------------------------------------------------------------------------------------------------------------------

export function BreakdownPage({ me, id, employeeId }: { me: Me; id: string; employeeId: string }) {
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
  const sum = (kinds: string[]) => (lines.data?.lines ?? []).filter((l) => kinds.includes(l.kind)).reduce((n, l) => n + Math.round(Number(l.amount) * 100), 0) / 100;
  void sum;
  return (
    <PayrollFrame me={me}>
      <PageHeading>Pay breakdown: {people.nameOf(employeeId) || "Employee"}</PageHeading>
      <p>
        <a href={`#/payroll/runs/${id}`}>Back to the run</a>
      </p>
      {lines.loading ? <Loading what="the lines" /> : <ErrorNote error={lines.error} />}
      {lines.data ? (
        <DataTable caption="Every line of this person's pay">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Component</th>
              <th scope="col">Kind</th>
              <th scope="col">Amount</th>
              <th scope="col">Rule version</th>
              <th scope="col">Formula</th>
            </tr>
          </thead>
          <tbody>
            {lines.data.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.seq}</td>
                <th scope="row">
                  {l.description}
                  <span className="muted"> ({l.componentCode})</span>
                </th>
                <td>{statusLabel(l.kind)}</td>
                <td>{peso(l.amount)}</td>
                <td>{l.formulaRef ?? "None"}</td>
                <td>{l.ruleVersionId ? (formulas.data?.[l.ruleVersionId] || "Loading the formula…") : l.quantity ? `${l.quantity} × ${l.rate ?? ""}`.trim() : "From the pay rate and the attendance record"}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
    </PayrollFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Variance against the previous run
// ---------------------------------------------------------------------------------------------------------------------

interface VarianceRow {
  employeeNo: string;
  status: string;
  net: string;
  previousNet?: string;
  changePercent?: string;
}
export function VariancePage({ me, id }: { me: Me; id: string }) {
  const v = useLoad(() => request<{ previousRunId: string | null; thresholdPercent: string; people: VarianceRow[]; flagged: number }>("GET", `/v1/payroll/runs/${id}/variance`), [id]);
  return (
    <PayrollFrame me={me}>
      <PageHeading>Variance against the last run</PageHeading>
      <RunNav id={id} current="variance" />
      {v.loading ? <Loading what="the comparison" /> : <ErrorNote error={v.error} />}
      {v.data ? (
        <>
          <p>
            {v.data.previousRunId ? `Compared with the run before it. People whose net pay moved by more than ${v.data.thresholdPercent}% are flagged (${v.data.flagged}).` : "No earlier run to compare with, so every person is new."}
          </p>
          <DataTable caption="Net pay compared with the last run">
            <thead>
              <tr>
                <th scope="col">Employee number</th>
                <th scope="col">Change</th>
                <th scope="col">Net pay</th>
                <th scope="col">Last net pay</th>
                <th scope="col">Moved by</th>
              </tr>
            </thead>
            <tbody>
              {v.data.people.map((p) => (
                <tr key={p.employeeNo}>
                  <th scope="row">{p.employeeNo}</th>
                  <td><StatusPill status={p.status} /></td>
                  <td>{peso(p.net)}</td>
                  <td>{peso(p.previousNet)}</td>
                  <td>{p.changePercent ? `${p.changePercent}%` : ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
    </PayrollFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Outputs of a locked run: payslips, register, journal, bank file; downloads
// ---------------------------------------------------------------------------------------------------------------------

interface Output {
  id: string;
  kind: string;
  label: string;
  contentType: string;
  sizeBytes: number;
  generatedAt: string;
}
const ext = (t: string) => (t === "application/pdf" ? ".pdf" : t === "text/csv" ? ".csv" : ".txt");

export function OutputsPage({ me, id }: { me: Me; id: string }) {
  const run = useLoad(() => request<Run>("GET", `/v1/payroll/runs/${id}`), [id]);
  const outs = useLoad(() => request<{ items: Output[]; payslips?: { expected: number; made: number } }>("GET", `/v1/payroll/runs/${id}/outputs`), [id]);
  const templates = useLoad(() => request<{ items: Array<{ code: string; name: string }> }>("GET", "/v1/payroll/bank-templates"), []);
  const [dialog, setDialog] = useState<null | "payslips" | "bank">(null);
  const [tpl, setTpl] = useState("");
  const act = useAction();
  const locked = run.data ? ["locked", "paid", "posted"].includes(run.data.status) : false;
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");

  async function make(path: string, body: unknown, message: (r: { generated?: number; unchanged?: number }) => string) {
    const r = await act.run(() => request<{ generated?: number; unchanged?: number }>("POST", `/v1/payroll/runs/${id}/${path}`, body));
    if (r) {
      act.clear();
      outs.reload();
      setNote(message(r));
    }
    setDialog(null);
  }
  const [note, setNote] = useState<string | null>(null);

  return (
    <PayrollFrame me={me}>
      <PageHeading info={<p>Each payslip PDF is downloaded with a password: the employee's number, a dash, and their birth month and day (for example EMP-000123-0714).</p>}>Run outputs</PageHeading>
      <RunNav id={id} current="outputs" />
      {run.data && !locked ? <p role="note">Payslips, the register, the journal and the bank file are made from a locked run. This run is {statusLabel(run.data.status).toLowerCase()}.</p> : null}
      {locked && outs.data?.payslips && outs.data.payslips.made < outs.data.payslips.expected ? (
        <Banner>
          {`Payslips are missing for ${outs.data.payslips.expected - outs.data.payslips.made} of ${outs.data.payslips.expected} people, so their payslip e-mails cannot go out yet. They are made automatically within about 10 minutes of locking${canMake ? "; to make them now, choose Release payslips and Generate payslips" : ""}. If this stays, ask your system administrator to check the audit trail for "payroll_run.payslips_failed".`}
        </Banner>
      ) : null}
      <ErrorNote error={act.error} />
      <Status message={note} />
      {locked && canMake ? (
        <div className="row">
          <button type="button" onClick={() => setDialog("payslips")}>
            Release payslips…
          </button>
          <button type="button" onClick={() => void make("register", {}, () => "Register generated.")} disabled={act.busy}>
            Payroll register
          </button>
          <button type="button" onClick={() => void make("journal", {}, () => "Journal file generated.")} disabled={act.busy}>
            Journal file
          </button>
          <button type="button" onClick={() => setDialog("bank")} disabled={!templates.data || templates.data.items.length === 0}>
            Bank file…
          </button>
        </div>
      ) : null}
      <Card title="Generated files">
        {outs.loading ? <Loading what="the files" /> : <ErrorNote error={outs.error} />}
        {outs.data ? (
          <DataTable caption="Files made from this run">
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Kind</th>
                <th scope="col">Size</th>
                <th scope="col">Made</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {outs.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>Nothing has been generated for this run yet.</td>
                </tr>
              ) : (
                outs.data.items.map((o) => (
                  <tr key={o.id}>
                    <th scope="row">{o.label}</th>
                    <td>{statusLabel(o.kind)}</td>
                    <td>{Math.max(1, Math.round(o.sizeBytes / 1024))} KB</td>
                    <td>{fmtDate(o.generatedAt)}</td>
                    <td>
                      <IconAction icon="download" tip="Download" label={`Download ${o.label}`} onClick={() => void act.run(() => download(`/v1/payroll/outputs/${o.id}/download`, `${o.label.replace(/[^A-Za-z0-9._-]+/g, "_")}${ext(o.contentType)}`))} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      {dialog === "payslips" ? (
        <Confirm title="Release payslips?" confirmLabel="Generate payslips" busy={act.busy} error={act.error} onCancel={() => setDialog(null)} onConfirm={() => void make("payslips", {}, (r) => `${r.generated ?? 0} payslips generated (${r.unchanged ?? 0} already up to date).`)}>
          <p>This makes a payslip for every person in the run. Each employee can open their own payslip from their Payslips page once the pay date has come ({run.data ? fmtDate(run.data.payDate) : ""}).</p>
        </Confirm>
      ) : null}
      {dialog === "bank" && templates.data ? (
        <Dialog title="Bank file" onClose={() => setDialog(null)}>
          <Form label="Bank file" onSubmit={() => make("bank-file", { templateCode: tpl }, () => "Bank file generated.")}>
            <SelectField label="Bank layout" value={tpl} onChange={setTpl} options={templates.data.items.map((t) => ({ value: t.code, label: `${t.name} (${t.code})` }))} empty="Choose a layout" />
            <div className="row">
              <button type="submit" className="primary" disabled={!tpl || act.busy}>
                Generate bank file
              </button>
              <button type="button" onClick={() => setDialog(null)}>
                Cancel
              </button>
            </div>
          </Form>
        </Dialog>
      ) : null}
      <p className="muted">Today is {fmtDate(todayIso())}.</p>
    </PayrollFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Concept 03: the run's stages as a stepper, and its totals as three tiles (exact sums of the people's figures, never floats)
// ---------------------------------------------------------------------------------------------------------------------

function RunStages({ status }: { status: string }) {
  const at = pipelineIndex(status);
  if (at < 0) return null;
  return (
    <section className="card" aria-label={`Run stages, now ${statusLabel(status)}`}>
      <ol className="steps">
        {PIPELINE.map((p, i) => (
          <li key={p} className={i < at ? "done" : i === at ? "cur" : undefined} aria-current={i === at ? "step" : undefined}>
            <span className="st-dot" aria-hidden="true">
              {i < at ? "✓" : i + 1}
            </span>
            <span className="st-l">{statusLabel(p)}</span>
            <span className="sr-only">{i < at ? " (done)" : i === at ? " (now)" : " (to do)"}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RunTotals({ items }: { items: RunEmployee[] }) {
  const counted = items.filter((e) => e.status !== "excluded" && e.status !== "error");
  return (
    <div className="tot">
      <section className="kpi">
        <h2>Gross</h2>
        <p className="value">₱{peso(sumMoney(counted.map((e) => e.gross)))}</p>
        <p className="sub">{counted.length} {counted.length === 1 ? "person" : "people"}</p>
      </section>
      <section className="kpi">
        <h2>Deductions</h2>
        <p className="value">₱{peso(sumMoney(counted.map((e) => e.totalDeductions)))}</p>
        <p className="sub">Contributions, tax and loans</p>
      </section>
      <section className="kpi net">
        <h2>Net pay</h2>
        <p className="value">₱{peso(sumMoney(counted.map((e) => e.net)))}</p>
        <p className="sub">Paid to employees</p>
      </section>
    </div>
  );
}
