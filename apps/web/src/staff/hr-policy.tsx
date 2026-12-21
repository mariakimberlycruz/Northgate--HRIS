import { useEffect, useState } from "react";
import { request, type Me } from "../api";
import { Dialog, Form, TextField, statusLabel, useAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, fmtDate, Loading, PageHeading, todayIso, useLoad } from "../ui";
import { EmployeePicker, usePeople } from "./shared";
import { PrintPeriodDialog } from "./ojt-timecard";

// D338: the CGH items, each a company setting with a working default so nothing waits on the client: probation length and reminder, the
// minimum rest between shifts, the default for late-filed leave, the probation list, OJT trainees with their hours, rest warnings.

interface Policy {
  probationMonths: number;
  probationReminderDays: number;
  minRestHours: string;
  leaveLateAfterDays: number;
  leaveMinUseReminderDays?: number;
  leaveCashWaitDays?: number;
  /** D343 */
  correctionHrTypes?: string[];
  hrPunchEntry?: boolean;
  hrPunchMaxDaysBack?: number;
}
const TYPES: Array<{ value: string; label: string }> = [
  { value: "regular", label: "Regular" },
  { value: "probationary", label: "Probationary" },
  { value: "project", label: "Project-based" },
  { value: "casual", label: "Casual" },
  { value: "contractual", label: "Contractual" },
  { value: "ojt", label: "OJT trainee" },
];

/** The settings card (Company settings). HR changes it; others read it. */
export function HrPolicyCard({ me }: { me: Me }) {
  const canManage = me.permissions.includes("employee.manage");
  const data = useLoad(() => request<Policy>("GET", "/v1/hr/policy"), []);
  const [f, setF] = useState<{ months: string; days: string; rest: string; late: string; minUse: string; cashWait: string; hrTypes: string[]; entry: boolean; back: string } | null>(null);
  const act = useAction();
  useEffect(() => {
    if (data.data) setF({ months: String(data.data.probationMonths), days: String(data.data.probationReminderDays), rest: String(Number(data.data.minRestHours)), late: String(data.data.leaveLateAfterDays), minUse: String(data.data.leaveMinUseReminderDays ?? 60), cashWait: String(data.data.leaveCashWaitDays ?? 45), hrTypes: data.data.correctionHrTypes ?? ["ojt"], entry: data.data.hrPunchEntry ?? true, back: String(data.data.hrPunchMaxDaysBack ?? 62) });
  }, [data.data]);
  async function save() {
    if (!f) return;
    const r = await act.run(() => request<Policy>("PUT", "/v1/hr/policy", { probationMonths: Number(f.months), probationReminderDays: Number(f.days), minRestHours: f.rest.trim(), leaveLateAfterDays: Number(f.late), leaveMinUseReminderDays: Number(f.minUse), leaveCashWaitDays: Number(f.cashWait), correctionHrTypes: f.hrTypes, hrPunchEntry: f.entry, hrPunchMaxDaysBack: Number(f.back) }), "Saved.");
    if (r) data.reload();
  }
  return (
    <Card title="HR policy" info={<p>Each value has a sensible default and can be changed at any time. Changes apply from the next reminder, schedule check or leave request.</p>}>
      {data.loading ? <Loading what="the HR policy" /> : <ErrorNote error={data.error} />}
      {f ? (
        <Form label="HR policy" onSubmit={save}>
          <TextField label="Probation length (months)" value={f.months} onChange={(v) => setF({ ...f, months: v })} inputMode="numeric" hint="From the hire date. Usually 6." />
          <TextField label="Remind before probation ends (days)" value={f.days} onChange={(v) => setF({ ...f, days: v })} inputMode="numeric" hint="HR and the manager are told this many days before, and on the last day. 0 switches it off." />
          <TextField label="Minimum rest between shifts (hours)" value={f.rest} onChange={(v) => setF({ ...f, rest: v })} inputMode="decimal" hint="The schedule warns when a person's next shift starts sooner, or overlaps. 0 switches it off." />
          <TextField label="Leave counts as filed late after (days)" value={f.late} onChange={(v) => setF({ ...f, late: v })} inputMode="numeric" hint="Days after the leave began. 0: anything filed after it began. Each leave type can set its own." />
          <TextField label="Remind about leave still to be used (days before 31 December)" value={f.minUse} onChange={(v) => setF({ ...f, minUse: v })} inputMode="numeric" hint="For leave policies that require days to be used: the person and HR are told once, this many days before the year ends. 0 switches it off." />
          <TextField label="Leave expiry waits for the year-closing payroll (days after 1 January)" value={f.cashWait} onChange={(v) => setF({ ...f, cashWait: v })} inputMode="numeric" hint="For leave that is paid in cash at year end: unused days are not forfeited or expired until the payroll run that closes the year is locked, or this many days have passed. 0 does not wait." />
          <fieldset>
            <legend>Punch corrections that go to HR</legend>
            <p className="hint">People of these employment types send their punch corrections to HR instead of their manager (OJT trainees by default). Leave all unticked to use the usual approval for everyone. HR can edit the steps under Workflows, as "Punch correction (HR route)".</p>
            {TYPES.map((t) => (
              <label key={t.value}>
                <input type="checkbox" checked={f.hrTypes.includes(t.value)} disabled={!canManage} onChange={(e) => setF({ ...f, hrTypes: e.target.checked ? [...f.hrTypes, t.value] : f.hrTypes.filter((x) => x !== t.value) })} /> {t.label}
              </label>
            ))}
          </fieldset>
          <label>
            <input type="checkbox" checked={f.entry} disabled={!canManage} onChange={(e) => setF({ ...f, entry: e.target.checked })} /> HR can enter and remove punches directly on a time card
          </label>
          <TextField label="How far back HR can fix a day (days)" value={f.back} onChange={(v) => setF({ ...f, back: v })} inputMode="numeric" hint="From 1 to 366. A day payroll has locked can never be changed." />
          <ErrorNote error={act.error} />
          {act.done ? <p role="status">{act.done}</p> : null}
          {canManage ? (
            <button type="submit" className="primary" disabled={act.busy}>
              Save HR policy
            </button>
          ) : null}
        </Form>
      ) : null}
    </Card>
  );
}

/** People on probation, when it ends, and how far away that is. */
export function ProbationPage() {
  const data = useLoad(() => request<{ policy: Policy; items: Array<{ employeeId: string; employeeNo: string; name: string; hired: string; endsOn: string; daysLeft: number }> }>("GET", "/v1/hr/probation"), []);
  return (
    <>
      <PageHeading info={<p>Everyone whose current employment type is probationary. The end date is the hire date plus the probation length in Company settings &gt; HR policy. Record a regularization on the person's Employment history.</p>}>Probation</PageHeading>
      {data.loading ? <Loading what="the list" /> : <ErrorNote error={data.error} />}
      {data.data ? (
        <Card title={`Probation of ${data.data.policy.probationMonths} months, reminder ${data.data.policy.probationReminderDays} days before`}>
          <DataTable caption="People on probation">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Hired</th>
                <th scope="col">Probation ends</th>
                <th scope="col">Days left</th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.length === 0 ? (
                <tr>
                  <td colSpan={4}>Nobody is on probation.</td>
                </tr>
              ) : (
                data.data.items.map((p) => (
                  <tr key={p.employeeId}>
                    <th scope="row">
                      <a href={`#/people/${p.employeeId}/employment`}>{p.name}</a> <span className="muted">{p.employeeNo}</span>
                    </th>
                    <td>{fmtDate(p.hired)}</td>
                    <td>{fmtDate(p.endsOn)}</td>
                    <td>{p.daysLeft < 0 ? <span className="badge badge-warn">Ended {-p.daysLeft} days ago</span> : p.daysLeft <= data.data!.policy.probationReminderDays ? <span className="badge badge-warn">{p.daysLeft}</span> : p.daysLeft}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        </Card>
      ) : null}
    </>
  );
}

interface OjtRow {
  id: string;
  employeeId: string;
  employeeNo: string;
  name: string;
  school: string | null;
  course: string | null;
  startDate: string;
  endDate: string | null;
  supervisor: string | null;
  supervisorEmployeeId: string | null;
  notes: string | null;
  requiredHours: string;
  renderedHours: string;
  remainingHours: string;
  percent: number;
  daysWorked: number;
  complete: boolean;
}

/** OJT trainees: school, required hours and the hours rendered from attendance. */
export function OjtPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("employee.manage");
  const data = useLoad(() => request<{ items: OjtRow[] }>("GET", "/v1/hr/ojt"), []);
  const [edit, setEdit] = useState<OjtRow | "new" | null>(null);
  const [print, setPrint] = useState<OjtRow | "all" | null>(null);
  return (
    <>
      <div className="page-head">
        <PageHeading info={<p>Trainees on on-the-job training. Give the person the employment type OJT, then add their details here. Hours rendered are their worked time on the Attendance screen from the start date; the Time entries check there is their time card.</p>}>OJT trainees</PageHeading>
        <div className="row">
          {(data.data?.items.length ?? 0) > 0 ? <button type="button" onClick={() => setPrint("all")}>Print all trainees</button> : null}
          {canManage ? <AddButton label="Add OJT details" onClick={() => setEdit("new")} /> : null}
        </div>
      </div>
      {data.loading ? <Loading what="the trainees" /> : <ErrorNote error={data.error} />}
      {data.data ? (
        <DataTable caption="OJT trainees and their hours">
          <thead>
            <tr>
              <th scope="col">Trainee</th>
              <th scope="col">School and course</th>
              <th scope="col">Period</th>
              <th scope="col">Hours rendered</th>
              <th scope="col">Supervisor</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {data.data.items.length === 0 ? (
              <tr>
                <td colSpan={6}>No OJT trainees yet.</td>
              </tr>
            ) : (
              data.data.items.map((o) => (
                <tr key={o.id}>
                  <th scope="row">
                    {o.name} <span className="muted">{o.employeeNo}</span>
                  </th>
                  <td>{[o.school, o.course].filter(Boolean).join(", ") || "Not given"}</td>
                  <td>
                    {fmtDate(o.startDate)} to {o.endDate ? fmtDate(o.endDate) : "open"}
                  </td>
                  <td>
                    {Number(o.renderedHours).toFixed(2)} of {Number(o.requiredHours).toFixed(2)} ({o.percent}%){" "}
                    {o.complete ? <span className="badge badge-ok">Complete</span> : <span className="muted">{Number(o.remainingHours).toFixed(2)} to go</span>}
                  </td>
                  <td>{o.supervisor ?? ""}</td>
                  <td>
                    <button type="button" onClick={() => setPrint(o)} aria-label={`Print time card for ${o.name}`}>
                      Print time card
                    </button>{" "}
                    {canManage ? (
                      <button type="button" onClick={() => setEdit(o)}>
                        Change
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {print ? <PrintPeriodDialog trainee={print === "all" ? null : print} onClose={() => setPrint(null)} /> : null}
      {edit ? <OjtDialog row={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); data.reload(); }} /> : null}
    </>
  );
}

function OjtDialog({ row, onClose, onSaved }: { row: OjtRow | null; onClose: () => void; onSaved: () => void }) {
  const people = usePeople();
  const [f, setF] = useState({
    employeeId: row?.employeeId ?? "", school: row?.school ?? "", course: row?.course ?? "", hours: row ? String(Number(row.requiredHours)) : "", start: row?.startDate ?? todayIso(), end: row?.endDate ?? "",
    supervisor: row?.supervisorEmployeeId ?? "", notes: row?.notes ?? "",
  });
  const act = useAction();
  async function save() {
    const r = await act.run(() =>
      request("PUT", "/v1/hr/ojt", {
        employeeId: f.employeeId, school: f.school.trim() || null, course: f.course.trim() || null, requiredHours: f.hours.trim(), startDate: f.start, endDate: f.end || null,
        supervisorEmployeeId: f.supervisor || null, notes: f.notes.trim() || null,
      }),
    );
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={row ? `OJT details for ${row.name}` : "Add OJT details"} onClose={onClose}>
      <Form label="OJT details" onSubmit={save}>
        {row ? null : <EmployeePicker label="Trainee" people={people.list} value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} />}
        <TextField label="School" value={f.school} onChange={(v) => setF({ ...f, school: v })} autoComplete="off" />
        <TextField label="Course" value={f.course} onChange={(v) => setF({ ...f, course: v })} autoComplete="off" />
        <TextField label="Required hours" value={f.hours} onChange={(v) => setF({ ...f, hours: v })} inputMode="decimal" required hint="As the school requires, for example 486." />
        <TextField label="Starts" type="date" value={f.start} onChange={(v) => setF({ ...f, start: v })} required />
        <TextField label="Ends (optional)" type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
        <EmployeePicker label="Supervisor (optional)" people={people.list} value={f.supervisor} onChange={(v) => setF({ ...f, supervisor: v })} />
        <TextField label="Notes (optional)" value={f.notes} onChange={(v) => setF({ ...f, notes: v })} autoComplete="off" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.employeeId || !f.hours.trim()}>
            Save
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** On the Shifts page: overlaps and short rest between a person's consecutive shifts, for the next two weeks or chosen dates. */
export function RestWarningsCard() {
  const [range, setRange] = useState({ from: todayIso(), to: "" });
  const data = useLoad(
    () => request<{ minRestHours: string; items: Array<{ employeeId: string; employeeNo: string; name: string; firstDate: string; firstShift: string; secondDate: string; secondShift: string; restMinutes: number; kind: string }> }>("GET", `/v1/hr/rest-warnings?from=${range.from}${range.to ? `&to=${range.to}` : ""}`),
    [range.from, range.to],
  );
  const hm = (m: number) => `${Math.floor(Math.abs(m) / 60)}h ${String(Math.abs(m) % 60).padStart(2, "0")}m`;
  return (
    <Card title="Rest between shifts" info={<p>Pairs of a person's shifts where the next starts sooner than the minimum rest in Company settings &gt; HR policy, or before the first one ends. Change the roster or the assignment to clear one.</p>}>
      <div className="row">
        <TextField label="From" type="date" value={range.from} onChange={(v) => setRange({ ...range, from: v })} />
        <TextField label="To (optional, two weeks if empty)" type="date" value={range.to} onChange={(v) => setRange({ ...range, to: v })} />
      </div>
      {data.loading ? <Loading what="the schedule check" /> : <ErrorNote error={data.error} />}
      {data.data ? (
        data.data.items.length === 0 ? (
          <p className="muted">No overlaps and no rest shorter than {Number(data.data.minRestHours)} hours.</p>
        ) : (
          <DataTable caption="Shifts too close together">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">First shift</th>
                <th scope="col">Next shift</th>
                <th scope="col">Rest</th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((w) => (
                <tr key={`${w.employeeId}-${w.secondDate}`}>
                  <th scope="row">
                    {w.name} <span className="muted">{w.employeeNo}</span>
                  </th>
                  <td>
                    {fmtDate(w.firstDate)} {w.firstShift}
                  </td>
                  <td>
                    {fmtDate(w.secondDate)} {w.secondShift}
                  </td>
                  <td>{w.kind === "overlap" ? <span className="badge badge-danger">Overlaps by {hm(w.restMinutes)}</span> : <span className="badge badge-warn">{hm(w.restMinutes)}</span>}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )
      ) : null}
    </Card>
  );
}

export const EMPLOYMENT_TYPE_OPTIONS = ["regular", "probationary", "project", "casual", "contractual", "ojt"].map((v) => ({ value: v, label: statusLabel(v) }));
