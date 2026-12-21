import { useEffect, useState } from "react";
import { leaveAmount, request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction, StatusPill, IconAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { ApproveAll } from "./approve-all";
import { EmployeePicker, usePeople } from "./shared";

// 13b-2, leave: types and policies, holidays and rest days, balances and the ledger with adjustments, and the calendar.

interface LeaveType {
  id: string;
  code: string;
  name: string;
  dayCount: string;
  /** Days or hours (D270). */
  unit?: "days" | "hours";
  allowHalfDay: boolean;
  requiresDocument: boolean;
  /** Whether filing takes a file: off, optional or required (D322). */
  attachment?: "off" | "optional" | "required";
  /** With "required": the file is needed only above this amount, in the type's unit; null: always (D323). */
  attachmentAfter?: string | null;
  /** The company's offset type: approved overtime taken as offset is added to it (D270). */
  earnedFromOvertime?: boolean;
  /** D336: the unused balance is paid out in final pay. */
  convertOnSeparation?: boolean;
  /** D344 */
  convertTaxable?: boolean;
  /** D338: late filing threshold and limit, in days after the leave began; null = company default / no limit. */
  lateAfterDays?: number | null;
  lateMaxDays?: number | null;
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
  /** D342 */
  priority?: number;
  employmentTypes?: string[] | null;
  sexes?: string[] | null;
  daysRuleKey?: string | null;
  carryOverMaxDays: string | null;
  maxNegativeDays: string;
  /** D340 */
  minUseDays?: string | null;
  minUseAction?: "remind" | "forfeit";
  convertMaxDays?: string | null;
  convertMode?: "automatic" | "on_request";
}
interface MinUseRow {
  employeeId: string;
  employeeNo: string;
  name: string;
  leaveType: string;
  unit: string;
  required: string;
  used: string;
  balance: string;
  shortfall: string;
  action: string;
  deadline: string;
}
interface Election {
  id: string;
  employeeId: string;
  employeeNo: string;
  name: string;
  leaveTypeId: string;
  leaveType: string;
  unit: string;
  year: number;
  days: string;
}
const yearEndText = (p: Policy): string => {
  const parts: string[] = [];
  if (p.minUseDays) parts.push(`use at least ${Number(p.minUseDays)}${p.minUseAction === "forfeit" ? ", forfeit if not" : ", reminder only"}`);
  if (p.convertMaxDays) parts.push(`cash up to ${Number(p.convertMaxDays)}${p.convertMode === "on_request" ? " on request" : ""}`);
  return parts.length === 0 ? "" : parts.join("; ");
};
interface Holiday {
  id: string;
  date: string;
  name: string;
  dayType: string;
  source?: string | null;
}
interface Balance {
  leaveTypeId: string;
  code: string;
  name: string;
  unit?: "days" | "hours";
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
  unit?: "days" | "hours";
  startTime?: string | null;
  endTime?: string | null;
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
  const [editing, setEditing] = useState<LeaveType | null>(null);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const [editingPolicy, setEditingPolicy] = useState<Policy | null>(null);
  const [editingHoliday, setEditingHoliday] = useState<Holiday | null>(null);
  const [removingPolicy, setRemovingPolicy] = useState<Policy | null>(null);
  const restNow = useLoad(() => request<{ restDays: number[]; isDefault: boolean }>("GET", "/v1/leave/rest-days"), []);
  const [rest, setRest] = useState<number[]>([0, 6]);
  useEffect(() => {
    if (restNow.data) setRest(restNow.data.restDays);
  }, [restNow.data]);
  const restAct = useAction();
  const removeAct = useAction();
  const syncAct = useAction();
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  async function syncHolidays() {
    const r = await syncAct.run(() => request<{ year: number; added: number; alreadyThere: number; keptRemoved: number }>("POST", "/v1/leave/holidays/sync", { year: Number(year) }));
    if (r === undefined) return;
    setSyncMsg(
      r.added === 0
        ? `Nothing new for ${r.year}: ${r.alreadyThere} holiday${r.alreadyThere === 1 ? " is" : "s are"} already in the list${r.keptRemoved ? ` and ${r.keptRemoved} you removed stay${r.keptRemoved === 1 ? "s" : ""} removed` : ""}.`
        : `Added ${r.added} holiday${r.added === 1 ? "" : "s"} for ${r.year}${r.alreadyThere ? `; ${r.alreadyThere} already there were left as they are` : ""}${r.keptRemoved ? `; ${r.keptRemoved} you removed stay removed` : ""}.`,
    );
    holidays.reload();
  }

  return (
    <>
      <PageHeading>Leave setup</PageHeading>
      <Card
        title="Leave types"
        info={
          <>
            <p>Working days follow each person's own schedule: their roster, else the rest days of their shift, else the company's rest days below. A night shift that ends the next morning counts as one day, on the date it starts.</p>
            <p>A type counted in hours can be filed for part of a day (from a time to a time) or for whole days, each worth that day's shift hours. The offset type is the one approved overtime is added to, for people whose overtime is taken as offset instead of pay.</p>
          </>
        } action={canManage ? <AddButton label="Add leave type" onClick={() => setDialog("type")} /> : null}>
        {types.loading ? <Loading what="leave types" /> : <ErrorNote error={types.error} />}
        {types.data ? (
          <DataTable caption="Leave types in use">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Counted in</th>
                <th scope="col">Counts</th>
                <th scope="col">Half days</th>
                <th scope="col">Attachment</th>
                {canManage ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {types.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 7 : 6}>No leave types yet.</td>
                </tr>
              ) : (
                types.data.items.map((t) => (
                  <tr key={t.id}>
                    <td>{t.code}</td>
                    <th scope="row">
                      {t.name}
                      {t.earnedFromOvertime ? <> <span className="badge badge-info">Offset · earned from overtime</span></> : null}
                      {t.convertOnSeparation ? <> <span className="badge badge-info">Paid out at separation</span></> : null}
                      {t.active === false ? <> <span className="badge">Not in use</span></> : null}
                    </th>
                    <td>{t.unit === "hours" ? "Hours" : "Days"}</td>
                    <td>{t.dayCount === "working" ? "Working days (by schedule)" : "Calendar days"}</td>
                    <td>{t.allowHalfDay ? "Allowed" : "No"}</td>
                    <td>{ATTACHMENT_LABEL[modeOf(t)]}{modeOf(t) === "required" && t.attachmentAfter ? ` (over ${Number(t.attachmentAfter)} ${t.unit === "hours" ? "hours" : "days"})` : ""}</td>
                    {canManage ? (
                      <td>
                        <IconAction icon="edit" tip="Change" label={`Change ${t.name}`} onClick={() => setEditing(t)} />
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      <Card title="Leave policies" info={<p>A policy says how many days a person earns and when. Where several apply to one person, the highest priority wins.</p>} action={canManage ? <AddButton label="Add leave policy" onClick={() => setDialog("policy")} disabled={!types.data || types.data.items.length === 0} /> : null}>
        {policies.loading ? <Loading what="policies" /> : <ErrorNote error={policies.error} />}
        {policies.data ? (
          <DataTable caption="Leave policies in use">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Leave type</th>
                <th scope="col">Earned</th>
                <th scope="col">Amount</th>
                <th scope="col">From</th>
                <th scope="col">Carry-over limit</th>
                <th scope="col">Use it / cash it</th>
                {canManage ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {policies.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 8 : 7}>No policies yet.</td>
                </tr>
              ) : (
                policies.data.items.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    <td>{types.data?.items.find((t) => t.id === p.leaveTypeId)?.name ?? ""}</td>
                    <td>{SCHEDULES.find((s) => s.value === p.schedule)?.label ?? statusLabel(p.schedule)}</td>
                    <td>{p.daysPerPeriod !== null ? leaveAmount(p.daysPerPeriod, types.data?.items.find((t) => t.id === p.leaveTypeId)?.unit) : "From a rule"}</td>
                    <td>{fmtDate(p.accrueFrom)}</td>
                    <td>{p.carryOverMaxDays ?? "None set"}</td>
                    <td>{yearEndText(p) || "None set"}</td>
                    {canManage ? (
                      <td>
                        <IconAction icon="edit" tip="Change" label={`Change ${p.name}`} onClick={() => setEditingPolicy(p)} />
                        <IconAction icon="trash" tip="Remove" label={`Remove ${p.name}`} onClick={() => setRemovingPolicy(p)} danger />
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {canManage ? <MinUseCard /> : null}
      {canManage && (policies.data?.items ?? []).some((p) => p.convertMaxDays && p.convertMode === "on_request") && types.data ? <ElectionCard types={types.data.items} policies={policies.data!.items} /> : null}

      <Card
        title="Holidays"
        info={<p>"Get latest holidays" adds the Philippine national holidays of the year shown, from the official proclamations loaded in the system. It never changes a holiday you already have, and it does not bring back one you removed. A holiday that is not proclaimed yet (for example the Muslim holidays of next year) appears once the system's calendar is updated. Add or remove any holiday yourself at any time.</p>}
        action={canManage ? (
          <>
            <IconAction icon="refresh" tip="Get latest holidays" label={`Get latest holidays for ${year}`} onClick={() => { setSyncMsg(null); void syncHolidays(); }} disabled={syncAct.busy || !/^\d{4}$/.test(year)} />
            <AddButton label="Add holiday" onClick={() => setDialog("holiday")} />
          </>
        ) : null}
      >
        <TextField label="Year" value={year} onChange={setYear} inputMode="numeric" maxLength={4} />
        <ErrorNote error={syncAct.error} />
        <Status message={syncMsg} />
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
                        <IconAction icon="edit" tip="Change" label={`Change ${h.name}`} onClick={() => setEditingHoliday(h)} />
                        <IconAction icon="trash" tip="Remove" label={`Remove ${h.name}`} onClick={() => setRemoving(h)} danger />
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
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

      {dialog === "type" ? <TypeDialog hasOffset={Boolean(types.data?.items.some((t) => t.earnedFromOvertime))} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); types.reload(); }} /> : null}
      {editing ? (
        <EditTypeDialog
          type={editing}
          otherOffset={types.data?.items.find((t) => t.earnedFromOvertime && t.id !== editing.id) ?? null}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); types.reload(); policies.reload(); }}
        />
      ) : null}
      {dialog === "policy" && types.data ? <PolicyDialog types={types.data.items} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); policies.reload(); }} /> : null}
      {editingPolicy && types.data ? <PolicyDialog policy={editingPolicy} types={types.data.items} onClose={() => setEditingPolicy(null)} onSaved={() => { setEditingPolicy(null); policies.reload(); }} /> : null}
      {removingPolicy ? (
        <Confirm
          title="Remove leave policy?"
          confirmLabel="Remove policy"
          busy={removeAct.busy}
          error={removeAct.error}
          onCancel={() => setRemovingPolicy(null)}
          onConfirm={async () => {
            const ok = await removeAct.run(async () => {
              await request("DELETE", `/v1/leave/policies/${removingPolicy.id}`);
              return true;
            });
            if (ok) {
              setRemovingPolicy(null);
              policies.reload();
            }
          }}
        >
          <p>
            {removingPolicy.name} will stop applying from now on. Balances and the days already earned stay as they are. People it covered earn nothing more under it unless another policy fits them.
          </p>
        </Confirm>
      ) : null}
      {dialog === "holiday" ? <HolidayDialog onClose={() => setDialog(null)} onSaved={() => { setDialog(null); holidays.reload(); }} /> : null}
      {editingHoliday ? <HolidayDialog holiday={editingHoliday} onClose={() => setEditingHoliday(null)} onSaved={() => { setEditingHoliday(null); holidays.reload(); }} /> : null}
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

const ATTACHMENTS = [
  { value: "off", label: "Not taken (no attachment box on the form)" },
  { value: "optional", label: "Optional (people may attach a file)" },
  { value: "required", label: "Required (a file must be attached to file it)" },
];
const ATTACHMENT_LABEL: Record<string, string> = { off: "Off", optional: "Optional", required: "Required" };
const modeOf = (t: { attachment?: string | undefined; requiresDocument: boolean }): "off" | "optional" | "required" => (t.attachment as "off" | "optional" | "required" | undefined) ?? (t.requiresDocument ? "required" : "off");
const ATTACHMENT_HINT = "For a medical certificate or other proof. Files are checked for viruses, kept encrypted, and opened by the manager and HR only.";

const UNITS = [
  { value: "days", label: "Days" },
  { value: "hours", label: "Hours (can be filed for part of a day)" },
];

function TypeDialog({ hasOffset, onClose, onSaved }: { hasOffset: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", dayCount: "working", unit: "days", half: false, doc: "off", after: "", offset: false, cash: false, taxable: true, lateAfter: "", lateMax: "" });
  const act = useAction();
  async function save() {
    const r = await act.run(() =>
      request("POST", "/v1/leave/types", {
        code: f.code.trim().toUpperCase(), name: f.name.trim(), dayCount: f.dayCount, unit: f.unit, allowHalfDay: f.half, attachment: f.doc, ...(f.doc === "required" && f.after.trim() ? { attachmentAfter: f.after.trim() } : {}), ...(f.offset ? { earnedFromOvertime: true } : {}), ...(f.cash ? { convertOnSeparation: true } : {}), ...(f.taxable ? {} : { convertTaxable: false }),
        ...(f.lateAfter.trim() ? { lateAfterDays: Number(f.lateAfter) } : {}), ...(f.lateMax.trim() ? { lateMaxDays: Number(f.lateMax) } : {}),
      }),
    );
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add leave type" onClose={onClose}>
      <Form label="Add leave type" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits, like VL" autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Counted in" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={UNITS} hint="Hours suit sick leave and offset: people file from a time to a time, or whole days worth their shift's hours." />
        <SelectField label="Count days as" value={f.dayCount} onChange={(v) => setF({ ...f, dayCount: v })} options={[{ value: "working", label: "Working days" }, { value: "calendar", label: "Calendar days" }]} hint="Working days skip each person's own rest days and holidays, so night and weekend shifts count correctly. Calendar days count every day." />
        <label className="check">
          <input type="checkbox" checked={f.half} onChange={(e) => setF({ ...f, half: e.target.checked })} />
          Allow half days
        </label>
        <SelectField label="Attachment when filing" value={f.doc} onChange={(v) => setF({ ...f, doc: v })} options={ATTACHMENTS} hint={ATTACHMENT_HINT} />
        {f.doc === "required" ? <TextField label={`Only when longer than (${f.unit === "hours" ? "hours" : "days"})`} value={f.after} onChange={(v) => setF({ ...f, after: v })} hint="Leave empty to ask for a file on every request. For example 2: sick leave of 3 days or more needs a certificate, a day or two does not." inputMode="decimal" autoComplete="off" /> : null}
        <label className="check">
          <input type="checkbox" checked={f.offset} disabled={hasOffset} onChange={(e) => setF({ ...f, offset: e.target.checked, ...(e.target.checked ? { unit: "hours" } : {}) })} />
          Offset: earned from approved overtime{hasOffset ? " (another type already is)" : ""}
        </label>
        <label className="check">
          <input type="checkbox" checked={f.cash} onChange={(e) => setF({ ...f, cash: e.target.checked })} />
          Pay out the unused balance when the person leaves
        </label>
        <p className="hint">In final pay, what is left of this leave is paid at the person's daily rate (hourly for leave counted in hours). Service incentive leave must be; others follow your policy.</p>
        <label className="check">
          <input type="checkbox" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />
          Leave paid in cash is taxable income
        </label>
        <p className="hint">Applies to cash paid at separation and at year end. Ticked until your payroll specialist says otherwise; a run already computed keeps the setting it was computed with.</p>
        <TextField label="Counts as filed late after (days)" value={f.lateAfter} onChange={(v) => setF({ ...f, lateAfter: v })} inputMode="numeric" hint="Days after the leave began. Empty: the company default in HR policy. Late requests are marked for the approver." />
        <TextField label="Refuse late filing after (days)" value={f.lateMax} onChange={(v) => setF({ ...f, lateMax: v })} inputMode="numeric" hint="Empty: late filing is always allowed, with approval." />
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

/** Change a type's name and switches, and switch it between days and hours with every balance converted (D270). */
function EditTypeDialog({ type, otherOffset, onClose, onSaved }: { type: LeaveType; otherOffset: LeaveType | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: type.name, half: type.allowHalfDay, doc: modeOf(type) as string, after: type.attachmentAfter ? String(Number(type.attachmentAfter)) : "", active: type.active !== false, offset: type.earnedFromOvertime === true, cash: type.convertOnSeparation === true, taxable: type.convertTaxable !== false, lateAfter: type.lateAfterDays == null ? "" : String(type.lateAfterDays), lateMax: type.lateMaxDays == null ? "" : String(type.lateMaxDays) });
  const [conv, setConv] = useState({ hoursPerDay: "8", reason: "" });
  const act = useAction();
  const unitAct = useAction();
  const to = type.unit === "hours" ? "days" : "hours";
  async function save() {
    const body: Record<string, unknown> = {};
    if (f.name.trim() !== type.name) body["name"] = f.name.trim();
    if (f.half !== type.allowHalfDay) body["allowHalfDay"] = f.half;
    if (f.doc !== modeOf(type)) body["attachment"] = f.doc;
    const afterNow = f.doc === "required" && f.after.trim() ? f.after.trim() : null;
    const afterWas = type.attachmentAfter ? String(Number(type.attachmentAfter)) : null;
    if (f.doc === "required" && afterNow !== afterWas) body["attachmentAfter"] = afterNow;
    if (f.active !== (type.active !== false)) body["active"] = f.active;
    if (f.offset !== (type.earnedFromOvertime === true)) body["earnedFromOvertime"] = f.offset;
    if (f.cash !== (type.convertOnSeparation === true)) body["convertOnSeparation"] = f.cash;
    if (f.taxable !== (type.convertTaxable !== false)) body["convertTaxable"] = f.taxable;
    const lateNow = f.lateAfter.trim() ? Number(f.lateAfter) : null;
    if (lateNow !== (type.lateAfterDays ?? null)) body["lateAfterDays"] = lateNow;
    const maxNow = f.lateMax.trim() ? Number(f.lateMax) : null;
    if (maxNow !== (type.lateMaxDays ?? null)) body["lateMaxDays"] = maxNow;
    if (Object.keys(body).length === 0) return onClose();
    const r = await act.run(() => request("PATCH", `/v1/leave/types/${type.id}`, body));
    if (r !== undefined) onSaved();
  }
  async function switchUnit() {
    const r = await unitAct.run(() => request("POST", `/v1/leave/types/${type.id}/change-unit`, { unit: to, hoursPerDay: conv.hoursPerDay.trim(), reason: conv.reason.trim() }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Change ${type.name}`} onClose={onClose}>
      <Form label={`Change ${type.name}`} onSubmit={save}>
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <label className="check">
          <input type="checkbox" checked={f.half} onChange={(e) => setF({ ...f, half: e.target.checked })} />
          Allow half days
        </label>
        <SelectField label="Attachment when filing" value={f.doc} onChange={(v) => setF({ ...f, doc: v })} options={ATTACHMENTS} hint={ATTACHMENT_HINT} />
        {f.doc === "required" ? <TextField label={`Only when longer than (${type.unit === "hours" ? "hours" : "days"})`} value={f.after} onChange={(v) => setF({ ...f, after: v })} hint="Leave empty to ask for a file on every request. For example 2: sick leave of 3 days or more needs a certificate, a day or two does not." inputMode="decimal" autoComplete="off" /> : null}
        <label className="check">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
          In use (people can file it)
        </label>
        <label className="check">
          <input type="checkbox" checked={f.offset} disabled={!f.offset && otherOffset !== null} onChange={(e) => setF({ ...f, offset: e.target.checked })} />
          Offset: earned from approved overtime{!f.offset && otherOffset ? ` (${otherOffset.name} already is)` : ""}
        </label>
        <label className="check">
          <input type="checkbox" checked={f.cash} onChange={(e) => setF({ ...f, cash: e.target.checked })} />
          Pay out the unused balance when the person leaves
        </label>
        <p className="hint">In final pay, what is left of this leave is paid at the person's daily rate (hourly for leave counted in hours). Service incentive leave must be; others follow your policy.</p>
        <label className="check">
          <input type="checkbox" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />
          Leave paid in cash is taxable income
        </label>
        <p className="hint">Applies to cash paid at separation and at year end. Ticked until your payroll specialist says otherwise; a run already computed keeps the setting it was computed with.</p>
        <TextField label="Counts as filed late after (days)" value={f.lateAfter} onChange={(v) => setF({ ...f, lateAfter: v })} inputMode="numeric" hint="Days after the leave began. Empty: the company default in HR policy. Late requests are marked for the approver." />
        <TextField label="Refuse late filing after (days)" value={f.lateMax} onChange={(v) => setF({ ...f, lateMax: v })} inputMode="numeric" hint="Empty: late filing is always allowed, with approval." />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim()}>
            {act.busy ? "Saving…" : "Save changes"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
      <Form label={`Count ${type.name} in ${to}`} onSubmit={switchUnit}>
        <h3>Count in {to} instead of {type.unit === "hours" ? "hours" : "days"}</h3>
        <p className="muted">
          Everyone's balance and the policies of this type are converted at the hours a day you give, with an entry in each person's ledger. Requests of this type, waiting or booked ahead, are converted
          too.
        </p>
        <TextField label="Hours in one day" value={conv.hoursPerDay} onChange={(v) => setConv({ ...conv, hoursPerDay: v })} inputMode="decimal" required hint={to === "hours" ? "For example 8: 2 days left become 16 hours." : "For example 8: 16 hours left become 2 days."} />
        <TextField label="Reason" value={conv.reason} onChange={(v) => setConv({ ...conv, reason: v })} required autoComplete="off" />
        <ErrorNote error={unitAct.error} />
        <button type="submit" disabled={unitAct.busy || !conv.reason.trim() || !(Number(conv.hoursPerDay) > 0)}>
          {unitAct.busy ? "Converting…" : `Count in ${to}`}
        </button>
      </Form>
    </Dialog>
  );
}

const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual", "ojt"];
const SEX_OPTIONS = [{ v: "F", label: "Women" }, { v: "M", label: "Men" }];

/** Adds a leave policy, or changes one (D342): the leave type stays; every other setting can change and an emptied optional one is cleared. */
function PolicyDialog({ types, policy, onClose, onSaved }: { types: LeaveType[]; policy?: Policy; onClose: () => void; onSaved: () => void }) {
  const editing = policy !== undefined;
  const [f, setF] = useState({
    leaveTypeId: policy?.leaveTypeId ?? types[0]?.id ?? "", name: policy?.name ?? "", schedule: policy?.schedule ?? "monthly", days: policy?.daysPerPeriod ?? "",
    from: policy?.accrueFrom ?? todayIso().slice(0, 4) + "-01-01", tenure: policy?.minTenureMonths ? String(policy.minTenureMonths) : "", carry: policy?.carryOverMaxDays ?? "",
    negative: policy && Number(policy.maxNegativeDays) !== 0 ? policy.maxNegativeDays : "", minUse: policy?.minUseDays ?? "", minAction: policy?.minUseAction ?? "remind",
    convMax: policy?.convertMaxDays ?? "", convMode: policy?.convertMode ?? "automatic", priority: policy?.priority ? String(policy.priority) : "",
  });
  const [empTypes, setEmpTypes] = useState<string[]>(policy?.employmentTypes ?? []);
  const [sexes, setSexes] = useState<string[]>(policy?.sexes ?? []);
  const fromRule = Boolean(policy?.daysRuleKey);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const toggle = (list: string[], setList: (l: string[]) => void, v: string) => setList(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  async function save() {
    // when editing, an emptied optional box is sent as null so the setting is cleared; when adding it is left out
    const opt = <T,>(v: T | null): T | null | undefined => (v === null && !editing ? undefined : v);
    const body: Record<string, unknown> = { name: f.name.trim(), schedule: f.schedule, accrueFrom: f.from };
    if (!editing) body["leaveTypeId"] = f.leaveTypeId;
    if (!fromRule) body["daysPerPeriod"] = f.days.trim();
    const put = (k: string, v: unknown) => { const o = opt(v as never); if (o !== undefined) body[k] = o; };
    put("minTenureMonths", f.tenure.trim() ? Number(f.tenure) : editing ? 0 : undefined);
    put("priority", f.priority.trim() ? Number(f.priority) : editing ? 0 : undefined);
    put("employmentTypes", empTypes.length > 0 ? empTypes : null);
    put("sexes", sexes.length > 0 ? sexes : null);
    put("carryOverMaxDays", f.carry.trim() || null);
    if (!f.carry.trim() && editing) body["carryOverExpiryMonths"] = null;
    put("maxNegativeDays", f.negative.trim() || (editing ? "0" : null));
    put("minUseDays", f.minUse.trim() || null);
    put("convertMaxDays", f.convMax.trim() || null);
    if (f.minUse.trim()) body["minUseAction"] = f.minAction; else if (editing) body["minUseAction"] = "remind";
    if (f.convMax.trim()) body["convertMode"] = f.convMode; else if (editing) body["convertMode"] = "automatic";
    const r = await act.run(() => request(editing ? "PATCH" : "POST", editing ? `/v1/leave/policies/${policy.id}` : "/v1/leave/policies", body));
    if (r !== undefined) onSaved();
  }
  const unit = types.find((t) => t.id === f.leaveTypeId)?.unit;
  const title = editing ? "Change leave policy" : "Add leave policy";
  return (
    <Dialog title={title} onClose={onClose}>
      <Form label={title} onSubmit={save}>
        {editing ? (
          <p className="muted">Leave type: {types.find((t) => t.id === f.leaveTypeId)?.name ?? ""}. Days already earned stay as they are; the changes apply to the periods not yet earned.</p>
        ) : (
          <SelectField label="Leave type" value={f.leaveTypeId} onChange={set("leaveTypeId")} options={types.map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} />
        )}
        <TextField label="Policy name" value={f.name} onChange={set("name")} required autoComplete="off" />
        <SelectField label="Schedule" value={f.schedule} onChange={set("schedule")} options={SCHEDULES} />
        {fromRule ? (
          <p className="muted">The amount comes from the rule "{policy?.daysRuleKey}".</p>
        ) : (
          <TextField
            label={unit === "hours" ? "Hours per period" : "Days per period"}
            value={f.days} onChange={set("days")} inputMode="decimal" required
            hint={unit === "hours" ? "This type is counted in hours: for example 40 for the whole year" : "For example 1.25 a month, or 15 for the whole year"}
          />
        )}
        <TextField label="Accrue from" type="date" value={f.from} onChange={set("from")} required />
        <TextField label="Minimum months of service (optional)" value={f.tenure} onChange={set("tenure")} inputMode="numeric" />
        <fieldset>
          <legend>Applies to employment types (none ticked: everyone)</legend>
          {EMPLOYMENT_TYPES.map((t) => (
            <label key={t} className="check">
              <input type="checkbox" checked={empTypes.includes(t)} onChange={() => toggle(empTypes, setEmpTypes, t)} />
              {statusLabel(t)}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Applies to (none ticked: everyone)</legend>
          {SEX_OPTIONS.map((o) => (
            <label key={o.v} className="check">
              <input type="checkbox" checked={sexes.includes(o.v)} onChange={() => toggle(sexes, setSexes, o.v)} />
              {o.label}
            </label>
          ))}
        </fieldset>
        <TextField label="Priority (optional)" value={f.priority} onChange={set("priority")} inputMode="numeric" hint="Where several policies fit one person, the highest number wins." />
        <TextField label="Carry-over limit in days (optional)" value={f.carry} onChange={set("carry")} inputMode="decimal" />
        <TextField label="Largest negative balance in days (optional)" value={f.negative} onChange={set("negative")} inputMode="decimal" />
        <TextField label="Days that must be used in the year (optional)" value={f.minUse} onChange={set("minUse")} inputMode="decimal" hint="For example 5 of a 10-day grant. HR and the person are reminded before the year ends." />
        {f.minUse.trim() ? (
          <SelectField label="If those days are not used" value={f.minAction} onChange={set("minAction")} options={[{ value: "remind", label: "Only report and remind" }, { value: "forfeit", label: "Forfeit the unused part on 1 January" }]} />
        ) : null}
        <TextField label="Unused days that may be paid in cash at year end (optional)" value={f.convMax} onChange={set("convMax")} inputMode="decimal" hint="The most that is paid out in the payroll run that closes the year." />
        {f.convMax.trim() ? (
          <SelectField label="Cash is paid" value={f.convMode} onChange={set("convMode")} options={[{ value: "automatic", label: "Automatically, up to the limit" }, { value: "on_request", label: "Only for the days the person asks for" }]} />
        ) : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim() || (!fromRule && !f.days.trim())}>
            {act.busy ? "Saving…" : editing ? "Save changes" : "Add policy"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function MinUseCard() {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [onlyShort, setOnlyShort] = useState(true);
  const list = useLoad(() => request<{ items: MinUseRow[]; deadline: string }>("GET", `/v1/leave/min-use${qs({ year, onlyShort: onlyShort ? "true" : undefined })}`), [year, onlyShort]);
  return (
    <Card title="Leave still to be used" info={<p>For policies that require some of the year's leave to be used: who has days still to use before 31 December. Depending on the policy, unused required days are only reported, or forfeited on 1 January.</p>}>
      <TextField label="Leave year" value={year} onChange={setYear} inputMode="numeric" maxLength={4} />
      <label className="check">
        <input type="checkbox" checked={onlyShort} onChange={(e) => setOnlyShort(e.target.checked)} /> Only people with days still to use
      </label>
      {list.loading ? <Loading what="leave still to be used" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption={`Leave still to be used in ${year}`}>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Leave type</th>
              <th scope="col">Required</th>
              <th scope="col">Used</th>
              <th scope="col">Balance</th>
              <th scope="col">Still to use</th>
              <th scope="col">If unused</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={7}>{onlyShort ? "Nobody has days still to use." : "No policy requires leave to be used."}</td>
              </tr>
            ) : (
              list.data.items.map((r) => (
                <tr key={`${r.employeeId}-${r.leaveType}`}>
                  <th scope="row">{r.name} ({r.employeeNo})</th>
                  <td>{r.leaveType}</td>
                  <td>{r.required}</td>
                  <td>{r.used}</td>
                  <td>{r.balance}</td>
                  <td>{r.shortfall}</td>
                  <td>{r.action === "forfeit" ? "Forfeited on 1 January" : "Reminder only"}</td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
    </Card>
  );
}

/** Requests to be paid unused days in cash at year end, for the policies that pay only on request (D340). */
function ElectionCard({ types, policies }: { types: LeaveType[]; policies: Policy[] }) {
  const typeIds = [...new Set(policies.filter((p) => p.convertMaxDays && p.convertMode === "on_request").map((p) => p.leaveTypeId))];
  const choices = types.filter((t) => typeIds.includes(t.id));
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const list = useLoad(() => request<{ items: Election[] }>("GET", `/v1/leave/conversion-elections${qs({ year })}`), [year]);
  const people = usePeople();
  const [f, setF] = useState({ employeeId: "", leaveTypeId: choices[0]?.id ?? "", days: "" });
  const act = useAction();
  async function save(days: string, employeeId = f.employeeId, leaveTypeId = f.leaveTypeId) {
    const r = await act.run(() => request("PUT", "/v1/leave/conversion-elections", { employeeId, leaveTypeId, year: Number(year), days }));
    if (r !== undefined) {
      setF({ ...f, days: "" });
      list.reload();
    }
  }
  return (
    <Card title="Cash conversion requests" info={<p>For leave types that pay unused days in cash only on request: the days each person asked to be paid at the end of the year. The payroll run that closes the year pays the smaller of this and the policy's limit.</p>}>
      <TextField label="Request year" value={year} onChange={setYear} inputMode="numeric" maxLength={4} />
      {list.loading ? <Loading what="requests" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption={`Cash conversion requests for ${year}`}>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Leave type</th>
              <th scope="col">Days asked</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={4}>No requests for {year}.</td>
              </tr>
            ) : (
              list.data.items.map((e) => (
                <tr key={e.id}>
                  <th scope="row">{e.name} ({e.employeeNo})</th>
                  <td>{e.leaveType}</td>
                  <td>{e.days}</td>
                  <td>
                    <IconAction icon="trash" tip="Withdraw" label={`Withdraw the request of ${e.name}`} onClick={() => void save("0", e.employeeId, e.leaveTypeId)} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      <Form label="Record a cash conversion request" onSubmit={() => save(f.days.trim())}>
        <EmployeePicker value={f.employeeId} onChange={(id) => setF({ ...f, employeeId: id })} people={people.list} />
        <SelectField label="Leave type" value={f.leaveTypeId} onChange={(v) => setF({ ...f, leaveTypeId: v })} options={choices.map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} />
        <TextField label="Days to be paid" value={f.days} onChange={(v) => setF({ ...f, days: v })} inputMode="decimal" required />
        <ErrorNote error={act.error} />
        <button type="submit" className="primary" disabled={act.busy || !f.employeeId || !f.leaveTypeId || !(Number(f.days) > 0)}>
          {act.busy ? "Saving…" : "Save request"}
        </button>
      </Form>
    </Card>
  );
}

function HolidayDialog({ holiday, onClose, onSaved }: { holiday?: Holiday; onClose: () => void; onSaved: () => void }) {
  const editing = holiday !== undefined;
  const [f, setF] = useState({ date: holiday?.date ?? "", name: holiday?.name ?? "", dayType: holiday?.dayType ?? "regular_holiday", source: holiday?.source ?? "" });
  const act = useAction();
  async function save() {
    // when changing, an emptied source is sent as null so it is cleared
    const r = await act.run(() => editing
      ? request("PATCH", `/v1/leave/holidays/${holiday.id}`, { date: f.date, name: f.name.trim(), dayType: f.dayType, source: f.source.trim() || null })
      : request("POST", "/v1/leave/holidays", { date: f.date, name: f.name.trim(), dayType: f.dayType, ...(f.source.trim() ? { source: f.source.trim() } : {}) }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={editing ? "Change holiday" : "Add holiday"} onClose={onClose}>
      <Form label={editing ? "Change holiday" : "Add holiday"} onSubmit={save}>
        <TextField label="Date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Kind" value={f.dayType} onChange={(v) => setF({ ...f, dayType: v })} options={DAY_KINDS} />
        <TextField label="Source (optional)" value={f.source} onChange={(v) => setF({ ...f, source: v })} hint="The proclamation or notice this comes from" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.date || !f.name.trim()}>
            {act.busy ? "Saving…" : editing ? "Save changes" : "Add holiday"}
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
  const unitOf = (id: string) => types.data?.items.find((t) => t.id === id)?.unit;
  const adjUnit = unitOf(f.leaveTypeId) === "hours" ? "Hours" : "Days";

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
                        <td>{leaveAmount(b.balance, b.unit)}</td>
                        <td>{leaveAmount(b.pending, b.unit)}</td>
                        <td>{leaveAmount(b.available, b.unit)}</td>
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
                    <th scope="col">Amount</th>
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
                        <td>{e.entryType === "earned" ? "Earned from overtime" : e.entryType === "unit_change" ? "Counted in new unit" : statusLabel(e.entryType)}</td>
                        <td>{leaveAmount(e.days, unitOf(e.leaveTypeId))}</td>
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
                <TextField label={`${adjUnit} (use a minus sign to take ${adjUnit.toLowerCase()} away)`} value={f.days} onChange={(v) => setF({ ...f, days: v })} inputMode="decimal" />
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
      <div className="row">
        <ApproveAll entityTypes={["leave_request"]} label="Approve all leave" onDone={() => cal.reload()} />
      </div>
      <TextField label="Month" type="month" value={month} onChange={setMonth} />
      {cal.loading ? <Loading what="the calendar" /> : <ErrorNote error={cal.error} />}
      {cal.data ? (
        <DataTable caption="Leave on the calendar">
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Leave type</th>
              <th scope="col">Dates</th>
              <th scope="col">Amount</th>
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
                  <td>{fmtRange(e.startDate, e.endDate)}{e.startTime && e.endTime ? `, ${e.startTime} to ${e.endTime}` : ""}</td>
                  <td>{leaveAmount(e.days, e.unit)}</td>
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
