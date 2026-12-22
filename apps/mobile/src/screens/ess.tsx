import * as DocumentPicker from "expo-document-picker";
import { useEffect, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Linking, Platform, Pressable, Text, View } from "react-native";
import { can, clocksInOut, type Me } from "../lib/access";
import { download, leaveAmount, readPicked, request, type Announcement, type BalanceLine, type Correction, type DirectoryItem, type LeaveRequest, type Notice, type Overtime, type Payslip, type Task } from "../lib/api";
import { addDays, fmtDate, fmtRange, fmtTime, mins, qs, statusLabel, todayIso } from "../lib/format";
import { currentPlace, placeProblem } from "../lib/geo";
import { go } from "../lib/nav";
import { noticeLink } from "../lib/notice";
import { flagsOf, manilaDay, mapUrl, type Day } from "../lib/ops";
import { Badge, Body, Button, Card, Confirm, DateField, Empty, ErrorNote, FormSheet, Grid, Item, List, LoadState, Note, Pager, RowWrap, Segments, SelectField, statusTone, T, TextField, useAction, useDebounced, useLoad, buzz, IconButton } from "../ui/kit";
import { useDirectoryNames } from "../ui/shared";
import { invalidateQueue } from "../ui/shell";
import { NUM, useTheme } from "../ui/theme";
import { TeamTimeCard } from "./teamtime";
import { RequestApprovers } from "../ui/approvers";
import { AnnouncementsCard, FileTiles, GlanceTiles, HomeHero, isOffsetType, useMyTime, WaitingRow, type Ann } from "./home-parts";
import { MyScheduleCard, MyScheduleChangesCard, ScheduleChangeItem, ScheduleChangeSheet, useScheduleChanges, type ScheduleChange } from "./schedule";
import { TimeChart, type FileKind } from "./timechart";

// Employee self-service: home, leave, payslips, my team, directory, notifications, and (new on the phone) the time clock with overtime
// and punch-correction requests, which the API already offered to every employee (attendance.punch / attendance.request, own scope).

// ---------------------------------------------------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------------------------------------------------

export function HomeScreen({ me }: { me: Me }) {
  // the website's Home (D205, D206, D212, D213): the greeting with its chips, the announcements, then my time (the clock, "File a
  // request" and the tiles); a manager's team time and late arrivals live on the Time clock and My team screens
  const approver = me.isManager || me.permissions.includes("leave.manage");
  const tasks = useLoad(() => (approver ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] as Task[] })), []);
  const notices = useLoad(() => request<{ unread: number }>("GET", "/v1/notifications?unread=true&limit=1"), []);
  const slips = useLoad(() => (can("payslip.read")(me) ? request<{ items: Payslip[] }>("GET", "/v1/me/payslips") : Promise.resolve({ items: [] as Payslip[] })), []);
  const news = useLoad(() => request<{ items: Ann[] }>("GET", "/v1/announcements"), []);
  const t = useMyTime(me);
  const [sheet, setSheet] = useState<null | "ot" | "corr" | "sched">(null);
  // a day pressed on the time chart, and what to file for it (prefilled)
  const [filing, setFiling] = useState<null | { kind: FileKind; date: string; direction: "in" | "out"; minutes: number }>(null);
  const [chartTick, setChartTick] = useState(0);
  const [done, setDone] = useState<string | null>(null);
  const tracks = clocksInOut(me);
  const offset = (t.balances.data?.balances ?? []).find((b) => isOffsetType(b)) ?? null;
  const reloadAll = () => {
    t.reload();
    setChartTick((n) => n + 1);
  };
  const closeSheets = () => {
    setSheet(null);
    setFiling(null);
  };
  const latest = [...(slips.data?.items ?? [])].sort((a, b) => b.payDate.localeCompare(a.payDate))[0];
  const toApprove = approver ? (tasks.data ? tasks.data.tasks.length : null) : null;
  return (
    <Body>
      {/* the greeting and the announcements share one row on a wide screen, as on the website (D213) */}
      <Grid min={480}>
        <HomeHero me={me} unread={notices.data ? notices.data.unread : null} lastPay={latest?.payDate ?? null} toApprove={approver ? toApprove ?? null : null} />
        {news.data && news.data.items.length > 0 ? <AnnouncementsCard items={news.data.items} /> : null}
      </Grid>
      <Note message={done} />
      {me.employee ? (
        <>
          <Grid min={400}>
            {tracks ? <ClockCard employeeId={me.employee.id} compact onPunch={reloadAll} /> : null}
            <FileTiles me={me} balances={t.balances.data?.balances ?? null} onOvertime={() => setSheet("ot")} onFix={() => setSheet("corr")} onSchedule={() => setSheet("sched")} />
          </Grid>
          <GlanceTiles t={t} toApprove={toApprove} tracksTime={tracks} />
          {tracks ? (
            <TimeChart
              employeeId={me.employee.id}
              reloadKey={chartTick}
              ot={t.ot.data?.items ?? []}
              corr={t.corr.data?.items ?? []}
              leave={t.leave.data?.items ?? []}
              offset={offset}
              canRequest={t.canRequest}
              canLeave={t.canLeave}
              onFile={(kind, date, guess) => (kind === "offset" && offset ? go(`/leave?type=${encodeURIComponent(offset.leaveTypeId)}&date=${date}`) : setFiling({ kind, date, ...guess }))}
            />
          ) : null}
          {me.isManager ? <TeamTimeCard me={me} /> : null}
        </>
      ) : toApprove !== null ? (
        <Card title="Waiting for your decision">
          <T v="big" tone={toApprove ? "warn" : undefined}>{toApprove}</T>
          <Button kind="primary" label="Open approvals" onPress={() => go("/approvals")} />
        </Card>
      ) : null}
      {sheet === "ot" || filing?.kind === "ot" ? <OvertimeSheet {...(filing ? { initial: { date: filing.date, minutes: filing.minutes } } : {})} onClose={closeSheets} onDone={() => { closeSheets(); setDone("Your overtime request was sent to your manager."); reloadAll(); }} /> : null}
      {sheet === "corr" || filing?.kind === "corr" ? <CorrectionSheet {...(filing ? { initial: { date: filing.date, direction: filing.direction } } : {})} onClose={closeSheets} onDone={() => { closeSheets(); setDone("Your punch fix was sent to your manager."); reloadAll(); }} /> : null}
      {(sheet === "sched" || filing?.kind === "sched") && me.employee ? <ScheduleChangeSheet employeeId={me.employee.id} {...(filing ? { initialDate: filing.date } : {})} onClose={closeSheets} onDone={() => { closeSheets(); setDone("Schedule change sent for approval. You can follow it on the Time clock screen."); }} /> : null}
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
  location?: { latitude: number; longitude: number; accuracyM: number | null } | null;
  locationStatus?: string | null;
}

export function ClockCard({ employeeId, compact, onPunch }: { employeeId: string; compact?: boolean; onPunch?: () => void }) {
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
    const r = await act.run(async () => {
      // the clock only records a punch with the person's location (D355); without it nothing is sent
      const place = await currentPlace();
      const problem = placeProblem(place);
      if (problem || !("location" in place)) throw new Error(problem ?? "Location is needed to clock in or out.");
      return request<{ direction: string; punchedAt: string; duplicate: boolean }>("POST", "/v1/attendance/punches", { direction: next, deviceId: `mobile-${Platform.OS}`, location: place.location });
    });
    if (r) {
      buzz();
      punches.reload();
      onPunch?.();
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
      <T v="small">The server's time is used, not the phone's. Your location is required: allow it, or the clock in or out is not recorded. A second press within a minute is ignored.</T>
      {!compact && list.length > 0 ? (
        <RowWrap gap={6}>
          {list.map((p) => (
            <Badge key={p.id} tone={p.direction === "in" ? "ok" : "info"} text={`${p.direction} ${fmtTime(p.punchedAt)}`} />
          ))}
          {list.map((p) =>
            p.location ? (
              <Button key={`m${p.id}`} small kind="ghost" icon="location-outline" label={`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)} · map`} onPress={() => void Linking.openURL(mapUrl(p.location!))} />
            ) : p.locationStatus ? (
              <T key={`m${p.id}`} v="small">{`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)}: ${p.locationStatus === "denied" ? "location not allowed" : "location not available"}`}</T>
            ) : null,
          )}
        </RowWrap>
      ) : null}
      {compact ? <Button small kind="ghost" label="My time and requests" onPress={() => go("/time")} /> : null}
    </Card>
  );
}

/** The places of a day's punches (D355): a map button for each located punch, or why there is none. */
function DayPlaces({ punches, worked }: { punches: Punch[]; worked: boolean }) {
  if (punches.length === 0) return worked ? <T v="small">Location not recorded</T> : null;
  return (
    <RowWrap gap={6}>
      {punches.map((p) =>
        p.location ? (
          <Button key={p.id} small kind="ghost" icon="location-outline" label={`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)} · map`} onPress={() => void Linking.openURL(mapUrl(p.location!))} />
        ) : (
          <T key={p.id} v="small">{`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)}: ${p.locationStatus === "denied" ? "location not allowed" : "location not available"}`}</T>
        ),
      )}
    </RowWrap>
  );
}

export function TimeScreen({ me }: { me: Me }) {
  const emp = me.employee;
  // a person who does not clock in and out has no attendance days: no "My days" tab, and none are loaded (D273)
  const tracks = clocksInOut(me);
  const [view, setView] = useState<"days" | "overtime" | "corrections" | "schedule">(tracks ? "days" : "overtime");
  const [from, setFrom] = useState(addDays(todayIso(), -14));
  const to = todayIso();
  const days = useLoad(() => (emp && tracks ? request<{ days: Day[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from, to })}`) : Promise.resolve({ days: [] })), [emp?.id, from, tracks]);
  // where each punch in these dates was made (D355), grouped by Manila date for the day rows
  const placed = useLoad(() => (emp && tracks ? request<{ punches: Punch[] }>("GET", `/v1/attendance/employees/${emp.id}/punches${qs({ from, to })}`).catch(() => ({ punches: [] as Punch[] })) : Promise.resolve({ punches: [] as Punch[] })), [emp?.id, from, tracks]);
  const placesByDay = new Map<string, Punch[]>();
  for (const p of placed.data?.punches ?? []) {
    if (!p.location && !p.locationStatus) continue;
    const k = manilaDay(p.punchedAt);
    placesByDay.set(k, [...(placesByDay.get(k) ?? []), p]);
  }
  const ot = useLoad(() => (emp ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] })), [emp?.id]);
  const corr = useLoad(() => (emp ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`) : Promise.resolve({ items: [] })), [emp?.id]);
  const [sheet, setSheet] = useState<null | "ot" | "corr" | "sched">(null);
  const [cancel, setCancel] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const act = useAction();
  const t = useMyTime(me);
  const canAsk = can("attendance.request")(me);
  const sched = useScheduleChanges(emp?.id, canAsk);
  const [schedTick, setSchedTick] = useState(0);
  if (!emp) return <Body><Empty text="Your account has no employee record, so there is no time clock." /></Body>;
  return (
    <Body>
      <Grid min={400}>
        {tracks ? <ClockCard employeeId={emp.id} onPunch={() => { t.reload(); placed.reload(); days.reload(); }} /> : null}
        <View style={{ gap: 10 }}>
          <FileTiles me={me} title="Requests" balances={t.balances.data?.balances ?? null} onOvertime={() => setSheet("ot")} onFix={() => setSheet("corr")} onSchedule={() => setSheet("sched")} />
          <WaitingRow t={t} />
        </View>
      </Grid>
      <MyScheduleCard employeeId={emp.id} reloadKey={schedTick} />
      <Segments items={[...(tracks ? [{ key: "days" as const, label: "My days" }] : []), { key: "overtime", label: "Overtime" }, { key: "corrections", label: "Corrections" }, ...(canAsk ? [{ key: "schedule" as const, label: "Schedule changes" }] : [])]} value={view} onChange={setView} />
      {view === "schedule" ? <MyScheduleChangesCard data={sched} onChanged={() => { sched.reload(); setSchedTick((n) => n + 1); }} /> : null}
      {view === "days" && tracks ? (
        <Card title="My attendance" right={<Button small kind="ghost" label={from === addDays(todayIso(), -14) ? "Show 60 days" : "Show 14 days"} onPress={() => setFrom(from === addDays(todayIso(), -14) ? addDays(todayIso(), -60) : addDays(todayIso(), -14))} />}>
          <LoadState l={days} what="your days" empty="No attendance days yet." isEmpty={(d) => d.days.length === 0} />
          <List>
            {[...(days.data?.days ?? [])].sort((a, b) => b.workDate.localeCompare(a.workDate)).map((d) => {
              const f = flagsOf(d);
              return <Item key={d.workDate} title={fmtDate(d.workDate)} sub={`Worked ${mins(d.workedMinutes)} of ${mins(d.scheduledMinutes)}${d.restDay ? " · rest day" : ""}${d.locked ? " · locked" : ""}`} lines={[f.length ? f.join(", ") : null]} right={<Badge text={statusLabel(d.status)} tone={statusTone(d.status)} />} extra={<DayPlaces punches={placesByDay.get(d.workDate) ?? []} worked={d.workedMinutes > 0} />} />;
            })}
          </List>
        </Card>
      ) : null}
      {view === "overtime" ? (
        <Card title="My overtime requests">
          <LoadState l={ot} what="overtime requests" empty="No overtime requests." isEmpty={(d) => d.items.length === 0} />
          <List>
            {ot.data?.items.map((o) => (
              <Item key={o.id} title={fmtDate(o.workDate)} sub={`${mins(o.minutes)}${o.reason ? ` · ${o.reason}` : ""}`} extra={<RequestApprovers instanceId={o.workflowInstanceId} status={o.status} label={`overtime on ${fmtDate(o.workDate)}`} />} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={o.status} tone={statusTone(o.status)} />{o.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the overtime request for ${fmtDate(o.workDate)}`} onPress={() => setCancel({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} /> : null}</View>} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "corrections" ? (
        <Card title="My punch corrections">
          <LoadState l={corr} what="corrections" empty="No correction requests." isEmpty={(d) => d.items.length === 0} />
          <List>
            {corr.data?.items.map((x) => (
              <Item key={x.id} title={`${fmtDate(x.workDate)} · time ${x.direction}`} sub={`Set to ${fmtTime(x.correctedAt)} · ${x.reason}`} extra={<RequestApprovers instanceId={x.workflowInstanceId} status={x.status} label={`punch fix on ${fmtDate(x.workDate)}`} />} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={x.status} tone={statusTone(x.status)} />{x.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the correction for ${fmtDate(x.workDate)}`} onPress={() => setCancel({ kind: "corrections", id: x.id, what: `the correction for ${fmtDate(x.workDate)}` })} /> : null}</View>} />
            ))}
          </List>
        </Card>
      ) : null}
      {sheet === "ot" ? <OvertimeSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setView("overtime"); ot.reload(); t.reload(); }} /> : null}
      {sheet === "corr" ? <CorrectionSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setView("corrections"); corr.reload(); t.reload(); }} /> : null}
      {sheet === "sched" ? <ScheduleChangeSheet employeeId={emp.id} onClose={() => setSheet(null)} onDone={() => { setSheet(null); setView("schedule"); sched.reload(); setSchedTick((n) => n + 1); }} /> : null}
      {cancel ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/attendance/${cancel.kind}/${cancel.id}/cancel`, {}))) { setCancel(null); ot.reload(); corr.reload(); } }}>
          {`Cancel ${cancel.what}? It stops waiting for approval.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

function OvertimeSheet({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void; initial?: { date: string; minutes?: number } }) {
  const m0 = initial?.minutes && initial.minutes > 0 ? Math.min(720, initial.minutes) : 60;
  const [f, setF] = useState({ date: initial?.date ?? todayIso(), hours: String(Math.floor(m0 / 60)), minutes: String(m0 % 60), reason: "", creditAs: "pay" });
  const act = useAction();
  const total = Number(f.hours || 0) * 60 + Number(f.minutes || 0);
  // paid, offset, or the person's choice, set by HR per employee (D270)
  const me = useLoad(() => request<Me>("GET", "/v1/me"), []);
  const handling = me.data?.employee?.overtimeHandling ?? "paid";
  const body = () => ({ workDate: f.date, minutes: total, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}), ...(handling === "choice" ? { creditAs: f.creditAs } : {}) });
  return (
    <FormSheet title="Request overtime" submit="Send request" busy={act.busy} error={act.error} disabled={!(total >= 1 && total <= 720)} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/attendance/overtime", body()))) onDone(); }}>
      <DateField label="Date" value={f.date} onChange={(v) => setF({ ...f, date: v })} hint="Up to 31 days ahead" />
      <RowWrap>
        <View style={{ flex: 1 }}><TextField label="Hours" value={f.hours} onChange={(v) => setF({ ...f, hours: v.replace(/\D/g, "") })} keyboard="number-pad" /></View>
        <View style={{ flex: 1 }}><TextField label="Minutes" value={f.minutes} onChange={(v) => setF({ ...f, minutes: v.replace(/\D/g, "") })} keyboard="number-pad" /></View>
      </RowWrap>
      {handling === "choice" ? (
        <SelectField label="Take this overtime as" value={f.creditAs} onChange={(v) => setF({ ...f, creditAs: v })} options={[{ value: "pay", label: "Pay" }, { value: "offset", label: "Offset hours (time off to use later)" }]} />
      ) : handling === "offset" ? (
        <T v="small">Your overtime is not paid: once approved, these hours are added to your offset, to take as time off.</T>
      ) : null}
      <TextField label="Reason (optional)" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} multiline maxLength={500} />
      <T v="small">It goes to your manager's approvals. Up to 12 hours.</T>
    </FormSheet>
  );
}

function CorrectionSheet({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void; initial?: { date: string; direction: "in" | "out" } }) {
  const [f, setF] = useState<{ date: string; direction: string; time: string; reason: string }>({ date: initial?.date ?? todayIso(), direction: initial?.direction ?? "in", time: initial?.direction === "out" ? "17:00" : "08:00", reason: "" });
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

/**
 * "Requests" (the website's request center, D226; it was "Leave"): file leave, overtime, an offset or a punch fix in one place, and follow
 * all of them in one list. /leave?type=… opens it with that leave type chosen (Home's "File offset").
 */
const LEAVE_FILE_TYPES = ["application/pdf", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
const LEAVE_MAX_FILES = 3;
const LEAVE_MAX_BYTES = 3 * 1024 * 1024;
interface LeavePicked {
  uri: string;
  name: string;
  mimeType: string;
  blob?: Blob;
}

export function LeaveScreen({ me, initialType, initialDate }: { me: Me; initialType?: string; initialDate?: string }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const mine = useLoad(() => request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests?employeeId=${me.employee?.id ?? ""}`), [me.employee?.id]);
  const canAtt = can("attendance.request")(me);
  const ot = useLoad(() => (me.employee && canAtt ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: me.employee.id })}`).catch(() => ({ items: [] as Overtime[] })) : Promise.resolve({ items: [] as Overtime[] })), [me.employee?.id]);
  const corr = useLoad(() => (me.employee && canAtt ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: me.employee.id })}`).catch(() => ({ items: [] as Correction[] })) : Promise.resolve({ items: [] as Correction[] })), [me.employee?.id]);
  const sched = useScheduleChanges(me.employee?.id, canAtt);
  const [kind, setKind] = useState<"all" | "leave" | "overtime" | "fix" | "schedule">("all");
  // the newest requests first, 15 at a time, so a long history does not make the screen endless (D296)
  const [allReq, setAllReq] = useState(false);
  const [sheet, setSheet] = useState<null | "ot" | "corr" | "sched">(null);
  const [cancelSched, setCancelSched] = useState<ScheduleChange | null>(null);
  const [cancelAtt, setCancelAtt] = useState<{ kind: "overtime" | "corrections"; id: string; what: string } | null>(null);
  const [typeId, setType] = useState(initialType ?? "");
  const [start, setStart] = useState(initialDate ?? todayIso());
  const [end, setEnd] = useState(initialDate ?? todayIso());
  const [part, setPart] = useState("full");
  const [fromT, setFromT] = useState("08:00");
  const [toT, setToT] = useState("12:00");
  const [reason, setReason] = useState("");
  const [files, setFiles] = useState<LeavePicked[]>([]);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const act = useAction();
  const cancelAct = useAction();
  useEffect(() => {
    if (!typeId && balances.data?.balances[0]) setType(balances.data.balances[0].leaveTypeId);
  }, [balances.data, typeId]);
  // a type counted in hours (D270) is filed from a time to a time by default; whole days stay possible
  const chosen = balances.data?.balances.find((b) => b.leaveTypeId === typeId);
  const inHours = chosen?.unit === "hours";
  useEffect(() => {
    setPart(inHours ? "hours" : "full");
  }, [typeId, inHours]);
  const byTime = inHours && part === "hours";
  // the company decides per type whether a file is asked for, welcome or not taken at all (D322)
  const attach = chosen?.attachment ?? "off";
  useEffect(() => {
    setFiles([]);
    setFileErr(null);
  }, [typeId]);
  async function pickFile() {
    setFileErr(null);
    const res = await DocumentPicker.getDocumentAsync({ type: LEAVE_FILE_TYPES, copyToCacheDirectory: true });
    const a = !res.canceled ? res.assets[0] : undefined;
    if (!a) return;
    if (files.length >= LEAVE_MAX_FILES) return setFileErr(`At most ${LEAVE_MAX_FILES} files.`);
    if ((a.size ?? 0) > LEAVE_MAX_BYTES) return setFileErr(`"${a.name}" is over 3 MB.`);
    setFiles((prev) => [...prev, { uri: a.uri, name: a.name, mimeType: a.mimeType ?? "application/octet-stream", ...(a.file ? { blob: a.file } : {}) }]);
  }
  if (!me.employee) return <Body><Empty text="Your account has no employee record, so you cannot request leave." /></Body>;
  async function submit() {
    if (attach === "required" && !chosen?.attachmentAfter && files.length === 0) return setFileErr(`${chosen?.name ?? "This leave"} needs a supporting file. Tap "Attach a file".`);
    const when = byTime ? { startDate: start, endDate: start, startTime: fromT, endTime: toT } : { startDate: start, endDate: end, ...(part !== "full" ? { dayPart: part } : {}) };
    const r = await act.run(async () => {
      const attachments = attach === "off" ? [] : await Promise.all(files.map(async (f) => ({ filename: f.name, contentType: f.mimeType, contentBase64: await readPicked({ uri: f.uri, ...(f.blob ? { file: f.blob } : {}) }, "base64") })));
      return request<LeaveRequest>("POST", "/v1/leave/requests", { leaveTypeId: typeId, ...when, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(attachments.length ? { attachments } : {}) });
    });
    if (r && typeof r === "object") {
      act.clear();
      setFiles([]);
      const span = r.startTime && r.endTime ? `${fmtRange(r.startDate, r.endDate)}, ${r.startTime} to ${r.endTime}` : fmtRange(r.startDate, r.endDate);
      setDone(`Your request for ${leaveAmount(r.days, r.unit)} (${span}) was sent to your manager.`);
      setReason("");
      mine.reload();
      balances.reload();
    }
  }
  const [done, setDone] = useState<string | null>(null);
  return (
    <Body>
      <FileTiles me={me} balances={balances.data?.balances ?? null} onOvertime={() => setSheet("ot")} onFix={() => setSheet("corr")} onSchedule={() => setSheet("sched")} leaveHere={() => setDone(null)} />
      <Card title="Request leave">
        <SelectField label="Type of leave" value={typeId} onChange={setType} options={(balances.data?.balances ?? []).map((b) => ({ value: b.leaveTypeId, label: `${b.name} (${leaveAmount(b.available, b.unit)} available)` }))} />
        <SelectField
          label="How much"
          hint={inHours ? "This leave is counted in hours. Whole days count each day's shift hours." : "Half days only apply to a single day, where the leave type allows them"}
          value={part}
          onChange={setPart}
          options={[...(inHours ? [{ value: "hours", label: "Some hours (from a time to a time)" }] : []), { value: "full", label: "Whole days" }, { value: "am", label: "Morning only" }, { value: "pm", label: "Afternoon only" }]}
        />
        {byTime ? (
          <>
            <DateField label="Date" value={start} onChange={(v) => { setStart(v); setEnd(v); }} />
            <RowWrap>
              <View style={{ flex: 1 }}><DateField label="From" mode="time" value={fromT} onChange={setFromT} /></View>
              <View style={{ flex: 1 }}><DateField label="To" mode="time" value={toT} onChange={setToT} /></View>
            </RowWrap>
          </>
        ) : (
          <>
            <DateField label="From" value={start} onChange={(v) => { setStart(v); if (v > end) setEnd(v); }} />
            <DateField label="To" value={end} onChange={setEnd} />
          </>
        )}
        <TextField label="Reason (optional)" value={reason} onChange={setReason} multiline maxLength={500} />
        {attach !== "off" ? (
          <View style={{ gap: 6 }}>
            <T v="small">{attach !== "required" ? "Supporting file (optional)" : chosen?.attachmentAfter ? `Supporting file (needed if more than ${Number(chosen.attachmentAfter)} ${inHours ? "hours" : "days"})` : "Supporting file (needed for this leave)"}</T>
            {files.map((f, i) => (
              <RowWrap key={`${f.name}-${i}`}>
                <View style={{ flex: 1 }}><T>{f.name}</T></View>
                <Button small label="Remove" a11y={`Remove ${f.name}`} onPress={() => setFiles((prev) => prev.filter((_, j) => j !== i))} />
              </RowWrap>
            ))}
            {files.length < LEAVE_MAX_FILES ? <Button small label="Attach a file" a11y="Attach a supporting file" onPress={() => void pickFile()} /> : null}
            <T v="muted">PDF, PNG, JPEG or Word, up to 3 MB each. Your manager and HR can open them.</T>
            <ErrorNote error={fileErr} />
          </View>
        ) : null}
        <ErrorNote error={act.error} />
        <Note message={done} />
        <Button kind="primary" label={act.busy ? "Sending…" : "Send request"} busy={act.busy} disabled={!typeId} onPress={() => void submit()} />
      </Card>
      <Card title="My requests">
        {canAtt ? <Segments items={[{ key: "all", label: "All" }, { key: "leave", label: "Leave" }, { key: "overtime", label: "Overtime" }, { key: "fix", label: "Punch fix" }, { key: "schedule", label: "Schedule" }]} value={kind} onChange={setKind} /> : null}
        <LoadState l={mine} what="requests" />
        {(() => {
          const rows = [
            ...(kind === "all" || kind === "leave" ? (mine.data?.items ?? []).map((r) => ({ key: `l${r.id}`, date: r.startDate, node: <Item key={`l${r.id}`} title={fmtRange(r.startDate, r.endDate)} sub={`Leave · ${r.leaveType} · ${r.startTime && r.endTime ? `${r.startTime} to ${r.endTime} · ` : ""}${leaveAmount(r.days, r.unit)}`} extra={<RequestApprovers instanceId={r.workflowInstanceId} status={r.status} label={`leave, ${fmtRange(r.startDate, r.endDate)}`} />} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={r.status} tone={statusTone(r.status)} />{r.status === "pending" || r.status === "approved" ? <IconButton icon="close-circle-outline" label={`Cancel the request for ${fmtRange(r.startDate, r.endDate)}`} onPress={() => setCancelling(r)} /> : null}</View>} /> })) : []),
            ...(kind === "all" || kind === "overtime" ? (ot.data?.items ?? []).map((o) => ({ key: `o${o.id}`, date: o.workDate, node: <Item key={`o${o.id}`} title={fmtDate(o.workDate)} sub={`Overtime · ${mins(o.minutes)}${o.creditAs === "offset" ? " · as offset" : ""}${o.reason ? ` · ${o.reason}` : ""}`} extra={<RequestApprovers instanceId={o.workflowInstanceId} status={o.status} label={`overtime on ${fmtDate(o.workDate)}`} />} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={o.status} tone={statusTone(o.status)} />{o.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the overtime request for ${fmtDate(o.workDate)}`} onPress={() => setCancelAtt({ kind: "overtime", id: o.id, what: `the overtime request for ${fmtDate(o.workDate)}` })} /> : null}</View>} /> })) : []),
            ...(kind === "all" || kind === "fix" ? (corr.data?.items ?? []).map((x) => ({ key: `c${x.id}`, date: x.workDate, node: <Item key={`c${x.id}`} title={`${fmtDate(x.workDate)} · time ${x.direction}`} sub={`Punch fix · set to ${fmtTime(x.correctedAt)} · ${x.reason}`} extra={<RequestApprovers instanceId={x.workflowInstanceId} status={x.status} label={`punch fix on ${fmtDate(x.workDate)}`} />} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={x.status} tone={statusTone(x.status)} />{x.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel the correction for ${fmtDate(x.workDate)}`} onPress={() => setCancelAtt({ kind: "corrections", id: x.id, what: `the correction for ${fmtDate(x.workDate)}` })} /> : null}</View>} /> })) : []),
            ...(kind === "all" || kind === "schedule" ? (sched.data?.items ?? []).map((x) => ({ key: `s${x.id}`, date: x.kind === "regular" ? x.effectiveFrom : x.days[0]?.date ?? x.effectiveFrom, node: <ScheduleChangeItem key={`s${x.id}`} c={x} shifts={sched.data!.shifts} onCancel={() => setCancelSched(x)} /> })) : []),
          ].sort((p, q) => q.date.localeCompare(p.date));
          if (mine.data && rows.length === 0) return <Empty text="You have no requests of this kind yet." />;
          const shown = allReq ? rows : rows.slice(0, 15);
          return (
            <>
              <List>{shown.map((r) => r.node)}</List>
              {rows.length > 15 ? <Button small kind="ghost" label={allReq ? "Show fewer" : `Show all ${rows.length}`} onPress={() => setAllReq((x) => !x)} /> : null}
            </>
          );
        })()}
      </Card>
      {sheet === "ot" ? <OvertimeSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setDone("Your overtime request was sent to your manager."); ot.reload(); }} /> : null}
      {sheet === "corr" ? <CorrectionSheet onClose={() => setSheet(null)} onDone={() => { setSheet(null); setDone("Your punch fix was sent to your manager."); corr.reload(); }} /> : null}
      {sheet === "sched" ? <ScheduleChangeSheet employeeId={me.employee.id} onClose={() => setSheet(null)} onDone={() => { setSheet(null); setDone("Schedule change sent for approval."); sched.reload(); }} /> : null}
      {cancelSched ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={cancelAct.busy} error={cancelAct.error} onCancel={() => setCancelSched(null)} onConfirm={async () => { if (await cancelAct.run(() => request("POST", `/v1/attendance/schedule-changes/${cancelSched.id}/cancel`, {}))) { setCancelSched(null); setDone("The request was cancelled."); sched.reload(); } }}>
          Cancel the schedule change you asked for? It stops waiting for approval.
        </Confirm>
      ) : null}
      {cancelAtt ? (
        <Confirm title="Cancel this request?" confirmLabel="Cancel the request" busy={cancelAct.busy} error={cancelAct.error} onCancel={() => setCancelAtt(null)} onConfirm={async () => { if (await cancelAct.run(() => request("POST", `/v1/attendance/${cancelAtt.kind}/${cancelAtt.id}/cancel`, {}))) { setCancelAtt(null); setDone("The request was cancelled."); ot.reload(); corr.reload(); } }}>
          {`Cancel ${cancelAtt.what}? It stops waiting for approval.`}
        </Confirm>
      ) : null}
      {cancelling ? (
        <Confirm title="Cancel this leave?" confirmLabel="Cancel the request" busy={cancelAct.busy} error={cancelAct.error} onCancel={() => setCancelling(null)} onConfirm={async () => { if (await cancelAct.run(() => request("POST", `/v1/leave/requests/${cancelling.id}/cancel`, {}))) { setCancelling(null); setDone("The request was cancelled."); mine.reload(); balances.reload(); } }}>
          {`${cancelling.leaveType}, ${fmtRange(cancelling.startDate, cancelling.endDate)}. The ${cancelling.unit === "hours" ? "hours go" : "days go"} back to your balance.`}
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
      <T v="muted">The PDF has a password: your employee number, a dash, and your birth month and day as four digits (for example EMP-000123-0714).</T>
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      <Card title="My payslips">
        <LoadState l={slips} what="payslips" empty="You have no payslips yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {slips.data?.items.map((p) => (
            <Item key={p.id} title={`Pay date ${fmtDate(p.payDate)}`} sub={fmtRange(p.periodStart, p.periodEnd)} right={<IconButton icon="download-outline" label={`Download the payslip for ${fmtDate(p.payDate)}`} onPress={() => void act.run(() => download(`/v1/me/payslips/${p.id}/download`, `payslip-${p.payDate}.pdf`), `Your payslip for ${fmtDate(p.payDate)} is ready.`)} busy={act.busy} />} />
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
            <Item key={p.id} title={p.name} sub={[p.position, p.department].filter(Boolean).join(" · ")} lines={[p.manager ? `Manager: ${p.manager}` : null]} right={<IconButton icon="mail-outline" label={`Email ${p.name}`} onPress={() => void Linking.openURL(`mailto:${p.email}`)} />} />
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
  const { c } = useTheme();
  async function openNotice(x: Notice, link: string) {
    if (!x.readAt) {
      try {
        await request("POST", `/v1/notifications/${x.id}/read`, {});
      } catch {
        /* still open it; the list catches up when it is next loaded */
      }
      invalidateQueue();
      n.reload();
    }
    go(link);
  }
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
      {n.data?.notifications.map((x) => {
        const link = noticeLink(x);
        const card = (
          <Card accent={x.readAt ? undefined : "accent"}>
            <RowWrap>
              <T v="h3">{x.title}</T>
              {x.readAt ? null : <Badge text="new" tone="warn" />}
            </RowWrap>
            <T>{x.body}</T>
            <RowWrap style={{ justifyContent: "space-between", alignItems: "center" }}>
              <T v="small">{fmtDate(x.createdAt)}</T>
              <RowWrap style={{ alignItems: "center" }}>
                {x.readAt ? null : <IconButton icon="checkmark-done-outline" label={`Mark "${x.title}" as read`} onPress={() => void act.run(async () => { await request("POST", `/v1/notifications/${x.id}/read`, {}); n.reload(); invalidateQueue(); })} />}
                {link ? <Ionicons name="chevron-forward" size={18} color={c.muted} /> : null}
              </RowWrap>
            </RowWrap>
          </Card>
        );
        // D301: tapping a notice marks it read and opens what it is about
        return link ? (
          <Pressable
            key={x.id}
            accessibilityRole="link"
            accessibilityLabel={`${x.title}. Open`}
            onPress={() => void openNotice(x, link)}
            style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
          >
            {card}
          </Pressable>
        ) : (
          <View key={x.id}>{card}</View>
        );
      })}
    </Body>
  );
}

