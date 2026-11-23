import { useMemo, useState } from "react";
import { leaveAmount, request, qs, type DirectoryItem, type LeaveRequest, type Me, type Task } from "../api";
import { Dialog, Form, peso, statusLabel, useAction } from "../kit";
import { exceptionsOf, headcountSeries, hhmm, pctChange, pesoCompact, PIPELINE, pipelineIndex, runCode, streamStamp, summarise, sumMoney, toCentavos, type Day } from "../ops";
import { Icon } from "../icons";
import { addDays, mondayOf } from "../mytime-data";
import { auditRoles, can, clocksInOut, staffCan } from "../routes";
import { ClockHero } from "../time";
import { TeamTimeCard } from "../teamtime";
import { loadScheduleChanges, scheduleWhat } from "../schedule";
import { ErrorNote, Field, fmtDate, fmtRange, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import type { Run } from "./payroll";

// The Overview for staff, in concept 03 "Adaptive Split": a greeting with what needs doing, four KPI tiles, the net pay trend, the requests
// waiting with approve and decline, the activity stream with the audit chain's state, the clock panel, attendance this week with today's
// exceptions, and the next pay run. Every figure comes from the existing API, so each role sees only what it may: a tile the person cannot read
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
const weekday = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const fmtShort = (iso: string) => new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
const fmtLong = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const time = hhmm;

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
  // Monday to Friday of this week (days still ahead are not asked for)
  const weekDates = useMemo(() => [0, 1, 2, 3, 4].map((i) => addDays(mondayOf(today), i)), [today]);
  const week = useLoad(
    () => (seeTime ? Promise.all(weekDates.map(async (d) => ({ date: d, days: d > today ? null : (await request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date: d })}`)).days }))) : Promise.resolve([] as Array<{ date: string; days: Day[] | null }>)),
    [seeTime, weekDates.join(",")],
  );
  const tasks = useLoad(() => (seeQueue ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] as Task[] })), [seeQueue]);
  // approved leave, for "who is away" (the API returns only what this person may read; a refusal just hides the card)
  const seeLeave = staffCan("leave.read", "leave.manage")(me);
  const away = useLoad(() => (seeLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests${qs({ status: "approved" })}`).catch(() => ({ items: [] as LeaveRequest[] })) : Promise.resolve({ items: [] as LeaveRequest[] })), [seeLeave]);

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

  const first = (me.displayName ?? me.employee?.name ?? "").split(/\s+/)[0] ?? "";
  const hour = Number(new Intl.DateTimeFormat("en-PH", { hour: "numeric", hour12: false, timeZone: "Asia/Manila" }).format(new Date()));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const summaryLine = [
    seeQueue && tasks.data ? `${taskList.length} ${taskList.length === 1 ? "request is" : "requests are"} waiting` : null,
    seePay && current ? `pay run ${code} is ${statusLabel(current.status).toLowerCase()}` : null,
  ].filter(Boolean).join(" and ");
  const overdue = taskList.filter((t) => t.dueAt && t.dueAt.slice(0, 10) < today).length;
  const presentShare = active.length > 0 && days.data ? Math.min(1, s.present / active.length) : null;
  // HR at a glance: who is away today and in the next two weeks, people by department, new hires and work anniversaries
  const soon = addDays(today, 14);
  const awayList = (away.data?.items ?? []).filter((r) => r.endDate >= today && r.startDate <= soon).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const awayToday = awayList.filter((r) => r.startDate <= today).length;
  const depts = (() => {
    const m = new Map<string, number>();
    for (const d of directory.data?.items ?? []) m.set(d.department ?? "No department", (m.get(d.department ?? "No department") ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  })();
  const deptMax = Math.max(1, ...depts.map((d) => d[1]));
  const monthNow = today.slice(5, 7);
  const newHires = active.filter((p) => p.dateHired && p.dateHired >= addDays(today, -90)).sort((a, b) => (b.dateHired ?? "").localeCompare(a.dateHired ?? ""));
  const anniversaries = active
    .filter((p) => p.dateHired && p.dateHired.slice(5, 7) === monthNow && Number(today.slice(0, 4)) - Number(p.dateHired.slice(0, 4)) >= 1)
    .map((p) => ({ p, years: Number(today.slice(0, 4)) - Number(p.dateHired!.slice(0, 4)) }))
    .sort((a, b) => a.p.dateHired!.slice(8).localeCompare(b.p.dateHired!.slice(8)));

  return (
    <>
      <div className="ph">
        <div>
          <p className="eyebrow">{fmtLong(today)}</p>
          <PageHeading>{first ? `${greeting}, ${first}` : greeting}</PageHeading>
          <p className="muted">{summaryLine ? `${summaryLine.charAt(0).toUpperCase()}${summaryLine.slice(1)}.` : "Your company at a glance."}</p>
        </div>
        <div className="ph-a">
          {seePay && current ? (
            <a className="button" href={`#/payroll/runs/${current.id}`}>
              <Icon name="wallet" />
              Open pay run
            </a>
          ) : null}
          {seeQueue ? (
            <a className="button primary" href="#/approvals">
              <Icon name="inbox" />
              Review approvals
            </a>
          ) : null}
        </div>
      </div>
      <Status message={done ?? act.done} />
      <ErrorNote error={act.error} />

      <ul className="kpis ov-kpis">
        {seePeople ? (
          <li className="kpi">
            <h2>Headcount</h2>
            <a className="value" href="#/people">
              {people.data ? active.length : "…"}
            </a>
            <span className="sub">{seats.data ? `Seats ${seats.data.used} / ${seats.data.limit}` : "Active and on leave"}</span>
            {series.length > 1 ? <KpiBars values={series.map((x) => x.count)} label={`Headcount over the last 12 months: ${series.map((x) => x.count).join(", ")}`} /> : null}
          </li>
        ) : null}
        {seeTime ? (
          <li className="kpi">
            <h2>Present today</h2>
            <span className="value">
              {days.data ? s.present : "…"}
              {active.length > 0 ? <span className="of">/{active.length}</span> : null}
            </span>
            <span className="sub">
              {s.onLeave} on leave · {s.absent} absent
            </span>
            {presentShare !== null ? <KpiRing share={presentShare} label={`${Math.round(presentShare * 100)}% present`} /> : null}
          </li>
        ) : null}
        {seeQueue ? (
          <li className="kpi">
            <h2>Pending approvals</h2>
            <span className="value">{tasks.data ? taskList.length : "…"}</span>
            <span className="sub">
              {overdue > 0 ? <span className="t-bad">{overdue} overdue</span> : null}
              {overdue > 0 ? " · " : ""}
              {dueToday} due today
            </span>
            <a className="kpi-go" href="#/approvals" aria-label="Open approvals">
              <Icon name="chev" />
            </a>
          </li>
        ) : null}
        {seePay && current ? (
          <li className="kpi">
            <h2>Net pay · {code}</h2>
            <span className="value">{netNow ? pesoCompact(netNow) : "…"}</span>
            <span className="sub">{netNow && netPrev ? <><span className="t-ok">{pctChange(netNow, netPrev) ?? ""}</span> vs previous run</> : "Net pay of the current run"}</span>
            <a className="kpi-go" href={`#/payroll/runs/${current.id}`} aria-label="Open the pay run">
              <Icon name="chev" />
            </a>
          </li>
        ) : !seePeople && seeTime ? (
          <li className="kpi">
            <h2>Attendance flags</h2>
            <a className="value" href="#/attendance">
              {days.data ? s.flagged : "…"}
            </a>
            <span className="sub">Today</span>
          </li>
        ) : null}
        {seeTime ? (
          <li className="kpi">
            <h2>Late today</h2>
            <span className={`value ${s.late ? "tone-warn" : ""}`}>{days.data ? s.late : "…"}</span>
            <span className="sub">{s.incomplete} still without a time out</span>
          </li>
        ) : null}
        {seeTime || seeLeave ? (
          <li className="kpi">
            <h2>On leave today</h2>
            <span className="value">{days.data || away.data ? Math.max(s.onLeave, awayToday) : "…"}</span>
            <span className="sub">{awayList.length - awayToday > 0 ? `${awayList.length - awayToday} more in the next 14 days` : "none more in the next 14 days"}</span>
          </li>
        ) : null}
      </ul>

      <div className="ov-grid">
        <div className="ov-col">
          {seePay ? (
            <section className="card" aria-labelledby="trend-h">
              <div className="ov-card-h">
                <div>
                  <h2 id="trend-h">Net pay by period</h2>
                  <p className="muted">{current ? `${group?.frequency === "monthly" ? "Monthly" : "Semi-monthly"} · last ${trend.length} ${trend.length === 1 ? "run" : "runs"} · thousands of pesos` : "Pay runs"}</p>
                </div>
                {current ? <span className={`pill ${current.counts.errors ? "pill-err" : "pill-info"}`}>{current.counts.errors ? `${current.counts.errors} errors` : statusLabel(current.status)}</span> : null}
              </div>
              {runs.loading ? <Loading what="pay runs" /> : <ErrorNote error={runs.error} />}
              {runs.data && !current ? <p className="muted">No pay runs yet.</p> : null}
              {netSeries.length > 1 ? (
                <AreaChart values={netSeries} labels={trend.map((r) => fmtShort(r.periodStart))} label={`Net pay of the last ${netSeries.length} runs, oldest first: ${trend.map((r) => `${fmtDate(r.periodStart)} ${pesoCompact(nets.data?.[r.id] ?? "0")}`).join(", ")}`} />
              ) : current && nets.data ? (
                <p className="muted">The trend appears after the second pay run.</p>
              ) : null}
            </section>
          ) : null}

          {seeQueue ? <WaitingCard tasks={tasks.data ? taskList : null} loading={tasks.loading} error={tasks.error} nameOf={nameOf} today={today} onDone={(m) => { setDone(m); tasks.reload(); }} /> : null}

          {/* the team's time in / out sits in the wide column, under the approvals; Activity sits in the right column (D279), so both columns end near the same line */}
          {seeTime && seePeople ? <TeamTimeCard me={me} everyone /> : null}
        </div>

        <div className="ov-col">
          {me.employee && clocksInOut(me) ? <ClockHero employeeId={me.employee.id} /> : null}

          {seeTime ? (
            <section className="card" aria-labelledby="att-h">
              <div className="ov-card-h">
                <h2 id="att-h">Attendance this week</h2>
                <span className="muted sm">{active.length > 0 ? `${active.length} people` : ""}</span>
              </div>
              {week.loading ? <Loading what="attendance" /> : <ErrorNote error={week.error} />}
              {week.data ? <WeekStack days={week.data} today={today} /> : null}
              <ul className="legend">
                <li><i className="s-p" aria-hidden="true" />Present</li>
                <li><i className="s-l" aria-hidden="true" />Late</li>
                <li><i className="s-v" aria-hidden="true" />Leave</li>
                <li><i className="s-a" aria-hidden="true" />Absent</li>
              </ul>
              <h3 className="sub-h">Exceptions today</h3>
              {days.data && exceptions.length === 0 ? <p className="muted sm">Nothing needs attention today.</p> : null}
              <ul className="exc">
                {exceptions.map((e, i) => (
                  <li key={i}>
                    <span className={`exc-d${e.severity === "danger" ? " bad" : ""}`} aria-hidden="true" />
                    <span>
                      <strong>{nameOf(e.employeeId)}</strong>
                      <span className="muted"> · {statusLabel(e.kind.toLowerCase())} · {e.detail}</span>
                    </span>
                    <span className="muted sm">{fmtShort(e.workDate)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {seePay && current ? (
            <section className="card" aria-labelledby="run-h">
              <div className="ov-card-h">
                <h2 id="run-h">Next pay run</h2>
                <span className="pill pill-info">{statusLabel(current.status)}</span>
              </div>
              <p className="big num">{netNow ? `₱${peso(netNow)}` : "…"}</p>
              <p className="muted sm">
                {code} · {fmtRange(current.periodStart, current.periodEnd)} · {current.counts.employees} people
              </p>
              <ol className="mini-steps" aria-label={`Run status: ${statusLabel(current.status)}`}>
                {PIPELINE.map((p, i) => {
                  const at = pipelineIndex(current.status);
                  return <li key={p} className={i < at ? "done" : i === at ? "cur" : undefined} title={statusLabel(p)} />;
                })}
              </ol>
              {users.data && users.data.users.length > 0 ? <p className="muted sm">{`Prepared by ${handle(current.preparedBy)}${current.approvedBy ? ` · approved by ${handle(current.approvedBy)}` : ""}`}</p> : null}
              <div className="row tw:mt-3">
                <a className="button primary tw:flex-1" href={`#/payroll/runs/${current.id}`}>
                  Review the run
                </a>
                {["draft", "computed"].includes(current.status) && can("payroll.prepare")(me) ? (
                  <button type="button" onClick={() => void recompute()} disabled={act.busy}>
                    <Icon name="refresh" />
                    Recompute
                  </button>
                ) : null}
              </div>
            </section>
          ) : null}

          {seeAudit ? (
            <section className="card" aria-labelledby="stream-h">
              <div className="ov-card-h">
                <h2 id="stream-h">Activity</h2>
                {month ? (
                  <span className={`sm ${month.ok ? "t-ok" : "t-bad"} tw:inline-flex tw:items-center tw:gap-1`}>
                    <Icon name="shield" />
                    {`Audit chain ${month.ok ? "unbroken" : "BROKEN"}${month.lastScheduledCheck ? ` · checked ${streamStamp(month.lastScheduledCheck.at)}` : ""}`}
                  </span>
                ) : chain.loading ? (
                  <span className="muted sm">Checking the audit chain…</span>
                ) : null}
              </div>
              {chain.data && !chain.data.ok ? <p role="alert" className="note note-error">The audit chain check found a problem. Open the audit log.</p> : null}
              {stream.loading ? <Loading what="events" /> : <ErrorNote error={stream.error} />}
              {stream.data && stream.data.items.length === 0 ? <p className="muted">Nothing has happened yet.</p> : null}
              {stream.data && stream.data.items.length > 0 ? (
                <ol className="feed" aria-label="Latest events, newest first">
                  {stream.data.items.map((e) => (
                    <li key={e.id}>
                      <time className="f-t" dateTime={e.occurredAt}>
                        {streamStamp(e.occurredAt)}
                      </time>
                      <span className="f-d" aria-hidden="true" />
                      <span>
                        <strong>{userName(e.actorUserId)}</strong> {statusLabel(e.action.replace(/[._]/g, " ")).toLowerCase()}
                        {e.reason ? <span className="muted"> · reason: {e.reason}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
              <a className="link tw:mt-2" href="#/admin/audit">
                Open the audit log
                <Icon name="chev" />
              </a>
            </section>
          ) : null}
        </div>
      </div>

      {seeLeave || seePeople || depts.length > 0 ? (
        <div className="ov-hr">
          {seeLeave ? (
            <section className="card" aria-labelledby="away-h">
              <div className="ov-card-h">
                <h2 id="away-h">Who is on leave</h2>
                <span className="muted sm">today and the next 14 days</span>
              </div>
              {away.loading ? <Loading what="leave" /> : null}
              {away.data && awayList.length === 0 ? <p className="muted">Nobody is on approved leave in the next two weeks.</p> : null}
              <ul className="ov-list">
                {awayList.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <span className="ov-av" aria-hidden="true">{initials(nameOf(r.employeeId))}</span>
                    <span className="ov-list-t">
                      <strong>{nameOf(r.employeeId)}</strong>
                      <span className="muted sm">{r.leaveType} · {r.startDate === r.endDate ? fmtShort(r.startDate) : `${fmtShort(r.startDate)} – ${fmtShort(r.endDate)}`}</span>
                    </span>
                    {r.startDate <= today ? <span className="pill pill-info">Away today</span> : <span className="muted sm">in {Math.round((Date.parse(`${r.startDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)} d</span>}
                  </li>
                ))}
              </ul>
              <a className="link tw:mt-2" href="#/calendar">
                Leave calendar
                <Icon name="chev" />
              </a>
            </section>
          ) : null}

          {depts.length > 0 ? (
            <section className="card" aria-labelledby="dept-h">
              <div className="ov-card-h">
                <h2 id="dept-h">People by department</h2>
                <span className="muted sm">{directory.data?.items.length ?? 0} in the directory</span>
              </div>
              <ul className="ov-bars" aria-label="People by department">
                {depts.map(([dep, n]) => (
                  <li key={dep}>
                    <span className="ov-bars-l">{dep}</span>
                    <svg className="ov-bars-b" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                      <rect className="ov-bars-track" x="0" y="0" width="100" height="10" rx="5" />
                      <rect className="ov-bars-fill" x="0" y="0" width={Math.max(4, (100 * n) / deptMax)} height="10" rx="5" />
                    </svg>
                    <b>{n}</b>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {seePeople ? (
            <section className="card" aria-labelledby="cel-h">
              <div className="ov-card-h">
                <h2 id="cel-h">New hires and anniversaries</h2>
                <span className="muted sm">this month</span>
              </div>
              {people.loading ? <Loading what="people" /> : null}
              {people.data && newHires.length === 0 && anniversaries.length === 0 ? <p className="muted">No new hires in the last 90 days and no work anniversaries this month.</p> : null}
              <ul className="ov-list">
                {newHires.slice(0, 4).map((p) => (
                  <li key={`n-${p.id}`}>
                    <span className="ov-av ov-av-new" aria-hidden="true">{initials(`${p.firstName} ${p.lastName}`)}</span>
                    <span className="ov-list-t">
                      <strong>{p.firstName} {p.lastName}</strong>
                      <span className="muted sm">Joined {fmtShort(p.dateHired!)}</span>
                    </span>
                    <span className="pill pill-ok">New</span>
                  </li>
                ))}
                {anniversaries.slice(0, 6).map(({ p, years }) => (
                  <li key={`a-${p.id}`}>
                    <span className="ov-av ov-av-ann" aria-hidden="true">{initials(`${p.firstName} ${p.lastName}`)}</span>
                    <span className="ov-list-t">
                      <strong>{p.firstName} {p.lastName}</strong>
                      <span className="muted sm">{fmtShort(`${today.slice(0, 4)}${p.dateHired!.slice(4)}`)}</span>
                    </span>
                    <span className="pill pill-accent">{years} {years === 1 ? "year" : "years"}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The queue, with approve and decline (decline asks for the reason, as the inbox does)
// ---------------------------------------------------------------------------------------------------------------------

/** "Waiting for you": the oldest requests with approve and decline in place. Used on the staff Overview and on a manager's Home. */
export function WaitingCard({ tasks, loading, error, nameOf, today, onDone, limit = 5 }: { tasks: Task[] | null; loading: boolean; error: string | null; nameOf: (id: string) => string; today: string; onDone: (m: string) => void; limit?: number }) {
  return (
    <section className="card" aria-labelledby="queue-h">
      <div className="ov-card-h">
        <div>
          <h2 id="queue-h">Waiting for you</h2>
          <p className="muted">Oldest first · approve in place or open the inbox</p>
        </div>
        <a className="link" href="#/approvals">
          Open inbox
          <Icon name="chev" />
        </a>
      </div>
      {loading ? <Loading what="requests" /> : <ErrorNote error={error} />}
      {tasks && tasks.length === 0 ? (
        <div className="empty">
          <span className="empty-ic" aria-hidden="true">
            <Icon name="inbox" />
          </span>
          <h3>You're all caught up</h3>
          <p className="muted">No requests are waiting for you.</p>
        </div>
      ) : null}
      {tasks && tasks.length > limit ? <p className="muted sm">Showing {limit} of {tasks.length}. Open the inbox for the rest.</p> : null}
      <QueueList tasks={(tasks ?? []).slice(0, limit)} nameOf={nameOf} today={today} onDone={onDone} />
    </section>
  );
}

const KIND: Record<string, string> = { leave_request: "leave", overtime_request: "overtime", attendance_correction: "correction", schedule_change_request: "schedule" };
const KIND_TONE: Record<string, string> = { leave: "pill-info", overtime: "pill-warn", correction: "pill-muted", schedule: "pill-ok" };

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
    const schedule = tasks.some((t) => t.entityType === "schedule_change_request") ? await loadScheduleChanges() : null;
    return { leave, overtime, corrections, schedule };
  }, [tasks.map((t) => t.taskId).join(",")]);
  const [declining, setDeclining] = useState<{ t: Task; who: string } | null>(null);
  const act = useAction();
  const describe = (t: Task): { who: string; line: string } => {
    const d = details.data;
    const l = d?.leave[t.entityId];
    if (l) return { who: nameOf(l.employeeId), line: `${l.leaveType} · ${fmtRange(l.startDate, l.endDate)} · ${leaveAmount(l.days, l.unit)}${l.reason ? ` (${l.reason})` : ""}` };
    const o = d?.overtime[t.entityId];
    if (o) return { who: nameOf(o.employeeId), line: `${fmtDate(o.workDate)} · ${hm(o.minutes)}${o.reason ? ` · ${o.reason}` : ""}` };
    const c = d?.corrections[t.entityId];
    if (c) return { who: nameOf(c.employeeId), line: `Time ${c.direction} set to ${time(c.correctedAt)} · ${fmtDate(c.workDate)}` };
    const sc = d?.schedule?.changes[t.entityId];
    if (sc && d?.schedule) return { who: nameOf(sc.employeeId), line: `${scheduleWhat(sc, d.schedule.shifts)}${sc.reason ? ` (${sc.reason})` : ""}` };
    return { who: statusLabel(t.definitionKey ?? "request"), line: "Open the queue for the details." };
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
      <ul className="ap-mini">
        {tasks.map((t) => {
          const { who, line } = describe(t);
          const kind = KIND[t.entityType] ?? "request";
          const dueDay = t.dueAt ? t.dueAt.slice(0, 10) : null;
          const sla = !dueDay ? null : dueDay < today ? { cls: "bad", w: 100, text: "Overdue" } : dueDay === today ? { cls: "warn", w: 75, text: "Due today" } : { cls: "ok", w: 30, text: `Due ${fmtDate(dueDay)}` };
          return (
            <li key={t.taskId}>
              <span className="av" aria-hidden="true">
                {initials(who) || "?"}
              </span>
              <div className="ap-m">
                <p>
                  <strong>{who}</strong> <span className={`pill ${KIND_TONE[kind] ?? "pill-muted"}`}>{statusLabel(kind)}</span>
                </p>
                <p className="muted sm">{line}</p>
              </div>
              {sla ? (
                <span className={`sla ${sla.cls}`}>
                  <svg className="sla-bar" viewBox="0 0 44 5" preserveAspectRatio="none" aria-hidden="true">
                    <rect x="0" y="0" height="5" rx="2.5" width={(44 * sla.w) / 100} fill="currentColor" />
                  </svg>
                  <span>{sla.text}</span>
                </span>
              ) : (
                <span />
              )}
              <div className="ap-a">
                <button type="button" className="small" onClick={() => setDeclining({ t, who })} aria-label={`Decline: ${who}, ${kind}`}>
                  Decline
                </button>
                <button type="button" className="primary small" onClick={() => void approve(t, who)} disabled={act.busy} aria-label={`Approve: ${who}, ${kind}`}>
                  Approve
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
// Charts (concept 03). SVG attributes and classes only: the CSP forbids inline styles. Each has a text equivalent.
// ---------------------------------------------------------------------------------------------------------------------

/** Small bars in the corner of a KPI tile (the last one stands out). */
function KpiBars({ values, label }: { values: number[]; label: string }) {
  const W = 92;
  const H = 34;
  const n = values.length || 1;
  const gap = 3;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(...values, 1);
  return (
    <svg className="kpi-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {values.map((v, i) => {
        const h = Math.max(2, (v / max) * H);
        return <rect key={i} className={i === n - 1 ? "last" : undefined} x={i * (bw + gap)} y={H - h} width={bw} height={h} rx="2" />;
      })}
    </svg>
  );
}

/** A ring in the corner of a KPI tile. */
function KpiRing({ share, label }: { share: number; label: string }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  return (
    <svg className="kpi-ring" viewBox="0 0 46 46" role="img" aria-label={label}>
      <circle className="track" cx="23" cy="23" r={r} />
      <circle className="fill" cx="23" cy="23" r={r} strokeDasharray={`${share * c} ${c}`} />
    </svg>
  );
}

/** The net pay trend: an area with a soft gradient, dashed grid lines, a dot per run and the last one filled. */
function AreaChart({ values, labels, label }: { values: number[]; labels: string[]; label: string }) {
  const W = 600;
  const H = 180;
  const mn = Math.min(...values);
  const mx = Math.max(...values);
  const span = mx - mn || Math.max(1, mx * 0.1);
  const pad = 12;
  const pts = values.map((v, i) => ({ x: pad + (i * (W - pad * 2)) / Math.max(1, values.length - 1), y: H - 8 - ((v - mn + span * 0.15) / (span * 1.3)) * (H - 28) }));
  const line = pts.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join("");
  const area = `${line}L${pts[pts.length - 1]!.x.toFixed(1)},${H}L${pts[0]!.x.toFixed(1)},${H}Z`;
  return (
    <figure className="tw:m-0">
      <svg className="area" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <defs>
          <linearGradient id="ov-area-g" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" className="stop1" />
            <stop offset="1" className="stop2" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="grid-line" x1="0" x2={W} y1={H * f} y2={H * f} />
        ))}
        <path className="fill" d={area} fill="url(#ov-area-g)" />
        <path className="line" d={line} vectorEffect="non-scaling-stroke" />
        {pts.map((q, i) => (
          <circle key={i} className={i === pts.length - 1 ? "end" : "pt"} cx={q.x} cy={q.y} r={i === pts.length - 1 ? 4.5 : 3} />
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

/** Monday to Friday of this week: present, late, on leave and absent stacked per day; days still ahead are hatched. */
function WeekStack({ days, today }: { days: Array<{ date: string; days: Day[] | null }>; today: string }) {
  const sums = days.map((d) => ({ date: d.date, s: d.days ? summarise(d.days) : null }));
  const max = Math.max(1, ...sums.map((x) => (x.s ? x.s.present + x.s.onLeave + x.s.absent : 0)));
  const H = 110;
  const label = sums.map((x) => (x.s ? `${weekday(x.date)}: ${x.s.present} present (${x.s.late} late), ${x.s.onLeave} on leave, ${x.s.absent} absent` : `${weekday(x.date)}: not yet`)).join("; ");
  return (
    <div className="stack" role="img" aria-label={`Attendance this week. ${label}`}>
      {sums.map((x) => {
        if (!x.s) {
          return (
            <div key={x.date} className="stack-col future">
              <div className="stack-bar" />
              <span>{weekday(x.date)}</span>
            </div>
          );
        }
        const parts: Array<[string, number]> = [["p", Math.max(0, x.s.present - x.s.late)], ["l", x.s.late], ["v", x.s.onLeave], ["a", x.s.absent]];
        let y = H;
        return (
          <div key={x.date} className={`stack-col${x.date === today ? " tw:font-semibold" : ""}`}>
            <svg className="tw:w-full tw:max-w-[34px] tw:flex-1" viewBox={`0 0 34 ${H}`} preserveAspectRatio="none" aria-hidden="true">
              {parts.map(([k, v]) => {
                if (v === 0) return null;
                const h = (v / max) * H;
                y -= h;
                return <rect key={k} className={`fill-${k}`} x="0" y={y + 1} width="34" height={Math.max(0, h - 2)} rx="3" />;
              })}
            </svg>
            <span>{weekday(x.date)}</span>
          </div>
        );
      })}
    </div>
  );
}
