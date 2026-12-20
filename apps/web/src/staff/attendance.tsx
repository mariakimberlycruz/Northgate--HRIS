import { ApproveAll } from "./approve-all";
import { useState } from "react";
import { RestWarningsCard } from "./hr-policy";
import { request, qs, saveText, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction, StatusPill, IconAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { EmployeePicker, usePeople } from "./shared";
import { TeamScheduleCard } from "./team-schedule";
import { TimeEntriesCard } from "./time-entries";
import { ImportButton, ImportModal } from "./importmodal";
import { Icon } from "../icons";
import { clock12, hhmm } from "../ops";
import { MyScheduleCard, scheduleWhat, type ScheduleChange, type ShiftLite } from "../schedule";

// 13b-2, time: shifts and schedules, the attendance day view with its flags, and overtime and correction requests.

interface Shift {
  id: string;
  code: string;
  name: string;
  kind: string;
  start: string;
  end: string;
  breakMinutes: number;
  graceMinutes: number;
  requiredMinutes: number | null;
  restDays: number[] | null;
  active: boolean;
}
interface Assignment {
  id: string;
  shiftId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
interface Day {
  employeeId: string;
  workDate: string;
  status: string;
  dayType: string;
  restDay: boolean;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  otMinutesAvailable: number;
  otMinutesApproved: number;
  ndMinutes: number;
  locked: boolean;
}
interface Overtime {
  id: string;
  employeeId: string;
  workDate: string;
  minutes: number;
  reason: string | null;
  status: string;
}
interface Correction {
  id: string;
  employeeId: string;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
}
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const mins = (n: number) => (n === 0 ? "0" : `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`);

/** What needs a person's eye in a day: said in words, never by colour alone. */
export function flagsOf(d: Day): string[] {
  const f: string[] = [];
  if (d.status === "incomplete") f.push("Missing punch");
  if (d.lateMinutes > 0) f.push(`Late ${d.lateMinutes} min`);
  if (d.undertimeMinutes > 0) f.push(`Left early ${d.undertimeMinutes} min`);
  if (d.otMinutesAvailable > d.otMinutesApproved) f.push("Overtime available");
  if (d.ndMinutes > 0) f.push("Night work");
  if (d.status === "absent") f.push("Absent");
  return f;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shifts and schedules
// ---------------------------------------------------------------------------------------------------------------------

export function ShiftsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("attendance.manage");
  const people = usePeople();
  const shifts = useLoad(() => request<{ items: Shift[] }>("GET", "/v1/attendance/shifts"), []);
  const settings = useLoad(() => request<{ ndStart: string; ndEnd: string }>("GET", "/v1/attendance/settings"), []);
  const [emp, setEmp] = useState("");
  const assigns = useLoad(() => (emp ? request<{ items: Assignment[] }>("GET", `/v1/attendance/employees/${emp}/assignments`) : Promise.resolve(null)), [emp]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Shift | null>(null);
  const [a, setA] = useState({ shiftId: "", from: todayIso() });
  const [r, setR] = useState({ date: todayIso(), shiftId: "" });
  const [nd, setNd] = useState<{ start: string; end: string } | null>(null);
  const assignAct = useAction();
  const rosterAct = useAction();
  const ndAct = useAction();
  // bumps after a change, so the person's schedule below shows it
  const [tick, setTick] = useState(0);
  const shiftName = (id: string) => shifts.data?.items.find((s) => s.id === id)?.name ?? "";
  const ndStart = nd?.start ?? settings.data?.ndStart ?? "";
  const ndEnd = nd?.end ?? settings.data?.ndEnd ?? "";
  const options = (shifts.data?.items ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: `${s.name} (${clock12(s.start)} to ${clock12(s.end)}${s.end <= s.start ? " next day" : ""})` }));

  return (
    <>
      <PageHeading>Shifts and schedules</PageHeading>
      <RestWarningsCard />
      <Card title="Shifts" action={canManage ? <AddButton label="Add shift" onClick={() => setAdding(true)} /> : null}>
        {shifts.loading ? <Loading what="shifts" /> : <ErrorNote error={shifts.error} />}
        {shifts.data ? (
          <DataTable caption="Shifts in use">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Kind</th>
                <th scope="col">Hours</th>
                <th scope="col">Break</th>
                <th scope="col">Grace</th>
                <th scope="col">Rest days</th>
                {canManage ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {shifts.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 8 : 7}>No shifts yet.</td>
                </tr>
              ) : (
                shifts.data.items.map((s) => (
                  <tr key={s.id}>
                    <td>{s.code}</td>
                    <th scope="row">
                      {s.name}
                      {s.active ? "" : " (not in use)"}
                    </th>
                    <td>{statusLabel(s.kind)}</td>
                    <td>
                      {clock12(s.start)} to {clock12(s.end)}
                      {s.end <= s.start ? " (next day)" : ""}
                    </td>
                    <td>{s.breakMinutes} min</td>
                    <td>{s.graceMinutes} min</td>
                    <td>{s.restDays?.map((d) => WEEKDAYS[d]).join(", ") ?? "Company default"}</td>
                    {canManage ? (
                      <td>
                        <IconAction icon="edit" tip="Edit" label={`Edit ${s.name}`} onClick={() => setEditing(s)} />
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      <Card title="Who works which shift">
        {people.loading ? <Loading what="employees" /> : <ErrorNote error={people.error} />}
        <div className="picker-narrow">
          <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
        </div>
        {emp && assigns.data ? (
          <DataTable caption="Shift assignments for this employee">
            <thead>
              <tr>
                <th scope="col">Shift</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
              </tr>
            </thead>
            <tbody>
              {assigns.data.items.length === 0 ? (
                <tr>
                  <td colSpan={3}>No shift assigned yet.</td>
                </tr>
              ) : (
                assigns.data.items.map((x) => (
                  <tr key={x.id}>
                    <th scope="row">{shiftName(x.shiftId)}</th>
                    <td>{fmtDate(x.effectiveFrom)}</td>
                    <td>{x.effectiveTo ? fmtDate(x.effectiveTo) : "Current"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {emp && canManage ? (
          <div className="two-col even">
            <div className="subpanel">
            <Form
              label="Assign a shift"
              onSubmit={async () => {
                const ok = await assignAct.run(() => request("POST", `/v1/attendance/employees/${emp}/assignments`, { shiftId: a.shiftId, effectiveFrom: a.from }), "Shift assigned.");
                if (ok) {
                  assigns.reload();
                  setTick((n) => n + 1);
                }
              }}
            >
              <h3>Assign a shift</h3>
              <p className="muted">Their regular shift from this date on. The current one ends the day before.</p>
              <div className="row toolbar">
                <SelectField label="Shift" value={a.shiftId} onChange={(v) => setA({ ...a, shiftId: v })} options={options} empty="Choose a shift" />
                <TextField label="Effective from" type="date" value={a.from} onChange={(v) => setA({ ...a, from: v })} required />
              </div>
              <ErrorNote error={assignAct.error} />
              <Status message={assignAct.done} />
              <button type="submit" className="primary" disabled={assignAct.busy || !a.shiftId}>
                Assign shift
              </button>
            </Form>
            </div>
            <div className="subpanel">
            <Form label="One-day roster change" onSubmit={async () => { const ok = await rosterAct.run(() => request("PUT", `/v1/attendance/employees/${emp}/roster`, { workDate: r.date, shiftId: r.shiftId || null }), "Roster change saved."); if (ok) setTick((n) => n + 1); }}>
              <h3>One-day roster change</h3>
              <p className="muted">A different shift, or a rest day, on a single date.</p>
              <div className="row toolbar">
                <TextField label="Date" type="date" value={r.date} onChange={(v) => setR({ ...r, date: v })} required />
                <SelectField label="Shift for that day" value={r.shiftId} onChange={(v) => setR({ ...r, shiftId: v })} options={options} empty="Rest day (no shift)" />
              </div>
              <ErrorNote error={rosterAct.error} />
              <Status message={rosterAct.done} />
              <button type="submit" className="primary" disabled={rosterAct.busy}>
                Save roster change
              </button>
            </Form>
            </div>
          </div>
        ) : null}
      </Card>
      {emp ? <MyScheduleCard employeeId={emp} days={14} title={`Schedule of ${people.nameOf(emp) || "this person"}`} reloadKey={tick} /> : null}
      {canManage && shifts.data ? <TeamScheduleCard shifts={shifts.data.items} onDone={() => setTick((n) => n + 1)} /> : null}
      {canManage ? <BulkShiftsCard onDone={() => setTick((n) => n + 1)} /> : null}
      <div className="pair">
      {canManage ? <ScheduleRequestsSetupCard /> : null}

      <Card title="Night differential hours">
        {settings.loading ? <Loading what="the settings" /> : <ErrorNote error={settings.error} />}
        {settings.data ? (
          <>
            <p className="muted">Hours worked between these times count as night work for pay.</p>
            {canManage ? (
              <Form
                label="Night differential hours"
                onSubmit={async () => {
                  const ok = await ndAct.run(() => request("PUT", "/v1/attendance/settings", { ndStart, ndEnd }), "Night differential hours saved.");
                  if (ok) settings.reload();
                }}
              >
                <div className="row toolbar">
                  <TextField label="Starts at" type="time" value={ndStart} onChange={(v) => setNd({ start: v, end: ndEnd })} required />
                  <TextField label="Ends at" type="time" value={ndEnd} onChange={(v) => setNd({ start: ndStart, end: v })} required />
                  <button type="submit" className="primary" disabled={ndAct.busy}>
                    Save night differential hours
                  </button>
                </div>
                <ErrorNote error={ndAct.error} />
                <Status message={ndAct.done} />
              </Form>
            ) : (
              <p>
                From {clock12(settings.data.ndStart)} to {clock12(settings.data.ndEnd)}.
              </p>
            )}
          </>
        ) : null}
      </Card>
      </div>
      {adding ? <ShiftDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); shifts.reload(); }} /> : null}
      {editing ? <ShiftDialog shift={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); shifts.reload(); setTick((n) => n + 1); }} /> : null}
    </>
  );
}

interface BulkReport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
}
const BULK_SHIFTS_TEMPLATE = "employee_no,shift_code,effective_from\nEMP-000001,DAY,2026-12-01\nEMP-000002,MID,2026-12-01\n";

/** Shifts for people already on file, in bulk (D225): employee_no, shift_code, effective_from. Check first, then apply. */
function BulkShiftsCard({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const template = () => saveText("shifts-template.csv", BULK_SHIFTS_TEMPLATE);
  return (
    <Card
      title="Shifts in bulk"
      info={
        <>
          <p>For people already on file.</p>
          <ul>
            <li>Columns: employee_no, shift_code (a code from the shifts above) and effective_from (like 2026-12-01); effective_to is optional.</li>
            <li>Each person works that shift, with its time in, time out and rest days, from that date.</li>
            <li>A newer shift ends the one before it.</li>
            <li>To set shifts for new hires, add shift_code to the employee import.</li>
          </ul>
        </>
      }
    >
      <p className="muted card-lead">Set the shift of many people at once from a spreadsheet of employee_no, shift_code and effective_from.</p>
      {/* the import itself happens in a modal, step by step (D300) */}
      <div className="row">
        <ImportButton onClick={() => setOpen(true)} />
        <button type="button" onClick={template}>
          <Icon name="download" />
          Download a template
        </button>
      </div>
      {done ? <p role="status" className="muted">Last import: {done}</p> : null}
      {open ? (
        <ImportModal<BulkReport>
          title="Import shifts"
          prepare={
            <>
              Fill in the template: <code>employee_no</code>, <code>shift_code</code> and <code>effective_from</code> (like 2026-12-01).{" "}
              <button type="button" className="linkish" onClick={template}>
                Download the template
              </button>
            </>
          }
          fileLabel="Shifts file"
          pasteLabel="Shifts CSV text"
          run={(csv, dryRun) => request<BulkReport>("POST", "/v1/attendance/assignments/import", { csv, dryRun })}
          report={(r) => (
            <>
              <p>
                <strong>{r.dryRun ? "Check finished." : "Shifts set."}</strong> {r.total} rows read, {r.dryRun ? `${r.imported} would be set` : `${r.imported} set`}, {r.rejected} with problems.
              </p>
              {r.rows.length > 0 ? (
                <DataTable caption="Shift rows with problems">
                  <thead>
                    <tr>
                      <th scope="col">Line</th>
                      <th scope="col">Employee number</th>
                      <th scope="col">Problems</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.map((x) => (
                      <tr key={x.line}>
                        <td>{x.line}</td>
                        <td>{x.employeeNo ?? ""}</td>
                        <td>{x.errors.join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              ) : null}
            </>
          )}
          onApplied={(r) => {
            onDone();
            const line = `${r.imported} set, ${r.rejected} with problems, of ${r.total} rows.`;
            setDone(line);
            return line;
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Card>
  );
}

/** Turns on the approvals for overtime, punch fixes and schedule changes that this company does not have yet (D225). Safe to press again. */
function ScheduleRequestsSetupCard() {
  const act = useAction();
  return (
    <Card
      title="Schedule change requests"
      info={
        <p>
          Employees can ask to change their schedule: their regular shift from a date, or particular days on another shift or as a day off. By default their manager (or the approver you named for
          them) decides first, then HR. Once approved, the schedule changes by itself. You can change the steps in <a href="#/workflows">Approval workflows</a>.
        </p>
      }
    >
      <div className="row between setting-row">
        <p className="muted">Lets employees ask for a new regular shift or different days. Their manager decides first, then HR.</p>
        <button
          type="button"
          onClick={() =>
            void act.run(async () => {
              const r = await request<{ created: string[] }>("POST", "/v1/attendance/setup", {});
              return r;
            }, "Time requests are on: overtime, punch fixes and schedule changes all have their approval.")
          }
          disabled={act.busy}
        >
          Turn on schedule change requests
        </button>
      </div>
      <ErrorNote error={act.error} />
      <Status message={act.done} />
    </Card>
  );
}

/** Add a shift, or edit one (D277): everything but its code. */
function ShiftDialog({ shift, onClose, onSaved }: { shift?: Shift; onClose: () => void; onSaved: () => void }) {
  const editing = shift !== undefined;
  const [f, setF] = useState(
    shift
      ? { code: shift.code, name: shift.name, kind: shift.kind, start: shift.start, end: shift.end, brk: String(shift.breakMinutes), grace: String(shift.graceMinutes), req: shift.requiredMinutes === null ? "" : String(shift.requiredMinutes) }
      : { code: "", name: "", kind: "fixed", start: "08:00", end: "17:00", brk: "60", grace: "0", req: "" },
  );
  const [rest, setRest] = useState<number[]>(shift?.restDays ?? []);
  const [inUse, setInUse] = useState(shift?.active ?? true);
  const act = useAction();
  async function save() {
    const common: Record<string, unknown> = { name: f.name.trim(), kind: f.kind, start: f.start, end: f.end, breakMinutes: Number(f.brk || 0), graceMinutes: Number(f.grace || 0) };
    if (f.req.trim()) common["requiredMinutes"] = Number(f.req);
    const r = editing
      ? await act.run(() => request("PATCH", `/v1/attendance/shifts/${shift.id}`, { ...common, requiredMinutes: f.req.trim() ? Number(f.req) : null, restDays: rest.length > 0 ? rest : null, active: inUse }))
      : await act.run(() => request("POST", "/v1/attendance/shifts", { code: f.code.trim().toUpperCase(), ...common, ...(rest.length > 0 ? { restDays: rest } : {}) }));
    if (r !== undefined) onSaved();
  }
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  return (
    <Dialog title={editing ? `Edit shift ${shift.code}` : "Add shift"} onClose={onClose}>
      <Form label={editing ? "Edit shift" : "Add shift"} onSubmit={save}>
        {editing ? (
          <p className="muted">The change applies to everyone on this shift. Days already worked keep their figures unless they are recomputed; days locked by payroll never change. To change hours for only some people or a period, add a new shift and assign it instead. The code ({shift.code}) cannot be changed.</p>
        ) : (
          <TextField label="Code" value={f.code} onChange={set("code")} required hint="Capital letters and digits, like DAY" autoComplete="off" />
        )}
        <TextField label="Name" value={f.name} onChange={set("name")} required autoComplete="off" />
        <SelectField label="Kind" value={f.kind} onChange={set("kind")} options={[{ value: "fixed", label: "Fixed hours" }, { value: "flexible", label: "Flexible hours" }]} />
        <TextField label="Starts" type="time" value={f.start} onChange={set("start")} required />
        <TextField label="Ends" type="time" value={f.end} onChange={set("end")} required hint={f.end && f.start && f.end < f.start ? "Ends the next morning (a night shift). It belongs to the day it starts." : "An end time earlier than the start makes a night shift"} />
        <TextField label="Break (minutes)" value={f.brk} onChange={set("brk")} inputMode="numeric" />
        <TextField label="Grace before late (minutes)" value={f.grace} onChange={set("grace")} inputMode="numeric" />
        <TextField label="Required minutes (flexible shifts)" value={f.req} onChange={set("req")} inputMode="numeric" />
        <fieldset>
          <legend>Rest days for this shift (optional; leave empty to use the company's rest days)</legend>
          {WEEKDAYS.map((d, i) => (
            <label key={d} className="check">
              <input type="checkbox" checked={rest.includes(i)} onChange={(e) => setRest((s) => (e.target.checked ? [...s, i] : s.filter((x) => x !== i)))} />
              {d}
            </label>
          ))}
        </fieldset>
        {editing ? (
          <label className="check">
            <input type="checkbox" checked={inUse} onChange={(e) => setInUse(e.target.checked)} />
            In use (when off, it is no longer offered for new assignments; people already on it stay on it)
          </label>
        ) : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim()}>
            {act.busy ? "Saving…" : editing ? "Save changes" : "Add shift"}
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
// The attendance day view
// ---------------------------------------------------------------------------------------------------------------------

function DaysTable({ days, name, caption }: { days: Day[]; name: (id: string) => string; caption: string }) {
  return (
    <DataTable caption={caption}>
      <thead>
        <tr>
          <th scope="col">Employee</th>
          <th scope="col">Date</th>
          <th scope="col">Status</th>
          <th scope="col">Day type</th>
          <th scope="col">Scheduled</th>
          <th scope="col">Worked</th>
          <th scope="col">Overtime (approved / available)</th>
          <th scope="col">Flags</th>
        </tr>
      </thead>
      <tbody>
        {days.length === 0 ? (
          <tr>
            <td colSpan={8}>No attendance days to show.</td>
          </tr>
        ) : (
          days.map((d) => (
            <tr key={`${d.employeeId}-${d.workDate}`}>
              <th scope="row">{name(d.employeeId) || "Employee"}</th>
              <td>{fmtDate(d.workDate)}</td>
              <td>{statusLabel(d.status)}{d.locked ? " (locked)" : ""}</td>
              <td>{statusLabel(d.dayType)}{d.restDay ? ", rest day" : ""}</td>
              <td>{mins(d.scheduledMinutes)}</td>
              <td>Worked {mins(d.workedMinutes)}</td>
              <td>
                {mins(d.otMinutesApproved)} / {mins(d.otMinutesAvailable)}
              </td>
              <td>{flagsOf(d).join(", ") || "None"}</td>
            </tr>
          ))
        )}
      </tbody>
    </DataTable>
  );
}

export function AttendancePage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("attendance.manage");
  const people = usePeople();
  const [date, setDate] = useState(todayIso());
  const everyone = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date })}`), [date]);
  const [emp, setEmp] = useState("");
  const [from, setFrom] = useState(todayIso().slice(0, 8) + "01");
  const [to, setTo] = useState(todayIso());
  const [shown, setShown] = useState<{ emp: string; from: string; to: string } | null>(null);
  const one = useLoad(() => (shown ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${shown.emp}/days${qs({ from: shown.from, to: shown.to })}`) : Promise.resolve(null)), [shown]);
  const act = useAction();
  const [confirm, setConfirm] = useState(false);

  async function recompute() {
    const r = await act.run(() => request<{ days: number; changed: number; locked: number }>("POST", `/v1/attendance/employees/${emp}/recompute`, { from, to }));
    setConfirm(false);
    if (r) {
      setShown({ emp, from, to });
      one.reload();
      everyone.reload();
    }
  }

  return (
    <>
      <PageHeading>Attendance</PageHeading>
      <TimeEntriesCard canManage={canManage} />
      <Card title="One day, everyone you may see">
        <TextField label="Date" type="date" value={date} onChange={setDate} />
        {everyone.loading ? <Loading what="attendance" /> : <ErrorNote error={everyone.error} />}
        {everyone.data ? <DaysTable days={everyone.data.days} name={people.nameOf} caption="Attendance on the chosen day" /> : null}
      </Card>
      <Card
        title="One employee over a period"
        info={<p>Days are worked out from the punches, the shift and the holiday calendar. Days that payroll has already used are locked and are not changed by a recompute.</p>}
      >
        <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
        <div className="row top">
          <TextField label="From" type="date" value={from} onChange={setFrom} />
          <TextField label="To" type="date" value={to} onChange={setTo} />
        </div>
        <div className="row">
          <button type="button" onClick={() => setShown({ emp, from, to })} disabled={!emp}>
            Show days
          </button>
          {canManage ? (
            <button type="button" onClick={() => setConfirm(true)} disabled={!emp || act.busy}>
              Recompute days
            </button>
          ) : null}
        </div>
        <ErrorNote error={act.error} />
        {one.loading && shown ? <Loading what="the days" /> : <ErrorNote error={one.error} />}
        {one.data ? <DaysTable days={one.data.days} name={people.nameOf} caption="Attendance for the chosen person and period" /> : null}
      </Card>
      {confirm ? (
        <Confirm title="Recompute these days?" confirmLabel="Recompute days" busy={act.busy} error={act.error} onCancel={() => setConfirm(false)} onConfirm={recompute}>
          <p>
            Work out attendance again from the punches for {people.nameOf(emp)} from {fmtDate(from)} to {fmtDate(to)}. Days already used by a locked payroll run are left as they are.
          </p>
        </Confirm>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Overtime and correction requests
// ---------------------------------------------------------------------------------------------------------------------

export function RequestsPage({ me }: { me: Me }) {
  const people = usePeople();
  const ot = useLoad(() => request<{ items: Overtime[] }>("GET", "/v1/attendance/overtime"), []);
  const corr = useLoad(() => request<{ items: Correction[] }>("GET", "/v1/attendance/corrections"), []);
  const sched = useLoad(async () => {
    const [c, s] = await Promise.all([request<{ items: ScheduleChange[] }>("GET", "/v1/attendance/schedule-changes"), request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts")]);
    return { items: c.items, shifts: new Map(s.items.map((x) => [x.id, x])) };
  }, []);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections" | "schedule-changes"; id: string; what: string } | null>(null);
  const act = useAction();
  void me;
  return (
    <>
      <PageHeading
        info={
          <p>
            These wait for approval in the <a href="#/approvals">approvals inbox</a>. Requests you may see are listed, newest first. An approved schedule change is written to the person's schedule by itself.
          </p>
        }
      >
        Time requests
      </PageHeading>
      <div className="row">
        <ApproveAll entityTypes={["overtime_request", "attendance_correction", "schedule_change_request"]} onDone={() => { ot.reload(); corr.reload(); sched.reload(); }} />
      </div>
      <Card title="Overtime requests">
        {ot.loading ? <Loading what="overtime requests" /> : <ErrorNote error={ot.error} />}
        {ot.data ? (
          <DataTable caption="Overtime requests list" limit={10}>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Date</th>
                <th scope="col">Time asked for</th>
                <th scope="col">Reason</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {ot.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No overtime requests.</td>
                </tr>
              ) : (
                ot.data.items.map((o) => (
                  <tr key={o.id}>
                    <th scope="row">{people.nameOf(o.employeeId) || "Employee"}</th>
                    <td>{fmtDate(o.workDate)}</td>
                    <td>{mins(o.minutes)}</td>
                    <td>{o.reason ?? ""}</td>
                    <td><StatusPill status={o.status} /></td>
                    <td>
                      {o.status === "pending" ? (
                        <IconAction icon="x" tip="Cancel" label={`Cancel the overtime request for ${people.nameOf(o.employeeId)} on ${fmtDate(o.workDate)}`} onClick={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} />
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="Punch corrections">
        {corr.loading ? <Loading what="corrections" /> : <ErrorNote error={corr.error} />}
        {corr.data ? (
          <DataTable caption="Punch correction requests list" limit={10}>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Date</th>
                <th scope="col">Punch</th>
                <th scope="col">Corrected to</th>
                <th scope="col">Reason</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {corr.data.items.length === 0 ? (
                <tr>
                  <td colSpan={7}>No correction requests.</td>
                </tr>
              ) : (
                corr.data.items.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{people.nameOf(c.employeeId) || "Employee"}</th>
                    <td>{fmtDate(c.workDate)}</td>
                    <td>{c.direction === "in" ? "Time in" : "Time out"}</td>
                    <td>{hhmm(c.correctedAt)}</td>
                    <td>{c.reason}</td>
                    <td><StatusPill status={c.status} /></td>
                    <td>
                      {c.status === "pending" ? (
                        <IconAction icon="x" tip="Cancel" label={`Cancel the correction for ${people.nameOf(c.employeeId)} on ${fmtDate(c.workDate)}`} onClick={() => setCancel({ kind: "corrections", id: c.id, what: `the correction for ${fmtDate(c.workDate)}` })} />
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="Schedule changes">
        {sched.loading ? <Loading what="schedule changes" /> : <ErrorNote error={sched.error} />}
        {sched.data ? (
          <DataTable caption="Schedule change requests list" limit={10}>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Asked for</th>
                <th scope="col">Reason</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sched.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No schedule change requests.</td>
                </tr>
              ) : (
                sched.data.items.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{people.nameOf(c.employeeId) || "Employee"}</th>
                    <td>{scheduleWhat(c, sched.data!.shifts)}</td>
                    <td>{c.reason}</td>
                    <td>
                      <StatusPill status={c.status} />
                      {c.status === "approved" && c.appliedAt ? " Applied to the schedule." : ""}
                    </td>
                    <td>
                      {c.status === "pending" ? (
                        <IconAction icon="x" tip="Cancel" label={`Cancel the schedule change of ${people.nameOf(c.employeeId)}`} onClick={() => setCancel({ kind: "schedule-changes", id: c.id, what: "this schedule change" })} />
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      {cancel ? (
        <Confirm
          title="Cancel this request?"
          confirmLabel="Cancel the request"
          busy={act.busy}
          error={act.error}
          onCancel={() => setCancel(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {});
              return true;
            });
            if (ok) {
              setCancel(null);
              ot.reload();
              corr.reload();
              sched.reload();
            }
          }}
        >
          <p>Cancel {cancel.what}? It stops waiting for approval.</p>
        </Confirm>
      ) : null}
    </>
  );
}
