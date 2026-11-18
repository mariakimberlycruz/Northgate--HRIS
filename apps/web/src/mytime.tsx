import { useState } from "react";
import { request, qs, type BalanceLine, type LeaveRequest, type Me, type Task } from "./api";
import { statusLabel } from "./kit";
import { addDays, hm, hourRange, isOffsetType, mondayOf, punchDays, type PunchDay, type RawPunch } from "./mytime-data";
import { flagsOf, hhmm, type Day } from "./ops";
import { can } from "./routes";
import { ClockCard, CorrectionDialog, OvertimeDialog } from "./time";
import { Card, DataTable, ErrorNote, fmtDate, Loading, Status, todayIso, useLoad } from "./ui";

// The employee's own dashboard: today and this week at a glance, the clock, one place to file overtime, offset, a punch fix or leave,
// a chart of time in and time out over the last two weeks, and the same days as a table. It only reads the person's own records
// through the endpoints the time clock and leave screens already use; the API decides what is allowed.

const DAYS_SHOWN = 14;
const isPending = (s: string) => s === "pending";

export function MyTimeDashboard({ me }: { me: Me }) {
  const emp = me.employee!;
  const today = todayIso();
  const from = addDays(today, -(DAYS_SHOWN - 1));
  const week = mondayOf(today);
  const approver = me.isManager || me.permissions.includes("leave.manage") || me.permissions.includes("attendance.manage");
  const canRequest = can("attendance.request")(me);
  const canLeave = can("leave.request")(me);

  const punches = useLoad(() => request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${emp.id}/punches${qs({ from, to: today })}`), [emp.id, from, today]);
  const days = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from: from < week ? from : week, to: today })}`).catch(() => ({ days: [] as Day[] })), [emp.id, from, today]);
  const balances = useLoad(() => (canLeave ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${emp.id}/balance`) : Promise.resolve({ balances: [] as BalanceLine[] })), [emp.id]);
  const leave = useLoad(() => (canLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as LeaveRequest[] })) : Promise.resolve({ items: [] as LeaveRequest[] })), [emp.id]);
  const ot = useLoad(() => (canRequest ? request<{ items: Array<{ status: string }> }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })), [emp.id]);
  const corr = useLoad(() => (canRequest ? request<{ items: Array<{ status: string }> }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })), [emp.id]);
  const tasks = useLoad(() => (approver ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks").catch(() => ({ tasks: [] as Task[] })) : Promise.resolve({ tasks: [] as Task[] })), [approver]);

  const [dialog, setDialog] = useState<null | "ot" | "corr">(null);
  const [done, setDone] = useState<string | null>(null);

  const rows = punchDays(punches.data?.punches ?? [], from, today);
  const todayRow = rows[rows.length - 1];
  const dayMap = new Map((days.data?.days ?? []).map((d) => [d.workDate, d]));
  const weekMinutes = (days.data?.days ?? []).filter((d) => d.workDate >= week && d.workDate <= today).reduce((n, d) => n + d.workedMinutes, 0);
  const lines = balances.data?.balances ?? [];
  const offset = lines.find((b) => isOffsetType(b));
  const totalAvailable = lines.filter((b) => !isOffsetType(b)).reduce((n, b) => n + Number(b.available || 0), 0);
  const pendingLeave = (leave.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pendingOt = (ot.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pendingCorr = (corr.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const myPending = pendingLeave + pendingOt + pendingCorr;
  const waiting = tasks.data?.tasks.length ?? 0;

  const todayValue = !todayRow?.timeIn ? "—" : todayRow.timeOut ? hm(Math.max(0, (todayRow.outMin ?? 0) - (todayRow.inMin ?? 0))) : `In ${hhmm(todayRow.timeIn)}`;
  const todaySub = !todayRow?.timeIn ? "not clocked in yet" : todayRow.timeOut ? `${hhmm(todayRow.timeIn)} – ${hhmm(todayRow.timeOut)}` : "clocked in, not out yet";

  const reloadTime = () => {
    punches.reload();
    days.reload();
  };

  return (
    <>
      <Status message={done} />
      <ul className="kpis mytime-kpis" aria-label="My time at a glance">
        <li className="kpi">
          <h2>Today</h2>
          <span className="value">{punches.data ? todayValue : "…"}</span>
          <span className="sub">{todaySub}</span>
        </li>
        <li className="kpi">
          <h2>This week</h2>
          <span className="value">{days.data ? hm(weekMinutes) : "…"}</span>
          <span className="sub">worked since {fmtDate(week)}</span>
        </li>
        {canLeave ? (
          <li className="kpi">
            <h2>Leave left</h2>
            <a className="value tone-accent" href="#/leave">
              {balances.data ? trimNum(totalAvailable) : "…"}
            </a>
            <span className="sub">{offset ? `days · offset ${trimNum(Number(offset.available || 0))}` : "days available"}</span>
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

      <div className="trio">
        {can("attendance.punch")(me) ? <ClockCard employeeId={emp.id} more onPunch={reloadTime} /> : null}
        {canRequest || canLeave ? (
          <Card title="File a request">
            <p className="muted">Each request goes to your manager's approvals.</p>
            <div className="file-actions">
              {canRequest ? (
                <button type="button" className="primary" onClick={() => setDialog("ot")}>
                  File overtime…
                </button>
              ) : null}
              {canLeave ? (
                offset ? (
                  <a className="button" href={`#/leave?type=${encodeURIComponent(offset.leaveTypeId)}`}>
                    File offset…
                  </a>
                ) : (
                  <button type="button" disabled aria-describedby="offset-note">
                    File offset…
                  </button>
                )
              ) : null}
              {canRequest ? (
                <button type="button" onClick={() => setDialog("corr")}>
                  Fix a punch…
                </button>
              ) : null}
              {canLeave ? (
                <a className="button" href="#/leave">
                  File leave…
                </a>
              ) : null}
            </div>
            {canLeave && balances.data && !offset ? (
              <p className="hint" id="offset-note">
                Offset is not set up for your company yet. HR can add a leave type named “Offset”.
              </p>
            ) : null}
          </Card>
        ) : null}
        {canLeave ? (
          <Card title="Leave credits">
            {balances.loading ? <Loading what="leave credits" /> : <ErrorNote error={balances.error} />}
            {balances.data && lines.length === 0 ? <p className="muted">No leave credits yet.</p> : null}
            <ul className="credits">
              {lines.map((b) => (
                <li key={b.leaveTypeId}>
                  <span>{b.name}</span>
                  <strong>{trimNum(Number(b.available || 0))}</strong>
                  {Number(b.pending || 0) > 0 ? <span className="muted"> ({trimNum(Number(b.pending))} pending)</span> : null}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      <section className="card" aria-labelledby="tchart-h">
        <div className="card-head">
          <h2 id="tchart-h">Time in and time out · last {DAYS_SHOWN} days</h2>
          <ul className="legend" aria-hidden="true">
            <li>
              <span className="swatch span" /> at work
            </li>
            <li>
              <span className="swatch open" /> no time out
            </li>
          </ul>
        </div>
        {punches.loading ? <Loading what="your punches" /> : <ErrorNote error={punches.error} />}
        {punches.data ? <TimeChart rows={rows} today={today} /> : null}
      </section>

      <section className="card" aria-labelledby="thist-h">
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
                const flags = d ? flagsOf(d) : [];
                return (
                  <tr key={r.date}>
                    <th scope="row">
                      {weekday(r.date)} {fmtDate(r.date)}
                    </th>
                    <td>{r.timeIn ? hhmm(r.timeIn) : "—"}</td>
                    <td>{r.timeOut ? hhmm(r.timeOut) : r.timeIn ? (r.date === today ? "still in" : "missing") : "—"}</td>
                    <td>{worked !== null && (r.timeIn || worked > 0) ? hm(worked) : "—"}</td>
                    <td>{d ? `${statusLabel(d.status)}${d.restDay ? ", rest day" : ""}${flags.length ? ` · ${flags.join(", ")}` : ""}` : r.timeIn ? "Recorded" : "No punches"}</td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        ) : null}
      </section>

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
    </>
  );
}

const trimNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""));
const weekday = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/** A floating bar per day from time in to time out, on a clock-hour scale (morning at the top). */
function TimeChart({ rows, today }: { rows: PunchDay[]; today: string }) {
  const { start, end } = hourRange(rows);
  const W = 640;
  const H = 210;
  const padL = 44;
  const padT = 8;
  const padB = 30;
  const plotW = W - padL - 6;
  const plotH = H - padT - padB;
  const n = rows.length || 1;
  const slot = plotW / n;
  const bw = Math.min(26, slot * 0.6);
  const y = (min: number) => padT + ((min - start * 60) / ((end - start) * 60)) * plotH;
  const hours: number[] = [];
  for (let h = start; h <= end; h += 2) hours.push(h);
  const worked = rows.filter((r) => r.timeIn && r.timeOut);
  const label =
    worked.length === 0
      ? `No completed days in the last ${rows.length} days.`
      : `Time in and time out for the last ${rows.length} days: ${rows
          .filter((r) => r.timeIn)
          .map((r) => `${fmtDate(r.date)} ${hhmm(r.timeIn!)} to ${r.timeOut ? hhmm(r.timeOut) : "no time out"}`)
          .join("; ")}.`;
  return (
    <svg className="tchart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {hours.map((h) => (
        <g key={h}>
          <line className="gl" x1={padL} x2={W - 6} y1={y(h * 60)} y2={y(h * 60)} />
          <text className="yl" x={padL - 8} y={y(h * 60) + 4} textAnchor="end">
            {String(h).padStart(2, "0")}:00
          </text>
        </g>
      ))}
      {rows.map((r, i) => {
        const cx = padL + i * slot + slot / 2;
        const isToday = r.date === today;
        return (
          <g key={r.date}>
            {r.inMin !== null && r.outMin !== null ? (
              <rect className={`span${isToday ? " now" : ""}`} x={cx - bw / 2} y={y(r.inMin)} width={bw} height={Math.max(3, y(r.outMin) - y(r.inMin))} rx="5">
                <title>{`${fmtDate(r.date)}: ${hhmm(r.timeIn!)} to ${hhmm(r.timeOut!)}`}</title>
              </rect>
            ) : r.inMin !== null ? (
              <circle className="open" cx={cx} cy={y(r.inMin)} r="5">
                <title>{`${fmtDate(r.date)}: in at ${hhmm(r.timeIn!)}, no time out`}</title>
              </circle>
            ) : null}
            <text className={`xl${isToday ? " now" : ""}`} x={cx} y={H - padB + 14} textAnchor="middle">
              {Number(r.date.slice(8))}
            </text>
            <text className="xw" x={cx} y={H - padB + 26} textAnchor="middle">
              {weekday(r.date).slice(0, 1)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
