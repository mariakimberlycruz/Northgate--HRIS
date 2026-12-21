import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Me } from "../lib/access";
import { leaveAmount, request, type Correction, type Overtime } from "../lib/api";
import { clock12, fmtDate, fmtRange, fmtTime, mins, monthRange, qs, statusLabel, todayIso } from "../lib/format";
import { go } from "../lib/nav";
import { flagsOf, type Day } from "../lib/ops";
import { Badge, Body, Button, Card, Check, Confirm, DateField, ErrorNote, FormSheet, Item, List, LoadState, MultiCheck, Note, RowWrap, Segments, SelectField, statusTone, T, TextField, useAction, useLoad, IconButton, AddButton } from "../ui/kit";
import { Intro } from "../ui/intro";
import { EmployeePicker, usePeople } from "../ui/shared";

// Time and leave administration: leave types, policies, holidays and rest days; balances, the ledger and adjustments; the leave calendar;
// shifts and schedules; the attendance day view; overtime and correction requests.

interface LeaveType {
  id: string;
  code: string;
  name: string;
  dayCount: string;
  /** Days or hours (D270). */
  unit?: "days" | "hours";
  /** The company's offset type, earned from approved overtime (D270). */
  earnedFromOvertime?: boolean;
  allowHalfDay: boolean;
  requiresDocument: boolean;
  attachment?: "off" | "optional" | "required";
  attachmentAfter?: string | null;
  active: boolean;
}
interface Policy {
  id: string;
  leaveTypeId: string;
  name: string;
  schedule: string;
  daysPerPeriod: string | null;
  accrueFrom: string;
  carryOverMaxDays: string | null;
  /** D342, D340 */
  priority?: number;
  minTenureMonths?: number;
  employmentTypes?: string[] | null;
  sexes?: string[] | null;
  daysRuleKey?: string | null;
  maxNegativeDays?: string;
  minUseDays?: string | null;
  minUseAction?: "remind" | "forfeit";
  convertMaxDays?: string | null;
  convertMode?: "automatic" | "on_request";
}
interface Holiday {
  id: string;
  date: string;
  name: string;
  dayType: string;
  source?: string | null;
}
interface LedgerEntry {
  id: string;
  leaveTypeId: string;
  entryType: string;
  days: string;
  effectiveDate: string;
  reason: string | null;
}
const SCHEDULES = [{ value: "monthly", label: "Monthly" }, { value: "anniversary", label: "On the work anniversary" }, { value: "front_loaded", label: "All at the start of the year" }];
const DAY_KINDS = [{ value: "regular_holiday", label: "Regular holiday" }, { value: "special_nonworking", label: "Special non-working day" }, { value: "special_working", label: "Special working day" }];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekdayOpts = WEEKDAYS.map((d, i) => ({ value: String(i), label: d }));

// ---------------------------------------------------------------------------------------------------------------------
// Leave set-up
// ---------------------------------------------------------------------------------------------------------------------

export function LeaveSetupScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("leave.manage");
  const types = useLoad(() => request<{ items: LeaveType[] }>("GET", "/v1/leave/types"), []);
  const policies = useLoad(() => request<{ items: Policy[] }>("GET", "/v1/leave/policies"), []);
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const holidays = useLoad(() => request<{ items: Holiday[] }>("GET", `/v1/leave/holidays${qs({ year })}`), [year]);
  const restNow = useLoad(() => request<{ restDays: number[]; isDefault: boolean }>("GET", "/v1/leave/rest-days"), []);
  const [rest, setRest] = useState<string[]>(["0", "6"]);
  useEffect(() => {
    if (restNow.data) setRest(restNow.data.restDays.map(String));
  }, [restNow.data]);
  const [dialog, setDialog] = useState<"type" | "policy" | "holiday" | null>(null);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const [editingHoliday, setEditingHoliday] = useState<Holiday | null>(null);
  const [editingPolicy, setEditingPolicy] = useState<Policy | null>(null);
  const [removingPolicy, setRemovingPolicy] = useState<Policy | null>(null);
  const [converting, setConverting] = useState<LeaveType | null>(null);
  const [view, setView] = useState<"types" | "policies" | "holidays" | "rest">("types");
  const restAct = useAction();
  const removeAct = useAction();
  return (
    <Body>
      <Segments items={[{ key: "types", label: "Leave types" }, { key: "policies", label: "Policies" }, { key: "holidays", label: "Holidays" }, ...(canManage ? [{ key: "rest" as const, label: "Rest days" }] : [])]} value={view} onChange={setView} />
      {view === "types" ? (
        <Card title="Leave types" right={canManage ? <AddButton label="Add leave type" onPress={() => setDialog("type")} /> : null}>
          <LoadState l={types} what="leave types" empty="No leave types yet." isEmpty={(d) => d.items.length === 0} />
          <List>
            {types.data?.items.map((t) => (
              <Item key={t.id} title={`${t.name} (${t.code})`} sub={`${t.unit === "hours" ? "In hours" : "In days"}${t.earnedFromOvertime ? " · offset, earned from overtime" : ""} · ${t.dayCount === "working" ? "Working days" : "Calendar days"} · half days ${t.allowHalfDay ? "allowed" : "no"} · attachment ${t.attachment === "required" || (t.attachment === undefined && t.requiresDocument) ? `required${t.attachmentAfter ? ` over ${Number(t.attachmentAfter)} ${t.unit === "hours" ? "hours" : "days"}` : ""}` : t.attachment === "optional" ? "optional" : "off"}`} right={canManage ? <Button small label={t.unit === "hours" ? "Use days" : "Use hours"} a11y={`Count ${t.name} in ${t.unit === "hours" ? "days" : "hours"}`} onPress={() => setConverting(t)} /> : null} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "policies" ? (
        <Card title="Leave policies" right={canManage ? <AddButton label="Add leave policy" disabled={!types.data?.items.length} onPress={() => setDialog("policy")} /> : null}>
          <T v="small">A policy says how many days a person earns and when. Where several apply to one person, the highest priority wins.</T>
          <LoadState l={policies} what="policies" empty="No policies yet." isEmpty={(d) => d.items.length === 0} />
          <List>
            {policies.data?.items.map((p) => (
              <Item key={p.id} title={p.name} sub={`${types.data?.items.find((t) => t.id === p.leaveTypeId)?.name ?? ""} · ${SCHEDULES.find((s) => s.value === p.schedule)?.label ?? statusLabel(p.schedule)}`} lines={[`${p.daysPerPeriod !== null ? leaveAmount(p.daysPerPeriod, types.data?.items.find((t) => t.id === p.leaveTypeId)?.unit) : "From a rule"} · from ${fmtDate(p.accrueFrom)} · carry-over ${p.carryOverMaxDays ?? "none set"}`, ...(yearEndText(p) ? [yearEndText(p)] : [])]} right={canManage ? <RowWrap><IconButton icon="create-outline" label={`Change ${p.name}`} onPress={() => setEditingPolicy(p)} /><IconButton icon="trash-outline" label={`Remove ${p.name}`} onPress={() => setRemovingPolicy(p)} danger /></RowWrap> : null} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "holidays" ? (
        <Card title={`Holidays · ${year}`} right={canManage ? <AddButton label="Add holiday" onPress={() => setDialog("holiday")} /> : null}>
          <TextField label="Year" value={year} onChange={setYear} keyboard="number-pad" maxLength={4} />
          <LoadState l={holidays} what="holidays" empty={`No holidays recorded for ${year}.`} isEmpty={(d) => d.items.length === 0} />
          <List>
            {holidays.data?.items.map((h) => (
              <Item key={h.id} title={h.name} sub={`${fmtDate(h.date)} · ${DAY_KINDS.find((k) => k.value === h.dayType)?.label ?? h.dayType}`} right={canManage ? <RowWrap><IconButton icon="create-outline" label={`Change ${h.name}`} onPress={() => setEditingHoliday(h)} /><IconButton icon="trash-outline" label={`Remove ${h.name}`} onPress={() => setRemoving(h)} danger /></RowWrap> : null} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "rest" && canManage ? (
        <Card title="Rest days">
          <T v="muted">The weekly rest days for the whole company. {restNow.data ? (restNow.data.isDefault ? "None has been saved yet, so Saturday and Sunday apply." : "These are the saved rest days.") : ""}</T>
          <MultiCheck legend="Rest days of the week" options={weekdayOpts} values={rest} onChange={setRest} />
          <ErrorNote error={restAct.error} />
          <Note message={restAct.done} />
          <Button kind="primary" label="Save rest days" busy={restAct.busy} onPress={async () => { if (await restAct.run(() => request("PUT", "/v1/leave/rest-days", { restDays: rest.map(Number).sort() }), "Rest days saved.")) restNow.reload(); }} />
        </Card>
      ) : null}
      {dialog === "type" ? <TypeSheet onClose={() => setDialog(null)} onSaved={() => { setDialog(null); types.reload(); }} /> : null}
      {converting ? <UnitSheet type={converting} onClose={() => setConverting(null)} onSaved={() => { setConverting(null); types.reload(); policies.reload(); }} /> : null}
      {dialog === "policy" && types.data ? <PolicySheet types={types.data.items} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); policies.reload(); }} /> : null}
      {editingPolicy && types.data ? <PolicySheet policy={editingPolicy} types={types.data.items} onClose={() => setEditingPolicy(null)} onSaved={() => { setEditingPolicy(null); policies.reload(); }} /> : null}
      {removingPolicy ? (
        <Confirm danger title="Remove leave policy?" confirmLabel="Remove policy" busy={removeAct.busy} error={removeAct.error} onCancel={() => setRemovingPolicy(null)} onConfirm={async () => { if (await removeAct.run(() => request("DELETE", `/v1/leave/policies/${removingPolicy.id}`))) { setRemovingPolicy(null); policies.reload(); } }}>
          {`${removingPolicy.name} will stop applying from now on. Balances and the days already earned stay as they are. People it covered earn nothing more under it unless another policy fits them.`}
        </Confirm>
      ) : null}
      {dialog === "holiday" ? <HolidaySheet onClose={() => setDialog(null)} onSaved={() => { setDialog(null); holidays.reload(); }} /> : null}
      {editingHoliday ? <HolidaySheet holiday={editingHoliday} onClose={() => setEditingHoliday(null)} onSaved={() => { setEditingHoliday(null); holidays.reload(); }} /> : null}
      {removing ? (
        <Confirm danger title="Remove holiday?" confirmLabel="Remove holiday" busy={removeAct.busy} error={removeAct.error} onCancel={() => setRemoving(null)} onConfirm={async () => { if (await removeAct.run(() => request("DELETE", `/v1/leave/holidays/${removing.id}`))) { setRemoving(null); holidays.reload(); } }}>
          {`${removing.name} on ${fmtDate(removing.date)} will no longer count as a holiday for leave or attendance from now on.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

function TypeSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", dayCount: "working", unit: "days", half: false, doc: "off", after: "", offset: false, taxable: true });
  const act = useAction();
  return (
    <FormSheet title="Add leave type" submit="Add leave type" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/leave/types", { code: f.code.trim().toUpperCase(), name: f.name.trim(), dayCount: f.dayCount, unit: f.unit, allowHalfDay: f.half, attachment: f.doc, ...(f.doc === "required" && f.after.trim() ? { attachmentAfter: f.after.trim() } : {}), ...(f.offset ? { earnedFromOvertime: true } : {}), ...(f.taxable ? {} : { convertTaxable: false }) }))) onSaved(); }}>
      <TextField label="Code" hint="Capital letters and digits, like VL" value={f.code} onChange={(v) => setF({ ...f, code: v })} autoCapitalize="characters" />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <SelectField label="Counted in" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} options={[{ value: "days", label: "Days" }, { value: "hours", label: "Hours (can be filed for part of a day)" }]} />
      <SelectField label="Count days as" value={f.dayCount} onChange={(v) => setF({ ...f, dayCount: v })} options={[{ value: "working", label: "Working days" }, { value: "calendar", label: "Calendar days" }]} />
      <Check label="Allow half days" value={f.half} onChange={(v) => setF({ ...f, half: v })} />
      <Check label="Offset: earned from approved overtime" value={f.offset} onChange={(v) => setF({ ...f, offset: v, ...(v ? { unit: "hours" } : {}) })} />
      <Check label="Leave paid in cash is taxable income" value={f.taxable} onChange={(v) => setF({ ...f, taxable: v })} />
      <SelectField label="Attachment when filing" hint="For a medical certificate or other proof. The manager and HR can open the files." value={f.doc} onChange={(v) => setF({ ...f, doc: v })} options={[{ value: "off", label: "Not taken" }, { value: "optional", label: "Optional" }, { value: "required", label: "Required" }]} />
      {f.doc === "required" ? <TextField label={`Only when longer than (${f.unit === "hours" ? "hours" : "days"})`} hint="Leave empty to ask for a file on every request. For example 2: 3 days or more needs a file." value={f.after} onChange={(v) => setF({ ...f, after: v })} /> : null}
    </FormSheet>
  );
}

/** Switch a type between days and hours; every balance, policy and request of it is converted at the hours a day given (D270). */
function UnitSheet({ type, onClose, onSaved }: { type: LeaveType; onClose: () => void; onSaved: () => void }) {
  const to = type.unit === "hours" ? "days" : "hours";
  const [f, setF] = useState({ hoursPerDay: "8", reason: "" });
  const act = useAction();
  return (
    <FormSheet title={`Count ${type.name} in ${to}`} submit={`Count in ${to}`} busy={act.busy} error={act.error} disabled={!f.reason.trim() || !(Number(f.hoursPerDay) > 0)} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", `/v1/leave/types/${type.id}/change-unit`, { unit: to, hoursPerDay: f.hoursPerDay.trim(), reason: f.reason.trim() }))) onSaved(); }}>
      <Intro v="small" text={`Everyone's balance, the policies of this type and its requests (waiting or booked ahead too) are converted at the hours a day you give, with an entry in each person's ledger.`} />
      <TextField label="Hours in one day" hint={to === "hours" ? "For example 8: 2 days left become 16 hours." : "For example 8: 16 hours left become 2 days."} value={f.hoursPerDay} onChange={(v) => setF({ ...f, hoursPerDay: v })} keyboard="decimal-pad" />
      <TextField label="Reason" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} />
    </FormSheet>
  );
}

const EMPLOYMENT_TYPES = [{ value: "regular", label: "Regular" }, { value: "probationary", label: "Probationary" }, { value: "project", label: "Project-based" }, { value: "casual", label: "Casual" }, { value: "contractual", label: "Contractual" }, { value: "ojt", label: "OJT trainee" }];

/** What a policy does at year end: days that must be used and cash paid for unused days (D340). */
const yearEndText = (p: Policy): string => {
  const parts: string[] = [];
  if (p.minUseDays) parts.push(`use at least ${Number(p.minUseDays)}${p.minUseAction === "forfeit" ? ", forfeit if not" : ", reminder only"}`);
  if (p.convertMaxDays) parts.push(`cash up to ${Number(p.convertMaxDays)}${p.convertMode === "on_request" ? " on request" : ""}`);
  return parts.join(" · ");
};

/** Adds a leave policy, or changes one (D342): the leave type stays; an emptied optional box is cleared. */
function PolicySheet({ types, policy, onClose, onSaved }: { types: LeaveType[]; policy?: Policy; onClose: () => void; onSaved: () => void }) {
  const editing = policy !== undefined;
  const [f, setF] = useState({
    leaveTypeId: policy?.leaveTypeId ?? types[0]?.id ?? "", name: policy?.name ?? "", schedule: policy?.schedule ?? "monthly", days: policy?.daysPerPeriod ?? "",
    from: policy?.accrueFrom ?? `${todayIso().slice(0, 4)}-01-01`, tenure: policy?.minTenureMonths ? String(policy.minTenureMonths) : "", carry: policy?.carryOverMaxDays ?? "",
    negative: policy && Number(policy.maxNegativeDays ?? 0) !== 0 ? policy.maxNegativeDays ?? "" : "", priority: policy?.priority ? String(policy.priority) : "",
    minUse: policy?.minUseDays ?? "", minAction: policy?.minUseAction ?? "remind", convMax: policy?.convertMaxDays ?? "", convMode: policy?.convertMode ?? "automatic",
  });
  const [empTypes, setEmpTypes] = useState<string[]>(policy?.employmentTypes ?? []);
  const [sexes, setSexes] = useState<string[]>(policy?.sexes ?? []);
  const fromRule = Boolean(policy?.daysRuleKey);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { name: f.name.trim(), schedule: f.schedule, accrueFrom: f.from };
    if (!editing) body["leaveTypeId"] = f.leaveTypeId;
    if (!fromRule) body["daysPerPeriod"] = f.days.trim();
    // changing: an emptied optional box is sent as null so it is cleared; adding: it is left out
    const put = (k: string, v: unknown, whenEmpty: unknown) => { if (v !== null && v !== "") body[k] = v; else if (editing) body[k] = whenEmpty; };
    put("minTenureMonths", f.tenure.trim() ? Number(f.tenure) : null, 0);
    put("priority", f.priority.trim() ? Number(f.priority) : null, 0);
    put("employmentTypes", empTypes.length > 0 ? empTypes : null, null);
    put("sexes", sexes.length > 0 ? sexes : null, null);
    put("carryOverMaxDays", f.carry.trim() || null, null);
    if (!f.carry.trim() && editing) body["carryOverExpiryMonths"] = null;
    put("maxNegativeDays", f.negative.trim() || null, "0");
    put("minUseDays", f.minUse.trim() || null, null);
    put("convertMaxDays", f.convMax.trim() || null, null);
    if (f.minUse.trim()) body["minUseAction"] = f.minAction; else if (editing) body["minUseAction"] = "remind";
    if (f.convMax.trim()) body["convertMode"] = f.convMode; else if (editing) body["convertMode"] = "automatic";
    if (await act.run(() => request(editing ? "PATCH" : "POST", editing ? `/v1/leave/policies/${policy.id}` : "/v1/leave/policies", body))) onSaved();
  }
  const unit = types.find((t) => t.id === f.leaveTypeId)?.unit;
  const title = editing ? "Change leave policy" : "Add leave policy";
  return (
    <FormSheet title={title} submit={editing ? "Save changes" : "Add policy"} busy={act.busy} error={act.error} disabled={!f.name.trim() || (!fromRule && !f.days.trim())} onClose={onClose} onSubmit={() => void save()}>
      {editing ? (
        <T v="muted">{`Leave type: ${types.find((t) => t.id === f.leaveTypeId)?.name ?? ""}. Days already earned stay as they are; the changes apply to the periods not yet earned.`}</T>
      ) : (
        <SelectField label="Leave type" value={f.leaveTypeId} onChange={set("leaveTypeId")} options={types.map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} />
      )}
      <TextField label="Policy name" value={f.name} onChange={set("name")} />
      <SelectField label="Schedule" value={f.schedule} onChange={set("schedule")} options={SCHEDULES} />
      {fromRule ? (
        <T v="muted">{`The amount comes from the rule "${policy?.daysRuleKey}".`}</T>
      ) : (
        <TextField label={unit === "hours" ? "Hours per period" : "Days per period"} hint={unit === "hours" ? "This type is counted in hours: for example 40 for the whole year" : "For example 1.25 a month, or 15 for the whole year"} value={f.days} onChange={set("days")} keyboard="decimal-pad" />
      )}
      <DateField label="Accrue from" value={f.from} onChange={set("from")} />
      <TextField label="Minimum months of service (optional)" value={f.tenure} onChange={set("tenure")} keyboard="number-pad" />
      <MultiCheck legend="Applies to employment types (none ticked: everyone)" options={EMPLOYMENT_TYPES} values={empTypes} onChange={setEmpTypes} />
      <MultiCheck legend="Applies to (none ticked: everyone)" options={[{ value: "F", label: "Women" }, { value: "M", label: "Men" }]} values={sexes} onChange={setSexes} />
      <TextField label="Priority (optional)" hint="Where several policies fit one person, the highest number wins." value={f.priority} onChange={set("priority")} keyboard="number-pad" />
      <TextField label="Carry-over limit in days (optional)" value={f.carry} onChange={set("carry")} keyboard="decimal-pad" />
      <TextField label="Largest negative balance in days (optional)" value={f.negative} onChange={set("negative")} keyboard="decimal-pad" />
      <TextField label="Days that must be used in the year (optional)" hint="For example 5 of a 10-day grant. HR and the person are reminded before the year ends." value={f.minUse} onChange={set("minUse")} keyboard="decimal-pad" />
      {f.minUse.trim() ? <SelectField label="If those days are not used" value={f.minAction} onChange={(v) => setF({ ...f, minAction: v as "remind" | "forfeit" })} options={[{ value: "remind", label: "Only report and remind" }, { value: "forfeit", label: "Forfeit the unused part on 1 January" }]} /> : null}
      <TextField label="Unused days that may be paid in cash at year end (optional)" hint="The most that is paid out in the payroll run that closes the year." value={f.convMax} onChange={set("convMax")} keyboard="decimal-pad" />
      {f.convMax.trim() ? <SelectField label="Cash is paid" value={f.convMode} onChange={(v) => setF({ ...f, convMode: v as "automatic" | "on_request" })} options={[{ value: "automatic", label: "Automatically, up to the limit" }, { value: "on_request", label: "Only for the days the person asks for" }]} /> : null}
    </FormSheet>
  );
}

function HolidaySheet({ holiday, onClose, onSaved }: { holiday?: Holiday; onClose: () => void; onSaved: () => void }) {
  const editing = holiday !== undefined;
  const [f, setF] = useState({ date: holiday?.date ?? todayIso(), name: holiday?.name ?? "", dayType: holiday?.dayType ?? "regular_holiday", source: holiday?.source ?? "" });
  const act = useAction();
  return (
    <FormSheet title={editing ? "Change holiday" : "Add holiday"} submit={editing ? "Save changes" : "Add holiday"} busy={act.busy} error={act.error} disabled={!f.date || !f.name.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => (editing ? request("PATCH", `/v1/leave/holidays/${holiday.id}`, { date: f.date, name: f.name.trim(), dayType: f.dayType, source: f.source.trim() || null }) : request("POST", "/v1/leave/holidays", { date: f.date, name: f.name.trim(), dayType: f.dayType, ...(f.source.trim() ? { source: f.source.trim() } : {}) })))) onSaved(); }}>
      <DateField label="Date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <SelectField label="Kind" value={f.dayType} onChange={(v) => setF({ ...f, dayType: v })} options={DAY_KINDS} />
      <TextField label="Source (optional)" hint="The proclamation or notice this comes from" value={f.source} onChange={(v) => setF({ ...f, source: v })} />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Balances and ledger
// ---------------------------------------------------------------------------------------------------------------------

export function BalancesScreen({ me }: { me: Me }) {
  const people = usePeople();
  const [emp, setEmp] = useState("");
  const canManage = me.permissions.includes("leave.manage");
  const bal = useLoad(() => (emp ? request<{ balances: Array<{ leaveTypeId: string; name: string; unit?: "days" | "hours"; balance: string; pending: string; available: string }> }>("GET", `/v1/leave/employees/${emp}/balance`) : Promise.resolve(null)), [emp]);
  const ledger = useLoad(() => (emp ? request<{ entries: LedgerEntry[] }>("GET", `/v1/leave/employees/${emp}/ledger`) : Promise.resolve(null)), [emp]);
  const types = useLoad(() => request<{ items: LeaveType[] }>("GET", "/v1/leave/types"), []);
  const [f, setF] = useState({ leaveTypeId: "", days: "", date: todayIso(), reason: "" });
  const act = useAction();
  const typeName = (id: string) => types.data?.items.find((t) => t.id === id)?.code ?? "";
  return (
    <Body>
      <LoadState l={people} what="employees" />
      <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
      {!emp ? <T v="muted">Choose an employee to see their balances and ledger.</T> : null}
      {emp ? (
        <>
          <Card title="Balances">
            <LoadState l={bal} what="balances" empty="No leave balances for this person yet." isEmpty={(d) => !d || d.balances.length === 0} />
            <List>
              {bal.data?.balances.map((b) => (
                <Item key={b.leaveTypeId} title={b.name} sub={`Balance ${leaveAmount(b.balance, b.unit)} · waiting ${leaveAmount(b.pending, b.unit)}`} right={<T v="big" style={{ fontSize: 20 }}>{`${Number(b.available)}${b.unit === "hours" ? " h" : ""}`}</T>} />
              ))}
            </List>
          </Card>
          <Card title="Ledger">
            <T v="small">Every change to a balance, newest first. Entries are never edited; a correction is a new adjustment with a reason.</T>
            <LoadState l={ledger} what="the ledger" empty="Nothing recorded yet." isEmpty={(d) => !d || d.entries.length === 0} />
            <List>
              {[...(ledger.data?.entries ?? [])].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || a.id.localeCompare(b.id)).map((e) => (
                <Item key={e.id} title={`${e.entryType === "earned" ? "Earned from overtime" : e.entryType === "unit_change" ? "Counted in new unit" : statusLabel(e.entryType)} · ${typeName(e.leaveTypeId)}`} sub={fmtDate(e.effectiveDate)} lines={[e.reason]} right={<T v="mono">{`${e.days}${types.data?.items.find((t) => t.id === e.leaveTypeId)?.unit === "hours" ? " h" : ""}`}</T>} />
              ))}
            </List>
          </Card>
          {canManage ? (
            <Card title="Add an adjustment">
              <SelectField label="Leave type" value={f.leaveTypeId} onChange={(v) => setF({ ...f, leaveTypeId: v })} options={(types.data?.items ?? []).map((t) => ({ value: t.id, label: `${t.name} (${t.code})` }))} empty="Choose a leave type" />
              <TextField label={types.data?.items.find((t) => t.id === f.leaveTypeId)?.unit === "hours" ? "Hours (use a minus sign to take hours away)" : "Days (use a minus sign to take days away)"} value={f.days} onChange={(v) => setF({ ...f, days: v })} keyboard="numbers-and-punctuation" />
              <DateField label="Effective date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
              <TextField label="Reason" hint="Required. It stays in the ledger." value={f.reason} onChange={(v) => setF({ ...f, reason: v })} multiline />
              <ErrorNote error={act.error} />
              <Note message={act.done} />
              <Button kind="primary" label="Record adjustment" busy={act.busy} disabled={!f.leaveTypeId || !f.days.trim() || !f.reason.trim()} onPress={async () => { if (await act.run(() => request("POST", `/v1/leave/employees/${emp}/adjustments`, { leaveTypeId: f.leaveTypeId, days: f.days.trim(), effectiveDate: f.date, reason: f.reason.trim() }), "Adjustment recorded.")) { setF((s) => ({ ...s, days: "", reason: "" })); bal.reload(); ledger.reload(); } }} />
            </Card>
          ) : null}
        </>
      ) : null}
    </Body>
  );
}

export function CalendarScreen() {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const people = usePeople();
  const range = monthRange(month);
  const cal = useLoad(() => (range ? request<{ entries: Array<{ requestId: string; employeeId: string; leaveType: string; startDate: string; endDate: string; days: string; unit?: "days" | "hours"; startTime?: string | null; endTime?: string | null; status: string }> }>("GET", `/v1/leave/calendar${qs(range)}`) : Promise.resolve(null)), [month]);
  const shift = (n: number) => {
    const [y, m] = month.split("-").map(Number) as [number, number];
    setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));
  };
  return (
    <Body>
      <T v="muted">Approved and waiting leave for the people you may see: your team, your department or the whole company, depending on your role.</T>
      <RowWrap style={{ justifyContent: "space-between" }}>
        <Button small icon="chevron-back" label="Earlier" onPress={() => shift(-1)} />
        <T v="h2">{month}</T>
        <Button small icon="chevron-forward" label="Later" onPress={() => shift(1)} />
      </RowWrap>
      <Card>
        <LoadState l={cal} what="the calendar" empty="No leave in this month." isEmpty={(d) => !d || d.entries.length === 0} />
        <List>
          {cal.data?.entries.map((e) => (
            <Item key={e.requestId} title={people.nameOf(e.employeeId) || "Employee"} sub={`${e.leaveType} · ${fmtRange(e.startDate, e.endDate)}${e.startTime && e.endTime ? `, ${e.startTime} to ${e.endTime}` : ""} · ${leaveAmount(e.days, e.unit)}`} right={<Badge text={e.status} tone={statusTone(e.status)} />} />
          ))}
        </List>
      </Card>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Shifts and schedules
// ---------------------------------------------------------------------------------------------------------------------

interface Shift {
  id: string;
  code: string;
  name: string;
  kind: string;
  start: string;
  end: string;
  breakMinutes: number;
  graceMinutes: number;
  restDays: number[] | null;
  active: boolean;
}

export function ShiftsScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("attendance.manage");
  const people = usePeople();
  const shifts = useLoad(() => request<{ items: Shift[] }>("GET", "/v1/attendance/shifts"), []);
  const settings = useLoad(() => request<{ ndStart: string; ndEnd: string }>("GET", "/v1/attendance/settings"), []);
  const [emp, setEmp] = useState("");
  const assigns = useLoad(() => (emp ? request<{ items: Array<{ id: string; shiftId: string; effectiveFrom: string; effectiveTo: string | null }> }>("GET", `/v1/attendance/employees/${emp}/assignments`) : Promise.resolve(null)), [emp]);
  const [adding, setAdding] = useState(false);
  const [a, setA] = useState({ shiftId: "", from: todayIso() });
  const [r, setR] = useState({ date: todayIso(), shiftId: "" });
  const [nd, setNd] = useState<{ start: string; end: string } | null>(null);
  const assignAct = useAction();
  const rosterAct = useAction();
  const ndAct = useAction();
  const shiftName = (id: string) => shifts.data?.items.find((s) => s.id === id)?.name ?? "";
  const options = (shifts.data?.items ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: `${s.name} (${clock12(s.start)} to ${clock12(s.end)})` }));
  const ndStart = nd?.start ?? settings.data?.ndStart ?? "";
  const ndEnd = nd?.end ?? settings.data?.ndEnd ?? "";
  return (
    <Body>
      <Card title="Shifts" right={canManage ? <AddButton label="Add shift" onPress={() => setAdding(true)} /> : null}>
        <LoadState l={shifts} what="shifts" empty="No shifts yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {shifts.data?.items.map((s) => (
            <Item key={s.id} title={`${s.name} (${s.code})`} sub={`${statusLabel(s.kind)} · ${clock12(s.start)}–${clock12(s.end)}`} lines={[`Break ${s.breakMinutes} min · grace ${s.graceMinutes} min · rest days ${s.restDays?.map((d) => WEEKDAYS[d]?.slice(0, 3)).join(", ") ?? "company default"}`]} />
          ))}
        </List>
      </Card>
      <Card title="Who works which shift">
        <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
        {emp && assigns.data ? (
          <List>
            {assigns.data.items.length === 0 ? <T v="muted">No shift assigned yet.</T> : null}
            {assigns.data.items.map((x) => (
              <Item key={x.id} title={shiftName(x.shiftId)} sub={`${fmtDate(x.effectiveFrom)} to ${x.effectiveTo ? fmtDate(x.effectiveTo) : "now"}`} />
            ))}
          </List>
        ) : null}
        {emp && canManage ? (
          <>
            <T v="h3">Assign a shift</T>
            <SelectField label="Shift" value={a.shiftId} onChange={(v) => setA({ ...a, shiftId: v })} options={options} empty="Choose a shift" />
            <DateField label="Effective from" value={a.from} onChange={(v) => setA({ ...a, from: v })} />
            <ErrorNote error={assignAct.error} />
            <Note message={assignAct.done} />
            <Button kind="primary" label="Assign shift" busy={assignAct.busy} disabled={!a.shiftId} onPress={async () => { if (await assignAct.run(() => request("POST", `/v1/attendance/employees/${emp}/assignments`, { shiftId: a.shiftId, effectiveFrom: a.from }), "Shift assigned.")) assigns.reload(); }} />
            <T v="h3">One-day roster change</T>
            <T v="small">Give one person a different shift, or a rest day, on a single date.</T>
            <DateField label="Date" value={r.date} onChange={(v) => setR({ ...r, date: v })} />
            <SelectField label="Shift for that day" value={r.shiftId} onChange={(v) => setR({ ...r, shiftId: v })} options={options} empty="Rest day (no shift)" />
            <ErrorNote error={rosterAct.error} />
            <Note message={rosterAct.done} />
            <Button label="Save roster change" busy={rosterAct.busy} onPress={() => void rosterAct.run(() => request("PUT", `/v1/attendance/employees/${emp}/roster`, { workDate: r.date, shiftId: r.shiftId || null }), "Roster change saved.")} />
          </>
        ) : null}
      </Card>
      <Card title="Night differential hours">
        <LoadState l={settings} what="the settings" />
        <T v="small">Hours worked between these times count as night work for pay.</T>
        {settings.data && canManage ? (
          <>
            <DateField mode="time" label="Starts at" value={ndStart} onChange={(v) => setNd({ start: v, end: ndEnd })} />
            <DateField mode="time" label="Ends at" value={ndEnd} onChange={(v) => setNd({ start: ndStart, end: v })} />
            <ErrorNote error={ndAct.error} />
            <Note message={ndAct.done} />
            <Button kind="primary" label="Save night differential hours" busy={ndAct.busy} onPress={async () => { if (await ndAct.run(() => request("PUT", "/v1/attendance/settings", { ndStart, ndEnd }), "Night differential hours saved.")) settings.reload(); }} />
          </>
        ) : settings.data ? (
          <T>
            From {settings.data.ndStart} to {settings.data.ndEnd}.
          </T>
        ) : null}
      </Card>
      {adding ? <ShiftSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); shifts.reload(); }} /> : null}
    </Body>
  );
}

function ShiftSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", kind: "fixed", start: "08:00", end: "17:00", brk: "60", grace: "0", req: "" });
  const [rest, setRest] = useState<string[]>([]);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  async function save() {
    const body: Record<string, unknown> = { code: f.code.trim().toUpperCase(), name: f.name.trim(), kind: f.kind, start: f.start, end: f.end, breakMinutes: Number(f.brk || 0), graceMinutes: Number(f.grace || 0) };
    if (f.req.trim()) body["requiredMinutes"] = Number(f.req);
    if (rest.length > 0) body["restDays"] = rest.map(Number);
    if (await act.run(() => request("POST", "/v1/attendance/shifts", body))) onSaved();
  }
  return (
    <FormSheet title="Add shift" submit="Add shift" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim()} onClose={onClose} onSubmit={() => void save()}>
      <TextField label="Code" hint="Capital letters and digits, like DAY" value={f.code} onChange={set("code")} autoCapitalize="characters" />
      <TextField label="Name" value={f.name} onChange={set("name")} />
      <SelectField label="Kind" value={f.kind} onChange={set("kind")} options={[{ value: "fixed", label: "Fixed hours" }, { value: "flexible", label: "Flexible hours" }]} />
      <DateField mode="time" label="Starts" value={f.start} onChange={set("start")} />
      <DateField mode="time" label="Ends" value={f.end} onChange={set("end")} />
      <TextField label="Break (minutes)" value={f.brk} onChange={set("brk")} keyboard="number-pad" />
      <TextField label="Grace before late (minutes)" value={f.grace} onChange={set("grace")} keyboard="number-pad" />
      <TextField label="Required minutes (flexible shifts)" value={f.req} onChange={set("req")} keyboard="number-pad" />
      <MultiCheck legend="Rest days for this shift (optional)" options={weekdayOpts} values={rest} onChange={setRest} />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------------------------------------------------

function DayItem({ d, name }: { d: Day; name: string }) {
  const f = flagsOf(d);
  return (
    <Item
      title={name || "Employee"}
      sub={`${fmtDate(d.workDate)} · ${statusLabel(d.dayType)}${d.restDay ? ", rest day" : ""}${d.locked ? " · locked" : ""}`}
      lines={[`Worked ${mins(d.workedMinutes)} of ${mins(d.scheduledMinutes)} · OT ${mins(d.otMinutesApproved)} / ${mins(d.otMinutesAvailable)}`, f.length ? f.join(", ") : null]}
      right={<Badge text={statusLabel(d.status)} tone={statusTone(d.status)} />}
      accent={f.length ? "warn" : undefined}
    />
  );
}

export function AttendanceScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("attendance.manage");
  const people = usePeople();
  const [date, setDate] = useState(todayIso());
  const [onlyFlags, setOnlyFlags] = useState(false);
  const everyone = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date })}`), [date]);
  const [emp, setEmp] = useState("");
  const [from, setFrom] = useState(`${todayIso().slice(0, 8)}01`);
  const [to, setTo] = useState(todayIso());
  const [shown, setShown] = useState<{ emp: string; from: string; to: string } | null>(null);
  const one = useLoad(() => (shown ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${shown.emp}/days${qs({ from: shown.from, to: shown.to })}`) : Promise.resolve(null)), [shown]);
  const [confirm, setConfirm] = useState(false);
  const act = useAction();
  const days = (everyone.data?.days ?? []).filter((d) => !onlyFlags || flagsOf(d).length > 0);
  return (
    <Body>
      <Card title="One day, everyone you may see">
        <DateField label="Date" value={date} onChange={setDate} />
        <Check label="Only days that need attention" value={onlyFlags} onChange={setOnlyFlags} />
        <LoadState l={everyone} what="attendance" empty="No attendance days to show." isEmpty={(d) => d.days.length === 0} />
        <List>
          {days.map((d) => (
            <DayItem key={`${d.employeeId}-${d.workDate}`} d={d} name={people.nameOf(d.employeeId)} />
          ))}
        </List>
      </Card>
      <Card title="One employee over a period">
        <EmployeePicker value={emp} onChange={setEmp} people={people.list} />
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
        <RowWrap>
          <Button label="Show days" disabled={!emp} onPress={() => setShown({ emp, from, to })} />
          {canManage ? <Button label="Recompute days" disabled={!emp || act.busy} onPress={() => setConfirm(true)} /> : null}
        </RowWrap>
        <ErrorNote error={act.error} />
        {shown ? <LoadState l={one} what="the days" empty="No attendance days to show." isEmpty={(d) => !d || d.days.length === 0} /> : null}
        <List>
          {one.data?.days.map((d) => (
            <DayItem key={d.workDate} d={d} name={people.nameOf(d.employeeId)} />
          ))}
        </List>
        <Intro v="small" text={"Days are worked out from the punches, the shift and the holiday calendar. Days that payroll has already used are locked and are not changed by a recompute."} />
      </Card>
      {confirm ? (
        <Confirm title="Recompute these days?" confirmLabel="Recompute days" busy={act.busy} error={act.error} onCancel={() => setConfirm(false)} onConfirm={async () => { const r = await act.run(() => request("POST", `/v1/attendance/employees/${emp}/recompute`, { from, to })); setConfirm(false); if (r) { setShown({ emp, from, to }); one.reload(); everyone.reload(); } }}>
          {`Work out attendance again from the punches for ${people.nameOf(emp)} from ${fmtDate(from)} to ${fmtDate(to)}. Days already used by a locked payroll run are left as they are.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

export function RequestsScreen() {
  const people = usePeople();
  const [status, setStatus] = useState("pending");
  const ot = useLoad(() => request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ status })}`), [status]);
  const corr = useLoad(() => request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ status })}`), [status]);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const act = useAction();
  return (
    <Body>
      <T v="muted">These wait for approval in the approvals queue. Requests you may see are listed, newest first.</T>
      <Button small kind="ghost" label="Open the approvals queue" onPress={() => go("/approvals")} />
      <SelectField label="Status" value={status} onChange={setStatus} options={["pending", "approved", "rejected", "cancelled", "expired"].map((s) => ({ value: s, label: statusLabel(s) }))} empty="Any status" />
      <Card title="Overtime requests">
        <LoadState l={ot} what="overtime requests" empty="No overtime requests." isEmpty={(d) => d.items.length === 0} />
        <List>
          {ot.data?.items.map((o) => (
            <Item key={o.id} title={people.nameOf(o.employeeId) || "Employee"} sub={`${fmtDate(o.workDate)} · ${mins(o.minutes)}`} lines={[o.reason]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={o.status} tone={statusTone(o.status)} />{o.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the overtime request for ${fmtDate(o.workDate)}`} onPress={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} /> : null}</View>} />
          ))}
        </List>
      </Card>
      <Card title="Punch corrections">
        <LoadState l={corr} what="corrections" empty="No correction requests." isEmpty={(d) => d.items.length === 0} />
        <List>
          {corr.data?.items.map((x) => (
            <Item key={x.id} title={people.nameOf(x.employeeId) || "Employee"} sub={`${fmtDate(x.workDate)} · time ${x.direction} → ${fmtTime(x.correctedAt)}`} lines={[x.reason]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={x.status} tone={statusTone(x.status)} />{x.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the correction for ${fmtDate(x.workDate)}`} onPress={() => setCancel({ kind: "corrections", id: x.id, what: `the correction for ${fmtDate(x.workDate)}` })} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {cancel ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {}))) { setCancel(null); ot.reload(); corr.reload(); } }}>
          {`Cancel ${cancel.what}? It stops waiting for approval.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

