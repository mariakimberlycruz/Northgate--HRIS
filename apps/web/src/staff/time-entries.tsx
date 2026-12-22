import { Fragment, useState } from "react";
import { request, qs } from "../api";
import { Dialog, Form, SelectField, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, fmtDate, Loading, todayIso, useLoad } from "../ui";
import { clock12, hhmm } from "../ops";
import { mapUrl, noPlaceText } from "../geo";
import { EmployeePicker, usePeople } from "./shared";

// The Time entries check (D333): every in and out of one person over a period, the time in and time out their hours come from, and what became of
// each punch. HR checks this before payroll: a punch from the web and one from a fingerprint clock for the same arrival show as one, the other marked merged.

interface EntryPunch {
  id: string;
  at: string;
  direction: "in" | "out";
  source: string;
  device: string | null;
  used: boolean;
  note: string | null;
  location: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus: string | null;
}
interface EntryDay {
  date: string;
  timeIn: string | null;
  timeOut: string | null;
  status: string | null;
  restDay: boolean;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otMinutesApproved: number;
  otMinutesAvailable: number;
  ndMinutes: number;
  locked: boolean;
  shift: { code: string; start: string; end: string } | null;
  problems: string[];
  punches: EntryPunch[];
}
interface Entries {
  days: EntryDay[];
  waitingForAPerson: number;
}

const mins = (n: number) => (n === 0 ? "0" : `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`);
const SOURCES: Record<string, string> = { web: "Web", device: "Fingerprint clock", import: "File import", api: "System", correction: "Correction", manual: "Entered by HR" };
const sourceOf = (p: EntryPunch) => (p.source === "device" && p.device ? `Fingerprint clock: ${p.device}` : SOURCES[p.source] ?? p.source);
const STATUS: Record<string, string> = { present: "Present", absent: "Absent", leave: "On leave", holiday: "Holiday", restday: "Rest day", incomplete: "Missing punch" };
/** A calendar date's weekday for the day column (the date is a plain calendar date, so it is read at noon UTC). */
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

function flags(d: EntryDay): string[] {
  const f = [...d.problems];
  if (d.lateMinutes > 0) f.push(`Late ${d.lateMinutes} min`);
  if (d.undertimeMinutes > 0) f.push(`Left early ${d.undertimeMinutes} min`);
  if (d.otMinutesAvailable > d.otMinutesApproved) f.push("Overtime not approved");
  if (d.ndMinutes > 0) f.push("Night work");
  if (d.punches.some((p) => !p.used)) f.push("Web and clock merged");
  if (d.status === "absent") f.push("Absent");
  if (d.status === null && d.punches.length > 0) f.push("Recompute this day");
  return f;
}

export function TimeEntriesCard({ canManage }: { canManage: boolean }) {
  const people = usePeople();
  const [emp, setEmp] = useState("");
  const [from, setFrom] = useState(todayIso().slice(0, 8) + "01");
  const [to, setTo] = useState(todayIso());
  const [shown, setShown] = useState<{ emp: string; from: string; to: string } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [fix, setFix] = useState<EntryDay | null>(null);
  // HR's direct entry can be switched off in Company settings > HR policy; if the policy cannot be read, the server decides
  const policy = useLoad(() => (canManage ? request<{ hrPunchEntry?: boolean }>("GET", "/v1/hr/policy").catch(() => ({ hrPunchEntry: true })) : Promise.resolve(null)), [canManage]);
  const canFix = canManage && policy.data?.hrPunchEntry !== false;
  const data = useLoad(() => (shown ? request<Entries>("GET", `/v1/attendance/employees/${shown.emp}/time-entries${qs({ from: shown.from, to: shown.to })}`) : Promise.resolve(null)), [shown]);
  const rows = (data.data?.days ?? []).filter((d) => !onlyProblems || d.problems.length > 0 || d.status === "incomplete" || d.status === "absent");
  const flagged = (data.data?.days ?? []).filter((d) => d.problems.length > 0).length;
  const toggle = (date: string) => {
    const next = new Set(open);
    if (next.has(date)) next.delete(date);
    else next.add(date);
    setOpen(next);
  };
  return (
    <Card
      title="Time entries: every in and out"
      info={
        <p>
          Check a person's time in and time out before payroll. The time in is the earliest in and the time out is the latest out; if someone clocked on the web and on the fingerprint clock
          for the same arrival, both are listed and only one counts. Open a day to see every punch behind it. Payroll's hours come from these.
        </p>
      }
    >
      <EmployeePicker label="Person to check" value={emp} onChange={setEmp} people={people.list} />
      <div className="pull-dates">
        <TextField label="Entries from" type="date" value={from} onChange={setFrom} />
        <TextField label="Entries to" type="date" value={to} onChange={setTo} hint="At most 62 days" />
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={!emp || !from || !to} onClick={() => setShown({ emp, from, to })}>
          Show time entries
        </button>
        {data.data ? (
          <label>
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Only days that need a look
          </label>
        ) : null}
      </div>
      {data.loading && shown ? <Loading what="the time entries" /> : <ErrorNote error={data.error} />}
      {data.data ? (
        <>
          {flagged > 0 ? (
            <p role="status" className="hint">
              {flagged} {flagged === 1 ? "day has" : "days have"} a missing punch. {canManage ? "Fix it with the Fix button on the day (or a punch correction under Time requests)." : "Ask HR to fix it before payroll."}
            </p>
          ) : (
            <p role="status" className="hint">No missing punches in this period.</p>
          )}
          {data.data.waitingForAPerson > 0 ? (
            <p role="status" className="hint">
              {data.data.waitingForAPerson} {data.data.waitingForAPerson === 1 ? "scan is" : "scans are"} waiting for an ID that nobody has yet. See <a href="#/attendance/devices">Biometric devices</a>.
            </p>
          ) : null}
          <DataTable caption="Time entries for the chosen person and period" filter={false}>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Shift</th>
                <th scope="col">Time in</th>
                <th scope="col">Time out</th>
                <th scope="col">Worked</th>
                <th scope="col">Status</th>
                <th scope="col">Flags</th>
                <th scope="col">Punches</th>
                {canFix ? <th scope="col">Fix</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={canFix ? 9 : 8}>{onlyProblems ? "No day needs a look." : "No punches or attendance days in this period."}</td>
                </tr>
              ) : (
                rows.map((d) => (
                  <Fragment key={d.date}>
                    <tr>
                      <th scope="row">
                        {weekday(d.date)}, {fmtDate(d.date)}
                      </th>
                      <td>{d.shift ? `${d.shift.code} ${clock12(d.shift.start)} to ${clock12(d.shift.end)}` : d.restDay ? "Rest day" : "No shift"}</td>
                      <td>{d.timeIn ? hhmm(d.timeIn) : "None"}</td>
                      <td>{d.timeOut ? hhmm(d.timeOut) : "None"}</td>
                      <td>{mins(d.workedMinutes)}</td>
                      <td>
                        {d.status ? STATUS[d.status] ?? d.status : "Not worked out yet"}
                        {d.locked ? " (locked)" : ""}
                      </td>
                      <td>{flags(d).join(", ") || "None"}</td>
                      <td>
                        {d.punches.length > 0 ? (
                          <button type="button" aria-expanded={open.has(d.date)} onClick={() => toggle(d.date)} aria-label={`${open.has(d.date) ? "Hide" : "Show"} the ${d.punches.length} punches on ${fmtDate(d.date)}`}>
                            {open.has(d.date) ? "Hide" : `Show ${d.punches.length}`}
                          </button>
                        ) : (
                          "None"
                        )}
                      </td>
                      {canFix ? (
                        <td>
                          <button type="button" onClick={() => setFix(d)} aria-label={`Fix the time card on ${fmtDate(d.date)}`} disabled={d.locked} title={d.locked ? "Payroll has locked this day" : undefined}>
                            Fix
                          </button>
                        </td>
                      ) : null}
                    </tr>
                    {open.has(d.date) ? (
                      <tr>
                        <td colSpan={canFix ? 9 : 8}>
                          <ul className="entry-punches">
                            {d.punches.map((p) => (
                              <li key={p.id} className={p.used ? undefined : "merged"}>
                                <strong>{p.direction === "in" ? "In" : "Out"}</strong> {hhmm(p.at)} <span className="hint">{sourceOf(p)}</span>
                                {p.used ? null : <em> Not counted</em>}
                                {p.note ? <span className="hint"> ({p.note})</span> : null}
                                {p.location ? (
                                  <>
                                    {" "}
                                    <a href={mapUrl(p.location)} target="_blank" rel="noopener noreferrer" aria-label={`Open where the ${p.direction === "in" ? "time in" : "time out"} at ${hhmm(p.at)} was made, on a map (opens in a new tab)`}>
                                      View on map
                                    </a>
                                    {p.location.accuracyM !== null ? <span className="hint"> (within about {p.location.accuracyM} m)</span> : null}
                                  </>
                                ) : noPlaceText(p.locationStatus) ? (
                                  <span className="hint"> {noPlaceText(p.locationStatus)}</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))
              )}
            </tbody>
          </DataTable>
        </>
      ) : null}
      {fix && shown ? <FixDialog employeeId={shown.emp} day={fix} onClose={() => setFix(null)} onSaved={() => { setFix(null); data.reload(); }} /> : null}
    </Card>
  );
}

interface AddRow {
  direction: "in" | "out";
  date: string;
  time: string;
}

/**
 * HR fixes one day (D343): adds the missing or right in and out, and removes punches that are wrong (scanned by mistake). Every change needs a
 * reason and is kept on the audit trail; nothing is deleted, a removed punch just stops counting.
 */
function FixDialog({ employeeId, day, onClose, onSaved }: { employeeId: string; day: EntryDay; onClose: () => void; onSaved: () => void }) {
  const act = useAction();
  const missingOut = day.punches.some((p) => p.used && p.direction === "in") && !day.punches.some((p) => p.used && p.direction === "out");
  const [rows, setRows] = useState<AddRow[]>([{ direction: missingOut ? "out" : "in", date: day.date, time: "" }]);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const filled = rows.filter((r) => r.time !== "");
  const set = (i: number, patch: Partial<AddRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  async function save() {
    const r = await act.run(
      () =>
        request("POST", `/v1/attendance/employees/${employeeId}/punch-fix`, {
          reason: reason.trim(),
          add: filled.map((x) => ({ direction: x.direction, punchedAt: `${x.date}T${x.time}:00+08:00` })),
          void: [...gone],
        }),
    );
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Fix the time card for ${fmtDate(day.date)}`} onClose={onClose}>
      <Form label="Fix the time card" onSubmit={save}>
        {day.punches.length > 0 ? (
          <fieldset>
            <legend>Punches on this day: tick any that are wrong to take them out of the hours</legend>
            {day.punches.map((p) => (
              <label key={p.id}>
                <input
                  type="checkbox"
                  checked={gone.has(p.id)}
                  onChange={(e) => {
                    const next = new Set(gone);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setGone(next);
                  }}
                />{" "}
                Remove {p.direction === "in" ? "in" : "out"} at {hhmm(p.at)} <span className="hint">{sourceOf(p)}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <fieldset>
          <legend>Punches to add</legend>
          {rows.map((r, i) => (
            <div className="row" key={i}>
              <SelectField label="In or out" value={r.direction} onChange={(v) => set(i, { direction: v as "in" | "out" })} options={[{ value: "in", label: "Time in" }, { value: "out", label: "Time out" }]} />
              <TextField label="Date" type="date" value={r.date} onChange={(v) => set(i, { date: v })} {...(i === 0 ? { hint: "A night shift's time out is the next day." } : {})} />
              <TextField label="Time" type="time" value={r.time} onChange={(v) => set(i, { time: v })} />
            </div>
          ))}
          {rows.length < 4 ? (
            <button type="button" onClick={() => setRows([...rows, { direction: "out", date: day.date, time: "" }])}>
              Add another punch
            </button>
          ) : null}
        </fieldset>
        <TextField label="Reason" value={reason} onChange={setReason} required maxLength={500} autoComplete="off" hint="Kept on the audit trail with your name, for example: trainee forgot to scan out." />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || reason.trim().length < 3 || (filled.length === 0 && gone.size === 0)}>
            Save the fix
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
