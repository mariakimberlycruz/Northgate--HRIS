import { useState } from "react";
import { request, qs } from "../api";
import { Dialog, Form, TextField } from "../kit";
import { ErrorNote, fmtDate, Loading, PageHeading, todayIso, useLoad } from "../ui";
import { hhmm } from "../ops";

// OJT time card: a trainee's time in and time out for a period on a sheet to print (no pay on it), with the school details, the hours,
// and lines for the trainee and the supervisor to sign. One sheet per trainee; "all trainees" breaks the page between them.
// Printing is the browser's own (the Print button), with print CSS that hides the menu and the controls.

export interface OjtTrainee {
  employeeId: string;
  employeeNo: string;
  name: string;
  school: string | null;
  course: string | null;
  startDate: string;
  endDate: string | null;
  supervisor: string | null;
  requiredHours: string;
}
interface EntryDay {
  date: string;
  timeIn: string | null;
  timeOut: string | null;
  status: string | null;
  restDay: boolean;
  scheduledMinutes?: number;
  workedMinutes: number;
  problems: string[];
}

export const MAX_DAYS = 62;
const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The usual period for a trainee: from the start date (or the last 62 days) to today or the end date. */
export function defaultPeriod(o: { startDate: string; endDate: string | null }): { from: string; to: string } {
  const today = todayIso();
  const to = o.endDate && o.endDate < today ? o.endDate : today;
  let from = o.startDate > addDays(to, -(MAX_DAYS - 1)) ? o.startDate : addDays(to, -(MAX_DAYS - 1));
  if (from > to) from = to;
  return { from, to };
}
/** A calendar date's weekday (the date is a plain calendar date, so it is read at noon UTC). */
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
/** The Manila calendar date of an instant. */
const manilaDate = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10);
const STATUS: Record<string, string> = { absent: "Absent", leave: "On leave", holiday: "Holiday", restday: "Rest day" };

/** The hours of a day: what the system worked out, or (a day not worked out yet) the plain time between time in and time out. */
const hoursOf = (d: EntryDay): { minutes: number; plain: boolean } => {
  if (d.status !== null || !d.timeIn || !d.timeOut) return { minutes: d.workedMinutes, plain: false };
  return { minutes: Math.max(0, Math.round((Date.parse(d.timeOut) - Date.parse(d.timeIn)) / 60_000)), plain: true };
};

function remarks(d: EntryDay): string {
  const r: string[] = [];
  if (d.timeIn && !d.timeOut) r.push("Missing time out");
  if (!d.timeIn && d.timeOut) r.push("Missing time in");
  for (const p of d.problems) if (!r.some((x) => x.toLowerCase() === p.toLowerCase())) r.push(p);
  if (d.timeOut && manilaDate(d.timeOut) > d.date) r.push("Time out is the next day");
  if (hoursOf(d).plain) r.push("Hours are the time between in and out");
  if (!d.timeIn && !d.timeOut) {
    if (d.status && STATUS[d.status]) r.push(STATUS[d.status]!);
    else if (d.restDay) r.push("Rest day");
  }
  return r.join("; ");
}

/** The route: #/people/ojt/timecard?employeeId=...&from=...&to=... or ?all=1&from=...&to=... */
export function OjtTimeCardPage({ employeeId, all, from, to }: { employeeId: string | null; all: boolean; from: string | null; to: string | null }) {
  const company = (typeof localStorage !== "undefined" ? localStorage.getItem("ng.company") : "") ?? "";
  const data = useLoad(async () => {
    const list = (await request<{ items: OjtTrainee[] }>("GET", "/v1/hr/ojt")).items;
    const chosen = all ? list : list.filter((o) => o.employeeId === employeeId);
    const sheets: Array<{ who: OjtTrainee; from: string; to: string; days: EntryDay[]; error: string | null }> = [];
    for (const who of chosen) {
      const dflt = defaultPeriod(who);
      const f = from ?? dflt.from;
      const t = to ?? dflt.to;
      if (t < f) { sheets.push({ who, from: f, to: t, days: [], error: "The end date is before the start date." }); continue; }
      if (daysBetween(f, t) + 1 > MAX_DAYS) { sheets.push({ who, from: f, to: t, days: [], error: `A time card covers at most ${MAX_DAYS} days. Choose a shorter period.` }); continue; }
      try {
        const e = await request<{ days: EntryDay[] }>("GET", `/v1/attendance/employees/${who.employeeId}/time-entries${qs({ from: f, to: t })}`);
        sheets.push({ who, from: f, to: t, days: e.days, error: null });
      } catch (err) {
        sheets.push({ who, from: f, to: t, days: [], error: err instanceof Error ? err.message : "The time entries could not be loaded." });
      }
    }
    return { sheets, missing: !all && chosen.length === 0 };
  }, [employeeId, all, from, to]);

  return (
    <>
      <div className="page-head otc-controls">
        <PageHeading info={<p>The print view of an OJT trainee's time in and time out. Use Print, then choose a printer or Save as PDF. Gaps (a missing time out) are shown blank with a remark, so correct them on the Attendance screen first if the card should be complete.</p>}>
          OJT time card
        </PageHeading>
        <div className="row">
          <button type="button" className="primary" onClick={() => window.print()}>
            Print
          </button>
          <a className="button" href="#/people/ojt">
            Back to trainees
          </a>
        </div>
      </div>
      {data.loading ? <Loading what="the time card" /> : <ErrorNote error={data.error} />}
      {data.data?.missing ? <p role="alert" className="note note-error">That person is not on the OJT trainees list. Add their OJT details first.</p> : null}
      {data.data?.sheets.length === 0 && all ? <p className="muted">No OJT trainees yet.</p> : null}
      {data.data?.sheets.map((s) => {
        const total = s.days.reduce((n, d) => n + hoursOf(d).minutes, 0);
        return (
          <section key={s.who.employeeId} className="otc-sheet" aria-label={`Time card of ${s.who.name}`}>
            <header className="otc-head">
              <p className="otc-co">{company || "Company"}</p>
              <h2>Time card: on-the-job training</h2>
            </header>
            <dl className="otc-meta">
              <div><dt>Trainee</dt><dd>{s.who.name} ({s.who.employeeNo})</dd></div>
              <div><dt>School</dt><dd>{s.who.school ?? ""}</dd></div>
              <div><dt>Course</dt><dd>{s.who.course ?? ""}</dd></div>
              <div><dt>Required hours</dt><dd>{Number(s.who.requiredHours).toFixed(2)}</dd></div>
              <div><dt>Supervisor</dt><dd>{s.who.supervisor ?? ""}</dd></div>
              <div><dt>Period</dt><dd>{fmtDate(s.from)} to {fmtDate(s.to)}</dd></div>
            </dl>
            {s.error ? (
              <p role="alert" className="note note-error">{s.error}</p>
            ) : (
              <table className="otc-table">
                <caption className="sr-only">Daily time in and time out of {s.who.name}</caption>
                <thead>
                  <tr><th scope="col">Date</th><th scope="col">Day</th><th scope="col">Time in</th><th scope="col">Time out</th><th scope="col">Hours</th><th scope="col">Remarks</th></tr>
                </thead>
                <tbody>
                  {s.days.map((d) => (
                    <tr key={d.date}>
                      <td>{fmtDate(d.date)}</td>
                      <td>{weekday(d.date)}</td>
                      <td>{d.timeIn ? hhmm(d.timeIn) : ""}</td>
                      <td>{d.timeOut ? hhmm(d.timeOut) : ""}</td>
                      <td>{hoursOf(d).minutes > 0 ? (hoursOf(d).minutes / 60).toFixed(2) : ""}</td>
                      <td>{remarks(d)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><th scope="row" colSpan={4}>Total hours</th><td>{(total / 60).toFixed(2)}</td><td /></tr>
                </tfoot>
              </table>
            )}
            <div className="otc-sign">
              <div><span className="otc-line" /><p>Trainee signature</p></div>
              <div><span className="otc-line" /><p>Supervisor signature</p></div>
            </div>
          </section>
        );
      })}
    </>
  );
}

/** Asks for the period, then opens the print view (one trainee, or all). */
export function PrintPeriodDialog({ trainee, onClose }: { trainee: OjtTrainee | null; onClose: () => void }) {
  const dflt = trainee ? defaultPeriod(trainee) : { from: addDays(todayIso(), -(MAX_DAYS - 1)), to: todayIso() };
  const [f, setF] = useState(dflt);
  const tooLong = f.from && f.to && f.to >= f.from && daysBetween(f.from, f.to) + 1 > MAX_DAYS;
  const bad = !f.from || !f.to || f.to < f.from || tooLong;
  function go() {
    if (bad) return;
    window.location.hash = `#/people/ojt/timecard?${trainee ? `employeeId=${trainee.employeeId}` : "all=1"}&from=${f.from}&to=${f.to}`;
    onClose();
  }
  return (
    <Dialog title={trainee ? `Time card of ${trainee.name}` : "Time cards of all trainees"} onClose={onClose}>
      <Form label="Time card period" onSubmit={go}>
        <TextField label="From" type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} required />
        <TextField label="To" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} required error={tooLong ? `At most ${MAX_DAYS} days.` : f.to && f.from && f.to < f.from ? "The end is before the start." : null} />
        <div className="row">
          <button type="submit" className="primary" disabled={Boolean(bad)}>Open time card</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </Form>
    </Dialog>
  );
}
