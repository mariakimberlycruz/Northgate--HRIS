import { Fragment, useEffect, useId, useState } from "react";
import { currentPlace, mapUrl, noPlaceText, placeProblem } from "./geo";
import { ApiError, request, qs, type LeaveRequest, type Me } from "./api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction, StatusPill, IconAction } from "./kit";
import { Icon } from "./icons";
import { InfoTip } from "./staff/infotip";
import { flagsOf, hhmm, type Day } from "./ops";
import { manilaDate } from "./mytime-data";
import { can, clocksInOut } from "./routes";
import { TeamTimeCard } from "./teamtime";
import { RequestApprovers } from "./approvers";
import { MyScheduleCard, MyScheduleChangesCard, ScheduleChangeDialog } from "./schedule";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, todayIso, useLoad } from "./ui";

// The time clock for every employee: clock in and out (the server's time), my attendance days, and my overtime and punch-correction
// requests. The API has allowed all of this since Block 13 (attendance.punch and attendance.request, own scope); the web had no screen.

interface Punch {
  id: string;
  direction: string;
  punchedAt: string;
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus?: string | null;
}
interface Overtime {
  id: string;
  workflowInstanceId?: string | null;
  workDate: string;
  minutes: number;
  reason: string | null;
  status: string;
}
interface Correction {
  id: string;
  workflowInstanceId?: string | null;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
}
const mins = (n: number) => (n === 0 ? "0" : `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`);
const minusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** Today's punches for one employee, the time worked so far (an open time in counts up to now), and the punch action. Shared by the clock
 * card and the overview's clock panel, so both always agree. */
export function useClock(employeeId: string, onPunch?: () => void) {
  const today = todayIso();
  const punches = useLoad(() => request<{ punches: Punch[] }>("GET", `/v1/attendance/employees/${employeeId}/punches${qs({ from: today, to: today })}`), [employeeId, today]);
  const [now, setNow] = useState(() => new Date());
  const act = useAction();
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const list = [...(punches.data?.punches ?? [])].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  const last = list[list.length - 1];
  const next = last?.direction === "in" ? "out" : "in";
  let worked = 0;
  let openSince: number | null = null;
  let firstIn: string | null = null;
  for (const p of list) {
    const t = Date.parse(p.punchedAt);
    if (p.direction === "in") {
      openSince = openSince ?? t;
      firstIn = firstIn ?? p.punchedAt;
    } else if (openSince !== null) {
      worked += t - openSince;
      openSince = null;
    }
  }
  if (openSince !== null) worked += Math.max(0, now.getTime() - openSince);
  const workedMin = Math.floor(worked / 60_000);
  async function punch() {
    const r = await act.run(async () => {
      // the clock only records a punch with the person's location (D355); without it nothing is sent
      const place = await currentPlace();
      const problem = placeProblem(place);
      if (problem || !("location" in place)) throw new ApiError(400, "location_required", problem ?? "Location is needed to clock in or out.");
      return request<{ direction: string; punchedAt: string; duplicate: boolean }>("POST", "/v1/attendance/punches", { direction: next, deviceId: "web", location: place.location });
    }, next === "in" ? "Clocked in." : "Clocked out.");
    if (r) {
      punches.reload();
      onPunch?.();
    }
  }
  return { today, now, punches, list, last, next, workedMin, firstIn, act, punch };
}

/** The overview's clock panel (concept 03): the state, the time worked today, a bar of the shift when it is known, and clock in or out. */
export function ClockHero({ employeeId, scheduledMinutes }: { employeeId: string; scheduledMinutes?: number }) {
  const c = useClock(employeeId);
  const headingId = useId();
  const clockedIn = c.last?.direction === "in";
  const share = scheduledMinutes && scheduledMinutes > 0 ? Math.min(1, c.workedMin / scheduledMinutes) : null;
  return (
    <section className="card ov-clock" aria-labelledby={headingId}>
      <div className="ov-clock-h">
        <h2 id={headingId} className={`live${clockedIn ? "" : " out"}`}>
          {c.punches.loading ? "Time clock" : clockedIn ? "Clocked in" : c.last ? "Clocked out" : "Not clocked in"}
        </h2>
        <span className="muted sm">Web punch · server time</span>
      </div>
      <p className="ov-clock-v" aria-label={`${mins(c.workedMin)} worked today`}>
        {c.workedMin === 0 ? "0h 00m" : mins(c.workedMin)}
      </p>
      <p className="muted sm">
        {c.firstIn ? `Since ${hhmm(c.firstIn)}` : `Now ${hhmm(c.now.toISOString())} in Manila`}
        {c.last && !clockedIn ? ` · out at ${hhmm(c.last.punchedAt)}` : ""}
      </p>
      <div className="ov-clock-track" aria-hidden="true">
        <svg viewBox="0 0 100 6" preserveAspectRatio="none" width="100%" height="6">
          <defs>
            <linearGradient id="ov-clock-g" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="#60a5fa" />
              <stop offset="1" stopColor="#4ade80" />
            </linearGradient>
          </defs>
          <rect x="0" y="0" height="6" rx="3" width={share !== null ? Math.max(2, share * 100) : clockedIn ? 50 : 0} fill="url(#ov-clock-g)" />
        </svg>
      </div>
      <div className="ov-clock-a">
        <a className="button" href="#/time">
          My time
        </a>
        <button type="button" className="primary" onClick={() => void c.punch()} disabled={c.act.busy || c.punches.loading}>
          {c.next === "in" ? "Clock in" : "Clock out"}
        </button>
      </div>
      <ErrorNote error={c.act.error ?? c.punches.error} />
      <Status message={c.act.done} />
    </section>
  );
}

/** The clock card: also shown on the home page and the time clock page. With the scheduled minutes of today, it draws a ring of
 * the time worked so far against the shift; without them (no schedule known yet) it shows the clock alone and never guesses a shift. */
export function ClockCard({ employeeId, more, onPunch, scheduledMinutes }: { employeeId: string; more?: boolean; onPunch?: () => void; scheduledMinutes?: number }) {
  const { today, now, punches, list, last, next, workedMin, act, punch } = useClock(employeeId, onPunch);
  const share = scheduledMinutes && scheduledMinutes > 0 ? Math.min(1, workedMin / scheduledMinutes) : null;
  const R = 50;
  const C = 2 * Math.PI * R;
  const headingId = useId();
  return (
    <section className={`card clock-card ${last?.direction === "in" ? "is-in" : last ? "is-out" : "is-none"}`} aria-labelledby={headingId}>
      <div className="card-head">
        <div className="title-info">
          <h2 id={headingId}>Time clock</h2>
          <InfoTip label="About the time clock">
            <p>The server's time is used, not this computer's. A second press within a minute is ignored.</p>
          </InfoTip>
        </div>
        <span className="card-sub">{fmtDate(today)} · server time, Manila</span>
      </div>
      <div className="clock">
        {share !== null ? (
          <div className="ring" role="img" aria-label={`${mins(workedMin)} worked of a ${mins(scheduledMinutes!)} shift today`}>
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <circle className="ring-track" cx="60" cy="60" r={R} />
              <circle className="ring-fill" cx="60" cy="60" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - share)} />
            </svg>
            <span className="ring-center">
              <b>{mins(workedMin)}</b>
              <span>of {mins(scheduledMinutes!)}</span>
            </span>
          </div>
        ) : null}
        <div className="clock-main">
          <p className="time" aria-label={`Time now in Manila: ${hhmm(now.toISOString())}`}>
            {hhmm(now.toISOString())}
          </p>
          <p>
            {punches.loading ? (
              <span className="muted">Checking your punches…</span>
            ) : last ? (
              <span className={`pill ${last.direction === "in" ? "pill-ok" : "pill-muted"}`}>{`${last.direction === "in" ? "Clocked in" : "Clocked out"} at ${hhmm(last.punchedAt)}`}</span>
            ) : (
              <span className="pill pill-warn">Not clocked in today</span>
            )}
          </p>
          {list.length > 0 ? (
            <ul className="plain punches" aria-label="Today's punches">
              {list.map((p) => (
                <Fragment key={p.id}>
                  <li className={`punch punch-${p.direction === "in" ? "in" : "out"}`}>
                    {p.direction} {hhmm(p.punchedAt)}
                  </li>
                  {p.location ? (
                    <li className="punch-place">
                      <a href={mapUrl(p.location)} target="_blank" rel="noopener noreferrer" aria-label={`Open where your ${p.direction === "in" ? "time in" : "time out"} at ${hhmm(p.punchedAt)} was recorded, on a map (opens in a new tab)`}>
                        View on map
                      </a>
                    </li>
                  ) : noPlaceText(p.locationStatus ?? null) ? (
                    <li className="punch-place hint">{noPlaceText(p.locationStatus ?? null)}</li>
                  ) : null}
                </Fragment>
              ))}
            </ul>
          ) : null}
          <div className="row">
            <button type="button" className={next === "in" ? "primary" : "ink"} onClick={() => void punch()} disabled={act.busy || punches.loading}>
              {next === "in" ? "Clock in" : "Clock out"}
            </button>
            {more ? (
              <a className="button" href="#/time">
                My time and requests
              </a>
            ) : null}
          </div>
        </div>
      </div>
      <ErrorNote error={act.error ?? punches.error} />
      <Status message={act.done} />
    </section>
  );
}

export function TimeClockPage({ me }: { me: Me }) {
  const emp = me.employee;
  const [from, setFrom] = useState(minusDays(todayIso(), 14));
  const [to, setTo] = useState(todayIso());
  const [dayStatus, setDayStatus] = useState("");
  const [reqStatus, setReqStatus] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const rangeError = from && to && from > to ? "The start date is after the end date." : null;
  const days = useLoad(
    () => (emp && clocksInOut(me) && from && to && !rangeError ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from, to })}`) : Promise.resolve({ days: [] as Day[] })),
    [emp?.id, from, to, rangeError, clocksInOut(me)],
  );
  // where each punch in these dates was made (D355), grouped by Manila date for the Location column
  const placed = useLoad(
    () => (emp && clocksInOut(me) && from && to && !rangeError ? request<{ punches: Punch[] }>("GET", `/v1/attendance/employees/${emp.id}/punches${qs({ from, to })}`).catch(() => ({ punches: [] as Punch[] })) : Promise.resolve({ punches: [] as Punch[] })),
    [emp?.id, from, to, rangeError, clocksInOut(me)],
  );
  const placesByDay = new Map<string, Punch[]>();
  for (const p of placed.data?.punches ?? []) {
    if (!p.location && !p.locationStatus) continue;
    const k = manilaDate(p.punchedAt);
    placesByDay.set(k, [...(placesByDay.get(k) ?? []), p]);
  }
  const ot = useLoad(() => (emp ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] as Overtime[] })), [emp?.id]);
  const corr = useLoad(() => (emp ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] as Correction[] })), [emp?.id]);
  const [dialog, setDialog] = useState<null | "ot" | "corr" | "sched">(null);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [schedTick, setSchedTick] = useState(0);
  const act = useAction();
  const inRange = (d: string) => (!from || d >= from) && (!to || d <= to);
  const todayShift = days.data?.days.find((d) => d.workDate === todayIso())?.scheduledMinutes ?? 0;
  const dayStatuses = [...new Set((days.data?.days ?? []).map((d) => d.status))].sort();
  const reqStatuses = [...new Set([...(ot.data?.items ?? []), ...(corr.data?.items ?? [])].map((r) => r.status))].sort();
  const shownDays = (days.data?.days ?? []).filter((d) => (!dayStatus || d.status === dayStatus) && (!flaggedOnly || flagsOf(d).length > 0));
  const shownOt = (ot.data?.items ?? []).filter((o) => inRange(o.workDate) && (!reqStatus || o.status === reqStatus));
  const shownCorr = (corr.data?.items ?? []).filter((c) => inRange(c.workDate) && (!reqStatus || c.status === reqStatus));
  const filtered = dayStatus !== "" || reqStatus !== "" || flaggedOnly || from !== minusDays(todayIso(), 14) || to !== todayIso();
  const canPunch = clocksInOut(me);
  const canAsk = can("attendance.request")(me);
  const pendingOt = (ot.data?.items ?? []).filter((o) => o.status === "pending").length;
  const pendingCorr = (corr.data?.items ?? []).filter((c) => c.status === "pending").length;
  const flaggedDays = (days.data?.days ?? []).filter((d) => flagsOf(d).length > 0).length;
  const canLeave = can("leave.request")(me);
  const leave = useLoad(() => (emp && canLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as LeaveRequest[] })) : Promise.resolve({ items: [] as LeaveRequest[] })), [emp?.id, canLeave]);
  const pendingLeave = (leave.data?.items ?? []).filter((r) => r.status === "pending").length;
  function resetFilters() {
    setFrom(minusDays(todayIso(), 14));
    setTo(todayIso());
    setDayStatus("");
    setReqStatus("");
    setFlaggedOnly(false);
  }
  if (!emp)
    return (
      <>
        <PageHeading>Time clock</PageHeading>
        <p>Your account has no employee record, so there is no time clock.</p>
      </>
    );
  return (
    <>
      <PageHeading>Time clock</PageHeading>
      <Status message={done} />
      <div className={`tc-top ${canPunch && canAsk ? "mt-top" : "tc-one"}`}>
        {/* today's shift length draws the ring of time worked against it; without a shift today the clock stands alone */}
        {canPunch ? <ClockCard employeeId={emp.id} onPunch={() => { placed.reload(); days.reload(); }} {...(todayShift ? { scheduledMinutes: todayShift } : {})} /> : null}
        {canAsk ? (
          <section className="card" aria-labelledby="tc-req-h">
            <div className="card-head">
              <h2 id="tc-req-h">Requests</h2>
              <span className="card-sub">Goes to your manager's approvals</span>
            </div>
            <div className="file-actions">
              <button type="button" className="action" onClick={() => setDialog("ot")}>
                <span className="action-ic ic-ot">
                  <Icon name="clock" />
                </span>
                <span>
                  <b>File overtime</b>
                  <span>Hours past your shift</span>
                </span>
              </button>
              <button type="button" className="action" onClick={() => setDialog("corr")}>
                <span className="action-ic ic-err">
                  <Icon name="edit" />
                </span>
                <span>
                  <b>Fix a punch</b>
                  <span>Missed or wrong</span>
                </span>
              </button>
              <button type="button" className="action" onClick={() => setDialog("sched")}>
                <span className="action-ic ic-ok">
                  <Icon name="time" />
                </span>
                <span>
                  <b>Change schedule</b>
                  <span>Shift or day off</span>
                </span>
              </button>
              {canLeave ? (
                <a className="action" href="#/leave">
                  <span className="action-ic ic-info">
                    <Icon name="leave" />
                  </span>
                  <span>
                    <b>File leave</b>
                    <span>Vacation or sick</span>
                  </span>
                </a>
              ) : null}
            </div>
          </section>
        ) : null}
        {canAsk ? (
          /* each count wears the colour of its request type above: overtime amber, punch fix red, leave blue; the row spans the full width under both cards */
          <ul className="tc-counts" aria-label="My requests waiting for approval">
              <li className="tcc tcc-ot">
                <b>{ot.data ? pendingOt : "…"}</b> overtime waiting
              </li>
              <li className="tcc tcc-fix">
                <b>{corr.data ? pendingCorr : "…"}</b> fixes waiting
              </li>
              {canLeave ? (
                <li className="tcc tcc-leave">
                  <b>{leave.data ? pendingLeave : "…"}</b> leave waiting
                </li>
              ) : null}
              {canPunch ? (
                <li className="tcc tcc-flag">
                  <b>{days.data ? flaggedDays : "…"}</b> days with flags in these dates
                </li>
              ) : null}
            </ul>
        ) : null}
      </div>
      {/* a manager's team time in / out sits here, not on Home (D205) */}
      {me.isManager ? <TeamTimeCard me={me} /> : null}
      <section className="card tc-filter" aria-labelledby="tc-filter-h">
        <div className="card-head">
          <h2 id="tc-filter-h">Filter</h2>
          <div className="row">
            <button type="button" className="small" onClick={() => { setFrom(minusDays(todayIso(), 7)); setTo(todayIso()); }}>
              Last 7 days
            </button>
            <button type="button" className="small" onClick={() => { setFrom(`${todayIso().slice(0, 8)}01`); setTo(todayIso()); }}>
              This month
            </button>
            <button type="button" className="small" onClick={() => { setFrom(minusDays(todayIso(), 60)); setTo(todayIso()); }}>
              Last 60 days
            </button>
            <button type="button" className="small" onClick={resetFilters} disabled={!filtered}>
              Reset
            </button>
          </div>
        </div>
        <div className="tc-filters" role="group" aria-label="Filter my attendance and requests">
          <TextField label="From" type="date" value={from} onChange={setFrom} error={rangeError} />
          <TextField label="To" type="date" value={to} onChange={setTo} />
          {canPunch ? <SelectField label="Day status" value={dayStatus} onChange={setDayStatus} empty="All days" options={dayStatuses.map((v) => ({ value: v, label: statusLabel(v) }))} /> : null}
          <SelectField label="Request status" value={reqStatus} onChange={setReqStatus} empty="All requests" options={reqStatuses.map((v) => ({ value: v, label: statusLabel(v) }))} />
          {canPunch ? (
            <label className="check tc-flag">
              <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} /> Only days with flags
            </label>
          ) : null}
        </div>
      </section>
      {/* a person who does not clock in and out has no attendance days: no My attendance card, the schedule cards take the row (D273) */}
      <div className={canPunch ? "mt-split tc-split" : "mt-split tc-split mt-solo mt-nohist"}>
      {canPunch ? (
      <Card title="My attendance">
        {days.loading ? <Loading what="your days" /> : <ErrorNote error={days.error} />}
        {days.data ? (
          <DataTable caption="My attendance days, newest first" filter={false}>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Status</th>
                <th scope="col">Worked</th>
                <th scope="col">Scheduled</th>
                <th scope="col">Flags</th>
                <th scope="col">Location</th>
              </tr>
            </thead>
            <tbody>
              {shownDays.length === 0 ? (
                <tr>
                  <td colSpan={6}>{days.data.days.length === 0 ? "No attendance days in these dates." : "No days match the filter."}</td>
                </tr>
              ) : (
                [...shownDays]
                  .sort((a, b) => b.workDate.localeCompare(a.workDate))
                  .map((d) => (
                    <tr key={d.workDate}>
                      <th scope="row">{fmtDate(d.workDate)}</th>
                      <td>
                        {d.status === "restday" ? <span className="pill pill-info">Rest day</span> : <StatusPill status={d.status} />}
                        {d.restDay && d.status !== "restday" ? ", rest day" : ""}
                        {d.locked ? " (locked)" : ""}
                      </td>
                      <td>{mins(d.workedMinutes)}</td>
                      <td>{mins(d.scheduledMinutes)}</td>
                      <td>{flagsOf(d).join(", ") || "None"}</td>
                      <td>
                        {(placesByDay.get(d.workDate) ?? []).map((p) => (
                          <div key={p.id}>
                            {p.location ? (
                              <a href={mapUrl(p.location)} target="_blank" rel="noopener noreferrer" aria-label={`Open where your ${p.direction === "in" ? "time in" : "time out"} at ${hhmm(p.punchedAt)} on ${fmtDate(d.workDate)} was recorded, on a map (opens in a new tab)`}>
                                {p.direction === "in" ? "In" : "Out"} {hhmm(p.punchedAt)} · map
                              </a>
                            ) : (
                              <span className="hint">{p.direction === "in" ? "In" : "Out"} {hhmm(p.punchedAt)}: {noPlaceText(p.locationStatus ?? null)?.toLowerCase()}</span>
                            )}
                          </div>
                        )) || null}
                        {(placesByDay.get(d.workDate) ?? []).length === 0 ? <span className="hint">{d.status === "restday" || d.workedMinutes === 0 ? "—" : "Not recorded"}</span> : null}
                      </td>
                    </tr>
                  ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      ) : null}
      <div className="mt-side">
        <MyScheduleCard employeeId={emp.id} />
        {canAsk ? <MyScheduleChangesCard employeeId={emp.id} reloadKey={schedTick} /> : null}
      </div>
      </div>
      {/* the two request lists sit side by side under the attendance table; the schedule cards fill the right column */}
      <div className="tc-reqs">
        <Card title="My overtime requests">
          {ot.loading ? <Loading what="overtime requests" /> : <ErrorNote error={ot.error} />}
          {ot.data ? (
            <DataTable caption="My overtime requests" filter={false}>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Time</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shownOt.length === 0 ? (
                  <tr>
                    <td colSpan={4}>{ot.data.items.length === 0 ? "No overtime requests." : "No overtime requests match the filter."}</td>
                  </tr>
                ) : (
                  shownOt.map((o) => (
                    <tr key={o.id}>
                      <th scope="row">{fmtDate(o.workDate)}</th>
                      <td>{mins(o.minutes)}</td>
                      <td>
                        <StatusPill status={o.status} />
                        <RequestApprovers instanceId={o.workflowInstanceId} status={o.status} label={`overtime on ${fmtDate(o.workDate)}`} />
                      </td>
                      <td>
                        {o.status === "pending" ? (
                          <IconAction icon="x" tip="Cancel" label={`Cancel the overtime request for ${fmtDate(o.workDate)}`} onClick={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} />
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
          ) : null}
        </Card>
        <Card title="My punch corrections">
          {corr.loading ? <Loading what="corrections" /> : <ErrorNote error={corr.error} />}
          {corr.data ? (
            <DataTable caption="My punch corrections" filter={false}>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Punch</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shownCorr.length === 0 ? (
                  <tr>
                    <td colSpan={4}>{corr.data.items.length === 0 ? "No correction requests." : "No correction requests match the filter."}</td>
                  </tr>
                ) : (
                  shownCorr.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">{fmtDate(c.workDate)}</th>
                      <td>
                        Time {c.direction} set to {hhmm(c.correctedAt)}
                      </td>
                      <td>
                        <StatusPill status={c.status} />
                        <RequestApprovers instanceId={c.workflowInstanceId} status={c.status} label={`punch fix on ${fmtDate(c.workDate)}`} />
                      </td>
                      <td>
                        {c.status === "pending" ? (
                          <IconAction icon="x" tip="Cancel" label={`Cancel the correction for ${fmtDate(c.workDate)}`} onClick={() => setCancel({ kind: "corrections", id: c.id, what: `the correction for ${fmtDate(c.workDate)}` })} />
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
          ) : null}
        </Card>
      </div>
      {dialog === "ot" ? <OvertimeDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); setDone("Overtime request sent."); ot.reload(); }} /> : null}
      {dialog === "corr" ? <CorrectionDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); setDone("Correction sent."); corr.reload(); }} /> : null}
      {dialog === "sched" ? <ScheduleChangeDialog employeeId={emp.id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setDone("Schedule change sent for approval."); setSchedTick((n) => n + 1); }} /> : null}
      {cancel ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { const ok = await act.run(async () => { await request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {}); return true; }); if (ok) { setCancel(null); ot.reload(); corr.reload(); } }}>
          <p>Cancel {cancel.what}? It stops waiting for approval.</p>
        </Confirm>
      ) : null}
    </>
  );
}

/** `initial` fills the form for one day picked on the time chart (the date, and the minutes past the shift when there are any). */
export function OvertimeDialog({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void; initial?: { date?: string; minutes?: number } }) {
  const m0 = initial?.minutes && initial.minutes > 0 ? Math.min(720, initial.minutes) : 60;
  const [f, setF] = useState({ date: initial?.date ?? todayIso(), hours: String(Math.floor(m0 / 60)), minutes: String(m0 % 60), reason: "", creditAs: "pay" });
  const act = useAction();
  const total = Number(f.hours || 0) * 60 + Number(f.minutes || 0);
  // paid, offset, or the person's choice, set by HR per employee (D270)
  const me = useLoad(() => request<Me>("GET", "/v1/me"), []);
  const handling = me.data?.employee?.overtimeHandling ?? "paid";
  const body = () => ({ workDate: f.date, minutes: total, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}), ...(handling === "choice" ? { creditAs: f.creditAs } : {}) });
  return (
    <Dialog title="Request overtime" onClose={onClose}>
      <Form label="Request overtime" onSubmit={async () => { const ok = await act.run(async () => { await request("POST", "/v1/attendance/overtime", body()); return true; }); if (ok) onDone(); }}>
        <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required hint="Up to 31 days ahead" />
        <div className="row top">
          <TextField label="Hours" value={f.hours} onChange={(v) => setF({ ...f, hours: v.replace(/\D/g, "") })} inputMode="numeric" />
          <TextField label="Minutes" value={f.minutes} onChange={(v) => setF({ ...f, minutes: v.replace(/\D/g, "") })} inputMode="numeric" />
        </div>
        {handling === "choice" ? (
          <fieldset>
            <legend>Take this overtime as</legend>
            <label className="check">
              <input type="radio" name="ot-credit" checked={f.creditAs === "pay"} onChange={() => setF({ ...f, creditAs: "pay" })} />
              Pay
            </label>
            <label className="check">
              <input type="radio" name="ot-credit" checked={f.creditAs === "offset"} onChange={() => setF({ ...f, creditAs: "offset" })} />
              Offset hours (time off to use later)
            </label>
          </fieldset>
        ) : handling === "offset" ? (
          <p className="muted">Your overtime is not paid: once approved, these hours are added to your offset, to take as time off.</p>
        ) : null}
        <Field label="Reason (optional)">{(p) => <textarea {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} rows={2} maxLength={500} />}</Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || total < 1 || total > 720}>
            Send request
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** `initial` fills the form for one day picked on the time chart: the date, which punch is most likely wrong, and its time. */
export function CorrectionDialog({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void; initial?: { date?: string; direction?: "in" | "out"; time?: string } }) {
  const [f, setF] = useState({ date: initial?.date ?? todayIso(), direction: (initial?.direction ?? "in") as string, time: initial?.time ?? "08:00", reason: "" });
  const act = useAction();
  return (
    <Dialog title="Fix a punch" onClose={onClose}>
      <Form label="Fix a punch" onSubmit={async () => { const ok = await act.run(async () => { await request("POST", "/v1/attendance/corrections", { workDate: f.date, direction: f.direction, correctedAt: `${f.date}T${f.time}:00+08:00`, reason: f.reason.trim() }); return true; }); if (ok) onDone(); }}>
        <TextField label="Work date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required />
        <SelectField label="Which punch" value={f.direction} onChange={(v) => setF({ ...f, direction: v })} options={[{ value: "in", label: "Time in" }, { value: "out", label: "Time out" }]} />
        <TextField label="Correct time (Manila)" type="time" value={f.time} onChange={(v) => setF({ ...f, time: v })} required />
        <Field label="Reason" hint="Required.">{(p) => <textarea {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} rows={2} maxLength={500} />}</Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.reason.trim() || !f.time}>
            Send correction
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
