import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { leaveAmount, request, type BalanceLine, type Correction, type LeaveRequest, type Overtime } from "../lib/api";
import { addDays, fmtDate, fmtTime, mins, qs, todayIso } from "../lib/format";
import type { Day } from "../lib/ops";
import { Badge, Button, Card, LoadState, RowWrap, Sheet, T, toneColors, useLoad, type Tone } from "../ui/kit";
import { NUM, useLayout, useTheme, type Palette } from "../ui/theme";
import { isOffsetType } from "./home-parts";

// The website's "Time in and time out" chart (apps/web/src/mytime.tsx TimeTimeline) on the phone: the last 14 days as rows on one
// clock-hour scale (worked time, late minutes before the time in, approved overtime at the end, an open day up to now, leave or rest days
// as a word). A phone has no hover, so pressing a day opens what the website shows on hover, with the things to file for that day.

const DAYS_SHOWN = 14;
type WebState = PressableStateCallbackType & { hovered?: boolean };

interface RawPunch {
  direction: string;
  punchedAt: string;
}
export interface PunchDay {
  date: string;
  timeIn: string | null;
  timeOut: string | null;
  inMin: number | null;
  outMin: number | null;
}
export type FileKind = "corr" | "ot" | "offset" | "sched";

const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Manila" });
const manilaMinutes = (iso: string) => {
  const [h = "0", m = "0"] = timeFmt.format(new Date(iso)).split(":");
  return (Number(h) % 24) * 60 + Number(m);
};
const weekday = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const dayMonth = (iso: string) => new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const hm = (n: number) => (n === 0 ? "0h 00m" : mins(n));
const trimNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));

/** One row per date (first time in, last time out after it), oldest first; the same rule as the website. */
function punchDays(punches: RawPunch[], from: string, to: string): PunchDay[] {
  const byDate = new Map<string, RawPunch[]>();
  for (const p of punches) {
    const d = dateFmt.format(new Date(p.punchedAt));
    byDate.set(d, [...(byDate.get(d) ?? []), p]);
  }
  const out: PunchDay[] = [];
  for (let date = from; date <= to && out.length < 400; date = addDays(date, 1)) {
    const list = [...(byDate.get(date) ?? [])].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
    const firstIn = list.find((p) => p.direction === "in") ?? null;
    const lastOut = firstIn ? ([...list].reverse().find((p) => p.direction === "out" && p.punchedAt > firstIn.punchedAt) ?? null) : null;
    out.push({ date, timeIn: firstIn?.punchedAt ?? null, timeOut: lastOut?.punchedAt ?? null, inMin: firstIn ? manilaMinutes(firstIn.punchedAt) : null, outMin: lastOut ? manilaMinutes(lastOut.punchedAt) : null });
  }
  return out;
}

/** The hours shown: the punches plus an hour either side, on even hours, at least 8 hours; 6 AM to 8 PM with no data. */
function hourRange(days: PunchDay[]): { start: number; end: number } {
  const all = days.flatMap((d) => [d.inMin, d.outMin]).filter((m): m is number => m !== null);
  if (all.length === 0) return { start: 6, end: 20 };
  let start = Math.max(0, Math.floor((Math.min(...all) - 60) / 120) * 2);
  let end = Math.min(24, Math.ceil((Math.max(...all) + 60) / 120) * 2);
  while (end - start < 8) {
    if (start > 0) start -= 2;
    if (end - start < 8 && end < 24) end += 2;
  }
  return { start, end };
}

/** One word for a day, with a colour (the website's dayState). */
function dayState(r: PunchDay, d: Day | undefined, today: string): { label: string; tone: Tone } {
  if (r.timeIn && !r.timeOut) return r.date === today ? { label: "Clocked in", tone: "ok" } : { label: "No time out", tone: "warn" };
  if (d?.status === "leave") return { label: "On leave", tone: "info" };
  if (d?.status === "holiday") return { label: "Holiday", tone: "info" };
  if (d?.restDay || d?.status === "restday") return r.timeIn ? { label: "Rest day, worked", tone: "warn" } : { label: "Rest day", tone: "muted" };
  if (d?.status === "absent") return { label: "Absent", tone: "danger" };
  if (d && d.lateMinutes > 0) return { label: `Late ${mins(d.lateMinutes)}`, tone: "danger" };
  if (d && d.undertimeMinutes > 0) return { label: `Undertime ${mins(d.undertimeMinutes)}`, tone: "danger" };
  if (d && d.otMinutesApproved > 0) return { label: `OT ${mins(d.otMinutesApproved)}`, tone: "warn" };
  if (r.timeIn) return { label: "Present", tone: "ok" };
  return { label: "No punches", tone: "muted" };
}

type Filed = "pending" | "approved" | "rejected";
interface DayFiled { state: Filed; items: Array<{ what: string; status: Filed }> }
const FILED_WORD: Record<Filed, string> = { pending: "Waiting", approved: "Approved", rejected: "Rejected" };
const FILED_TONE: Record<Filed, Tone> = { pending: "warn", approved: "ok", rejected: "danger" };

/** What was filed for each day: something waiting wins over an approval, an approval over a rejection; cancelled ones do not count. */
function filedByDay(rows: PunchDay[], ot: Overtime[], corr: Correction[], leave: LeaveRequest[]): Map<string, DayFiled> {
  const rank: Record<Filed, number> = { pending: 3, approved: 2, rejected: 1 };
  const out = new Map<string, DayFiled>();
  const note = (date: string, status: string, what: string) => {
    if (status !== "pending" && status !== "approved" && status !== "rejected") return;
    const cur = out.get(date) ?? { state: status, items: [] };
    if (rank[status] > rank[cur.state]) cur.state = status;
    cur.items.push({ what, status });
    out.set(date, cur);
  };
  for (const o of ot) note(o.workDate, o.status, o.minutes ? `Overtime ${mins(o.minutes)}` : "Overtime");
  for (const c of corr) note(c.workDate, c.status, `Punch fix: time ${c.direction}${c.correctedAt ? ` ${fmtTime(c.correctedAt)}` : ""}`);
  for (const r of rows) for (const l of leave) if (l.startDate <= r.date && r.date <= l.endDate) note(r.date, l.status, `${l.leaveType || "Leave"}${l.dayPart && l.dayPart !== "full" ? " (half day)" : ""}`);
  return out;
}

const COLORS = (c: Palette) => ({
  work: c.accent,
  late: c.danger,
  ot: c.mode === "dark" ? "#FBBF24" : "#D97706",
  open: c.ok,
  missing: c.warnSoft,
  missingEdge: c.warn,
  grid: c.border,
});

export function TimeChart({ employeeId, today = todayIso(), reloadKey = 0, ot, corr, leave, offset, canRequest, canLeave, onFile }: {
  employeeId: string;
  today?: string;
  reloadKey?: number;
  ot: Overtime[];
  corr: Correction[];
  leave: LeaveRequest[];
  offset: BalanceLine | null;
  canRequest: boolean;
  canLeave: boolean;
  onFile: (kind: FileKind, date: string, guess: { direction: "in" | "out"; minutes: number }) => void;
}) {
  const { c } = useTheme();
  const { wide } = useLayout();
  const from = addDays(today, -(DAYS_SHOWN - 1));
  const punches = useLoad(() => request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${employeeId}/punches${qs({ from, to: today })}`), [employeeId, from, today, reloadKey]);
  const days = useLoad(() => request<{ days: Day[] }>("GET", `/v1/attendance/employees/${employeeId}/days${qs({ from, to: today })}`).catch(() => ({ days: [] as Day[] })), [employeeId, from, today, reloadKey]);
  const [nowMin, setNowMin] = useState(() => manilaMinutes(new Date().toISOString()));
  useEffect(() => {
    const t = setInterval(() => setNowMin(manilaMinutes(new Date().toISOString())), 60_000);
    return () => clearInterval(t);
  }, []);
  const [picked, setPicked] = useState<PunchDay | null>(null);

  const rows = punchDays(punches.data?.punches ?? [], from, today);
  const dayMap = new Map((days.data?.days ?? []).map((d) => [d.workDate, d]));
  const filed = filedByDay(rows, ot, corr, leave);
  const canFile = canRequest || canLeave;
  const range = hourRange(rows.map((r) => (r.date === today && r.inMin !== null && r.outMin === null ? { ...r, outMin: nowMin } : r)));
  const step = range.end - range.start > 12 ? (wide ? 3 : 4) : 2;
  const ticks: number[] = [];
  for (let h = range.start; h < range.end + step; h += step) ticks.push(h);
  const start = ticks[0]! * 60;
  const end = ticks[ticks.length - 1]! * 60;
  const pct = (min: number) => ((Math.max(start, Math.min(end, min)) - start) / (end - start)) * 100;
  const K = COLORS(c);
  const DAY_W = wide ? 66 : 50;
  const TOTAL_W = wide ? 92 : 58;
  const FILE_W = canFile ? 34 : 0;

  return (
    <Card title="Time in and time out" right={<T v="small">Last {DAYS_SHOWN} days, Manila time</T>}>
      <RowWrap gap={12}>
        <Legend color={K.work} label="Worked" />
        <Legend color={K.ot} label="Overtime" />
        <Legend color={K.late} label="Late" />
        <Legend color={K.missing} edge={K.missingEdge} label="No time out" />
        {canFile ? (
          <>
            <Legend dot={toneColors(c, "warn").fg} label="Filed, waiting" />
            <Legend dot={toneColors(c, "ok").fg} label="Approved" />
            <Legend dot={toneColors(c, "danger").fg} label="Rejected" />
          </>
        ) : null}
      </RowWrap>
      <LoadState l={punches} what="your punches" />
      {punches.data ? (
        <View accessibilityLabel={`Time in and time out for the last ${rows.length} days, newest first`}>
          {/* the hour scale */}
          <View style={{ flexDirection: "row", alignItems: "flex-end", height: 18 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={{ width: DAY_W }} />
            <View style={{ flex: 1, height: 18 }}>
              {ticks.map((h, i) => (
                <Text key={h} style={{ position: "absolute", left: `${pct(h * 60)}%`, transform: [{ translateX: i === 0 ? 0 : i === ticks.length - 1 ? -34 : -17 }], width: 34, textAlign: i === 0 ? "left" : i === ticks.length - 1 ? "right" : "center", color: c.muted, fontSize: 10.5, ...NUM }}>
                  {`${h % 12 || 12}${h % 24 < 12 ? "a" : "p"}`}
                </Text>
              ))}
            </View>
            <View style={{ width: TOTAL_W + FILE_W }} />
          </View>
          {[...rows].reverse().map((r) => {
            const d = dayMap.get(r.date);
            const isToday = r.date === today;
            const st = dayState(r, d, today);
            const late = d?.lateMinutes ?? 0;
            const otMin = d?.otMinutesApproved ?? 0;
            const worked = r.inMin !== null && r.outMin !== null ? Math.max(0, r.outMin - r.inMin) : isToday && r.inMin !== null ? Math.max(0, nowMin - r.inMin) : null;
            const f = filed.get(r.date);
            const tag = !r.timeIn ? st.label : null;
            const label = `${weekday(r.date)} ${fmtDate(r.date)}: ${r.timeIn ? `in ${fmtTime(r.timeIn)}` : "no time in"}${r.timeOut ? `, out ${fmtTime(r.timeOut)}` : r.timeIn ? (isToday ? ", still in" : ", no time out") : ""}. ${st.label}.${f ? ` ${FILED_WORD[f.state]} request.` : ""}`;
            const bar = (left: number, right: number, color: string, extra?: object) => <View style={{ position: "absolute", top: 5, height: 14, borderRadius: 3, left: `${left}%`, width: `${Math.max(0.8, right - left)}%`, backgroundColor: color, ...extra }} />;
            return (
              <Pressable
                key={r.date}
                onPress={() => setPicked(r)}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityHint="Shows the day and what you can file for it"
                style={(s: WebState) => ({ flexDirection: "row", alignItems: "center", minHeight: 40, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: s.pressed || s.hovered ? c.surface2 : isToday ? c.accentSoft : "transparent", borderRadius: isToday ? 6 : 0 })}
              >
                <View style={{ width: DAY_W, paddingLeft: 4 }}>
                  <Text style={{ color: c.text, fontSize: 12.5, fontWeight: isToday ? "800" : "600", ...NUM }}>{dayMonth(r.date)}</Text>
                  <Text style={{ color: c.muted, fontSize: 10.5 }}>{isToday ? "Today" : weekday(r.date)}</Text>
                </View>
                <View style={{ flex: 1, height: 24 }}>
                  {ticks.map((h) => (
                    <View key={h} style={{ position: "absolute", top: 0, bottom: 0, width: 1, left: `${pct(h * 60)}%`, backgroundColor: K.grid }} />
                  ))}
                  {r.inMin !== null && r.outMin !== null ? (
                    <>
                      {late > 0 ? bar(pct(r.inMin - late), pct(r.inMin), K.late) : null}
                      {bar(pct(r.inMin), pct(r.outMin), K.work)}
                      {otMin > 0 ? bar(pct(r.outMin - otMin), pct(r.outMin), K.ot) : null}
                    </>
                  ) : r.inMin !== null ? (
                    isToday ? bar(pct(r.inMin), pct(nowMin), K.open) : bar(pct(r.inMin), pct(r.inMin + 120), K.missing, { borderWidth: 1, borderStyle: "dashed", borderColor: K.missingEdge })
                  ) : null}
                  {tag ? (
                    <View style={{ position: "absolute", top: 3, bottom: 3, left: 0, right: 0, alignItems: "center", justifyContent: "center" }}>
                      <View style={{ backgroundColor: toneColors(c, st.tone).bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 }}>
                        <Text style={{ color: toneColors(c, st.tone).fg, fontSize: 11, fontWeight: "600" }}>{tag}</Text>
                      </View>
                    </View>
                  ) : null}
                </View>
                <View style={{ width: TOTAL_W, alignItems: "flex-end", paddingRight: 4 }}>
                  <Text style={{ color: c.text, fontSize: 12.5, fontWeight: "700", ...NUM }}>{worked !== null ? hm(worked) : "—"}</Text>
                  {r.timeIn && wide ? (
                    <Text numberOfLines={1} style={{ color: toneColors(c, st.tone).fg, fontSize: 10.5 }}>
                      {st.label}
                    </Text>
                  ) : r.timeIn && st.tone !== "ok" ? (
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: toneColors(c, st.tone).fg }} />
                  ) : null}
                </View>
                {canFile ? (
                  <View style={{ width: FILE_W, alignItems: "center" }}>
                    <View style={{ width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: f ? toneColors(c, FILED_TONE[f.state]).bg : c.surface2, borderWidth: 1, borderColor: f ? toneColors(c, FILED_TONE[f.state]).fg : c.border }}>
                      <Ionicons name={f ? (f.state === "approved" ? "checkmark" : f.state === "rejected" ? "close" : "hourglass-outline") : "add"} size={14} color={f ? toneColors(c, FILED_TONE[f.state]).fg : c.muted} />
                    </View>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {picked ? (
        <DaySheet
          r={picked}
          d={dayMap.get(picked.date)}
          today={today}
          nowMin={nowMin}
          f={filed.get(picked.date)}
          offset={canLeave ? offset : null}
          canRequest={canRequest}
          onClose={() => setPicked(null)}
          onFile={(kind) => {
            const r = picked;
            setPicked(null);
            const d = dayMap.get(r.date);
            onFile(kind, r.date, { direction: r.timeIn && !r.timeOut ? "out" : "in", minutes: Math.max(0, (d?.otMinutesAvailable ?? 0) - (d?.otMinutesApproved ?? 0)) });
          }}
        />
      ) : null}
    </Card>
  );
}

function Legend({ color, edge, dot, label }: { color?: string; edge?: string; dot?: string; label: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {dot ? <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: dot }} /> : <View style={{ width: 14, height: 9, borderRadius: 2, backgroundColor: color, ...(edge ? { borderWidth: 1, borderStyle: "dashed" as const, borderColor: edge } : {}) }} />}
      <Text style={{ color: c.muted, fontSize: 11.5 }}>{label}</Text>
    </View>
  );
}

/** A pressed day: what the website shows on hover, then what to file for it. */
function DaySheet({ r, d, today, nowMin, f, offset, canRequest, onClose, onFile }: {
  r: PunchDay; d: Day | undefined; today: string; nowMin: number; f: DayFiled | undefined; offset: BalanceLine | null; canRequest: boolean;
  onClose: () => void; onFile: (kind: FileKind) => void;
}) {
  const { c } = useTheme();
  const isToday = r.date === today;
  const st = dayState(r, d, today);
  const worked = r.inMin !== null && r.outMin !== null ? Math.max(0, r.outMin - r.inMin) : isToday && r.inMin !== null ? Math.max(0, nowMin - r.inMin) : null;
  const extra = Math.max(0, (d?.otMinutesAvailable ?? 0) - (d?.otMinutesApproved ?? 0));
  const offsetLeft = offset ? Number(offset.available || 0) : 0;
  const facts: Array<[string, string]> = [
    ["Time in", r.timeIn ? fmtTime(r.timeIn) : "—"],
    ["Time out", r.timeOut ? fmtTime(r.timeOut) : r.timeIn ? (isToday ? "still in" : "missing") : "—"],
    ["Worked", worked !== null ? hm(worked) : "—"],
    ...((d?.lateMinutes ?? 0) > 0 ? [["Late", mins(d!.lateMinutes)] as [string, string]] : []),
    ...((d?.otMinutesApproved ?? 0) > 0 ? [["Overtime", mins(d!.otMinutesApproved)] as [string, string]] : []),
  ];
  return (
    <Sheet title={`${weekday(r.date)} ${fmtDate(r.date)}${isToday ? " · today" : ""}`} onClose={onClose}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Badge text={st.label} tone={st.tone} />
      </View>
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, overflow: "hidden" }}>
        {facts.map(([k, v], i) => (
          <View key={k} style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
            <Text style={{ color: c.muted, fontSize: 14 }}>{k}</Text>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: "700", ...NUM }}>{v}</Text>
          </View>
        ))}
      </View>
      {f ? (
        <View style={{ gap: 6 }}>
          <T v="muted">Filed for this day</T>
          {f.items.map((it, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <T style={{ flex: 1 }}>{it.what}</T>
              <Badge text={FILED_WORD[it.status]} tone={FILED_TONE[it.status]} />
            </View>
          ))}
        </View>
      ) : null}
      <T v="h3">File for this day</T>
      {canRequest ? <Button icon="create-outline" label={!r.timeIn ? "Fix a punch: add the missing time in" : !r.timeOut && !isToday ? "Fix a punch: add the missing time out" : "Fix a punch: correct a time in or out"} onPress={() => onFile("corr")} /> : null}
      {canRequest ? <Button icon="time-outline" label={extra > 0 ? `Overtime: ${mins(extra)} past your shift` : "Overtime: hours past your shift"} onPress={() => onFile("ot")} /> : null}
      {offset ? (
        <Button
          icon="swap-horizontal"
          label={offsetLeft > 0 ? `Offset: ${offset.unit === "hours" ? "take time off" : "take this day off"} (${leaveAmount(offsetLeft, offset.unit)} to use)` : `Offset: no ${offset.unit === "hours" ? "hours" : "days"} to use`}
          disabled={offsetLeft <= 0}
          onPress={() => onFile("offset")}
        />
      ) : null}
      {canRequest && r.date >= addDays(today, -7) ? <Button icon="calendar-outline" label="Change my schedule for this day" onPress={() => onFile("sched")} /> : null}
      <Button kind="ghost" label="Close" onPress={onClose} />
    </Sheet>
  );
}

