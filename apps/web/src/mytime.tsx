import { useState, type ReactNode } from "react";
import { download, leaveAmount, request, qs, type BalanceLine, type LeaveRequest, type Me, type Payslip, type Task } from "./api";
import { Icon } from "./icons";
import { addDays, hm, hourRange, isOffsetType, mondayOf, punchDays, type PunchDay, type RawPunch } from "./mytime-data";
import { hhmm, hhmm24, type Day } from "./ops";
import { can, clocksInOut } from "./routes";
import { Dialog, Form, SelectField, TextField, useAction, IconAction } from "./kit";
import { ClockCard, CorrectionDialog, OvertimeDialog } from "./time";
import { TeamHistoryCard } from "./teamhistory";
import { ScheduleChangeDialog } from "./schedule";
import { DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, messageOf, Status, todayIso, useLoad } from "./ui";

// The employee's own dashboard (D174, redesigned to the approved sample): the clock and one place to file overtime, offset, a punch fix
// or leave; tiles for the week, leave left and requests; a day-by-day timeline of time in and time out; the history table; leave credits;
// and the payslips. It only reads the person's own records through the endpoints the time clock, leave and payslip screens already use.
// No inline styles (the Content-Security-Policy forbids them): bars and rings are SVG shapes sized by their attributes.

const DAYS_SHOWN = 14;
const isPending = (s: string) => s === "pending";

// `side` goes on top of the right column, above leave credits and payslips: Home puts a manager's "Waiting for you" there (D214)
export function MyTimeDashboard({ me, side }: { me: Me; side?: ReactNode }) {
  const emp = me.employee!;
  const today = todayIso();
  const from = addDays(today, -(DAYS_SHOWN - 1));
  const week = mondayOf(today);
  const approver = me.isManager || me.permissions.includes("leave.manage") || me.permissions.includes("attendance.manage");
  const canRequest = can("attendance.request")(me);
  const canLeave = can("leave.request")(me);
  const canSlips = can("payslip.read")(me);
  // HR set this person to not clock in and out: Home leaves out every time in / time out part, so the rest moves up
  const tracksTime = emp.clocksInOut !== false;

  const punches = useLoad(() => request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${emp.id}/punches${qs({ from, to: today })}`), [emp.id, from, today]);
  const days = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from: from < week ? from : week, to: today })}`).catch(() => ({ days: [] as Day[] })), [emp.id, from, today]);
  const balances = useLoad(() => (canLeave ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${emp.id}/balance`) : Promise.resolve({ balances: [] as BalanceLine[] })), [emp.id]);
  const leave = useLoad(() => (canLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as LeaveRequest[] })) : Promise.resolve({ items: [] as LeaveRequest[] })), [emp.id]);
  const ot = useLoad(() => (canRequest ? request<{ items: OtItem[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })), [emp.id]);
  const corr = useLoad(() => (canRequest ? request<{ items: CorrItem[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })), [emp.id]);
  const tasks = useLoad(() => (approver ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks").catch(() => ({ tasks: [] as Task[] })) : Promise.resolve({ tasks: [] as Task[] })), [approver]);
  const slips = useLoad(() => (canSlips ? request<{ items: Payslip[] }>("GET", "/v1/me/payslips").catch(() => ({ items: [] as Payslip[] })) : Promise.resolve({ items: [] as Payslip[] })), [canSlips]);

  const [dialog, setDialog] = useState<null | "ot" | "corr" | "sched">(null);
  // a day picked on the time chart, and then what to file for it
  const [picked, setPicked] = useState<PunchDay | null>(null);
  const [filing, setFiling] = useState<null | { kind: "ot" | "corr" | "offset"; row: PunchDay }>(null);
  const [done, setDone] = useState<string | null>(null);
  const [slipError, setSlipError] = useState<string | null>(null);

  const rows = punchDays(punches.data?.punches ?? [], from, today);
  const todayRow = rows[rows.length - 1];
  const dayMap = new Map((days.data?.days ?? []).map((d) => [d.workDate, d]));
  const weekDays = (days.data?.days ?? []).filter((d) => d.workDate >= week && d.workDate <= today);
  const weekMinutes = weekDays.reduce((n, d) => n + d.workedMinutes, 0);
  const lines = balances.data?.balances ?? [];
  const offset = lines.find((b) => isOffsetType(b));
  const totalAvailable = lines.filter((b) => !isOffsetType(b)).reduce((n, b) => n + Number(b.available || 0), 0);
  const pendingLeave = (leave.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pendingOt = (ot.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pendingCorr = (corr.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const myPending = pendingLeave + pendingOt + pendingCorr;
  const waiting = tasks.data?.tasks.length ?? 0;
  const slipList = [...(slips.data?.items ?? [])].sort((a, b) => b.payDate.localeCompare(a.payDate));

  const todayValue = !todayRow?.timeIn ? "—" : todayRow.timeOut ? hm(Math.max(0, (todayRow.outMin ?? 0) - (todayRow.inMin ?? 0))) : `In ${hhmm(todayRow.timeIn)}`;
  const todaySub = !todayRow?.timeIn ? "not clocked in yet" : todayRow.timeOut ? `${hhmm(todayRow.timeIn)} – ${hhmm(todayRow.timeOut)}` : "clocked in, not out yet";

  const reloadTime = () => {
    punches.reload();
    days.reload();
  };
  async function getSlip(p: Payslip) {
    setSlipError(null);
    try {
      await download(`/v1/me/payslips/${p.id}/download`, `payslip-${p.payDate}.pdf`);
      setDone(`Your payslip for ${fmtDate(p.payDate)} was downloaded.`);
    } catch (err) {
      setSlipError(messageOf(err));
    }
  }

  return (
    <>
      <Status message={done} />

      <div className="mt-top">
        {clocksInOut(me) ? <ClockCard employeeId={emp.id} more onPunch={reloadTime} {...(dayMap.get(today)?.scheduledMinutes ? { scheduledMinutes: dayMap.get(today)!.scheduledMinutes } : {})} /> : null}
        {canRequest || canLeave ? (
          <section className="card" aria-labelledby="file-h">
            <div className="card-head">
              <h2 id="file-h">File a request</h2>
              <span className="card-sub">Goes to your manager's approvals</span>
            </div>
            <div className="file-actions">
              {canRequest ? (
                <button type="button" className="action" onClick={() => setDialog("ot")}>
                  <span className="action-ic ic-ot">
                    <Icon name="clock" />
                  </span>
                  <span>
                    <b>File overtime</b>
                    <span>Hours past your shift</span>
                  </span>
                </button>
              ) : null}
              {canLeave ? (
                offset ? (
                  <a className="action" href={`#/leave?type=${encodeURIComponent(offset.leaveTypeId)}`}>
                    <span className="action-ic ic-ok">
                      <Icon name="swap" />
                    </span>
                    <span>
                      <b>File offset</b>
                      <span>{leaveAmount(offset.available || 0, offset.unit)} to use</span>
                    </span>
                  </a>
                ) : (
                  <button type="button" className="action" disabled aria-describedby="offset-note">
                    <span className="action-ic ic-ok">
                      <Icon name="swap" />
                    </span>
                    <span>
                      <b>File offset</b>
                      <span>Not set up yet</span>
                    </span>
                  </button>
                )
              ) : null}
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
              {canRequest ? (
                <button type="button" className="action" onClick={() => setDialog("corr")}>
                  <span className="action-ic ic-err">
                    <Icon name="edit" />
                  </span>
                  <span>
                    <b>Fix a punch</b>
                    <span>Missed or wrong</span>
                  </span>
                </button>
              ) : null}
              {canRequest ? (
                <button type="button" className="action" onClick={() => setDialog("sched")}>
                  <span className="action-ic ic-ok">
                    <Icon name="time" />
                  </span>
                  <span>
                    <b>Change schedule</b>
                    <span>Shift or day off</span>
                  </span>
                </button>
              ) : null}
            </div>
            {canLeave && balances.data && !offset ? (
              <p className="hint" id="offset-note">
                Offset is not set up for your company yet. HR can add a leave type named “Offset”.
              </p>
            ) : null}
          </section>
        ) : null}
      </div>

      <ul className="kpis mytime-kpis" aria-label="My time at a glance">
        {tracksTime ? (
          <>
            <li className="kpi">
              <h2>Today</h2>
              <span className="value">{punches.data ? todayValue : "…"}</span>
              <span className="sub">{todaySub}</span>
            </li>
            <li className="kpi">
              <h2>This week</h2>
              <span className="value">{days.data ? hm(weekMinutes) : "…"}</span>
              <WeekBars days={weekDays} week={week} today={today} />
              <span className="sub">worked since {fmtDate(week)}</span>
            </li>
          </>
        ) : null}
        {canLeave ? (
          <li className="kpi">
            <h2>Leave left</h2>
            <a className="value tone-accent" href="#/leave">
              {balances.data ? trimNum(totalAvailable) : "…"}
            </a>
            <SplitBar parts={lines.map((b, i) => ({ value: Number(b.available || 0), tone: leaveTone(b, i) }))} />
            <span className="sub">{offset ? `days · offset ${trimNum(Number(offset.available || 0))}` : "days available"}</span>
            {lines.length ? (
              <ul className="leave-left" aria-label="Leave left by type">
                {lines.map((b, i) => (
                  <li key={b.leaveTypeId} title={b.name}>
                    <svg className="leave-dot" viewBox="0 0 8 8" aria-hidden="true" focusable="false">
                      <circle className={`fill-${leaveTone(b, i)}`} cx="4" cy="4" r="4" />
                    </svg>
                    <span className="leave-code">{b.code}</span>
                    <b>{trimNum(Number(b.available || 0))}</b>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ) : null}
        <li className="kpi">
          <h2>My requests</h2>
          <span className={`value ${myPending ? "tone-warn" : ""}`}>{leave.data && ot.data && corr.data ? myPending : "…"}</span>
          <span className="sub">
            waiting · {pendingLeave} leave · {pendingOt} OT · {pendingCorr} fix
          </span>
        </li>
        {approver ? (
          <li className="kpi">
            <h2>To approve</h2>
            <a className={`value ${waiting ? "tone-warn" : ""}`} href="#/approvals">
              {tasks.data ? waiting : "…"}
            </a>
            <span className="sub">waiting for your decision</span>
          </li>
        ) : null}
      </ul>

      {tracksTime ? (
      <section className="card" aria-labelledby="tchart-h">
        <div className="card-head">
          <div>
            <h2 id="tchart-h">Time in and time out</h2>
            <span className="card-sub">Last {DAYS_SHOWN} days, Manila time</span>
          </div>
          <ul className="mt-legend" aria-hidden="true">
            <li>
              <span className="swatch sw-work" /> Worked
            </li>
            <li>
              <span className="swatch sw-ot" /> Overtime
            </li>
            <li>
              <span className="swatch sw-late" /> Late
            </li>
            <li>
              <span className="swatch sw-open" /> No time out
            </li>
            <li>
              <span className="swatch sw-leave" /> Leave
            </li>
            {canRequest || canLeave ? (
              <>
                <li>
                  <span className="swatch sw-filed-pending" /> Filed, waiting
                </li>
                <li>
                  <span className="swatch sw-filed-approved" /> Approved
                </li>
                <li>
                  <span className="swatch sw-filed-rejected" /> Rejected
                </li>
              </>
            ) : null}
          </ul>
        </div>
        {punches.loading ? <Loading what="your punches" /> : <ErrorNote error={punches.error} />}
        {punches.data ? <TimeTimeline rows={rows} dayMap={dayMap} today={today} filed={filedByDay(rows, ot.data?.items ?? [], corr.data?.items ?? [], leave.data?.items ?? [])} {...(canRequest || canLeave ? { onFile: setPicked } : {})} /> : null}
      </section>
      ) : null}

      {/* the history takes the full width when there are no leave credits or payslips to show beside it; with no history at all
          (a person who does not clock), the side cards sit side by side across the page */}
      <div className={!me.isManager && !tracksTime ? "mt-split mt-solo mt-nohist" : canLeave || canSlips ? "mt-split" : "mt-split mt-solo"}>
        {/* a manager sees their team's history here instead of their own (D219); their own stays on the Time clock page */}
        {me.isManager ? <TeamHistoryCard me={me} from={from} today={today} /> : !tracksTime ? null : (
        <section className="card mt-hist" aria-labelledby="thist-h">
          <div className="card-head">
            <h2 id="thist-h">Time history</h2>
            <a className="button small" href="#/time">
              Full history and requests
            </a>
          </div>
          {punches.data ? (
            <DataTable caption="My time in and time out, newest first">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Time in</th>
                  <th scope="col">Time out</th>
                  <th scope="col">Worked</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((r) => {
                  const d = dayMap.get(r.date);
                  const worked = d ? d.workedMinutes : r.inMin !== null && r.outMin !== null ? Math.max(0, r.outMin - r.inMin) : null;
                  const st = dayState(r, d, today);
                  return (
                    <tr key={r.date}>
                      <th scope="row">
                        {weekday(r.date)} {fmtDate(r.date)}
                      </th>
                      <td>{r.timeIn ? hhmm(r.timeIn) : "—"}</td>
                      <td>{r.timeOut ? hhmm(r.timeOut) : r.timeIn ? (r.date === today ? "still in" : "missing") : "—"}</td>
                      <td>{worked !== null && (r.timeIn || worked > 0) ? hm(worked) : "—"}</td>
                      <td>
                        <span className={`pill pill-${st.tone}`}>{st.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          ) : null}
        </section>
        )}

        <div className="mt-side">
          {side}
          {canLeave ? (
            <section className="card" aria-labelledby="credits-h">
              <div className="card-head">
                <h2 id="credits-h">Leave credits</h2>
                <a className="card-sub" href="#/leave">
                  Open leave
                </a>
              </div>
              {balances.loading ? <Loading what="leave credits" /> : <ErrorNote error={balances.error} />}
              {balances.data && lines.length === 0 ? <p className="muted">No leave credits yet.</p> : null}
              <ul className="credits">
                {lines.map((b, i) => {
                  const avail = Number(b.available || 0);
                  const total = Math.max(avail, Number(b.balance || 0)) + Number(b.pending || 0);
                  return (
                    <li key={b.leaveTypeId}>
                      <span className="credit-row">
                        <span>{b.name}</span>
                        <span>
                          <strong>{trimNum(avail)}</strong>{b.unit === "hours" ? (avail === 1 ? " hour" : " hours") : ""} left{Number(b.pending || 0) > 0 ? ` · ${trimNum(Number(b.pending))} waiting` : ""}
                        </span>
                      </span>
                      <Meter value={avail} max={total || 1} tone={isOffsetType(b) ? "warn" : i % 2 ? "info" : "brand"} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {canSlips ? (
            <section className="card" aria-labelledby="slips-h">
              <div className="card-head">
                <h2 id="slips-h">Payslips</h2>
                <a className="card-sub" href="#/payslips">
                  All payslips
                </a>
              </div>
              {slips.loading ? <Loading what="payslips" /> : <ErrorNote error={slips.error ?? slipError} />}
              {slips.data && slipList.length === 0 ? <p className="muted">Payslips appear here on the pay date.</p> : null}
              {slipList[0] ? (
                <div className="slip-latest">
                  <span className="pill pill-ok">Latest · paid {fmtDate(slipList[0].payDate)}</span>
                  <p className="slip-period">{fmtRange(slipList[0].periodStart, slipList[0].periodEnd)}</p>
                </div>
              ) : null}
              <ul className="slips">
                {slipList.slice(0, 12).map((p) => (
                  <li key={p.id}>
                    <span>
                      <b>{fmtRange(p.periodStart, p.periodEnd)}</b>
                      <span className="muted"> · paid {fmtDate(p.payDate)}</span>
                    </span>
                    <IconAction icon="download" tip="Download" label={`Download the payslip paid on ${fmtDate(p.payDate)}`} onClick={() => void getSlip(p)} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      {dialog === "ot" ? (
        <OvertimeDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Overtime request sent.");
            ot.reload();
          }}
        />
      ) : null}
      {picked ? (
        <DayFileDialog
          row={picked}
          day={dayMap.get(picked.date)}
          today={today}
          canRequest={canRequest}
          offset={canLeave ? offset ?? null : null}
          onClose={() => setPicked(null)}
          onChoose={(kind) => {
            setFiling({ kind, row: picked });
            setPicked(null);
          }}
        />
      ) : null}
      {filing?.kind === "corr" ? (
        <CorrectionDialog
          initial={fixGuess(filing.row)}
          onClose={() => setFiling(null)}
          onDone={() => {
            setFiling(null);
            setDone("Correction sent.");
            corr.reload();
          }}
        />
      ) : null}
      {filing?.kind === "ot" ? (
        <OvertimeDialog
          initial={{ date: filing.row.date, minutes: otGuess(dayMap.get(filing.row.date)) }}
          onClose={() => setFiling(null)}
          onDone={() => {
            setFiling(null);
            setDone("Overtime request sent.");
            ot.reload();
          }}
        />
      ) : null}
      {filing?.kind === "offset" && offset ? (
        <OffsetDialog
          date={filing.row.date}
          offset={offset}
          onClose={() => setFiling(null)}
          onDone={(msg) => {
            setFiling(null);
            setDone(msg);
            leave.reload();
            balances.reload();
          }}
        />
      ) : null}
      {dialog === "corr" ? (
        <CorrectionDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Correction sent.");
            corr.reload();
          }}
        />
      ) : null}
      {dialog === "sched" ? (
        <ScheduleChangeDialog
          employeeId={emp.id}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Schedule change sent for approval. You can follow it on the Time clock page.");
          }}
        />
      ) : null}
    </>
  );
}

/** The punch most likely to need a fix on a day: a missing time out, else a missing time in, else the time in as it stands. */
function fixGuess(r: PunchDay): { date: string; direction: "in" | "out"; time?: string } {
  if (r.timeIn && !r.timeOut) return { date: r.date, direction: "out" };
  if (!r.timeIn) return { date: r.date, direction: "in" };
  return { date: r.date, direction: "in", time: hhmm24(r.timeIn) };
}
/** Minutes past the shift on a day that are not yet approved as overtime (none when the day was not computed). */
const otGuess = (d: Day | undefined): number => Math.max(0, (d?.otMinutesAvailable ?? 0) - (d?.otMinutesApproved ?? 0));

/** One day picked on the time chart: what happened, and the three things a person files for a day. */
function DayFileDialog({ row, day, today, canRequest, offset, onClose, onChoose }: {
  row: PunchDay; day: Day | undefined; today: string; canRequest: boolean; offset: BalanceLine | null;
  onClose: () => void; onChoose: (kind: "ot" | "corr" | "offset") => void;
}) {
  const st = dayState(row, day, today);
  const extra = otGuess(day);
  const offsetLeft = offset ? Number(offset.available || 0) : 0;
  const summary = `${row.timeIn ? `in ${hhmm(row.timeIn)}` : "no time in"}${row.timeOut ? `, out ${hhmm(row.timeOut)}` : row.timeIn ? (row.date === today ? ", still in" : ", no time out") : ""}`;
  return (
    <Dialog title={`File for ${weekday(row.date)} ${fmtDate(row.date)}`} onClose={onClose}>
      <p className="day-pick-sum">
        {summary} · <span className={`pill pill-${st.tone}`}>{st.label}</span>
      </p>
      <div className="file-actions day-pick">
        {canRequest ? (
          <button type="button" className="action" onClick={() => onChoose("corr")}>
            <span className="action-ic ic-err">
              <Icon name="edit" />
            </span>
            <span>
              <b>Fix a punch</b>
              <span>{!row.timeIn ? "Add a missing time in" : !row.timeOut && row.date !== today ? "Add the missing time out" : "Correct a time in or out"}</span>
            </span>
          </button>
        ) : null}
        {canRequest ? (
          <button type="button" className="action" onClick={() => onChoose("ot")}>
            <span className="action-ic ic-ot">
              <Icon name="clock" />
            </span>
            <span>
              <b>Overtime</b>
              <span>{extra > 0 ? `${hm(extra)} past your shift` : "Hours past your shift"}</span>
            </span>
          </button>
        ) : null}
        {offset ? (
          <button type="button" className="action" onClick={() => onChoose("offset")} disabled={offsetLeft <= 0}>
            <span className="action-ic ic-ok">
              <Icon name="swap" />
            </span>
            <span>
              <b>Offset</b>
              <span>
                {offsetLeft > 0
                  ? `${offset.unit === "hours" ? "Take time off" : "Take this day off"} · ${leaveAmount(offsetLeft, offset.unit)} to use`
                  : `No offset ${offset.unit === "hours" ? "hours" : "days"} to use`}
              </span>
            </span>
          </button>
        ) : null}
      </div>
      <div className="row">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Offset for one day, filed as the company's offset leave type without leaving the dashboard. Offset counted in hours (D270) is filed from
 * a time to a time, up to the hours earned; otherwise a whole day or half.
 */
function OffsetDialog({ date, offset, onClose, onDone }: { date: string; offset: BalanceLine; onClose: () => void; onDone: (message: string) => void }) {
  const inHours = offset.unit === "hours";
  const [f, setF] = useState({ date, part: inHours ? "hours" : "full", from: "08:00", to: "12:00", reason: "" });
  const act = useAction();
  async function save() {
    const when = f.part === "hours" ? { startTime: f.from, endTime: f.to } : f.part !== "full" ? { dayPart: f.part } : {};
    const r = await act.run(() =>
      request<LeaveRequest>("POST", "/v1/leave/requests", { leaveTypeId: offset.leaveTypeId, startDate: f.date, endDate: f.date, ...when, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}) }),
    );
    if (r !== undefined) onDone(`Offset request sent for ${fmtDate(f.date)} (${leaveAmount(r.days, r.unit)}).`);
  }
  const parts = [...(inHours ? [{ value: "hours", label: "Some hours (from a time to a time)" }] : []), { value: "full", label: "Whole day" }, { value: "am", label: "Morning only" }, { value: "pm", label: "Afternoon only" }];
  return (
    <Dialog title="File offset" onClose={onClose}>
      <Form label="File offset" onSubmit={save}>
        <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required hint={`${leaveAmount(offset.available || 0, offset.unit)} of offset to use`} />
        <SelectField label="How much" value={f.part} onChange={(v) => setF({ ...f, part: v })} options={parts} />
        {f.part === "hours" ? (
          <div className="row top">
            <TextField label="From" type="time" value={f.from} onChange={(v) => setF({ ...f, from: v })} required />
            <TextField label="To" type="time" value={f.to} onChange={(v) => setF({ ...f, to: v })} required />
          </div>
        ) : null}
        <Field label="Reason (optional)">{(p) => <textarea {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} rows={2} maxLength={500} />}</Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.date}>
            {act.busy ? "Sending…" : "Send request"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

const trimNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""));
export const weekday = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const dayMonth = (iso: string) => new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
type Tone = "ok" | "warn" | "err" | "info" | "muted";

/** One word for a day, with a colour: what the history table and the timeline say about it. Uses the computed day when there is one. */
export function dayState(r: PunchDay, d: Day | undefined, today: string): { label: string; tone: Tone } {
  if (r.timeIn && !r.timeOut) return r.date === today ? { label: "Clocked in", tone: "ok" } : { label: "No time out", tone: "warn" };
  if (d?.status === "leave") return { label: "On leave", tone: "info" };
  if (d?.status === "holiday") return { label: "Holiday", tone: "info" };
  if (d?.restDay || d?.status === "restday") return r.timeIn ? { label: "Rest day, worked", tone: "warn" } : { label: "Rest day", tone: "muted" };
  if (d?.status === "absent") return { label: "Absent", tone: "err" };
  if (d && d.lateMinutes > 0) return { label: `Late ${hm(d.lateMinutes)}`, tone: "err" };
  if (d && d.undertimeMinutes > 0) return { label: `Undertime ${hm(d.undertimeMinutes)}`, tone: "err" };
  if (d && d.otMinutesApproved > 0) return { label: `OT ${hm(d.otMinutesApproved)}`, tone: "warn" };
  if (r.timeIn) return { label: "Present", tone: "ok" };
  return { label: "No punches", tone: "muted" };
}

interface OtItem { status: string; workDate: string; minutes?: number }
interface CorrItem { status: string; workDate: string; direction?: string; correctedAt?: string }
type Filed = "pending" | "approved" | "rejected";
const FILED_LABEL: Record<Filed, string> = { pending: "a request is waiting for approval", approved: "a request was approved", rejected: "a request was rejected" };
const FILED_WORD: Record<Filed, string> = { pending: "Waiting", approved: "Approved", rejected: "Rejected" };
interface DayFiled { state: Filed; items: Array<{ what: string; status: Filed }> }
/** What was filed for each day on the chart (overtime, a punch fix, leave or offset covering the day), for the file button's colour and
 * the hover card. Something still waiting wins over an approval, and an approval over a rejection; cancelled and expired do not count. */
function filedByDay(rows: PunchDay[], ot: OtItem[], corr: CorrItem[], leave: LeaveRequest[]): Map<string, DayFiled> {
  const rank: Record<Filed, number> = { pending: 3, approved: 2, rejected: 1 };
  const out = new Map<string, DayFiled>();
  const note = (date: string, status: string, what: string) => {
    if (status !== "pending" && status !== "approved" && status !== "rejected") return;
    const cur = out.get(date) ?? { state: status, items: [] };
    if (rank[status] > rank[cur.state]) cur.state = status;
    cur.items.push({ what, status });
    out.set(date, cur);
  };
  for (const o of ot) note(o.workDate, o.status, o.minutes ? `Overtime ${hm(o.minutes)}` : "Overtime");
  for (const c of corr) note(c.workDate, c.status, c.direction ? `Punch fix: time ${c.direction}${c.correctedAt ? ` ${hhmm(c.correctedAt)}` : ""}` : "Punch fix");
  for (const r of rows) for (const l of leave) if (l.startDate <= r.date && r.date <= l.endDate) note(r.date, l.status, `${l.leaveType || "Leave"}${l.dayPart && l.dayPart !== "full" ? " (half day)" : ""}`);
  return out;
}

/** The last 14 days as rows on one clock-hour scale: worked time, late minutes before the time in, approved overtime at the end of the
 * day, an open day up to now, and leave or rest days as a label. Text is HTML (it never scales); the bars are a stretched SVG. */
function TimeTimeline({ rows, dayMap, today, filed, onFile }: { rows: PunchDay[]; dayMap: Map<string, Day>; today: string; filed?: Map<string, DayFiled>; onFile?: (r: PunchDay) => void }) {
  const nowMin = (() => {
    const [h = "0", m = "0"] = hhmm24(new Date().toISOString()).split(":");
    return Number(h) * 60 + Number(m);
  })();
  const range = hourRange(rows.map((r) => (r.date === today && r.inMin !== null && r.outMin === null ? { ...r, outMin: nowMin } : r)));
  const step = range.end - range.start > 12 ? 3 : 2;
  const ticks: number[] = [];
  for (let h = range.start; h < range.end + step; h += step) ticks.push(h);
  const start = ticks[0]! * 60;
  const end = ticks[ticks.length - 1]! * 60;
  const x = (min: number) => (Math.max(start, Math.min(end, min)) - start) * (1000 / (end - start));
  return (
    <ol className={`tl${onFile ? " tl-filable" : ""}`} aria-label={`Time in and time out for the last ${rows.length} days, newest first`}>
      <li className="tl-axis" aria-hidden="true">
        <span />
        <span className="tl-scale">
          {ticks.map((h) => (
            <span key={h}>{`${h % 12 || 12} ${h % 24 < 12 ? "AM" : "PM"}`}</span>
          ))}
        </span>
        <span />
        {onFile ? <span /> : null}
      </li>
      {[...rows].reverse().map((r) => {
        const d = dayMap.get(r.date);
        const isToday = r.date === today;
        const st = dayState(r, d, today);
        const late = d?.lateMinutes ?? 0;
        const otMin = d?.otMinutesApproved ?? 0;
        const worked = r.inMin !== null && r.outMin !== null ? Math.max(0, r.outMin - r.inMin) : isToday && r.inMin !== null ? Math.max(0, nowMin - r.inMin) : null;
        const label = `${weekday(r.date)} ${fmtDate(r.date)}: ${r.timeIn ? `in ${hhmm(r.timeIn)}` : "no time in"}${r.timeOut ? `, out ${hhmm(r.timeOut)}` : r.timeIn ? (isToday ? ", still in" : ", no time out") : ""}. ${st.label}.`;
        const tag = !r.timeIn ? st.label : null;
        const f = filed?.get(r.date);
        return (
          <li key={r.date} className={`tl-row${isToday ? " is-today" : ""}`} aria-label={label}>
            <span className="tl-day">
              {dayMonth(r.date)}
              <small>
                {weekday(r.date)}
                {isToday ? " · today" : ""}
              </small>
            </span>
            <span className={`tl-track${tag ? ` tl-tag-${st.tone}` : ""}`}>
              <svg viewBox="0 0 1000 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                {ticks.map((h) => (
                  <line key={h} className="tl-grid" x1={x(h * 60)} x2={x(h * 60)} y1="0" y2="24" vectorEffect="non-scaling-stroke" />
                ))}
                {r.inMin !== null && r.outMin !== null ? (
                  <>
                    {late > 0 ? <rect className="tl-late" x={x(r.inMin - late)} y="5" width={x(r.inMin) - x(r.inMin - late)} height="14" /> : null}
                    <rect className="tl-work" x={x(r.inMin)} y="5" width={Math.max(2, x(r.outMin) - x(r.inMin))} height="14" />
                    {otMin > 0 ? <rect className="tl-ot" x={x(r.outMin - otMin)} y="5" width={x(r.outMin) - x(r.outMin - otMin)} height="14" /> : null}
                  </>
                ) : r.inMin !== null ? (
                  isToday ? (
                    <rect className="tl-open" x={x(r.inMin)} y="5" width={Math.max(2, x(nowMin) - x(r.inMin))} height="14" />
                  ) : (
                    <rect className="tl-missing" x={x(r.inMin)} y="5" width={Math.max(2, x(r.inMin + 120) - x(r.inMin))} height="14" />
                  )
                ) : null}
              </svg>
              {tag ? <span className="tl-tag">{tag}</span> : null}
            </span>
            <span className="tl-total">
              {worked !== null ? hm(worked) : "—"}
              <small>{r.timeIn ? st.label : ""}</small>
            </span>
            <span className="tl-tip" aria-hidden="true">
              <b>
                {weekday(r.date)} {fmtDate(r.date)}
                {isToday ? " · today" : ""}
              </b>
              <span className="tl-tip-grid">
                <span>Time in</span>
                <span>{r.timeIn ? hhmm(r.timeIn) : "—"}</span>
                <span>Time out</span>
                <span>{r.timeOut ? hhmm(r.timeOut) : r.timeIn ? (isToday ? "still in" : "missing") : "—"}</span>
                <span>Worked</span>
                <span>{worked !== null ? hm(worked) : "—"}</span>
                {late > 0 ? (
                  <>
                    <span>Late</span>
                    <span>{hm(late)}</span>
                  </>
                ) : null}
                {otMin > 0 ? (
                  <>
                    <span>Overtime</span>
                    <span>{hm(otMin)}</span>
                  </>
                ) : null}
                <span>Status</span>
                <span>{st.label}</span>
              </span>
              {f ? (
                <span className="tl-tip-filed">
                  <span className="muted">Filed for this day</span>
                  {f.items.map((it, i) => (
                    <span key={i} className="tl-tip-item">
                      <span>{it.what}</span>
                      <span className={`pill ${it.status === "approved" ? "pill-ok" : it.status === "rejected" ? "pill-err" : "pill-warn"}`}>{FILED_WORD[it.status]}</span>
                    </span>
                  ))}
                </span>
              ) : onFile ? (
                <span className="muted">Nothing filed. Press the file button to ask for overtime, a punch fix or offset.</span>
              ) : null}
            </span>
            {onFile ? (
              <button
                type="button"
                className={`small tl-file${f ? ` filed-${f.state}` : ""}`}
                onClick={() => onFile(r)}
                aria-label={`File a request for ${weekday(r.date)} ${fmtDate(r.date)}${f ? `; ${FILED_LABEL[f.state]}` : ""}`}
              >
                <Icon name="file-add" />
              </button>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Hours worked on each weekday so far this week, as small bars (today highlighted). */
function WeekBars({ days, week, today }: { days: Day[]; week: string; today: string }) {
  const dates = [0, 1, 2, 3, 4].map((i) => addDays(week, i));
  const by = new Map(days.map((d) => [d.workDate, d.workedMinutes]));
  const max = Math.max(480, ...dates.map((d) => by.get(d) ?? 0));
  return (
    <svg className="weekbars" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {dates.map((d, i) => {
        const v = by.get(d) ?? 0;
        const h = Math.max(2, (v / max) * 30);
        return <rect key={d} className={d === today ? "on" : v > 0 ? "done" : ""} x={i * 20 + 2} y={30 - h} width="16" height={h} />;
      })}
    </svg>
  );
}

/** The colour of one leave type in the Leave left tile: offset stands out, the rest alternate. */
function leaveTone(b: BalanceLine, i: number): string {
  return isOffsetType(b) ? "warn" : i % 2 ? "info" : "brand";
}

/** One bar split into coloured parts by value (the leave left, per type). */
function SplitBar({ parts }: { parts: Array<{ value: number; tone: string }> }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (total <= 0) return null;
  let at = 0;
  return (
    <svg className="splitbar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {parts.map((p, i) => {
        const w = (p.value / total) * 100;
        const el = <rect key={i} className={`fill-${p.tone}`} x={at} y="0" width={w} height="8" />;
        at += w;
        return el;
      })}
    </svg>
  );
}

function Meter({ value, max, tone }: { value: number; max: number; tone: string }) {
  return (
    <svg className="meter" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <rect className="meter-track" x="0" y="0" width="100" height="8" />
      <rect className={`fill-${tone}`} x="0" y="0" width={Math.min(100, (value / max) * 100)} height="8" />
    </svg>
  );
}
