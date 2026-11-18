import { useEffect, useState } from "react";
import { request, qs, type Me } from "./api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction } from "./kit";
import { flagsOf, hhmm, type Day } from "./ops";
import { LateCard } from "./lates";
import { can } from "./routes";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, todayIso, useLoad } from "./ui";

// The time clock for every employee: clock in and out (the server's time), my attendance days, and my overtime and punch-correction
// requests. The API has allowed all of this since Block 13 (attendance.punch and attendance.request, own scope); the web had no screen.

interface Punch {
  id: string;
  direction: string;
  punchedAt: string;
}
interface Overtime {
  id: string;
  workDate: string;
  minutes: number;
  reason: string | null;
  status: string;
}
interface Correction {
  id: string;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
}
const mins = (n: number) => (n === 0 ? "0" : `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`);
const minusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** The clock card: also shown on the home page and the overview. */
export function ClockCard({ employeeId, more, onPunch }: { employeeId: string; more?: boolean; onPunch?: () => void }) {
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
  async function punch() {
    const r = await act.run(() => request<{ direction: string; punchedAt: string; duplicate: boolean }>("POST", "/v1/attendance/punches", { direction: next, deviceId: "web" }), next === "in" ? "Clocked in." : "Clocked out.");
    if (r) {
      punches.reload();
      onPunch?.();
    }
  }
  return (
    <Card title={`Time clock · ${fmtDate(today)}`}>
      <div className="clock">
        <div>
          <p className="time" aria-label={`Time now in Manila: ${hhmm(now.toISOString())}`}>
            {hhmm(now.toISOString())}
          </p>
          <p className="muted">{punches.loading ? "Checking your punches…" : last ? `${last.direction === "in" ? "Clocked in" : "Clocked out"} at ${hhmm(last.punchedAt)}` : "Not clocked in today"}</p>
        </div>
        <button type="button" className={next === "in" ? "primary" : "danger"} onClick={() => void punch()} disabled={act.busy || punches.loading}>
          {next === "in" ? "Clock in" : "Clock out"}
        </button>
      </div>
      <ErrorNote error={act.error ?? punches.error} />
      <Status message={act.done} />
      {list.length > 0 ? (
        <ul className="plain punches" aria-label="Today's punches">
          {list.map((p) => (
            <li key={p.id}>
              <span className={`badge ${p.direction === "in" ? "badge-ok" : "badge-info"}`}>
                {p.direction} {hhmm(p.punchedAt)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="muted">The server's time is used, not this computer's. A second press within a minute is ignored.</p>
      {more ? (
        <a className="button small" href="#/time">
          My time and requests
        </a>
      ) : null}
    </Card>
  );
}

export function TimeClockPage({ me }: { me: Me }) {
  const emp = me.employee;
  const [from, setFrom] = useState(minusDays(todayIso(), 14));
  const days = useLoad(() => (emp ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from, to: todayIso() })}`) : Promise.resolve({ days: [] as Day[] })), [emp?.id, from]);
  const ot = useLoad(() => (emp ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] as Overtime[] })), [emp?.id]);
  const corr = useLoad(() => (emp ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] as Correction[] })), [emp?.id]);
  const [dialog, setDialog] = useState<null | "ot" | "corr">(null);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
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
      <div className="ops even">
        {can("attendance.punch")(me) ? <ClockCard employeeId={emp.id} /> : <div />}
        {can("attendance.request")(me) ? (
          <Card title="Requests">
            <p className="muted">Ask for overtime, or fix a punch you missed or got wrong. Each goes to your manager's approvals.</p>
            <div className="row">
              <button type="button" className="primary" onClick={() => setDialog("ot")}>
                Request overtime…
              </button>
              <button type="button" onClick={() => setDialog("corr")}>
                Fix a punch…
              </button>
            </div>
          </Card>
        ) : null}
      </div>
      <LateCard employeeId={emp.id} />
      <Card title="My attendance">
        <div className="row">
          <button type="button" className="small" onClick={() => setFrom(minusDays(todayIso(), from === minusDays(todayIso(), 14) ? 60 : 14))}>
            {from === minusDays(todayIso(), 14) ? "Show the last 60 days" : "Show the last 14 days"}
          </button>
        </div>
        {days.loading ? <Loading what="your days" /> : <ErrorNote error={days.error} />}
        {days.data ? (
          <DataTable caption="My attendance days, newest first">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Status</th>
                <th scope="col">Worked</th>
                <th scope="col">Scheduled</th>
                <th scope="col">Flags</th>
              </tr>
            </thead>
            <tbody>
              {days.data.days.length === 0 ? (
                <tr>
                  <td colSpan={5}>No attendance days yet.</td>
                </tr>
              ) : (
                [...days.data.days]
                  .sort((a, b) => b.workDate.localeCompare(a.workDate))
                  .map((d) => (
                    <tr key={d.workDate}>
                      <th scope="row">{fmtDate(d.workDate)}</th>
                      <td>
                        {statusLabel(d.status)}
                        {d.restDay ? ", rest day" : ""}
                        {d.locked ? " (locked)" : ""}
                      </td>
                      <td>{mins(d.workedMinutes)}</td>
                      <td>{mins(d.scheduledMinutes)}</td>
                      <td>{flagsOf(d).join(", ") || "None"}</td>
                    </tr>
                  ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <div className="ops even">
        <Card title="My overtime requests">
          {ot.loading ? <Loading what="overtime requests" /> : <ErrorNote error={ot.error} />}
          {ot.data ? (
            <DataTable caption="My overtime requests">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Time</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {ot.data.items.length === 0 ? (
                  <tr>
                    <td colSpan={4}>No overtime requests.</td>
                  </tr>
                ) : (
                  ot.data.items.map((o) => (
                    <tr key={o.id}>
                      <th scope="row">{fmtDate(o.workDate)}</th>
                      <td>{mins(o.minutes)}</td>
                      <td>{statusLabel(o.status)}</td>
                      <td>
                        {o.status === "pending" ? (
                          <button type="button" className="small" onClick={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} aria-label={`Cancel the overtime request for ${fmtDate(o.workDate)}`}>
                            Cancel
                          </button>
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
            <DataTable caption="My punch corrections">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Punch</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {corr.data.items.length === 0 ? (
                  <tr>
                    <td colSpan={4}>No correction requests.</td>
                  </tr>
                ) : (
                  corr.data.items.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">{fmtDate(c.workDate)}</th>
                      <td>
                        Time {c.direction} set to {hhmm(c.correctedAt)}
                      </td>
                      <td>{statusLabel(c.status)}</td>
                      <td>
                        {c.status === "pending" ? (
                          <button type="button" className="small" onClick={() => setCancel({ kind: "corrections", id: c.id, what: `the correction for ${fmtDate(c.workDate)}` })} aria-label={`Cancel the correction for ${fmtDate(c.workDate)}`}>
                            Cancel
                          </button>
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
      {cancel ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { const ok = await act.run(async () => { await request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {}); return true; }); if (ok) { setCancel(null); ot.reload(); corr.reload(); } }}>
          <p>Cancel {cancel.what}? It stops waiting for approval.</p>
        </Confirm>
      ) : null}
    </>
  );
}

export function OvertimeDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: todayIso(), hours: "1", minutes: "0", reason: "" });
  const act = useAction();
  const total = Number(f.hours || 0) * 60 + Number(f.minutes || 0);
  return (
    <Dialog title="Request overtime" onClose={onClose}>
      <Form label="Request overtime" onSubmit={async () => { const ok = await act.run(async () => { await request("POST", "/v1/attendance/overtime", { workDate: f.date, minutes: total, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}) }); return true; }); if (ok) onDone(); }}>
        <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required hint="Up to 31 days ahead" />
        <div className="row top">
          <TextField label="Hours" value={f.hours} onChange={(v) => setF({ ...f, hours: v.replace(/\D/g, "") })} inputMode="numeric" />
          <TextField label="Minutes" value={f.minutes} onChange={(v) => setF({ ...f, minutes: v.replace(/\D/g, "") })} inputMode="numeric" />
        </div>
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

export function CorrectionDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: todayIso(), direction: "in", time: "08:00", reason: "" });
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
