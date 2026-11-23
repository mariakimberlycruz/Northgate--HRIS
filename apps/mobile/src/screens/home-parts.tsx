import { Ionicons } from "@expo/vector-icons";
import { useId } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { can, type Me } from "../lib/access";
import { leaveAmount, request, type Announcement, type BalanceLine, type Correction, type LeaveRequest, type Overtime } from "../lib/api";
import { addDays, fmtDate, mins, qs, todayIso } from "../lib/format";
import { go } from "../lib/nav";
import { Card, RowWrap, T, toneColors, useLoad, type Tone } from "../ui/kit";
import { NUM, useLayout, useTheme } from "../ui/theme";

// The website's Home (apps/web/src/pages.tsx HomePage and mytime.tsx MyTimeDashboard) on the phone: the greeting banner with its
// "at a glance" chips, the announcements (a birthday greeting gets its own look), "File a request" tiles and the "My time at a glance"
// tiles. Same data, same words; drawn with React Native views so it works on iOS, Android and the web build.

type Icon = keyof typeof Ionicons.glyphMap;
type WebState = PressableStateCallbackType & { hovered?: boolean };

// the type HR marked as earned from overtime (D270); servers before it only have the name to go by
export const isOffsetType = (t: { name: string; code?: string; earnedFromOvertime?: boolean }): boolean => t.earnedFromOvertime === true || /\boffset\b|\bcto\b|compensatory|time off in lieu|\btoil\b/i.test(`${t.name} ${t.code ?? ""}`);
const isPending = (s: string) => s === "pending" || s === "submitted";
const trimNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));
const mondayOf = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
const LEAVE_TONES: Tone[] = ["info", "ok", "accent", "warn", "danger"];

// ---------------------------------------------------------------------------------------------------------------------
// The greeting banner
// ---------------------------------------------------------------------------------------------------------------------

export function HomeHero({ me, unread, lastPay, toApprove }: { me: Me; unread: number | null; lastPay: string | null; toApprove: number | null }) {
  const { wide } = useLayout();
  // each banner its own gradient name: two of the same id on a web page (after a theme switch) left the banner without its colour
  const gid = `hero${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Manila" }).format(now));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const longDate = new Intl.DateTimeFormat("en-PH", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Manila" }).format(now);
  const sub = me.employee ? `${me.employee.position ? `${me.employee.position} · ` : ""}${me.employee.department ?? "no department yet"}` : "Your account has no employee record, so leave and payslips are not available.";
  return (
    <View accessibilityLabel="Welcome" style={{ backgroundColor: "#1E3A8A", borderRadius: 16, overflow: "hidden", padding: wide ? 24 : 18, gap: 6, minHeight: wide ? 200 : undefined, justifyContent: "space-between", shadowColor: "#0F172A", shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 4 }}>
      {/* the same deep navy to blue as the website's banner, in both themes */}
      <Svg style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} width="100%" height="100%" preserveAspectRatio="none" aria-hidden>
        <Defs>
          <LinearGradient id={gid} x1="0" y1="1" x2="1" y2="0">
            <Stop offset="0" stopColor="#0B1A45" />
            <Stop offset="0.55" stopColor="#1E3A8A" />
            <Stop offset="1" stopColor="#3B82F6" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gid})`} />
      </Svg>
      <View style={{ gap: 4 }}>
        <Text style={{ color: "#BFDBFE", fontSize: 12.5, fontWeight: "700" }}>
          {greeting} · {longDate}
        </Text>
        <Text accessibilityRole="header" style={{ color: "#FFFFFF", fontSize: wide ? 30 : 26, fontWeight: "800", letterSpacing: -0.6 }}>
          Hello, {me.displayName ?? me.employee?.name ?? "there"}
        </Text>
        <View style={{ width: 44, height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.55)" }} />
        <Text style={{ color: "#DBEAFE", fontSize: 14.5, marginTop: 2 }}>{sub}</Text>
      </View>
      <RowWrap gap={8} style={{ marginTop: 12 }}>
        <Chip icon="notifications-outline" strong={unread === null ? "…" : String(unread)} text=" unread" onPress={() => go("/notifications")} />
        {lastPay ? <Chip icon="receipt-outline" text="Last pay " strong={fmtDate(lastPay)} onPress={() => go("/payslips")} /> : null}
        {toApprove !== null && (me.isManager || toApprove > 0) ? <Chip icon="file-tray-outline" strong={String(toApprove)} text=" to approve" onPress={() => go("/approvals")} /> : null}
      </RowWrap>
    </View>
  );
}

function Chip({ icon, text, strong, onPress }: { icon: Icon; text: string; strong: string; onPress: () => void }) {
  // "5 unread" puts the number first; "Last pay Nov 5" puts it last
  const numberFirst = text.startsWith(" ");
  return (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={numberFirst ? `${strong}${text}` : `${text}${strong}`} style={(s: WebState) => ({ flexDirection: "row", alignItems: "center", gap: 7, borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.35)", backgroundColor: s.hovered || s.pressed ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.08)", paddingHorizontal: 13, minHeight: 36 })}>
      <Ionicons name={icon} size={15} color="#FFFFFF" />
      <Text style={{ color: "#FFFFFF", fontSize: 13 }}>
        {numberFirst ? <Text style={{ fontWeight: "800" }}>{strong}</Text> : text}
        {numberFirst ? text : <Text style={{ fontWeight: "800" }}>{strong}</Text>}
      </Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------------------------------------------------

export type Ann = Announcement & { postedBy?: { name: string; position: string | null } | null; kind?: "manual" | "birthday" };

/** Shown only when something is posted, as on the website; the screen loads the list so it can leave the card out of the row. */
export function AnnouncementsCard({ items }: { items: Ann[] }) {
  const { c } = useTheme();
  return (
    <Card>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Ionicons name="notifications-outline" size={17} color={c.accent} />
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>
          Announcements
        </Text>
        <View style={{ backgroundColor: c.accentSoft, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2 }}>
          <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{items.length} new</Text>
        </View>
      </View>
      {items.map((a) => {
        const bday = a.kind === "birthday";
        const poster = a.postedBy ? (a.postedBy.position ? `${a.postedBy.name}, ${a.postedBy.position}` : a.postedBy.name) : null;
        return (
          <View
            key={a.id}
            style={{
              borderWidth: 1,
              borderRadius: 10,
              padding: 14,
              gap: 4,
              borderColor: bday ? (c.mode === "dark" ? "#BE185D" : "#F0ABFC") : c.border,
              backgroundColor: bday ? (c.mode === "dark" ? "#2A1630" : "#FDF4FF") : c.surface,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Text style={{ flex: 1, color: c.text, fontSize: bday ? 17 : 15, fontWeight: "700" }}>{a.title}</Text>
              {bday ? <Text accessibilityElementsHidden importantForAccessibility="no" style={{ fontSize: 26 }}>🎂</Text> : null}
            </View>
            <T v="muted">
              {bday ? "Birthday greeting · " : poster ? `Posted by ${poster} · ` : ""}
              {fmtDate(a.publishAt)}
            </T>
            <T>{a.body}</T>
          </View>
        );
      })}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// File a request
// ---------------------------------------------------------------------------------------------------------------------

export function FileTiles({ me, balances, onOvertime, onFix, onSchedule, leaveHere, title = "File a request" }: { me: Me; balances: BalanceLine[] | null; onOvertime: () => void; onFix: () => void; onSchedule?: () => void; leaveHere?: () => void; title?: string }) {
  const canRequest = can("attendance.request")(me);
  const canLeave = can("leave.request")(me);
  const offset = (balances ?? []).find((b) => isOffsetType(b));
  if (!canRequest && !canLeave) return null;
  return (
    <Card title={title} right={<T v="small">Goes to your manager's approvals</T>}>
      <RowWrap gap={10}>
        {canRequest ? <Tile icon="time-outline" tone="warn" title="File overtime" sub="Hours past your shift" onPress={onOvertime} /> : null}
        {canLeave ? (
          offset ? (
            <Tile icon="swap-horizontal" tone="ok" title="File offset" sub={`${leaveAmount(offset.available || 0, offset.unit)} to use`} onPress={() => go(`/leave?type=${encodeURIComponent(offset.leaveTypeId)}`)} />
          ) : (
            <Tile icon="swap-horizontal" tone="ok" title="File offset" sub="Not set up yet" disabled />
          )
        ) : null}
        {canLeave ? <Tile icon="airplane-outline" tone="info" title="File leave" sub="Vacation or sick" onPress={leaveHere ?? (() => go("/leave"))} /> : null}
        {canRequest ? <Tile icon="create-outline" tone="danger" title="Fix a punch" sub="Missed or wrong" onPress={onFix} /> : null}
        {canRequest && onSchedule ? <Tile icon="calendar-outline" tone="ok" title="Change schedule" sub="Shift or day off" onPress={onSchedule} /> : null}
      </RowWrap>
      {canLeave && balances && !offset ? <T v="small">Offset is not set up for your company yet. HR marks a leave type as offset (earned from overtime) in Leave setup.</T> : null}
    </Card>
  );
}

function Tile({ icon, tone, title, sub, onPress, disabled }: { icon: Icon; tone: Tone; title: string; sub: string; onPress?: () => void; disabled?: boolean }) {
  const { c } = useTheme();
  const t = toneColors(c, tone);
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      accessibilityLabel={`${title}. ${sub}`}
      style={(s: WebState) => ({ flexGrow: 1, flexBasis: "45%", minWidth: 160, flexDirection: "row", alignItems: "center", gap: 11, padding: 12, minHeight: 64, borderRadius: 12, borderWidth: 1, borderColor: s.hovered ? c.faint : c.border, backgroundColor: s.pressed ? c.surface2 : c.bg, opacity: disabled ? 0.55 : 1 })}
    >
      <View style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: t.bg, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name={icon} size={19} color={t.fg} />
      </View>
      {/* minWidth 0 lets the words shrink to the tile instead of spilling past its edge; they wrap rather than cut off */}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={{ color: c.text, fontSize: 14.5, fontWeight: "700" }}>
          {title}
        </Text>
        <Text numberOfLines={2} style={{ color: c.muted, fontSize: 12.5 }}>
          {sub}
        </Text>
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// My time at a glance
// ---------------------------------------------------------------------------------------------------------------------

interface Punch {
  direction: string;
  punchedAt: string;
}
interface DayRow {
  workDate: string;
  workedMinutes: number;
}
const hhmm = (iso: string) => new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }).format(new Date(iso));

/** What the tiles and the "waiting" counts need: today's punches, this week's days, balances and my requests. */
export function useMyTime(me: Me) {
  const emp = me.employee;
  const today = todayIso();
  const week = mondayOf(today);
  const canRequest = can("attendance.request")(me);
  const canLeave = can("leave.request")(me);
  const punches = useLoad(() => (emp ? request<{ punches: Punch[] }>("GET", `/v1/attendance/employees/${emp.id}/punches${qs({ from: today, to: today })}`).catch(() => ({ punches: [] })) : Promise.resolve({ punches: [] })), [emp?.id, today]);
  const days = useLoad(() => (emp ? request<{ days: DayRow[] }>("GET", `/v1/attendance/employees/${emp.id}/days${qs({ from: week, to: today })}`).catch(() => ({ days: [] })) : Promise.resolve({ days: [] })), [emp?.id, week, today]);
  const balances = useLoad(() => (emp && canLeave ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${emp.id}/balance`) : Promise.resolve({ balances: [] as BalanceLine[] })), [emp?.id]);
  const leave = useLoad(() => (emp && canLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as LeaveRequest[] })) : Promise.resolve({ items: [] as LeaveRequest[] })), [emp?.id]);
  const ot = useLoad(() => (emp && canRequest ? request<{ items: Overtime[] }>("GET", `/v1/attendance/overtime${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as Overtime[] })) : Promise.resolve({ items: [] as Overtime[] })), [emp?.id]);
  const corr = useLoad(() => (emp && canRequest ? request<{ items: Correction[] }>("GET", `/v1/attendance/corrections${qs({ employeeId: emp.id })}`).catch(() => ({ items: [] as Correction[] })) : Promise.resolve({ items: [] as Correction[] })), [emp?.id]);
  return { today, week, punches, days, balances, leave, ot, corr, canLeave, canRequest, reload: () => [punches, days, balances, leave, ot, corr].forEach((l) => l.reload()) };
}
export type MyTime = ReturnType<typeof useMyTime>;

export function GlanceTiles({ t, toApprove, tracksTime = true }: { t: MyTime; toApprove: number | null; tracksTime?: boolean }) {
  const { c } = useTheme();
  const list = [...(t.punches.data?.punches ?? [])].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  const firstIn = list.find((p) => p.direction === "in");
  const lastOut = [...list].reverse().find((p) => p.direction === "out");
  const closed = firstIn && lastOut && lastOut.punchedAt > firstIn.punchedAt;
  const todayValue = !firstIn ? "—" : closed ? mins(Math.round((Date.parse(lastOut!.punchedAt) - Date.parse(firstIn.punchedAt)) / 60_000)) : `In ${hhmm(firstIn.punchedAt)}`;
  const todaySub = !firstIn ? "not clocked in yet" : closed ? `${hhmm(firstIn.punchedAt)} – ${hhmm(lastOut!.punchedAt)}` : "clocked in, not out yet";
  const weekDays = (t.days.data?.days ?? []).filter((d) => d.workDate >= t.week && d.workDate <= t.today);
  const weekMinutes = weekDays.reduce((n, d) => n + d.workedMinutes, 0);
  const lines = t.balances.data?.balances ?? [];
  const offset = lines.find((b) => isOffsetType(b));
  // days and hours are not added together (D270): the big number is the days left; types counted in hours are named in the line under it
  const totalLeft = lines.filter((b) => !isOffsetType(b) && b.unit !== "hours").reduce((n, b) => n + Number(b.available || 0), 0);
  const hourParts = lines.filter((b) => b.unit === "hours").map((b) => `${isOffsetType(b) ? "offset" : b.code} ${trimNum(Number(b.available || 0))} h`);
  const leaveSub = [`days${offset && offset.unit !== "hours" ? ` · offset ${trimNum(Number(offset.available || 0))}` : ""}`, ...hourParts].join(" · ");
  const pLeave = (t.leave.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pOt = (t.ot.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const pFix = (t.corr.data?.items ?? []).filter((r) => isPending(r.status)).length;
  const mine = pLeave + pOt + pFix;
  const loaded = t.leave.data && t.ot.data && t.corr.data;
  return (
    <RowWrap gap={10} style={{ alignItems: "stretch" }}>
      {tracksTime && t.punches.data ? (
        <Kpi label="Today" value={todayValue} sub={todaySub} />
      ) : null}
      {tracksTime ? (
        <Kpi label="This week" value={t.days.data ? (weekMinutes ? mins(weekMinutes) : "0h 00m") : "…"} sub={`worked since ${fmtDate(t.week)}`}>
          <WeekBars days={weekDays} week={t.week} today={t.today} />
        </Kpi>
      ) : null}
      {t.canLeave ? (
        <Kpi label="Leave left" value={t.balances.data ? trimNum(totalLeft) : "…"} tone="accent" sub={hourParts.length || offset ? leaveSub : "days available"} onPress={() => go("/leave")}>
          {lines.length ? (
            <>
              <SplitBar parts={lines.map((b, i) => ({ value: Number(b.available || 0), color: toneColors(c, LEAVE_TONES[i % LEAVE_TONES.length]!).fg }))} />
              <RowWrap gap={10}>
                {lines.map((b, i) => (
                  <View key={b.leaveTypeId} accessibilityLabel={`${b.name} ${leaveAmount(b.available, b.unit)}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: toneColors(c, LEAVE_TONES[i % LEAVE_TONES.length]!).fg }} />
                    <Text style={{ color: c.muted, fontSize: 11.5 }}>{b.code}</Text>
                    <Text style={{ color: c.text, fontSize: 11.5, fontWeight: "700", ...NUM }}>{trimNum(Number(b.available || 0))}{b.unit === "hours" ? " h" : ""}</Text>
                  </View>
                ))}
              </RowWrap>
            </>
          ) : null}
        </Kpi>
      ) : null}
      <Kpi label="My requests" value={loaded ? String(mine) : "…"} {...(mine ? { tone: "warn" as Tone } : {})} sub={`waiting · ${pLeave} leave · ${pOt} OT · ${pFix} fix`} onPress={() => go("/leave")} />
      {toApprove !== null ? <Kpi label="To approve" value={String(toApprove)} {...(toApprove ? { tone: "warn" as Tone } : {})} sub="waiting for your decision" onPress={() => go("/approvals")} /> : null}
    </RowWrap>
  );
}

function Kpi({ label, value, sub, tone, onPress, children }: { label: string; value: string; sub: string; tone?: Tone; onPress?: () => void; children?: React.ReactNode }) {
  const { c } = useTheme();
  const body = (
    <>
      <Text style={{ color: c.muted, fontSize: 11, fontWeight: "700", letterSpacing: 0.7, textTransform: "uppercase" }}>{label}</Text>
      <Text style={{ color: tone ? toneColors(c, tone).fg : c.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, ...NUM }}>{value}</Text>
      {children}
      <Text style={{ color: c.muted, fontSize: 12 }}>{sub}</Text>
    </>
  );
  const box = { flexGrow: 1, flexBasis: "45%" as const, minWidth: 150, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 12, padding: 14, gap: 6 };
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`${label}: ${value}, ${sub}`} style={(s: WebState) => [box, s.hovered || s.pressed ? { borderColor: c.faint } : null]}>
      {body}
    </Pressable>
  ) : (
    <View accessible accessibilityLabel={`${label}: ${value}, ${sub}`} style={box}>
      {body}
    </View>
  );
}

function WeekBars({ days, week, today }: { days: DayRow[]; week: string; today: string }) {
  const { c } = useTheme();
  const byDate = new Map(days.map((d) => [d.workDate, d.workedMinutes]));
  const dates = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const max = Math.max(480, ...dates.map((d) => byDate.get(d) ?? 0));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, height: 30 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {dates.map((d) => {
        const m = byDate.get(d) ?? 0;
        return <View key={d} style={{ flex: 1, height: d > today ? 2 : Math.max(2, Math.round((m / max) * 30)), borderRadius: 2, backgroundColor: d > today ? c.border : m ? (c.mode === "dark" ? "#3B82F6" : "#93C5FD") : c.accent }} />;
      })}
    </View>
  );
}

function SplitBar({ parts }: { parts: Array<{ value: number; color: string }> }) {
  const { c } = useTheme();
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <View style={{ flexDirection: "row", height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: c.bar }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {total > 0 ? parts.map((p, i) => <View key={i} style={{ flex: p.value, backgroundColor: p.color }} />) : null}
    </View>
  );
}

/** "Requests waiting" on the Time clock screen, as on the website: overtime, fixes and leave still waiting for approval. */
export function WaitingRow({ t }: { t: MyTime }) {
  const { c } = useTheme();
  const n = (items: Array<{ status: string }> | undefined) => (items ?? []).filter((r) => isPending(r.status)).length;
  const rows: Array<{ n: number; text: string; tone: Tone; show: boolean }> = [
    { n: n(t.ot.data?.items), text: "overtime waiting", tone: "warn", show: t.canRequest },
    { n: n(t.corr.data?.items), text: "fixes waiting", tone: "danger", show: t.canRequest },
    { n: n(t.leave.data?.items), text: "leave waiting", tone: "accent", show: t.canLeave },
  ];
  return (
    <RowWrap gap={10}>
      {rows.filter((r) => r.show).map((r) => (
        <Pressable key={r.text} onPress={() => go("/leave")} accessibilityRole="link" accessibilityLabel={`${r.n} ${r.text}`} style={{ flexGrow: 1, flexBasis: "30%", minWidth: 100, backgroundColor: c.surface2, borderRadius: 10, borderLeftWidth: 3, borderLeftColor: toneColors(c, r.tone).fg, padding: 12, gap: 2 }}>
          <Text style={{ color: c.text, fontSize: 20, fontWeight: "800", ...NUM }}>{r.n}</Text>
          <Text style={{ color: c.muted, fontSize: 12 }}>{r.text}</Text>
        </Pressable>
      ))}
    </RowWrap>
  );
}
