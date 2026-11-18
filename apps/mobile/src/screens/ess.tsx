import { useEffect, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import { can, type Me } from "../lib/access";
import { download, request, type Announcement, type BalanceLine, type Correction, type DirectoryItem, type LeaveRequest, type Notice, type Overtime, type Payslip, type Task } from "../lib/api";
import { addDays, fmtDate, fmtRange, fmtTime, mins, qs, statusLabel, todayIso } from "../lib/format";
import { go } from "../lib/nav";
import { flagsOf, type Day } from "../lib/ops";
import { Badge, Body, Button, Card, Confirm, DateField, Empty, ErrorNote, FormSheet, Grid, Item, List, LoadState, Note, Pager, RowWrap, Segments, SelectField, statusTone, T, TextField, useAction, useDebounced, useLoad, buzz } from "../ui/kit";
import { useDirectoryNames } from "../ui/shared";
import { invalidateQueue } from "../ui/shell";
import { NUM, useTheme } from "../ui/theme";
import { TeamTimeCard } from "./teamtime";
import { LateCard } from "./lates";

// Employee self-service: home, leave, payslips, my team, directory, notifications, and (new on the phone) the time clock with overtime
// and punch-correction requests, which the API already offered to every employee (attendance.punch / attendance.request, own scope).

// ---------------------------------------------------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------------------------------------------------

export function HomeScreen({ me }: { me: Me }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const tasks = useLoad(() => (me.isManager || me.permissions.includes("leave.manage") ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] })), []);
  const notices = useLoad(() => request<{ unread: number }>("GET", "/v1/notifications?unread=true&limit=1"), []);
  const slips = useLoad(() => (can("payslip.read")(me) ? request<{ items: Payslip[] }>("GET", "/v1/me/payslips") : Promise.resolve({ items: [] })), []);
  const news = useLoad(() => request<{ items: Announcement[] }>("GET", "/v1/announcements"), []);
  const pending = tasks.data?.tasks.length ?? 0;
  const latest = slips.data?.items[0];
  return (
    <Body>
      <View>
        <T v="h1">Hello, {me.displayName ?? me.employee?.name ?? "there"}</T>
        <T v="muted">{me.employee ? `${me.employee.position ? `${me.employee.position}, ` : ""}${me.employee.department ?? "no department yet"}` : "Your account has no employee record, so leave and payslips are not available."}</T>
      </View>
      <Grid min={400}>
      {me.employee && can("attendance.punch")(me) ? <ClockCard employeeId={me.employee.id} compact /> : null}
      {me.employee && can("attendance.read")(me) ? <LateCard employeeId={me.employee.id} /> : null}
      {me.isManager ? <TeamTimeCard me={me} /> : null}
      <Card title="Leave balances" right={<Button small kind="ghost" label="Request leave" onPress={() => go("/leave")} />}>
        <LoadState l={balances} what="balances" empty="No leave balances yet." isEmpty={(d) => d.balances.length === 0} />
        <List>
          {balances.data?.balances.map((b) => (
            <Item key={b.leaveTypeId} title={b.name} sub={b.pending !== "0.00" && b.pending !== "0" ? `${b.pending} waiting for approval` : null} right={<T v="big" style={{ fontSize: 22 }}>{b.available}</T>} />
          ))}
        </List>
      </Card>
      {me.isManager || pending > 0 ? (
        <Card title="Waiting for your decision">
          <LoadState l={tasks} what="approvals" />
          <T v="big" tone={pending ? "warn" : undefined}>
            {pending}
          </T>
          <T v="muted">{pending === 1 ? "request" : "requests"} in your queue</T>
          <Button kind="primary" label="Open approvals" onPress={() => go("/approvals")} />
        </Card>
      ) : null}
      <RowWrap gap={12} style={{ alignItems: "stretch" }}>
        <Card title="Latest payslip" style={{ flex: 1, minWidth: 150 }}>
          <LoadState l={slips} what="payslips" />
          {latest ? <T>Pay date {fmtDate(latest.payDate)}</T> : slips.data ? <T v="muted">Payslips appear here on the pay date.</T> : null}
          <Button small label="All payslips" onPress={() => go("/payslips")} />
        </Card>
        <Card title="Notifications" style={{ flex: 1, minWidth: 150 }}>
          <T v="big">{notices.data?.unread ?? 0}</T>
          <T v="muted">unread</T>
          <Button small label="Open" onPress={() => go("/notifications")} />
        </Card>
      </RowWrap>
      <Card title="Announcements">
        <LoadState l={news} what="announcements" empty="Nothing new." isEmpty={(d) => d.items.length === 0} />
        {news.data?.items.map((a) => (
          <View key={a.id} style={{ gap: 3 }}>
            <T v="h3">{a.title}</T>
            <T v="small">{fmtDate(a.publishAt)}</T>
            <T>{a.body}</T>
          </View>
        ))}
      </Card>
      </Grid>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Time: the clock, my days, overtime and corrections
// ---------------------------------------------------------------------------------------------------------------------

interface Punch {
  id: string;
  direction: string;
  source: string;
  punchedAt: string;
}

export function ClockCard({ employeeId, compact }: { employeeId: string; compact?: boolean }) {
  const { c } = useTheme();
  const today = todayIso();
  const punches = useLoad(() => request<{ punches: Punch[] }>("GET", `/v1/attendance/employees/${employeeId}/punches${qs({ from: today, to: today })}`), [employeeId, today]);
  const [now, setNow] = useState(new Date());
  const act = useAction();
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const list = [...(punches.data?.punches ?? [])].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  const last = list[list.length - 1];
  const next = last?.direction === "in" ? "out" : "in";
  async function punch() {
    const r = await act.run(() => request<{ direction: string; punchedAt: string; duplicate: boolean }>("POST", "/v1/attendance/punches", { direction: next, deviceId: `mobile-${Platform.OS}` }));
    if (r) {
      buzz();
      punches.reload();
    }
  }
  return (
    <Card title={`Time clock · ${fmtDate(today)}`} right={last?.direction === "in" ? <Badge tone="ok" text="Clocked in" /> : <Badge text="Not clocked in" />}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View>
          <Text style={{ color: c.text, fontSize: 34, fontWeight: "700", letterSpacing: -1, ...NUM }}>{fmtTime(now.toISOString())}</Text>
          <T v="muted">{last ? `${last.direction === "in" ? "Clocked in" : "Clocked out"} at ${fmtTime(last.punchedAt)}` : "Not clocked in today"}</T>
        </View>
        <Button kind="primary" icon={next === "in" ? "log-in-outline" : "log-out-outline"} label={next === "in" ? "Clock in" : "Clock out"} busy={act.busy} onPress={() => void punch()} />
      </View>
      <ErrorNote error={act.error ?? punches.error} />
      <T v="small">The server's time is used, not the phone's. A second press within a minute is ignored.</T>
      {!compact && list.length > 0 ? (
        <RowWrap gap={6}>
          {list.map((p) => (
            <Badge key={p.id} tone={p.direction === "in" ? "ok" : "info"} text={`${p.direction} ${fmtTime(p.punchedAt)}`} />
          ))}
        </RowWrap>
      ) : null}
      {compact ? <Button small kind="ghost" label="My time and requests" onPress={() => go("/time")} /> : null}
    </Card>
  );
}

export function TimeScreen({ me }: { me: Me }) {
  const emp = me.employee;
  const [view, setView] = useState<"days" | "overtime" | "corrections">("days");
  const [from, setFrom] = useState(addDays(todayIso(), -14));
  const to = todayIso();
  const days = useLoad(() => (emp ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from, to })}`) : Promise.resolve({ days: [] })), [emp?.id, from]);
  const ot = useLoad(() => (emp ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] })), [emp?.id]);
  const corr = useLoad(() => (emp ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] })), [emp?.id]);
  const [sheet, setSheet] = useState<null | "ot" | "corr">(null);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const act = useAction();
  if (!emp) return <Body><Empty text="Your account has no employee record, so there is no time clock." /></Body>;
  return (
    <Body>
      {can("attendance.punch")(me) ? <ClockCard employeeId={emp.id} /> : null}
      <LateCard employeeId={emp.id} />
      {can("attendance.request")(me) ? (
        <RowWrap>
          <Button icon="add" label="Request overtime" onPress={() => setSheet("ot")} />
          <Button icon="create-outline" label="Fix a punch" onPress={() => setSheet("corr")} />
        </RowWrap>
      ) : null}
      <Segments items={[{ key: "days", label: "My days" }, { key: "overtime", label: "Overtime" }, { key: "corrections", label: "Corrections" }]} value={view} onChange={setView} />
      {view === "days" ? (
        <Card title="My attendance" right={<Button small kind="ghost" label={from === addDays(todayIso(), -14) ? "Show 60 days" : "Show 14 days"} onPress={() => setFrom(from === addDays(todayIso(), -14) ? addDays(todayIso(), -60) : addDays(todayIso(), -14))} />}>
          <LoadState l={days} what="your days" empty="No attendance days yet." isEmpty={(d) => d.days.length === 0} />
          <List>
            {[...(days.data?.days ?? [])].sort((a, b) => b.workDate.localeCompare(a.workDate)).map((d) => {
              const f = flagsOf(d);
              return <Item key={d.workDate} title={fmtDate(d.workDate)} sub={`Worked ${mins(d.workedMinutes)} of ${mins(d.scheduledMinutes)}${d.restDay ? " · rest day" : ""}${d.locked ? " · locked" : ""}`} lines={[f.length ? f.join(", ") : null]} right={<Badge text={statusLabel(d.status)} tone={statusTone(d.status)} />} />;
            })}
          </List>
        </Card>
      ) : null}
      {view === "overtime" ? (
        <Card title="My overtime requests">
          <LoadState l={ot} what="overtime requests" empty="No overtime requests." isEmpty={(d) => d.items.length === 0} />
          <List>
            {ot.data?.items.map((o) => (
              <Item key={o.id} title={fmtDate(o.workDate)} sub={`${mins(o.minutes)}${o.reason ? ` · ${o.reason}` : ""}`} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={o.status} tone={statusTone(o.status)} />{o.status === "pending" ? <Button small label="Cancel" onPress={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} /> : null}</View>} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "corrections" ? (
        <Card title="My punch corrections">
          <LoadState l={corr} what="corrections" empty="No correction requests." isEmpty={(d) => d.items.length === 0} />
          <List>
            {corr.data?.items.map((x) => (
              <Item key={x.id} title={`${fmtDate(x.workDate)} · time ${x.direction}`} sub={`Set to ${fmtTime(x.correctedAt)} · ${x.reason}`} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={x.status} tone={statusTone(x.status)} />{x.status === "pending" ? <Button small label="Cancel" onPress={() => setCancel({ kind: "corrections", id: x.id, what: `the correction for ${fmtDate(x.workDate)}` })} /> : null}</View>} />
            ))}
          </List>
        </Card>
      ) : null}
      {sheet === "ot" ? <OvertimeSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setView("overtime"); ot.reload(); }} /> : null}
      {sheet === "corr" ? <CorrectionSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setView("corrections"); corr.reload(); }} /> : null}
      {cancel ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {}))) { setCancel(null); ot.reload(); corr.reload(); } }}>
          {`Cancel ${cancel.what}? It stops waiting for approval.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

function OvertimeSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: todayIso(), hours: "1", minutes: "0", reason: "" });
  const act = useAction();
  const total = Number(f.hours || 0) * 60 + Number(f.minutes || 0);
  return (
    <FormSheet title="Request overtime" submit="Send request" busy={act.busy} error={act.error} disabled={!(total >= 1 && total <= 720)} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/attendance/overtime", { workDate: f.date, minutes: total, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}) }))) onDone(); }}>
      <DateField label="Date" value={f.date} onChange={(v) => setF({ ...f, date: v })} hint="Up to 31 days ahead" />
      <RowWrap>
        <View style={{ flex: 1 }}><TextField label="Hours" value={f.hours} onChange={(v) => setF({ ...f, hours: v.replace(/\D/g, "") })} keyboard="number-pad" /></View>
        <View style={{ flex: 1 }}><TextField label="Minutes" value={f.minutes} onChange={(v) => setF({ ...f, minutes: v.replace(/\D/g, "") })} keyboard="number-pad" /></View>
      </RowWrap>
      <TextField label="Reason (optional)" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} multiline maxLength={500} />
      <T v="small">It goes to your manager's approvals. Up to 12 hours.</T>
    </FormSheet>
  );
}

function CorrectionSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: todayIso(), direction: "in", time: "08:00", reason: "" });
  const act = useAction();
  return (
    <FormSheet title="Fix a punch" submit="Send correction" busy={act.busy} error={act.error} disabled={!f.reason.trim() || !/^\d{2}:\d{2}$/.test(f.time)} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/attendance/corrections", { workDate: f.date, direction: f.direction, correctedAt: `${f.date}T${f.time}:00+08:00`, reason: f.reason.trim() }))) onDone(); }}>
      <DateField label="Work date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
      <SelectField label="Which punch" value={f.direction} onChange={(v) => setF({ ...f, direction: v })} options={[{ value: "in", label: "Time in" }, { value: "out", label: "Time out" }]} />
      <DateField label="Correct time (Manila)" mode="time" value={f.time} onChange={(v) => setF({ ...f, time: v })} />
      <TextField label="Reason" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} multiline maxLength={500} hint="Required" />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------------------------------------------------

export function LeaveScreen({ me }: { me: Me }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const mine = useLoad(() => request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests?employeeId=${me.employee?.id ?? ""}`), [me.employee?.id]);
  const [typeId, setType] = useState("");
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [part, setPart] = useState("full");
  const [reason, setReason] = useState("");
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const act = useAction();
  const cancelAct = useAction();
  useEffect(() => {
    if (!typeId && balances.data?.balances[0]) setType(balances.data.balances[0].leaveTypeId);
  }, [balances.data, typeId]);
  if (!me.employee) return <Body><Empty text="Your account has no employee record, so you cannot request leave." /></Body>;
  async function submit() {
    const r = await act.run(() => request<LeaveRequest>("POST", "/v1/leave/requests", { leaveTypeId: typeId, startDate: start, endDate: end, ...(part !== "full" ? { dayPart: part } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }));
    if (r && typeof r === "object") {
      act.clear();
      setDone(`Your request for ${r.days} ${Number(r.days) === 1 ? "day" : "days"} (${fmtRange(r.startDate, r.endDate)}) was sent to your manager.`);
      setReason("");
      mine.reload();
      balances.reload();
    }
  }
  const [done, setDone] = useState<string | null>(null);
  return (
    <Body>
      <Card title="Request leave">
        <SelectField label="Type of leave" value={typeId} onChange={setType} options={(balances.data?.balances ?? []).map((b) => ({ value: b.leaveTypeId, label: `${b.name} (${b.available} days available)` }))} />
        <DateField label="From" value={start} onChange={(v) => { setStart(v); if (v > end) setEnd(v); }} />
        <DateField label="To" value={end} onChange={setEnd} />
        <SelectField label="Which part of the day" hint="Half days only apply to a single day, where the leave type allows them" value={part} onChange={setPart} options={[{ value: "full", label: "Whole day" }, { value: "am", label: "Morning only" }, { value: "pm", label: "Afternoon only" }]} />
        <TextField label="Reason (optional)" value={reason} onChange={setReason} multiline maxLength={500} />
        <ErrorNote error={act.error} />
        <Note message={done} />
        <Button kind="primary" label={act.busy ? "Sending…" : "Send request"} busy={act.busy} disabled={!typeId} onPress={() => void submit()} />
      </Card>
      <Card title="My requests">
        <LoadState l={mine} what="requests" empty="You have not requested leave yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {mine.data?.items.map((r) => (
            <Item key={r.id} title={fmtRange(r.startDate, r.endDate)} sub={`${r.leaveType} · ${r.days} ${Number(r.days) === 1 ? "day" : "days"}`} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={r.status} tone={statusTone(r.status)} />{r.status === "pending" || r.status === "approved" ? <Button small label="Cancel" a11y={`Cancel the request for ${fmtRange(r.startDate, r.endDate)}`} onPress={() => setCancelling(r)} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {cancelling ? (
        <Confirm title="Cancel this leave?" confirmLabel="Cancel the request" busy={cancelAct.busy} error={cancelAct.error} onCancel={() => setCancelling(null)} onConfirm={async () => { if (await cancelAct.run(() => request("POST", `/v1/leave/requests/${cancelling.id}/cancel`, {}))) { setCancelling(null); setDone("The request was cancelled."); mine.reload(); balances.reload(); } }}>
          {`${cancelling.leaveType}, ${fmtRange(cancelling.startDate, cancelling.endDate)}. The days go back to your balance.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Payslips
// ---------------------------------------------------------------------------------------------------------------------

export function PayslipsScreen() {
  const slips = useLoad(() => request<{ items: Payslip[] }>("GET", "/v1/me/payslips"), []);
  const act = useAction();
  return (
    <Body>
      <T v="muted">A payslip is released on the pay date. Download opens the share sheet, so you can save it to Files or open it.</T>
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      <Card title="My payslips">
        <LoadState l={slips} what="payslips" empty="You have no payslips yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {slips.data?.items.map((p) => (
            <Item key={p.id} title={`Pay date ${fmtDate(p.payDate)}`} sub={fmtRange(p.periodStart, p.periodEnd)} right={<Button small icon="download-outline" label="PDF" a11y={`Download the payslip for ${fmtDate(p.payDate)}`} busy={act.busy} onPress={() => void act.run(() => download(`/v1/me/payslips/${p.id}/download`, `payslip-${p.payDate}.pdf`), `Your payslip for ${fmtDate(p.payDate)} is ready.`)} />} />
          ))}
        </List>
      </Card>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// My team (managers)
// ---------------------------------------------------------------------------------------------------------------------

export function TeamScreen({ me }: { me: Me }) {
  const from = todayIso();
  const to = addDays(from, 30);
  const name = useDirectoryNames();
  const cal = useLoad(() => request<{ entries: Array<{ requestId: string; employeeId: string; leaveType: string; startDate: string; endDate: string; days: string; status: string }> }>("GET", `/v1/leave/calendar?from=${from}&to=${to}`), [from, to]);
  const team = useLoad(() => request<{ items: Array<{ id: string; firstName?: string; lastName?: string; employeeNo?: string }> }>("GET", "/v1/employees?limit=200"), []);
  const today = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date: from })}`).catch(() => ({ days: [] as Day[] })), []);
  const dayOf = (id: string) => today.data?.days.find((d) => d.employeeId === id);
  return (
    <Body>
      <TeamTimeCard me={me} />
      <Card title="Who is away in the next 30 days">
        <LoadState l={cal} what="the calendar" empty="No one on your team has leave planned." isEmpty={(d) => d.entries.length === 0} />
        <List>
          {cal.data?.entries.map((e) => (
            <Item key={e.requestId} title={name(e.employeeId) || "Team member"} sub={`${e.leaveType} · ${fmtRange(e.startDate, e.endDate)}`} right={<Badge text={e.status} tone={statusTone(e.status)} />} />
          ))}
        </List>
      </Card>
      <Card title="People on my team · today">
        <LoadState l={team} what="your team" />
        <List>
          {team.data?.items.map((m) => {
            const d = dayOf(m.id);
            return <Item key={m.id} title={name(m.id) || [m.firstName, m.lastName].filter(Boolean).join(" ") || (m.employeeNo ?? "")} sub={d ? flagsOf(d).join(", ") || undefined : undefined} right={d ? <Badge text={statusLabel(d.status)} tone={statusTone(d.status)} /> : undefined} />;
          })}
        </List>
      </Card>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------------------------------------------------

export function DirectoryScreen({ initial }: { initial?: string }) {
  const [q, setQ] = useState(initial ?? "");
  const term = useDebounced(q.trim(), 300);
  const [page, setPage] = useState(0);
  const size = 20;
  useEffect(() => setPage(0), [term]);
  const r = useLoad(() => request<{ items: DirectoryItem[]; total: number }>("GET", `/v1/directory?limit=${size}&offset=${page * size}${term ? `&q=${encodeURIComponent(term)}` : ""}`), [term, page]);
  return (
    <Body>
      <TextField label="Search by name, position, department or email" value={q} onChange={setQ} autoCapitalize="none" />
      <ErrorNote error={r.error} />
      <T v="small">{r.loading ? "Searching…" : `${r.data?.total ?? 0} ${r.data?.total === 1 ? "person" : "people"} found`}</T>
      <Card>
        <List>
          {r.data?.items.map((p) => (
            <Item key={p.id} title={p.name} sub={[p.position, p.department].filter(Boolean).join(" · ")} lines={[p.manager ? `Manager: ${p.manager}` : null]} right={<Button small kind="ghost" icon="mail-outline" label="Email" a11y={`Email ${p.name}`} onPress={() => void Linking.openURL(`mailto:${p.email}`)} />} />
          ))}
        </List>
        {r.data ? <Pager total={r.data.total} limit={size} offset={page * size} onOffset={(o) => setPage(Math.floor(o / size))} /> : null}
      </Card>
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------------------------------

export function NotificationsScreen() {
  const n = useLoad(() => request<{ notifications: Notice[]; unread: number }>("GET", "/v1/notifications?limit=50"), []);
  const act = useAction();
  return (
    <Body>
      <ErrorNote error={act.error} />
      {n.data ? (
        <RowWrap style={{ justifyContent: "space-between" }}>
          <T v="h3">{n.data.unread} unread</T>
          <Button small label="Mark all as read" disabled={n.data.unread === 0} onPress={() => void act.run(async () => { await request("POST", "/v1/notifications/read-all", {}); n.reload(); })} />
        </RowWrap>
      ) : null}
      <LoadState l={n} what="notifications" empty="You have no notifications." isEmpty={(d) => d.notifications.length === 0} />
      {n.data?.notifications.map((x) => (
        <Card key={x.id} accent={x.readAt ? undefined : "accent"}>
          <RowWrap>
            <T v="h3">{x.title}</T>
            {x.readAt ? null : <Badge text="new" tone="warn" />}
          </RowWrap>
          <T>{x.body}</T>
          <T v="small">{fmtDate(x.createdAt)}</T>
          {x.readAt ? null : <Button small label="Mark as read" a11y={`Mark "${x.title}" as read`} onPress={() => void act.run(async () => { await request("POST", `/v1/notifications/${x.id}/read`, {}); n.reload(); invalidateQueue(); })} />}
        </Card>
      ))}
    </Body>
  );
}

