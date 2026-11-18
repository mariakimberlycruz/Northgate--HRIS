import { useState } from "react";
import { request, qs } from "./api";
import { addMonths, lateByMonth, lateRows, monthName, monthOf, monthRange, type LateDay } from "./lates-data";
import { hm, type RawPunch } from "./mytime-data";
import { hhmm } from "./ops";
import { DataTable, ErrorNote, fmtDate, Loading, todayIso, useLoad } from "./ui";

// "Late arrivals" (D198) for the employee's Home and Time clock pages: how many times the person was late in a month, by how much in
// total and on average, the last six months side by side, and every late day with the time they came in. Only their own records
// (attendance.read, own scope); late minutes are the server's figure (after the shift's grace period).

const MONTHS_SHOWN = 6;
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-PH", { weekday: "short", timeZone: "UTC" });

export function LateCard({ employeeId }: { employeeId: string }) {
  const today = todayIso();
  const thisMonth = monthOf(today);
  const first = addMonths(thisMonth, -(MONTHS_SHOWN - 1));
  const [month, setMonth] = useState(thisMonth);
  const days = useLoad(() => request<{ days: LateDay[] }>("GET", `/v1/attendance/employees/${employeeId}/days${qs({ from: `${first}-01`, to: today })}`), [employeeId, first, today]);
  const range = monthRange(month, today);
  const punches = useLoad(() => request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${employeeId}/punches${qs(range)}`).catch(() => ({ punches: [] as RawPunch[] })), [employeeId, range.from, range.to]);

  const months = Array.from({ length: MONTHS_SHOWN }, (_, i) => addMonths(first, i));
  const byMonth = lateByMonth(days.data?.days ?? [], months);
  const rows = lateRows(days.data?.days ?? [], punches.data?.punches ?? [], month);
  const total = rows.reduce((n, r) => n + r.minutes, 0);
  const max = Math.max(1, ...byMonth.map((m) => m.count));

  return (
    <section className="card late-card" aria-labelledby="late-h">
      <div className="card-head">
        <h2 id="late-h">Late arrivals · {monthName(month)}</h2>
        <div className="late-nav">
          <button type="button" className="small" onClick={() => setMonth(addMonths(month, -1))} disabled={month <= first} aria-label="Previous month">
            ‹ Previous
          </button>
          <button type="button" className="small" onClick={() => setMonth(addMonths(month, 1))} disabled={month >= thisMonth} aria-label="Next month">
            Next ›
          </button>
        </div>
      </div>
      {days.loading ? <Loading what="your attendance" /> : <ErrorNote error={days.error} />}
      {days.data ? (
        <>
          <ul className="kpis late-kpis" aria-label={`Late arrivals in ${monthName(month)}`}>
            <li className="kpi">
              <h3>Times late</h3>
              <span className={`value ${rows.length ? "tone-warn" : ""}`}>{rows.length}</span>
              <span className="sub">{rows.length === 1 ? "day" : "days"} in {monthName(month, false)}</span>
            </li>
            <li className="kpi">
              <h3>Total late</h3>
              <span className="value">{rows.length ? hm(total) : "0"}</span>
              <span className="sub">minutes after start time</span>
            </li>
            <li className="kpi">
              <h3>Average</h3>
              <span className="value">{rows.length ? `${Math.round(total / rows.length)} min` : "—"}</span>
              <span className="sub">per late day</span>
            </li>
          </ul>

          <div className="late-months" role="group" aria-label="Times late per month">
            {byMonth.map((m) => (
              <button key={m.month} type="button" className={`late-month${m.month === month ? " on" : ""}`} aria-pressed={m.month === month} onClick={() => setMonth(m.month)} title={`${monthName(m.month)}: ${m.count} late, ${m.minutes} min`}>
                <svg className="late-bar" viewBox="0 0 10 60" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <rect x="0" y={60 - Math.max(2, Math.round((m.count / max) * 60))} width="10" height={Math.max(2, Math.round((m.count / max) * 60))} rx="1.5" />
                </svg>
                <span className="late-count">{m.count}</span>
                <span className="late-label">{monthName(m.month, false)}</span>
              </button>
            ))}
          </div>

          {rows.length === 0 ? (
            <p className="muted">No late arrivals in {monthName(month)}.</p>
          ) : (
            <DataTable caption={`My late arrivals in ${monthName(month)}, newest first`}>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Time in</th>
                  <th scope="col">Late by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.date}>
                    <th scope="row">
                      {weekday(r.date)} {fmtDate(r.date)}
                    </th>
                    <td>{r.timeIn ? hhmm(r.timeIn) : punches.loading ? "…" : "—"}</td>
                    <td>{r.minutes} min</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </>
      ) : null}
    </section>
  );
}
