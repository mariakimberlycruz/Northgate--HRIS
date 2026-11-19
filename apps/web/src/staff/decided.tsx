import { useMemo, useState } from "react";
import { request, type LeaveRequest } from "../api";
import { Dialog, Form, statusLabel, useAction } from "../kit";
import { Card, ErrorNote, Field, fmtDate, fmtRange, Loading, Status, todayIso, useLoad } from "../ui";
import { Icon } from "../icons";
import { hhmm } from "../ops";
import { loadScheduleChanges, scheduleWhat } from "../schedule";

// "Decided by me" on Approvals (D223): what this person approved or declined, newest first. While a leave or overtime request's day is still
// ahead, the person who made the final decision may change it, with a reason. The server checks every rule again (who decided, the date,
// the leave balance, later approvers); the screen only offers the button where it should work.

interface Decision {
  instanceId: string;
  definitionKey: string;
  entityType: string;
  entityId: string;
  requesterUserId: string;
  status: string;
  myAction: "approve" | "reject" | "change_decision";
  myComment: string | null;
  decidedAt: string;
  lastDecisionMine: boolean;
  changed: boolean;
  outcomeReason: string | null;
}
interface Overtime { id: string; employeeId: string; workDate: string; minutes: number; reason: string | null; status: string }
interface Correction { id: string; employeeId: string; workDate: string; direction: string; correctedAt: string; reason: string; status: string }

interface Row {
  d: Decision;
  who: string;
  kind: "leave" | "overtime" | "correction" | "schedule" | "other";
  what: string;
  /** The reason the employee gave. */
  note: string | null;
  /** The day the request is about: it can be changed only while this is after today. */
  day: string | null;
  changePath: string | null;
}

const FILTERS = [
  { key: "all", label: "All" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Declined" },
  { key: "changeable", label: "Can still change" },
] as const;

export function DecidedList({ nameOf }: { nameOf: (employeeId: string) => string | undefined }) {
  const list = useLoad(() => request<{ items: Decision[] }>("GET", "/v1/workflows/decided"), []);
  const details = useLoad(async () => {
    const items = list.data?.items ?? [];
    const leave: Record<string, LeaveRequest> = {};
    await Promise.all(
      items.filter((x) => x.entityType === "leave_request").map(async (x) => {
        try {
          leave[x.entityId] = await request<LeaveRequest>("GET", `/v1/leave/requests/${x.entityId}`);
        } catch {
          /* shown without detail */
        }
      }),
    );
    const overtime: Record<string, Overtime> = {};
    const corrections: Record<string, Correction> = {};
    try {
      if (items.some((x) => x.entityType === "overtime_request")) for (const o of (await request<{ items: Overtime[] }>("GET", "/v1/attendance/overtime")).items) overtime[o.id] = o;
      if (items.some((x) => x.entityType === "attendance_correction")) for (const c of (await request<{ items: Correction[] }>("GET", "/v1/attendance/corrections")).items) corrections[c.id] = c;
    } catch {
      /* shown without detail */
    }
    const schedule = items.some((x) => x.entityType === "schedule_change_request") ? await loadScheduleChanges() : null;
    return { leave, overtime, corrections, schedule };
  }, [list.data]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [q, setQ] = useState("");
  const [changing, setChanging] = useState<Row | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const today = todayIso();

  const rows: Row[] = useMemo(() => {
    const d = details.data;
    return (list.data?.items ?? []).map((x): Row => {
      if (x.entityType === "leave_request" && d?.leave[x.entityId]) {
        const r = d.leave[x.entityId]!;
        return { d: x, who: nameOf(r.employeeId) ?? "A team member", kind: "leave", what: `${r.leaveType} leave · ${fmtRange(r.startDate, r.endDate)}, ${r.days} ${Number(r.days) === 1 ? "day" : "days"}`, note: r.reason ?? null, day: r.startDate, changePath: `/v1/leave/requests/${x.entityId}/change-decision` };
      }
      if (x.entityType === "overtime_request" && d?.overtime[x.entityId]) {
        const o = d.overtime[x.entityId]!;
        return { d: x, who: nameOf(o.employeeId) ?? "A team member", kind: "overtime", what: `Overtime · ${fmtDate(o.workDate)}, ${o.minutes} minutes`, note: o.reason, day: o.workDate, changePath: `/v1/attendance/overtime/${x.entityId}/change-decision` };
      }
      if (x.entityType === "attendance_correction" && d?.corrections[x.entityId]) {
        const c = d.corrections[x.entityId]!;
        return { d: x, who: nameOf(c.employeeId) ?? "A team member", kind: "correction", what: `Punch fix · ${fmtDate(c.workDate)}, time ${c.direction} set to ${hhmm(c.correctedAt)}`, note: c.reason, day: c.workDate, changePath: null };
      }
      const sc = d?.schedule?.changes[x.entityId];
      if (x.entityType === "schedule_change_request" && sc && d?.schedule) {
        return { d: x, who: nameOf(sc.employeeId) ?? "A team member", kind: "schedule", what: `Schedule change · ${scheduleWhat(sc, d.schedule.shifts)}`, note: sc.reason, day: sc.effectiveFrom, changePath: null };
      }
      return { d: x, who: statusLabel(x.definitionKey), kind: "other", what: "Details are not available.", note: null, day: null, changePath: null };
    });
  }, [list.data, details.data, nameOf]);

  const canChange = (r: Row) => r.changePath !== null && r.d.lastDecisionMine && (r.d.status === "approved" || r.d.status === "rejected") && r.day !== null && r.day > today;
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => {
    if (filter === "approved" && r.d.status !== "approved") return false;
    if (filter === "rejected" && r.d.status !== "rejected") return false;
    if (filter === "changeable" && !canChange(r)) return false;
    return !needle || `${r.who} ${r.what} ${r.note ?? ""} ${r.d.myComment ?? ""}`.toLowerCase().includes(needle);
  });
  const count = (k: (typeof FILTERS)[number]["key"]) =>
    k === "all" ? rows.length : k === "changeable" ? rows.filter(canChange).length : rows.filter((r) => r.d.status === k).length;
  const verb = (a: Decision["myAction"]) => (a === "approve" ? "You approved" : a === "reject" ? "You declined" : "You changed the decision");

  return (
    <>
      <Status message={done} />
      {list.loading ? <Loading what="your decisions" /> : <ErrorNote error={list.error} />}
      {list.data && rows.length === 0 ? (
        <Card title="Nothing decided yet">
          <p className="muted">Requests you approve or decline are listed here, and you can change your mind while their day is still ahead.</p>
        </Card>
      ) : null}
      {rows.length > 0 ? (
        <section className="card flush" aria-label="Requests you decided">
          <div className="lp-h">
            <div className="chips" role="group" aria-label="Show">
              {FILTERS.map((f) => (
                <button key={f.key} type="button" className="chip" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                  {f.label} <span className="chip-n">{count(f.key)}</span>
                </button>
              ))}
            </div>
            <div className="ap-filters" role="group" aria-label="Filter decisions">
              <label className="ap-search">
                <span className="sr-only">Search decisions</span>
                <Icon name="search" />
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, request or comment" />
              </label>
            </div>
          </div>
          {shown.length === 0 ? <p className="muted ap-none">No decisions match.</p> : null}
          <ul className="dec-list">
            {shown.map((r) => {
              const open = canChange(r);
              const toApproved = r.d.status === "rejected";
              return (
                <li key={r.d.instanceId} className="dec-it">
                  <div className="dec-main">
                    <div className="dec-top">
                      <strong>{r.who}</strong>
                      <span className={`pill ${r.d.status === "approved" ? "pill-ok" : r.d.status === "rejected" ? "pill-err" : "pill-muted"}`}>{r.d.status === "rejected" ? "Declined" : statusLabel(r.d.status)}</span>
                      {r.d.changed ? <span className="pill pill-warn">Changed</span> : null}
                    </div>
                    <span className="muted sm">{r.what}</span>
                    {r.note ? <span className="muted sm ap-note">Their reason: “{r.note}”</span> : null}
                    <span className="muted sm">
                      {verb(r.d.myAction)} on {fmtDate(r.d.decidedAt.slice(0, 10))}
                      {r.d.myComment ? ` · “${r.d.myComment}”` : ""}
                      {!r.d.lastDecisionMine && (r.d.status === "approved" || r.d.status === "rejected") ? " · the final decision was made by someone after you" : ""}
                    </span>
                  </div>
                  <div className="dec-act">
                    {open ? (
                      <button type="button" className="small" onClick={() => { setDone(null); setChanging(r); }} aria-label={`Change your decision on ${r.who}: ${r.what}`}>
                        {toApproved ? "Change to approved…" : "Change to declined…"}
                      </button>
                    ) : r.changePath && r.day && r.day <= today && (r.d.status === "approved" || r.d.status === "rejected") ? (
                      <span className="muted sm">The day has come: final</span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {changing ? (
        <ChangeDialog
          row={changing}
          onClose={() => setChanging(null)}
          onDone={(m) => { setChanging(null); setDone(m); list.reload(); }}
        />
      ) : null}
    </>
  );
}

function ChangeDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: (message: string) => void }) {
  const to = row.d.status === "rejected" ? "approved" : "rejected";
  const [reason, setReason] = useState("");
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", row.changePath!, { to, reason: reason.trim() }));
    if (r !== undefined) onDone(`${row.who}'s request is now ${to === "approved" ? "approved" : "declined"}. They have been told.`);
  }
  return (
    <Dialog title={to === "approved" ? "Approve after all?" : "Decline after all?"} onClose={onClose}>
      <Form label="Change your decision" onSubmit={save}>
        <p>
          <strong>{row.who}</strong>: {row.what}
        </p>
        <p className="muted">
          Now {row.d.status === "rejected" ? "declined" : "approved"}. It becomes {to === "approved" ? "approved" : "declined"},{" "}
          {row.kind === "leave" ? (to === "approved" ? "the days are taken from their balance" : "the days go back to their balance") : "the overtime is " + (to === "approved" ? "allowed" : "no longer allowed")}, and they are told. Your first decision stays in the history.
        </p>
        <Field label="Reason for the change" hint="Required. The employee sees it.">
          {(p) => <textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !reason.trim()}>
            {act.busy ? "Saving…" : to === "approved" ? "Change to approved" : "Change to declined"}
          </button>
          <button type="button" onClick={onClose}>
            Keep my decision
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
