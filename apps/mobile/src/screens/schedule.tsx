import { useState } from "react";
import { View } from "react-native";
import { request } from "../lib/api";
import { RequestApprovers } from "../ui/approvers";
import { addDays, clock12, fmtDate, qs, todayIso } from "../lib/format";
import { Badge, Button, Card, Confirm, DateField, Empty, FormSheet, Item, List, LoadState, SelectField, statusTone, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";

// The website's schedule change (D225, apps/web/src/schedule.tsx) on the phone: a person's next days (shift and hours, or a rest day),
// asking to change them (particular days on another shift or off, or the regular shift from a date), and following those requests.
// The request goes to the manager (or named approver) and then HR; once approved, the schedule changes by itself.

export interface ShiftLite {
  id: string;
  code: string;
  name: string;
  start: string;
  end: string;
  restDays: number[] | null;
  active: boolean;
}
interface ScheduleDay {
  date: string;
  shiftId: string | null;
  shiftName: string | null;
  start: string | null;
  end: string | null;
  restDay: boolean;
  source: "roster" | "assignment" | "default";
}
export interface ScheduleChange {
  id: string;
  employeeId: string;
  kind: "regular" | "days";
  shiftId: string | null;
  shiftCode: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  days: Array<{ date: string; shiftId: string | null; shiftCode: string | null }>;
  reason: string;
  status: string;
  createdAt: string;
  workflowInstanceId?: string | null;
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayName = (iso: string) => `${WD[new Date(`${iso}T00:00:00Z`).getUTCDay()]} ${fmtDate(iso)}`;
const shiftLabel = (s: { name: string; start: string; end: string } | undefined | null) => (s ? `${s.name}, ${clock12(s.start)} to ${clock12(s.end)}${s.end <= s.start ? " (next day)" : ""}` : "");

/** One line for a list: what the person asks for, in words (the website's wording). */
export function scheduleWhat(c: ScheduleChange, shifts: Map<string, ShiftLite>): string {
  const name = (id: string | null, code: string | null) => (id === null ? "day off" : shiftLabel(shifts.get(id)) || code || "another shift");
  if (c.kind === "regular") return `Regular shift from ${dayName(c.effectiveFrom)}: ${name(c.shiftId, c.shiftCode)}`;
  const parts = c.days.map((d) => `${dayName(d.date)}: ${name(d.shiftId, d.shiftCode)}`);
  return parts.length > 3 ? `${parts.slice(0, 3).join("; ")}; and ${parts.length - 3} more` : parts.join("; ");
}

/** The person's schedule changes and the shifts that name them; empty lists when they may not see them. */
export function useScheduleChanges(employeeId: string | undefined, enabled: boolean) {
  return useLoad(async () => {
    if (!employeeId || !enabled) return { items: [] as ScheduleChange[], shifts: new Map<string, ShiftLite>() };
    const [c, s] = await Promise.all([
      request<{ items: ScheduleChange[] }>("GET", `/v1/attendance/schedule-changes${qs({ employeeId })}`).catch(() => ({ items: [] as ScheduleChange[] })),
      request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts").catch(() => ({ items: [] as ShiftLite[] })),
    ]);
    return { items: c.items, shifts: new Map(s.items.map((x) => [x.id, x])) };
  }, [employeeId, enabled]);
}

/** The next days of my schedule: the shift and its hours, or a rest day, and whether a day was changed on its own. */
export function MyScheduleCard({ employeeId, days = 7, reloadKey = 0 }: { employeeId: string; days?: number; reloadKey?: number }) {
  const today = todayIso();
  const sched = useLoad(() => request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${employeeId}/schedule${qs({ from: today, to: addDays(today, days - 1) })}`), [employeeId, today, days, reloadKey]);
  const none = sched.data?.days.every((d) => d.source === "default");
  return (
    <Card title="My schedule" right={<T v="small">Next {days} days</T>}>
      <LoadState l={sched} what="your schedule" />
      {none ? <T v="muted">No shift is set for you yet, so only the company's rest days show. Ask HR to set your shift.</T> : null}
      <List>
        {(sched.data?.days ?? []).map((d) => (
          <Item
            key={d.date}
            title={d.date === today ? `Today, ${dayName(d.date)}` : dayName(d.date)}
            sub={`${d.restDay ? "Rest day" : d.shiftName ?? "No shift"}${d.source === "roster" ? " (changed for this day)" : ""}`}
            right={<T v="muted">{d.start && d.end && !d.restDay ? `${clock12(d.start)} – ${clock12(d.end)}` : "—"}</T>}
          />
        ))}
      </List>
    </Card>
  );
}

/** My schedule change requests, newest first, with Cancel while one waits. */
export function MyScheduleChangesCard({ data, onChanged }: { data: ReturnType<typeof useScheduleChanges>; onChanged: () => void }) {
  const [cancel, setCancel] = useState<ScheduleChange | null>(null);
  const act = useAction();
  const items = [...(data.data?.items ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <Card title="My schedule changes">
      <LoadState l={data} what="schedule changes" />
      {data.data && items.length === 0 ? <Empty text="No schedule changes asked for." /> : null}
      <List>
        {items.map((c) => (
          <ScheduleChangeItem key={c.id} c={c} shifts={data.data!.shifts} onCancel={() => setCancel(c)} />
        ))}
      </List>
      {cancel ? (
        <Confirm
          title="Cancel this request?"
          confirmLabel="Cancel the request"
          busy={act.busy}
          error={act.error}
          onCancel={() => setCancel(null)}
          onConfirm={async () => {
            if (await act.run(() => request("POST", `/v1/attendance/schedule-changes/${cancel.id}/cancel`, {}))) {
              setCancel(null);
              onChanged();
            }
          }}
        >
          Cancel the schedule change you asked for? It stops waiting for approval.
        </Confirm>
      ) : null}
    </Card>
  );
}

/** One schedule change as a row (also used in the Requests list). */
export function ScheduleChangeItem({ c, shifts, onCancel }: { c: ScheduleChange; shifts: Map<string, ShiftLite>; onCancel: () => void }) {
  const what = scheduleWhat(c, shifts);
  return (
    <Item
      title={c.kind === "regular" ? `From ${fmtDate(c.effectiveFrom)}` : c.days.length === 1 ? fmtDate(c.days[0]!.date) : `${c.days.length} days`}
      sub={`Schedule change · ${what}`}
      lines={[c.reason]}
      extra={<RequestApprovers instanceId={c.workflowInstanceId} status={c.status} label={`schedule change: ${what}`} />}
      right={
        <View style={{ alignItems: "flex-end", gap: 6 }}>
          <Badge text={c.status} tone={statusTone(c.status)} />
          {c.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the schedule change: ${what}`} onPress={onCancel} /> : null}
        </View>
      }
    />
  );
}

/** Asking for a schedule change: particular days (another shift, or a day off) or the regular shift from a date. */
export function ScheduleChangeSheet({ employeeId, onClose, onDone, initialDate }: { employeeId: string; onClose: () => void; onDone: () => void; initialDate?: string }) {
  const today = todayIso();
  const shifts = useLoad(() => request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts"), []);
  // the schedule as it stands, to show under each day asked for
  const now = useLoad(() => request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${employeeId}/schedule${qs({ from: addDays(today, -7), to: addDays(today, 54) })}`).catch(() => ({ days: [] as ScheduleDay[] })), [employeeId, today]);
  const [kind, setKind] = useState<"days" | "regular">("days");
  const [days, setDays] = useState<Array<{ date: string; shiftId: string }>>([{ date: initialDate ?? addDays(today, 1), shiftId: "" }]);
  const [regular, setRegular] = useState({ shiftId: "", from: addDays(today, 1) });
  const [reason, setReason] = useState("");
  const act = useAction();
  const options = (shifts.data?.items ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: shiftLabel(s) }));
  const current = new Map((now.data?.days ?? []).map((d) => [d.date, d]));
  const nowText = (date: string): string | undefined => {
    const d = current.get(date);
    if (!d) return undefined;
    return `Now: ${d.restDay ? "rest day" : d.shiftName ? `${d.shiftName}, ${clock12(d.start)} to ${clock12(d.end)}` : "no shift"}`;
  };
  const dupDates = new Set(days.map((d) => d.date).filter((d, i, all) => d && all.indexOf(d) !== i));
  const ready = reason.trim() !== "" && (kind === "regular" ? regular.shiftId !== "" && regular.from !== "" : days.length > 0 && days.every((d) => d.date !== "") && dupDates.size === 0);

  async function send() {
    const body =
      kind === "regular"
        ? { kind, shiftId: regular.shiftId, effectiveFrom: regular.from, reason: reason.trim() }
        : { kind, days: days.map((d) => ({ date: d.date, shiftId: d.shiftId || null })), reason: reason.trim() };
    if (await act.run(() => request("POST", "/v1/attendance/schedule-changes", body))) onDone();
  }

  return (
    <FormSheet title="Change my schedule" submit="Send request" busy={act.busy} error={act.error ?? shifts.error} disabled={!ready} onClose={onClose} onSubmit={() => void send()}>
      <SelectField
        label="What do you want to change?"
        value={kind}
        onChange={(v) => setKind(v === "regular" ? "regular" : "days")}
        options={[
          { value: "days", label: "Particular days: another shift, or a day off" },
          { value: "regular", label: "My regular shift, from a date on" },
        ]}
      />
      {kind === "days" ? (
        <>
          <T v="small">Up to 31 days, from a week back to 90 days ahead. Choose “Day off” to rest that day.</T>
          {days.map((d, i) => (
            <View key={i} style={{ gap: 8, paddingBottom: 4 }}>
              <DateField label={`Day ${i + 1}`} value={d.date} onChange={(v) => setDays(days.map((x, k) => (k === i ? { ...x, date: v } : x)))} {...(dupDates.has(d.date) ? { hint: "This day is already in the list." } : nowText(d.date) ? { hint: nowText(d.date)! } : {})} />
              <SelectField label={`Shift on day ${i + 1}`} value={d.shiftId} onChange={(v) => setDays(days.map((x, k) => (k === i ? { ...x, shiftId: v } : x)))} options={options} empty="Day off" />
              {days.length > 1 ? <Button small kind="ghost" icon="trash-outline" label={`Remove day ${i + 1}`} onPress={() => setDays(days.filter((_, k) => k !== i))} /> : null}
            </View>
          ))}
          {days.length < 31 ? <Button small icon="add" label="Add another day" onPress={() => setDays([...days, { date: addDays(days[days.length - 1]?.date || today, 1), shiftId: "" }])} /> : null}
        </>
      ) : (
        <>
          <SelectField label="New regular shift" value={regular.shiftId} onChange={(v) => setRegular({ ...regular, shiftId: v })} options={options} empty="Choose a shift" hint="Its time in, time out and rest days become yours." />
          <DateField label="Starting" value={regular.from} onChange={(v) => setRegular({ ...regular, from: v })} {...(nowText(regular.from) ? { hint: nowText(regular.from)! } : {})} />
        </>
      )}
      <TextField label="Reason" value={reason} onChange={setReason} multiline rows={2} maxLength={500} hint="Required. Your approvers see it." />
      <T v="small">It goes for approval, usually to your manager and then HR. Your schedule changes by itself once it is approved.</T>
    </FormSheet>
  );
}
