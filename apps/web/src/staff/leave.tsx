import { useEffect, useState } from "react";
import { request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction, StatusPill } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { EmployeePicker, usePeople } from "./shared";

// 13b-2, leave: types and policies, holidays and rest days, balances and the ledger with adjustments, and the calendar.

interface LeaveType {
  id: string;
  code: string;
  name: string;
  dayCount: string;
  allowHalfDay: boolean;
  requiresDocument: boolean;
  active: boolean;
}
interface Policy {
  id: string;
  leaveTypeId: string;
  name: string;
  schedule: string;
  daysPerPeriod: string | null;
  accrueFrom: string;
  minTenureMonths: number;
  carryOverMaxDays: string | null;
  maxNegativeDays: string;
}
interface Holiday {
  id: string;
  date: string;
  name: string;
  dayType: string;
}
interface Balance {
  leaveTypeId: string;
  code: string;
  name: string;
  balance: string;
  pending: string;
  available: string;
}
interface LedgerEntry {
  id: string;
  leaveTypeId: string;
  entryType: string;
  days: string;
  effectiveDate: string;
  reason: string | null;
  periodKey: string | null;
}
interface CalendarEntry {
  requestId: string;
  employeeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: string;
  status: string;
}

const SCHEDULES = [
  { value: "monthly", label: "Monthly" },
  { value: "anniversary", label: "On the work anniversary" },
  { value: "front_loaded", label: "All at the start of the year" },
];
const DAY_KINDS = [
  { value: "regular_holiday", label: "Regular holiday" },
  { value: "special_nonworking", label: "Special non-working day" },
  { value: "special_working", label: "Special working day" },
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ---------------------------------------------------------------------------------------------------------------------
// Set-up
// ---------------------------------------------------------------------------------------------------------------------

export function LeaveSetupPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("leave.manage");
  const types = useLoad(() => request<{ items: LeaveType[] }>("GET", "/v1/leave/types"), []);
  const policies = useLoad(() => request<{ items: Policy[] }>("GET", "/v1/leave/policies"), []);
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const holidays = useLoad(() => request<{ items: Holiday[] }>("GET", `/v1/leave/holidays${qs({ year })}`), [year]);
  const [dialog, setDialog] = useState<"type" | "policy" | "holiday" | null>(null);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const restNow = useLoad(() => request<{ restDays: number[]; isDefault: boolean }>("GET", "/v1/leave/rest-days"), []);
  const [rest, setRest] = useState<number[]>([0, 6]);
  useEffect(() => {
    if (restNow.data) setRest(restNow.data.restDays);
  }, [restNow.data]);
  const restAct = useAction();
  const removeAct = useAction();

  return (
    <>
      <PageHeading>Leave setup</PageHeading>
      <Card
        title="Leave types"
        info={<p>Working days follow each person's own schedule: their roster, else the rest days of their shift, else the company's rest days below. A night shift that ends the next morning counts as one day, on the date it starts.</p>}
      >
        {types.loading ? <Loading what="leave types" /> : <ErrorNote error={types.error} />}
        {types.data ? (
          <DataTable caption="Leave types in use">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Counts</th>
                <th scope="col">Half days</th>
                <th scope="col">Document needed</th>
              </tr>
            </thead>
            <tbody>
              {types.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No leave types yet.</td>
                </tr>
              ) : (
                types.data.items.map((t) => (
                  <tr key={t.id}>
                    <td>{t.code}</td>
                    <th scope="row">{t.name}</th>
                    <td>{t.dayCount === "working" ? "Working days (by schedule)" : "Calendar days"}</td>
                    <td>{t.allowHalfDay ? "Allowed" : "No"}</td>
                    <td>{t.requiresDocument ? "Yes" : "No"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {canManage ? (
          <button type="button" onClick={() => setDialog("type")}>
            Add leave type…
          </button>
        ) : null}
      </Card>

      <Card title="Leave policies" info={<p>A policy says how many days a person earns and when. Where several apply to one person, the highest priority wins.</p>}>
        {policies.loading ? <Loading what="policies" /> : <ErrorNote error={policies.error} />}
        {policies.data ? (
          <DataTable caption="Leave policies in use">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Leave type</th>
                <th scope="col">Earned</th>
                <th scope="col">Days</th>
                <th scope="col">From</th>
                <th scope="col">Carry-over limit</th>
              </tr>
            </thead>
            <tbody>
              {policies.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No policies yet.</td>
                </tr>
              ) : (
                policies.data.items.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    <td>{types.data?.items.find((t) => t.id === p.leaveTypeId)?.name ?? ""}</td>
                    <td>{SCHEDULES.find((s) => s.value === p.schedule)?.label ?? statusLabel(p.schedule)}</td>
                    <td>{p.daysPerPeriod ?? "From a rule"}</td>
                    <td>{fmtDate(p.accrueFrom)}</td>
                    <td>{p.carryOverMaxDays ?? "None set"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {canManage ? (
          <button type="button" onClick={() => setDialog("policy")} disabled={!types.data || types.data.items.length === 0}>
            Add leave policy…
          </button>
        ) : null}
      </Card>

      <Card title="Holidays">
        <TextField label="Year" value={year} onChange={setYear} inputMode="numeric" maxLength={4} />
        {holidays.loading ? <Loading what="holidays" /> : <ErrorNote error={holidays.error} />}
        {holidays.data ? (
          <DataTable caption={`Holidays in ${year}`}>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Name</th>
                <th scope="col">Kind</th>
                {canManage ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {holidays.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 4 : 3}>No holidays recorded for {year}.</td>
                </tr>
              ) : (
                holidays.data.items.map((h) => (
                  <tr key={h.id}>
                    <td>{fmtDate(h.date)}</td>
                    <th scope="row">{h.name}</th>
                    <td>{DAY_KINDS.find((k) => k.value === h.dayType)?.label ?? h.dayType}</td>
                    {canManage ? (
                      <td>
                        <button type="button" onClick={() => setRemoving(h)} aria-label={`Remove ${h.name}`}>
                          Remove
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {canManage ? (
          <button type="button" onClick={() => setDialog("holiday")}>
            Add holiday…
          </button>
        ) : null}
      </Card>

      {canManage ? (
        <Card title="Rest days" info={<p>The weekly rest days for anyone without a shift that sets its own, for example office staff. Night or weekend shifts set their rest days on the shift.</p>}>
          {restNow.data ? <p className="muted">{restNow.data.isDefault ? "None has been saved yet, so the default of Saturday and Sunday applies." : "These are the saved rest days."}</p> : null}
          <Form label="Rest days" onSubmit={async () => { const r = await restAct.run(() => request("PUT", "/v1/leave/rest-days", { restDays: rest }), "Rest days saved."); if (r !== undefined) restNow.reload(); }}>
            <fieldset>
              <legend>Rest days of the week</legend>
              {WEEKDAYS.map((d, i) => (
                <label key={d} className="check">
                  <input type="checkbox" checked={rest.includes(i)} onChange={(e) => setRest((s) => (e.target.checked ? [...s, i] : s.filter((x) => x !== i)))} />
                  {d}
                </label>
              ))}
            </fieldset>
            <ErrorNote error={restAct.error} />
            <Status message={restAct.done} />
            <button type="submit" className="primary" disabled={restAct.busy}>
              Save rest days
            </button>
          </Form>
        </Card>
      ) : null}

      {dialog === "type" ? <TypeDialog onClose={() => setDialog(null)} onSaved={() => { setDialog(null); types.reload(); }} /> : null}
      {dialog === "policy" && types.data ? <PolicyDialog types={types.data.items} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); policies.reload(); }} /> : null}
      {dialog === "holiday" ? <HolidayDialog onClose={() => setDialog(null)} onSaved={() => { setDialog(null); holidays.reload(); }} /> : null}
      {removing ? (
        <Confirm
          title="Remove holiday?"
          confirmLabel="Remove holiday"
          busy={removeAct.busy}
          error={removeAct.error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            const ok = await removeAct.run(async () => {
              await request("DELETE", `/v1/leave/holidays/${removing.id}`);
              return true;
            });
            if (ok) {
              setRemoving(null);
              holidays.reload();
            }
          }}
        >
          <p>
            {removing.name} on {fmtDate(removing.date)} will no longer count as a holiday for leave or attendance from now on.
          </p>
        </Confirm>
      ) : null}
    </>
  );
}

function TypeDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", dayCount: "working", half: false, doc: false });
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", "/v1/leave/types", { code: f.code.trim().toUpperCase(), name: f.name.trim(), dayCount: f.dayCount, allowHalfDay: f.half, requiresDocument: f.doc }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add leave type" onClose={onClose}>
      <Form label="Add leave type" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits, like VL" autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Count days as" value={f.dayCount} onChange={(v) => setF({ ...f, dayCount: v })} options={[{ value: "working", label: "Working days" }, { value: "calendar", label: "Calendar days" }]} hint="Working days skip each person's own rest days and holidays, so night and weekend shifts count correctly. Calendar days count every day." />
        <label className="check">
          <input type="checkbox" checked={f.half} onChange={(e) => setF({ ...f, half: e.target.checked })} />
          Allow half days
        </label>
        <label className="check">
          <input type="checkbox" checked={f.doc} onChange={(e) => setF({ ...f, doc: e.target.checked })} />
          Requires a document
        </label>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim()}>
            {act.busy ? "Saving…" : "Add leave type"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function PolicyDialog({ types, onClose, onSaved }: { types: LeaveType[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ leaveTypeId: types[0]?.id ?? "", name: "", schedule: "monthly", days: "", from: todayIso().slice(0, 4) + "-01-01", tenure: "", carry: "", negative: "" });
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { leaveTypeId: f.leaveTypeId, name: f.name.trim(), schedule: f.schedule, daysPerPeriod: f.days.trim(), accrueFrom: f.from };
    if (f.tenure.trim()) body["minTenureMonths"] = Number(f.tenure);
    if (f.carry.trim()) body["carryOverMaxDays"] = f.carry.trim();
    if (f.negative.trim()) body["maxNegativeDays"] = f.negative.trim();
    const r = await act.run(() => request("POST", "/v1/leave/policies", body));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add leave policy" onClose={onClose}>
      <Form label="Add leave policy" onSubmit={save}>
        <SelectField label="Leave type" value={f.leaveTypeId} onChange={set("leaveTypeId")} options={types.map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} />
        <TextField label="Policy name" value={f.name} onChange={set("name")} required autoComplete="off" />
        <SelectField label="Schedule" value={f.schedule} onChange={set("schedule")} options={SCHEDULES} />
        <TextField label="Days per period" value={f.days} onChange={set("days")} inputMode="decimal" required hint="For example 1.25 a month, or 15 for the whole year" />
        <TextField label="Accrue from" type="date" value={f.from} onChange={set("from")} required />
        <TextField label="Minimum months of service (optional)" value={f.tenure} onChange={set("tenure")} inputMode="numeric" />
        <TextField label="Carry-over limit in days (optional)" value={f.carry} onChange={set("carry")} inputMode="decimal" />
        <TextField label="Largest negative balance in days (optional)" value={f.negative} onChange={set("negative")} inputMode="decimal" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim() || !f.days.trim()}>
            {act.busy ? "Saving…" : "Add policy"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function HolidayDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ date: "", name: "", dayType: "regular_holiday", source: "" });
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", "/v1/leave/holidays", { date: f.date, name: f.name.trim(), dayType: f.dayType, ...(f.source.trim() ? { source: f.source.trim() } : {}) }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add holiday" onClose={onClose}>
      <Form label="Add holiday" onSubmit={save}>
        <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Kind" value={f.dayType} onChange={(v) => setF({ ...f, dayType: v })} options={DAY_KINDS} />
        <TextField label="Source (optional)" value={f.source} onChange={(v) => setF({ ...f, source: v })} hint="The proclamation or notice this comes from" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.date || !f.name.trim()}>
            {act.busy ? "Saving…" : "Add holiday"}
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
// Balances, ledger, adjustments
// ---------------------------------------------------------------------------------------------------------------------

export function BalancesPage({ me }: { me: Me }) {
  const people = usePeople();
  const [emp, setEmp] = useState("");
  const canManage = me.permissions.includes("leave.manage");
  const bal = useLoad(() => (emp ? request<{ balances: Balance[] }>("GET", `/v1/leave/employees/${emp}/balance`) : Promise.resolve(null)), [emp]);
  const ledger = useLoad(() => (emp ? request<{ entries: LedgerEntry[] }>("GET", `/v1/leave/employees/${emp}/ledger`) : Promise.resolve(null)), [emp]);
  const types = useLoad(() => request<{ items: LeaveType[] }>("GET", "/v1/leave/types"), []);
  const [f, setF] = useState({ leaveTypeId: "", days: "", date: todayIso(), reason: "" });
  const act = useAction();
  const typeName = (id: string) => types.data?.items.find((t) => t.id === id)?.code ?? "";

  async function adjust() {
    const r = await act.run(() => request("POST", `/v1/leave/employees/${emp}/adjustments`, { leaveTypeId: f.leaveTypeId, days: f.days.trim(), effectiveDate: f.date, reason: f.reason.trim() }), "Adjustment recorded.");
    if (r !== undefined) {
      setF((s) => ({ ...s, days: "", reason: "" }));
      bal.reload();
      ledger.reload();
    }
  }

  return (
    <>
      <PageHeading>Leave balances and ledger</PageHeading>
      {people.loading ? <Loading what="employees" /> : <ErrorNote error={people.error} />}
      <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
      {emp ? (
        <>
          <Card title="Balances">
            {bal.loading ? <Loading what="balances" /> : <ErrorNote error={bal.error} />}
            {bal.data ? (
              <DataTable caption="Balances by leave type">
                <thead>
                  <tr>
                    <th scope="col">Leave type</th>
                    <th scope="col">Balance</th>
                    <th scope="col">Waiting for approval</th>
                    <th scope="col">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {bal.data.balances.length === 0 ? (
                    <tr>
                      <td colSpan={4}>No leave balances for this person yet.</td>
                    </tr>
                  ) : (
                    bal.data.balances.map((b) => (
                      <tr key={b.leaveTypeId}>
                        <th scope="row">{b.name}</th>
                        <td>{b.balance}</td>
                        <td>{b.pending}</td>
                        <td>{b.available}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </DataTable>
            ) : null}
          </Card>
          <Card title="Ledger" info={<p>Every change to a balance, newest first. Entries are never edited; a correction is a new adjustment with a reason.</p>}>
            {ledger.loading ? <Loading what="the ledger" /> : <ErrorNote error={ledger.error} />}
            {ledger.data ? (
              <DataTable caption="Leave ledger entries">
                <thead>
                  <tr>
                    <th scope="col">Effective</th>
                    <th scope="col">Leave type</th>
                    <th scope="col">Entry</th>
                    <th scope="col">Days</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {[...ledger.data.entries]
                    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || a.id.localeCompare(b.id))
                    .map((e) => (
                      <tr key={e.id}>
                        <td>{fmtDate(e.effectiveDate)}</td>
                        <td>{typeName(e.leaveTypeId)}</td>
                        <td>{statusLabel(e.entryType)}</td>
                        <td>{e.days}</td>
                        <td>{e.reason ?? ""}</td>
                      </tr>
                    ))}
                  {ledger.data.entries.length === 0 ? (
                    <tr>
                      <td colSpan={5}>Nothing recorded yet.</td>
                    </tr>
                  ) : null}
                </tbody>
              </DataTable>
            ) : null}
          </Card>
          {canManage ? (
            <Card title="Add an adjustment">
              <Form label="Record an adjustment" onSubmit={adjust}>
                <SelectField label="Leave type" value={f.leaveTypeId} onChange={(v) => setF({ ...f, leaveTypeId: v })} options={(types.data?.items ?? []).map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} empty="Choose a leave type" />
                <TextField label="Days (use a minus sign to take days away)" value={f.days} onChange={(v) => setF({ ...f, days: v })} inputMode="decimal" />
                <TextField label="Effective date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
                <Field label="Reason" hint="Required. It stays in the ledger.">
                  {(p) => <textarea {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} rows={2} />}
                </Field>
                <ErrorNote error={act.error} />
                <Status message={act.done} />
                <button type="submit" className="primary" disabled={act.busy || !f.leaveTypeId || !f.days.trim() || !f.reason.trim()}>
                  Record adjustment
                </button>
              </Form>
            </Card>
          ) : null}
        </>
      ) : (
        <p className="muted">Choose an employee to see their balances and ledger.</p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------------------------------------------------

export function CalendarPage() {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const people = usePeople();
  const range = (() => {
    const [y, m] = month.split("-").map(Number);
    if (!y || !m) return null;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
  })();
  const cal = useLoad(() => (range ? request<{ entries: CalendarEntry[] }>("GET", `/v1/leave/calendar${qs(range)}`) : Promise.resolve(null)), [month]);
  return (
    <>
      <PageHeading info={<p>Approved and waiting leave for the people you may see: your team, your department or the whole company, depending on your role.</p>}>Leave calendar</PageHeading>
      <TextField label="Month" type="month" value={month} onChange={setMonth} />
      {cal.loading ? <Loading what="the calendar" /> : <ErrorNote error={cal.error} />}
      {cal.data ? (
        <DataTable caption="Leave on the calendar">
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Leave type</th>
              <th scope="col">Dates</th>
              <th scope="col">Days</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {cal.data.entries.length === 0 ? (
              <tr>
                <td colSpan={5}>No leave in this month.</td>
              </tr>
            ) : (
              cal.data.entries.map((e) => (
                <tr key={e.requestId}>
                  <th scope="row">{people.nameOf(e.employeeId) || "Employee"}</th>
                  <td>{e.leaveType}</td>
                  <td>{fmtRange(e.startDate, e.endDate)}</td>
                  <td>{e.days}</td>
                  <td><StatusPill status={e.status} /></td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
    </>
  );
}
