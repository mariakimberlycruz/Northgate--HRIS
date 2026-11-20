import { useState } from "react";
import { request, qs } from "./api";
import { Confirm, Dialog, Form, SelectField, TextField, StatusPill, useAction } from "./kit";
import { clock12 } from "./ops";
import { RequestApprovers } from "./approvers";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, todayIso, useLoad } from "./ui";

// D225: a person's schedule (their shift's time in and out, or a rest day, day by day) and asking to change it. A change is either the
// regular shift from a date, or particular days worked on another shift or taken off. It goes to the person's manager (or named approver)
// and then HR, through the "Schedule change" approval that HR can edit; once approved, the schedule changes by itself.

export interface ShiftLite {
  id: string;
  code: string;
  name: string;
  start: string;
  end: string;
  restDays: number[] | null;
  active: boolean;
}
export interface ScheduleDay {
  date: string;
  shiftId: string | null;
  shiftCode: string | null;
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
  workflowInstanceId: string;
  appliedAt: string | null;
  createdAt: string;
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const dayName = (iso: string) => `${WD[new Date(`${iso}T00:00:00Z`).getUTCDay()]} ${fmtDate(iso)}`;
export const shiftLabel = (s: { name: string; start: string; end: string } | undefined | null) => (s ? `${s.name}, ${clock12(s.start)} to ${clock12(s.end)}${s.end <= s.start ? " (next day)" : ""}` : "");

/** One line for an approver or a list: what the person asks for, in words. */
export function scheduleWhat(c: ScheduleChange, shifts: Map<string, ShiftLite>): string {
  const name = (id: string | null, code: string | null) => (id === null ? "day off" : shiftLabel(shifts.get(id)) || code || "another shift");
  if (c.kind === "regular") return `Regular shift from ${dayName(c.effectiveFrom)}: ${name(c.shiftId, c.shiftCode)}`;
  const parts = c.days.map((d) => `${dayName(d.date)}: ${name(d.shiftId, d.shiftCode)}`);
  return parts.length > 3 ? `${parts.slice(0, 3).join("; ")}; and ${parts.length - 3} more` : parts.join("; ");
}

/** The schedule changes and the shifts, for the approval screens; empty when the viewer may not see them. */
export async function loadScheduleChanges(): Promise<{ changes: Record<string, ScheduleChange>; shifts: Map<string, ShiftLite> }> {
  const [c, s] = await Promise.all([
    request<{ items: ScheduleChange[] }>("GET", "/v1/attendance/schedule-changes").catch(() => ({ items: [] as ScheduleChange[] })),
    request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts").catch(() => ({ items: [] as ShiftLite[] })),
  ]);
  return { changes: Object.fromEntries(c.items.map((x) => [x.id, x])), shifts: new Map(s.items.map((x) => [x.id, x])) };
}

/** The next days of a person's schedule: the shift and its hours, or a rest day, and whether it is a one-day change. */
export function MyScheduleCard({ employeeId, days = 7, title = "My schedule", reloadKey = 0 }: { employeeId: string; days?: number; title?: string; reloadKey?: number }) {
  const today = todayIso();
  const mine = title === "My schedule";
  const sched = useLoad(() => request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${employeeId}/schedule${qs({ from: today, to: addDays(today, days - 1) })}`), [employeeId, today, days, reloadKey]);
  const none = sched.data?.days.every((d) => d.source === "default");
  return (
    <Card title={title}>
      {sched.loading ? <Loading what="the schedule" /> : <ErrorNote error={sched.error} />}
      {sched.data ? (
        <>
          {none ? <p className="muted">{mine ? "No shift is set for you yet, so only the company's rest days show. Ask HR to set your shift." : "No shift is set for this person yet, so only the company's rest days show, and lates and absences are not worked out."}</p> : null}
          <DataTable caption={`${title} for the next ${days} days`} filter={false}>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Shift</th>
                <th scope="col">Time in</th>
                <th scope="col">Time out</th>
              </tr>
            </thead>
            <tbody>
              {sched.data.days.map((d) => (
                <tr key={d.date}>
                  <th scope="row">{d.date === today ? `Today, ${dayName(d.date)}` : dayName(d.date)}</th>
                  <td>
                    {d.restDay ? "Rest day" : d.shiftName ?? "No shift"}
                    {d.source === "roster" ? " (changed for this day)" : ""}
                  </td>
                  <td>{d.start ? clock12(d.start) : "—"}</td>
                  <td>{d.end ? clock12(d.end) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
    </Card>
  );
}

/** The person's own schedule change requests, newest first, with Cancel while one waits. `reloadKey` refreshes the list after a new one. */
export function MyScheduleChangesCard({ employeeId, reloadKey = 0 }: { employeeId: string; reloadKey?: number }) {
  const data = useLoad(async () => {
    const [c, s] = await Promise.all([
      request<{ items: ScheduleChange[] }>("GET", `/v1/attendance/schedule-changes${qs({ employeeId })}`),
      request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts"),
    ]);
    return { items: c.items, shifts: new Map(s.items.map((x) => [x.id, x])) };
  }, [employeeId, reloadKey]);
  const [cancel, setCancel] = useState<ScheduleChange | null>(null);
  const act = useAction();
  return (
    <Card title="My schedule changes">
      {data.loading ? <Loading what="schedule changes" /> : <ErrorNote error={data.error} />}
      {data.data ? (
        <DataTable caption="My schedule change requests" filter={false}>
          <thead>
            <tr>
              <th scope="col">Asked for</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {data.data.items.length === 0 ? (
              <tr>
                <td colSpan={3}>No schedule changes asked for.</td>
              </tr>
            ) : (
              data.data.items.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{scheduleWhat(c, data.data!.shifts)}</th>
                  <td>
                    <StatusPill status={c.status} />
                    <RequestApprovers instanceId={c.workflowInstanceId} status={c.status} label={`schedule change: ${scheduleWhat(c, data.data!.shifts)}`} />
                  </td>
                  <td>
                    {c.status === "pending" ? (
                      <button type="button" className="small" onClick={() => setCancel(c)} aria-label={`Cancel the schedule change: ${scheduleWhat(c, data.data!.shifts)}`}>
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
      {cancel ? (
        <Confirm
          title="Cancel this request?"
          confirmLabel="Cancel the request"
          busy={act.busy}
          error={act.error}
          onCancel={() => setCancel(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("POST", `/v1/attendance/schedule-changes/${cancel.id}/cancel`, {});
              return true;
            });
            if (ok) {
              setCancel(null);
              data.reload();
            }
          }}
        >
          <p>Cancel the schedule change you asked for? It stops waiting for approval.</p>
        </Confirm>
      ) : null}
    </Card>
  );
}

/** Asking for a schedule change: particular days (another shift, or a day off) or the regular shift from a date. */
export function ScheduleChangeDialog({ employeeId, onClose, onDone, initialDate }: { employeeId: string; onClose: () => void; onDone: () => void; initialDate?: string }) {
  const today = todayIso();
  const shifts = useLoad(() => request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts"), []);
  // the schedule as it stands, to show next to each day asked for
  const now = useLoad(() => request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${employeeId}/schedule${qs({ from: addDays(today, -7), to: addDays(today, 54) })}`).catch(() => ({ days: [] as ScheduleDay[] })), [employeeId, today]);
  const [kind, setKind] = useState<"days" | "regular">("days");
  const [days, setDays] = useState<Array<{ date: string; shiftId: string }>>([{ date: initialDate ?? addDays(today, 1), shiftId: "" }]);
  const [regular, setRegular] = useState({ shiftId: "", from: addDays(today, 1) });
  const [reason, setReason] = useState("");
  const act = useAction();
  const live = (shifts.data?.items ?? []).filter((s) => s.active);
  const options = live.map((s) => ({ value: s.id, label: shiftLabel(s) }));
  const current = new Map((now.data?.days ?? []).map((d) => [d.date, d]));
  const nowText = (date: string) => {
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
    const ok = await act.run(async () => {
      await request("POST", "/v1/attendance/schedule-changes", body);
      return true;
    });
    if (ok) onDone();
  }

  return (
    <Dialog title="Change my schedule" onClose={onClose}>
      {shifts.loading ? <Loading what="shifts" /> : <ErrorNote error={shifts.error} />}
      <Form label="Change my schedule" onSubmit={send}>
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
            <p className="muted sm">Up to 31 days, from a week back to 90 days ahead. Choose “Day off” to rest that day.</p>
            {days.map((d, i) => (
              <div className="row top" key={i}>
                <TextField
                  label={`Day ${i + 1}`}
                  type="date"
                  value={d.date}
                  onChange={(v) => setDays(days.map((x, k) => (k === i ? { ...x, date: v } : x)))}
                  required
                  {...(dupDates.has(d.date) ? { error: "This day is already in the list." } : nowText(d.date) ? { hint: nowText(d.date)! } : {})}
                />
                <SelectField label={`Shift on day ${i + 1}`} value={d.shiftId} onChange={(v) => setDays(days.map((x, k) => (k === i ? { ...x, shiftId: v } : x)))} options={options} empty="Day off" />
                {days.length > 1 ? (
                  <button type="button" className="small" onClick={() => setDays(days.filter((_, k) => k !== i))} aria-label={`Remove day ${i + 1}`}>
                    Remove
                  </button>
                ) : null}
              </div>
            ))}
            {days.length < 31 ? (
              <button type="button" className="small" onClick={() => setDays([...days, { date: addDays(days[days.length - 1]?.date || today, 1), shiftId: "" }])}>
                Add another day
              </button>
            ) : null}
          </>
        ) : (
          <>
            <SelectField label="New regular shift" value={regular.shiftId} onChange={(v) => setRegular({ ...regular, shiftId: v })} options={options} empty="Choose a shift" hint="Its time in, time out and rest days become yours." />
            <TextField label="Starting" type="date" value={regular.from} onChange={(v) => setRegular({ ...regular, from: v })} required {...(nowText(regular.from) ? { hint: nowText(regular.from)! } : {})} />
          </>
        )}
        <Field label="Reason" hint="Required. Your approvers see it.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />}
        </Field>
        <p className="muted sm">It goes for approval, usually to your manager and then HR. Your schedule changes by itself once it is approved.</p>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !ready}>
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
