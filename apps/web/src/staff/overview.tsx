import { useMemo, useState } from "react";
import { request, qs, type DirectoryItem, type LeaveRequest, type Me, type Task } from "../api";
import { Dialog, Form, statusLabel, useAction } from "../kit";
import { exceptionsOf, headcountSeries, linePoints, pctChange, pesoCompact, PIPELINE, pipelineIndex, runCode, streamStamp, summarise, sumMoney, toCentavos, type Day } from "../ops";
import { auditRoles, can, staffCan } from "../routes";
import { MyTimeDashboard } from "../mytime";
import { ErrorNote, Field, fmtDate, fmtRange, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import type { Run } from "./payroll";

// The Operations overview from the UI concept (c2-control), for staff: KPI tiles, the current pay run's pipeline and net-pay trend,
// attendance right now, headcount by month, the approval queue with approve and decline, attendance exceptions, and the event stream with
// the audit chain's state. Every figure comes from the existing API, so each role sees only what it may: a tile the person cannot read
// is left out, never shown empty. Charts are SVG with a text equivalent; nothing uses an inline style (the CSP forbids it).

interface PayGroup {
  id: string;
  code: string;
  frequency: string;
}
interface Person {
  id: string;
  firstName: string;
  lastName: string;
  status?: string;
  dateHired?: string;
  separatedOn?: string | null;
}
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
interface AuditEntry {
  id: string;
  occurredAt: string;
  action: string;
  actorUserId: string | null;
  reason: string | null;
}
interface ChainResult {
  ok: boolean;
  months: Array<{ month: string; ok: boolean; lastScheduledCheck: { at: string; status: string } | null }>;
}
const hm = (n: number) => `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`;
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
const time = (iso: string) => new Intl.DateTimeFormat("en-PH", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Manila" }).format(new Date(iso));

export function OverviewPage({ me }: { me: Me }) {
  const today = todayIso();
  const seePeople = staffCan("employee.read")(me);
  const seePay = staffCan("payroll.read")(me);
  const seeTime = staffCan("attendance.read")(me);
  const seeQueue = me.isManager || staffCan("leave.manage", "attendance.manage", "workflow.manage")(me);
  const seeAudit = auditRoles(me);

  const people = useLoad(() => (seePeople ? request<{ items: Person[] }>("GET", "/v1/employees?limit=200") : Promise.resolve({ items: [] as Person[] })), [seePeople]);
  const directory = useLoad(() => (can("directory.read")(me) ? request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] })) : Promise.resolve({ items: [] as DirectoryItem[] })), []);
  const seats = useLoad(() => (can("tenant.read", "user.read")(me) ? request<{ limit: number; used: number }>("GET", "/v1/tenant/seats").catch(() => null) : Promise.resolve(null)), []);
  const runs = useLoad(() => (seePay ? request<{ items: Run[] }>("GET", "/v1/payroll/runs") : Promise.resolve({ items: [] as Run[] })), [seePay]);
  const groups = useLoad(() => (seePay ? request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups") : Promise.resolve({ items: [] as PayGroup[] })), [seePay]);
  const days = useLoad(() => (seeTime ? request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date: today })}`) : Promise.resolve({ days: [] as Day[] })), [seeTime, today]);
  const users = useLoad(() => (can("user.read")(me) ? request<{ users: Array<{ id: string; email: string; displayName: string }> }>("GET", "/v1/users").catch(() => ({ users: [] })) : Promise.resolve({ users: [] })), []);
  const stream = useLoad(() => (seeAudit ? request<{ items: AuditEntry[] }>("GET", `/v1/audit-log${qs({ limit: 8 })}`) : Promise.resolve({ items: [] as AuditEntry[] })), [seeAudit]);
  const chain = useLoad(() => (seeAudit ? request<ChainResult>("GET", "/v1/audit-log/verification").catch(() => null) : Promise.resolve(null)), [seeAudit]);
  const tasks = useLoad(() => (seeQueue ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] as Task[] })), [seeQueue]);

  const live = useMemo(() => [...(runs.data?.items ?? [])].filter((r) => r.status !== "voided").sort((a, b) => b.periodStart.localeCompare(a.periodStart)), [runs.data]);
  const current = live[0];
  const trend = useMemo(() => live.slice(0, 6).reverse(), [live]);
  const nets = useLoad(async () => {
    const out: Record<string, string> = {};
    await Promise.all(
      trend.map(async (r) => {
        try {
          const items = (await request<{ items: Array<{ status: string; net: string }> }>("GET", `/v1/payroll/runs/${r.id}/employees`)).items;
          out[r.id] = sumMoney(items.filter((e) => e.status !== "excluded").map((e) => e.net));
        } catch {
          out[r.id] = "0";
        }
      }),
    );
    return out;
  }, [trend.map((r) => r.id).join(",")]);

  const nameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of directory.data?.items ?? []) m.set(d.id, d.name);
    for (const p of people.data?.items ?? []) m.set(p.id, `${p.firstName} ${p.lastName}`);
    return m;
  }, [directory.data, people.data]);
  const nameOf = (id: string) => nameMap.get(id) ?? "Employee";
  const userName = (id: string | null) => (id ? (users.data?.users.find((u) => u.id === id)?.displayName ?? `User ${id.slice(0, 8)}`) : "System");
  const handle = (id: string | null) => (id ? (users.data?.users.find((u) => u.id === id)?.email.split("@")[0] ?? id.slice(0, 8)) : "");

  const group = groups.data?.items.find((g) => g.id === current?.payGroupId);
  const code = current ? runCode(current.periodStart, group?.frequency) : "";
  const netNow = current ? nets.data?.[current.id] : undefined;
  const netPrev = live[1] ? nets.data?.[live[1].id] : undefined;
  const netSeries = trend.map((r) => Number(toCentavos(nets.data?.[r.id] ?? "0") / 100n));
  const personList = people.data?.items ?? [];
  const active = personList.filter((p) => p.status === "active" || p.status === "on_leave");
  const series = headcountSeries(personList.map((p) => ({ ...(p.dateHired ? { dateHired: p.dateHired } : {}), separatedOn: p.separatedOn ?? null, ...(p.status ? { status: p.status } : {}) })), today, 12);
  const s = summarise(days.data?.days ?? []);
  const exceptions = exceptionsOf(days.data?.days ?? []).slice(0, 8);
  const taskList = tasks.data?.tasks ?? [];
  const dueToday = taskList.filter((t) => t.dueAt && t.dueAt.slice(0, 10) <= today).length;
  const month = chain.data?.months.find((m) => m.month === today.slice(0, 7)) ?? chain.data?.months[chain.data.months.length - 1];
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();

  async function recompute() {
    if (!current) return;
    const ok = await act.run(async () => {
      await request("POST", `/v1/payroll/runs/${current.id}/compute`, {});
      return true;
    }, "Recomputed.");
    if (ok) {
      runs.reload();
      nets.reload();
    }
  }

  return (
    <>
      <div className="page-head">
        <PageHeading>Operations overview</PageHeading>
        <span className="mono">
          {fmtDate(today)}
          {current ? ` · period ${fmtRange(current.periodStart, current.periodEnd)}` : ""}
        </span>
      </div>
      <Status message={done ?? act.done} />
      <ErrorNote error={act.error} />

      <ul className="kpis">
        {seePeople ? (
          <li className="kpi">
            <h2>Headcount</h2>
            <a className="value" href="#/people">{people.data ? active.length : "…"}</a>
            {series.length > 1 ? <Sparkline values={series.map((x) => x.count)} label={`Headcount over the last 12 months: ${series.map((x) => x.count).join(", ")}`} /> : null}
            <span className="sub">{seats.data ? `seats ${seats.data.used} / ${seats.data.limit}` : "active and on leave"}</span>
          </li>
        ) : null}
        {seePay && current ? (
          <li className="kpi">
            <h2>Net · {code.replace(/^PR-\d{4}-/, "PR-")}</h2>
            <span className="value tone-accent">{netNow ? pesoCompact(netNow) : "…"}</span>
            {netSeries.length > 1 ? <Sparkline values={netSeries} label={`Net pay of the last ${netSeries.length} runs`} /> : null}
            <span className="sub">{netNow && netPrev ? (pctChange(netNow, netPrev) ?? "") : "net pay of the current run"}</span>
          </li>
        ) : null}
        {seeQueue ? (
          <li className="kpi">
            <h2>Queue</h2>
            <a className="value tone-warn" href="#/approvals">{tasks.data ? taskList.length : "…"}</a>
            <span className="sub">{dueToday} due today</span>
          </li>
        ) : null}
        {seeTime ? (
          <li className="kpi">
            <h2>Att. flags</h2>
            <a className="value tone-warn" href="#/attendance">{days.data ? s.flagged : "…"}</a>
            <span className="sub">today</span>
          </li>
        ) : null}
        {seePay && current ? (
          <li className="kpi">
            <h2>Run errors</h2>
            <a className={`value ${current.counts.errors ? "tone-danger" : ""}`} href={`#/payroll/runs/${current.id}`}>{current.counts.errors}</a>
            <span className="sub">{current.counts.flagged} warnings</span>
          </li>
        ) : null}
        {seeTime ? (
          <li className="kpi">
            <h2>Present now</h2>
            <span className="value">{days.data ? s.present : "…"}</span>
            <span className="sub">
              {s.late} late · {s.absent} absent
            </span>
          </li>
        ) : null}
      </ul>

      {seePay || seeTime || seePeople ? (
        <div className="ops">
          {seePay ? (
            <section className="card" aria-labelledby="pipeline-h">
              <div className="card-head">
                <h2 id="pipeline-h">Pipeline{current ? ` · ${code}` : ""}</h2>
                {current ? <span className="mono">{`${group?.frequency === "monthly" ? "monthly" : "semi-monthly"} · ${current.counts.employees} people`}</span> : null}
              </div>
              {runs.loading ? <Loading what="pay runs" /> : <ErrorNote error={runs.error} />}
              {runs.data && !current ? <p className="muted">No pay runs yet.</p> : null}
              {current ? (
                <>
                  <ol className="pipeline" aria-label={`Run status: ${statusLabel(current.status)}`}>
                    {PIPELINE.map((p, i) => {
                      const at = pipelineIndex(current.status);
                      const cls = i < at ? "done" : i === at ? "now" : "";
                      return (
                        <li key={p} className={cls} aria-current={i === at ? "step" : undefined}>
                          <span className="step" aria-hidden="true">{i < at ? "✓" : ""}</span>
                          {statusLabel(p)}
                          <span className="sr-only">{i < at ? " (done)" : i === at ? " (now)" : " (to do)"}</span>
                        </li>
                      );
                    })}
                  </ol>
                  <div className="row between">
                    <div className="row">
                      {current.status === "computed" && can("payroll.prepare")(me) ? (
                        <a className="button primary small" href={`#/payroll/runs/${current.id}`}>
                          Mark reviewed
                        </a>
                      ) : null}
                      {["reviewed", "approved", "locked", "paid"].includes(current.status) && can("payroll.approve")(me) ? (
                        <a className="button primary small" href={`#/payroll/runs/${current.id}`}>
                          {current.status === "reviewed" ? "Approve" : current.status === "approved" ? "Lock run" : current.status === "locked" ? "Mark paid" : "Post"}
                        </a>
                      ) : null}
                      <a className="button small" href={`#/payroll/runs/${current.id}`}>
                        Inspect run
                      </a>
                      {["draft", "computed"].includes(current.status) && can("payroll.prepare")(me) ? (
                        <button type="button" className="small" onClick={() => void recompute()} disabled={act.busy}>
                          Recompute
                        </button>
                      ) : null}
                    </div>
                    {users.data && users.data.users.length > 0 ? <span className="mono">{`preparer ${handle(current.preparedBy)}${current.approvedBy ? ` → approver ${handle(current.approvedBy)}` : ""}`}</span> : null}
                  </div>
                  {netSeries.length > 1 ? <AreaChart values={netSeries} labels={trend.map((r) => r.periodStart.slice(5).replace("-", "/"))} label={`Net pay of the last ${netSeries.length} runs, oldest first: ${trend.map((r) => `${fmtDate(r.periodStart)} ${pesoCompact(nets.data?.[r.id] ?? "0")}`).join(", ")}`} /> : null}
                </>
              ) : null}
            </section>
          ) : null}
          {seeTime || seePeople ? (
            <section className="card" aria-labelledby="att-h">
              <h2 id="att-h">Attendance · live</h2>
              {seeTime ? (
                days.loading ? (
                  <Loading what="attendance" />
                ) : (
                  <div className="att">
                    <Donut parts={[["present", Math.max(0, s.present - s.late)], ["late", s.late], ["leave", s.onLeave], ["absent", s.absent]]} label={`${s.present} present, ${s.late} late, ${s.onLeave} on leave, ${s.absent} absent`} />
                    <ul className="legend">
                      <li><span className="sw sw-present" aria-hidden="true" />{s.present} present</li>
                      <li><span className="sw sw-late" aria-hidden="true" />{s.late} late</li>
                      <li><span className="sw sw-leave" aria-hidden="true" />{s.onLeave} on leave</li>
                      <li><span className="sw sw-absent" aria-hidden="true" />{s.absent} absent</li>
                    </ul>
                  </div>
                )
              ) : null}
              {seePeople && people.data ? (
                <>
                  <h3 className="label">Headcount · 12 mo</h3>
                  <Bars values={series.map((x) => x.count)} labels={series.map((x) => x.label)} label={`Headcount at the end of each month: ${series.map((x) => `${x.month} ${x.count}`).join(", ")}`} />
                </>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {seeQueue || seeTime ? (
        <div className="ops even">
          {seeQueue ? (
            <section className="card" aria-labelledby="queue-h">
              <div className="card-head">
                <h2 id="queue-h">Approval queue</h2>
                <a className="mono" href="#/approvals">
                  open queue →
                </a>
              </div>
              {tasks.loading ? <Loading what="requests" /> : <ErrorNote error={tasks.error} />}
              {tasks.data && taskList.length === 0 ? <p className="muted">Nothing is waiting for you.</p> : null}
              <QueueList tasks={taskList.slice(0, 5)} nameOf={nameOf} today={today} onDone={(m) => { setDone(m); tasks.reload(); }} />
            </section>
          ) : null}
          {seeTime ? (
            <section className="card" aria-labelledby="exc-h">
              <div className="card-head">
                <h2 id="exc-h">Attendance exceptions</h2>
                <a className="mono" href="#/attendance">
                  attendance →
                </a>
              </div>
              {days.data && exceptions.length === 0 ? <p className="muted">Nothing needs attention today.</p> : null}
              <ul className="exceptions">
                {exceptions.map((e, i) => (
                  <li key={i}>
                    <span className={`kind k-${e.severity}`}>{e.kind}</span>
                    <div>
                      <strong>{nameOf(e.employeeId)}</strong>
                      <p>
                        {fmtDate(e.workDate)} · {e.detail}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}

      {me.employee ? (
        <>
          <h2 className="section-title">My time</h2>
          <MyTimeDashboard me={me} />
        </>
      ) : null}

      {seeAudit ? (
        <section className="card" aria-labelledby="stream-h">
          <div className="card-head">
            <h2 id="stream-h">Event stream</h2>
            {month ? <span className="mono">{`audit chain ${month.lastScheduledCheck ? `verified ${streamStamp(month.lastScheduledCheck.at)}` : "checked now"} · ${month.ok ? "unbroken" : "BROKEN"}`}</span> : chain.loading ? <span className="mono">checking the audit chain…</span> : null}
          </div>
          {chain.data && !chain.data.ok ? <p role="alert" className="note note-error">The audit chain check found a problem. Open the audit log.</p> : null}
          {stream.loading ? <Loading what="events" /> : <ErrorNote error={stream.error} />}
          {stream.data && stream.data.items.length === 0 ? <p className="muted">Nothing has happened yet.</p> : null}
          {stream.data && stream.data.items.length > 0 ? (
            <ul className="stream" aria-label="Latest events, newest first">
              {stream.data.items.map((e) => (
                <li key={e.id}>
                  <time dateTime={e.occurredAt}>{streamStamp(e.occurredAt)}</time>
                  <span>
                    <span className="actor">{userName(e.actorUserId)}</span> {statusLabel(e.action.replace(/[._]/g, " "))}
                    {e.reason ? ` (reason: ${e.reason})` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <p>
            <a href="#/admin/audit">Open the audit log</a>
          </p>
        </section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The queue, with approve and decline (decline asks for the reason, as the inbox does)
// ---------------------------------------------------------------------------------------------------------------------

const KIND: Record<string, string> = { leave_request: "leave", overtime_request: "overtime", attendance_correction: "correction" };

function QueueList({ tasks, nameOf, today, onDone }: { tasks: Task[]; nameOf: (id: string) => string; today: string; onDone: (m: string) => void }) {
  const details = useLoad(async () => {
    const leave: Record<string, LeaveRequest> = {};
    await Promise.all(
      tasks.filter((t) => t.entityType === "leave_request").map(async (t) => {
        try {
          leave[t.entityId] = await request<LeaveRequest>("GET", `/v1/leave/requests/${t.entityId}`);
        } catch {
          /* shown without detail */
        }
      }),
    );
    const overtime: Record<string, Overtime> = {};
    const corrections: Record<string, Correction> = {};
    if (tasks.some((t) => t.entityType === "overtime_request")) for (const o of (await request<{ items: Overtime[] }>("GET", "/v1/attendance/overtime").catch(() => ({ items: [] as Overtime[] }))).items) overtime[o.id] = o;
    if (tasks.some((t) => t.entityType === "attendance_correction")) for (const c of (await request<{ items: Correction[] }>("GET", "/v1/attendance/corrections").catch(() => ({ items: [] as Correction[] }))).items) corrections[c.id] = c;
    return { leave, overtime, corrections };
  }, [tasks.map((t) => t.taskId).join(",")]);
  const [declining, setDeclining] = useState<{ t: Task; who: string } | null>(null);
  const act = useAction();
  const describe = (t: Task): { who: string; line: string } => {
    const d = details.data;
    const l = d?.leave[t.entityId];
    if (l) return { who: nameOf(l.employeeId), line: `${l.leaveType} · ${fmtRange(l.startDate, l.endDate)} · ${l.days} ${Number(l.days) === 1 ? "day" : "days"}${l.reason ? ` (${l.reason})` : ""}` };
    const o = d?.overtime[t.entityId];
    if (o) return { who: nameOf(o.employeeId), line: `${fmtDate(o.workDate)} · ${hm(o.minutes)}${o.reason ? ` · ${o.reason}` : ""}` };
    const c = d?.corrections[t.entityId];
    if (c) return { who: nameOf(c.employeeId), line: `Time ${c.direction} set to ${time(c.correctedAt)} · ${fmtDate(c.workDate)}` };
    return { who: statusLabel(t.definitionKey), line: "Open the queue for the details." };
  };
  async function approve(t: Task, who: string) {
    const ok = await act.run(async () => {
      await request("POST", `/v1/workflows/instances/${t.instanceId}/approve`, {});
      return true;
    });
    if (ok) onDone(`Approved: ${who}.`);
  }
  return (
    <>
      <ErrorNote error={act.error} />
      <ul className="queue">
        {tasks.map((t) => {
          const { who, line } = describe(t);
          const kind = KIND[t.entityType] ?? "request";
          const due = !!t.dueAt && t.dueAt.slice(0, 10) <= today;
          return (
            <li key={t.taskId} className={due ? "due" : undefined}>
              <span className="initials" aria-hidden="true">{initials(who) || "?"}</span>
              <div className="who-it">
                <span className={`tag tag-${kind}`}>{kind}</span>
                <strong>{who}</strong>
                {due ? <span className="due-text">{t.dueAt!.slice(0, 10) < today ? "Overdue" : "Due today"}</span> : null}
                <p>{line}</p>
              </div>
              <div className="acts">
                <button type="button" className="primary small" onClick={() => void approve(t, who)} disabled={act.busy} aria-label={`Approve: ${who}, ${kind}`}>
                  Approve
                </button>
                <button type="button" className="small" onClick={() => setDeclining({ t, who })} aria-label={`Decline: ${who}, ${kind}`}>
                  Decline
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {declining ? <DeclineDialog task={declining.t} who={declining.who} onClose={() => setDeclining(null)} onDone={() => { setDeclining(null); onDone(`Declined: ${declining.who}.`); }} /> : null}
    </>
  );
}

function DeclineDialog({ task, who, onClose, onDone }: { task: Task; who: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Dialog title={`Decline: ${who}`} onClose={onClose}>
      <Form label="Decline the request" onSubmit={async () => { const ok = await act.run(async () => { await request("POST", `/v1/workflows/instances/${task.instanceId}/reject`, { reason: reason.trim() }); return true; }); if (ok) onDone(); }}>
        <Field label="Reason" hint="Needed to decline. The person sees it.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !reason.trim()}>
            Decline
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
// Charts (SVG attributes and classes only)
// ---------------------------------------------------------------------------------------------------------------------

function Sparkline({ values, label }: { values: number[]; label: string }) {
  const p = linePoints(values, 120, 30, 4);
  const last = p[p.length - 1]!;
  return (
    <svg className="spark" viewBox="0 0 120 30" role="img" aria-label={label}>
      <path d={p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ")} />
      <circle cx={last.x} cy={last.y} r="3.5" />
    </svg>
  );
}

function AreaChart({ values, labels, label }: { values: number[]; labels: string[]; label: string }) {
  const W = 600;
  const H = 170;
  const p = linePoints(values, W, H, 10);
  const line = p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ");
  const area = `${line} L${p[p.length - 1]!.x},${H} L${p[0]!.x},${H} Z`;
  return (
    <figure className="chart">
      <svg className="area" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <path className="fill" d={area} />
        <path className="line" d={line} />
        {p.map((q, i) => (
          <circle key={i} className={i === p.length - 1 ? "end" : "pt"} cx={q.x} cy={q.y} r={i === p.length - 1 ? 6 : 4} />
        ))}
      </svg>
      <ul className="axis" aria-hidden="true">
        {labels.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </figure>
  );
}

function Donut({ parts, label }: { parts: Array<[string, number]>; label: string }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const total = parts.reduce((n, [, v]) => n + v, 0);
  let offset = 0;
  return (
    <svg className="donut" viewBox="0 0 116 116" role="img" aria-label={label}>
      <circle className="track" cx="58" cy="58" r={r} />
      {total > 0
        ? parts.map(([k, v]) => {
            const len = (v / total) * c;
            const el = <circle key={k} className={`seg-${k}`} cx="58" cy="58" r={r} strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} />;
            offset += len;
            return el;
          })
        : null}
    </svg>
  );
}

function Bars({ values, labels, label }: { values: number[]; labels: string[]; label: string }) {
  const W = 360;
  const H = 120;
  const n = values.length || 1;
  const gap = 8;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(...values, 1);
  return (
    <svg className="bars" viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={label}>
      {values.map((v, i) => {
        const h = Math.max(6, (v / max) * H);
        return <rect key={i} className={i === n - 1 ? "last" : undefined} x={i * (bw + gap)} y={H - h} width={bw} height={h} rx="4" />;
      })}
      {labels.map((l, i) => (
        <text key={i} x={i * (bw + gap) + bw / 2} y={H + 14} textAnchor="middle">
          {l}
        </text>
      ))}
    </svg>
  );
}

