import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { approver, auditRoles, can, isStaff, staffCan, type Me } from "../lib/access";
import { health, request, type PayGroup, type Run, type RunEmployee } from "../lib/api";
import { fmtDate, fmtRange, pctChange, pesoCompact, qs, statusLabel, streamStamp, sumMoney, todayIso, toCentavos } from "../lib/format";
import { go } from "../lib/nav";
import { exceptionsOf, headcountSeries, PIPELINE, pipelineIndex, runCode, summarise, type Day } from "../lib/ops";
import { AreaLine, Bars, Donut, Legend, Pipeline, Sparkline } from "../ui/charts";
import { Badge, Body, Button, Card, Empty, ErrorNote, Grid, Link, List, LoadState, Note, RowWrap, T, useAction, useLoad, type Tone } from "../ui/kit";
import { usePeople } from "../ui/shared";
import { MONO, NUM, useTheme } from "../ui/theme";
import { QueueItem, useQueue } from "./approvals";
import { ClockCard, HomeScreen } from "./ess";

// The Operations overview (design "Adaptive Split"), for staff: KPI tiles, the current pay run's pipeline and net-pay trend, attendance right
// now, headcount by month, the approval queue, attendance exceptions and the event stream. Every figure comes from the existing API, so
// each role sees only what it may (a tile the person cannot read is simply left out). Employees get their own Home instead.

export function OverviewScreen({ me }: { me: Me }) {
  if (!isStaff(me)) return <HomeScreen me={me} />;
  return <Operations me={me} />;
}

interface UserRow {
  id: string;
  email: string;
  displayName: string;
}
interface AuditEntry {
  id: string;
  occurredAt: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  reason: string | null;
}
interface ChainResult {
  ok: boolean;
  months: Array<{ month: string; entries: number; ok: boolean; lastScheduledCheck: { at: string; status: string } | null }>;
}

function Kpi({ label, value, sub, tone, spark, sparkLabel, onPress }: { label: string; value: string; sub?: string; tone?: Tone; spark?: number[]; sparkLabel?: string; onPress?: () => void }) {
  const { c } = useTheme();
  const color = tone === "accent" ? c.accent : tone === "warn" ? c.warn : tone === "danger" ? c.danger : c.text;
  return (
    <Card style={{ flexBasis: 150, flexGrow: 1, gap: 2, padding: 12 }}>
      <T v="small">{label}</T>
      <Text style={{ color, fontSize: 26, fontWeight: "700", letterSpacing: -0.5, ...NUM }} accessibilityLabel={`${label}: ${value}`} accessibilityRole={onPress ? "link" : undefined} onPress={onPress}>
        {value}
      </Text>
      {spark && spark.length > 1 ? <Sparkline values={spark} label={sparkLabel ?? label} height={28} /> : null}
      {sub ? <T v="small">{sub}</T> : null}
    </Card>
  );
}

function Operations({ me }: { me: Me }) {
  const { c } = useTheme();
  const today = todayIso();
  const seePeople = staffCan("employee.read")(me);
  const seePay = staffCan("payroll.read")(me);
  const seeTime = staffCan("attendance.read")(me);
  const seeQueue = approver(me);
  const seeAudit = auditRoles(me);
  const seeUsers = can("user.read")(me);

  const people = usePeople(seePeople);
  const seats = useLoad(() => request<{ limit: number; used: number }>("GET", "/v1/tenant/seats").catch(() => null), []);
  const runs = useLoad(() => (seePay ? request<{ items: Run[] }>("GET", "/v1/payroll/runs") : Promise.resolve({ items: [] as Run[] })), [seePay]);
  const groups = useLoad(() => (seePay ? request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups") : Promise.resolve({ items: [] as PayGroup[] })), [seePay]);
  const days = useLoad(() => (seeTime ? request<{ days: Day[] }>("GET", `/v1/attendance/days${qs({ date: today })}`) : Promise.resolve({ days: [] as Day[] })), [seeTime, today]);
  const users = useLoad(() => (seeUsers ? request<{ users: UserRow[] }>("GET", "/v1/users").catch(() => ({ users: [] as UserRow[] })) : Promise.resolve({ users: [] as UserRow[] })), [seeUsers]);
  const stream = useLoad(() => (seeAudit ? request<{ items: AuditEntry[] }>("GET", `/v1/audit-log${qs({ limit: 8 })}`) : Promise.resolve({ items: [] as AuditEntry[] })), [seeAudit]);
  const chain = useLoad(() => (seeAudit ? request<ChainResult>("GET", "/v1/audit-log/verification").catch(() => null) : Promise.resolve(null)), [seeAudit]);
  const api = useLoad(() => health(), []);
  const queue = useQueue();
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();

  // the pay runs that are not cancelled, newest first; the current one is the newest
  const live = useMemo(() => [...(runs.data?.items ?? [])].filter((r) => r.status !== "voided").sort((a, b) => b.periodStart.localeCompare(a.periodStart)), [runs.data]);
  const current = live[0];
  const trendRuns = useMemo(() => live.slice(0, 6).reverse(), [live]);
  const nets = useLoad(async () => {
    const out: Record<string, string> = {};
    await Promise.all(
      trendRuns.map(async (r) => {
        try {
          out[r.id] = sumMoney((await request<{ items: RunEmployee[] }>("GET", `/v1/payroll/runs/${r.id}/employees`)).items.filter((e) => e.status !== "excluded").map((e) => e.net));
        } catch {
          out[r.id] = "0";
        }
      }),
    );
    return out;
  }, [trendRuns.map((r) => r.id).join(",")]);

  const group = groups.data?.items.find((g) => g.id === current?.payGroupId);
  const code = current ? runCode(current.periodStart, group?.frequency) : "";
  const netNow = current ? nets.data?.[current.id] : undefined;
  const netPrev = live[1] ? nets.data?.[live[1].id] : undefined;
  const netSeries = trendRuns.map((r) => Number(toCentavos(nets.data?.[r.id] ?? "0") / 100n));

  const active = people.list.filter((p) => p.status === "active" || p.status === "on_leave");
  const series = headcountSeries(people.list.map((p) => ({ dateHired: p.dateHired ?? "9999-12-31", separatedOn: p.separatedOn ?? null, ...(p.status ? { status: p.status } : {}) })), today, 12);
  const s = summarise(days.data?.days ?? []);
  const exceptions = exceptionsOf(days.data?.days ?? []).slice(0, 8);
  const tasks = (queue.tasks.data?.tasks ?? []).map(queue.describe);
  const dueToday = tasks.filter((t) => t.due).length;
  const userName = (id: string | null) => (id ? (users.data?.users.find((u) => u.id === id)?.displayName ?? id.slice(0, 8)) : "System");
  const handle = (id: string | null) => (id ? (users.data?.users.find((u) => u.id === id)?.email.split("@")[0] ?? id.slice(0, 8)) : "");
  const thisMonth = chain.data?.months.find((m) => m.month === today.slice(0, 7)) ?? chain.data?.months[chain.data.months.length - 1];

  const dot = (on: boolean | null | undefined, label: string) => (
    <View key={label} style={{ flexDirection: "row", alignItems: "center", gap: 5 }} accessibilityLabel={`${label}: ${on ? "working" : on === false ? "problem" : "not checked"}`}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: on ? c.ok : on === false ? c.danger : c.faint }} />
      <Text style={{ color: c.muted, fontSize: 12 }}>{label}</Text>
    </View>
  );

  async function recompute() {
    if (!current) return;
    const ok = await act.run(() => request("POST", `/v1/payroll/runs/${current.id}/compute`, {}), "Recomputed.");
    if (ok) {
      runs.reload();
      nets.reload();
    }
  }

  return (
    <Body>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T v="muted">
          {fmtDate(today)}
          {current ? ` · pay period ${fmtRange(current.periodStart, current.periodEnd)}` : ""}
        </T>
        <RowWrap gap={14}>
          {dot(api.data, "API")}
          {seeQueue ? dot(queue.tasks.error ? false : queue.tasks.data ? true : null, "Approvals queue") : null}
          {seeAudit ? dot(chain.data ? chain.data.ok : chain.loading ? null : false, "Audit chain") : null}
        </RowWrap>
      </View>
      <Note message={done} />
      <ErrorNote error={act.error} />

      <RowWrap gap={10} style={{ alignItems: "stretch" }}>
        {seePeople ? <Kpi label="Headcount" value={String(active.length)} sub={seats.data ? `seats ${seats.data.used} / ${seats.data.limit}` : undefined} spark={series.map((x) => x.count)} sparkLabel={`Headcount over 12 months, now ${active.length}`} onPress={() => go("/people")} /> : null}
        {seePay && current ? <Kpi label={`Net pay · ${code}`} value={netNow ? pesoCompact(netNow) : "…"} tone="accent" sub={netNow && netPrev ? (pctChange(netNow, netPrev) ?? undefined) : undefined} spark={netSeries} sparkLabel="Net pay over the last runs" /> : null}
        {seeQueue ? <Kpi label="Approvals waiting" value={String(tasks.length)} tone="warn" sub={`${dueToday} due today`} onPress={() => go("/approvals")} /> : null}
        {seeTime ? <Kpi label="Attendance flags" value={String(s.flagged)} tone="warn" sub="today" onPress={() => go("/attendance")} /> : null}
        {seePay && current ? <Kpi label="Pay run errors" value={String(current.counts.errors)} tone={current.counts.errors ? "danger" : undefined} sub={`${current.counts.flagged} warnings`} onPress={() => go(`/payroll/runs/${current.id}`)} /> : null}
        {seeTime ? <Kpi label="Present now" value={String(s.present)} sub={`${s.late} late · ${s.absent} absent`} /> : null}
      </RowWrap>

      <Grid min={440}>
      {me.employee && can("attendance.punch")(me) ? <ClockCard employeeId={me.employee.id} compact /> : null}
      {seePay ? (
        <Card title={current ? `Pipeline · ${code}` : "Pipeline"} right={group ? <T v="small">{`${group.frequency === "monthly" ? "Monthly" : "Semi-monthly"} · ${current?.counts.employees ?? 0} people`}</T> : null}>
          <LoadState l={runs} what="pay runs" empty="No pay runs yet." isEmpty={(d) => d.items.length === 0} />
          {current ? (
            <>
              <Pipeline steps={PIPELINE.map((p) => statusLabel(p))} current={pipelineIndex(current.status)} />
              <RowWrap>
                {current.status === "computed" && can("payroll.prepare")(me) ? <Button small kind="primary" label="Mark reviewed" onPress={() => go(`/payroll/runs/${current.id}?do=review`)} /> : null}
                {["reviewed", "approved", "locked", "paid"].includes(current.status) && can("payroll.approve")(me) ? <Button small kind="primary" label={current.status === "reviewed" ? "Approve" : current.status === "approved" ? "Lock run" : current.status === "locked" ? "Mark paid" : "Post"} onPress={() => go(`/payroll/runs/${current.id}`)} /> : null}
                <Button small label="Inspect run" onPress={() => go(`/payroll/runs/${current.id}`)} />
                {["draft", "computed"].includes(current.status) && can("payroll.prepare")(me) ? <Button small label="Recompute" busy={act.busy} onPress={() => void recompute()} /> : null}
              </RowWrap>
              {users.data && users.data.users.length ? <T v="small">{`Prepared by ${handle(current.preparedBy)}${current.computedBy ? ` · computed by ${handle(current.computedBy)}` : ""}${current.approvedBy ? ` · approved by ${handle(current.approvedBy)}` : ""}`}</T> : null}
              {netSeries.length > 1 ? <AreaLine values={netSeries} labels={trendRuns.map((r) => r.periodStart.slice(5).replace("-", "/"))} label={`Net pay of the last ${netSeries.length} runs`} /> : null}
            </>
          ) : null}
        </Card>
      ) : null}

      {seeTime || seePeople ? (
        <Card title="Attendance today">
          {seeTime ? (
            <View style={{ flexDirection: "row", gap: 16, alignItems: "center" }}>
              <Donut
                segments={[{ value: Math.max(0, s.present - s.late), color: c.accent }, { value: s.late, color: c.warn }, { value: s.onLeave, color: c.info }, { value: s.absent, color: c.danger }]}
                label={`${s.present} present, ${s.late} late, ${s.onLeave} on leave, ${s.absent} absent`}
              />
              <Legend items={[{ color: c.accent, text: `${s.present} present` }, { color: c.warn, text: `${s.late} late` }, { color: c.info, text: `${s.onLeave} on leave` }, { color: c.danger, text: `${s.absent} absent` }]} />
            </View>
          ) : null}
          {seePeople && series.length ? (
            <>
              <T v="label">Headcount · last 12 months</T>
              <Bars values={series.map((x) => x.count)} labels={series.map((x) => x.label)} label={`Headcount by month: ${series.map((x) => `${x.month} ${x.count}`).join(", ")}`} />
            </>
          ) : null}
        </Card>
      ) : null}

      {seeQueue ? (
        <Card title="Approval queue" right={<Link label="Open all" onPress={() => go("/approvals")} />}>
          <LoadState l={queue.tasks} what="requests" empty="Nothing is waiting for you." isEmpty={(d) => d.tasks.length === 0} />
          <List>
            {tasks.slice(0, 5).map((d) => (
              <QueueItem key={d.task.taskId} d={d} compact onDone={(m) => { setDone(m); queue.reload(); }} />
            ))}
          </List>
        </Card>
      ) : null}

      {seeTime ? (
        <Card title="Attendance exceptions" right={<Link label="Attendance" onPress={() => go("/attendance")} />}>
          <LoadState l={days} what="attendance" />
          {days.data && exceptions.length === 0 ? <Empty text="Nothing needs attention today." /> : null}
          <List>
            {exceptions.map((e, i) => (
              <View key={i} style={{ flexDirection: "row", gap: 10, paddingVertical: 9 }}>
                <View style={{ flex: 1 }}>
                  <T v="h3">{people.nameOf(e.employeeId) || "Employee"}</T>
                  <T v="small">
                    {fmtDate(e.workDate)} · {e.detail}
                  </T>
                </View>
                <Badge text={e.kind.charAt(0) + e.kind.slice(1).toLowerCase()} tone={e.severity === "danger" ? "danger" : e.severity === "warn" ? "warn" : "info"} />
              </View>
            ))}
          </List>
        </Card>
      ) : null}

      {seeAudit ? (
        <Card title="Event stream" right={thisMonth ? <Badge tone={thisMonth.ok ? "ok" : "danger"} text={`Audit chain ${thisMonth.ok ? "unbroken" : "BROKEN"}${thisMonth.lastScheduledCheck ? ` · checked ${streamStamp(thisMonth.lastScheduledCheck.at)}` : ""}`} /> : null}>
          <LoadState l={stream} what="events" empty="Nothing has happened yet." isEmpty={(d) => d.items.length === 0} />
          {chain.data && !chain.data.ok ? <ErrorNote error="The audit chain check found a problem. Open the audit log." /> : null}
          {stream.data?.items.map((e) => (
            <View key={e.id} style={{ flexDirection: "row", gap: 10 }}>
              <Text style={{ width: 64, color: c.muted, fontSize: 12, ...NUM }}>{streamStamp(e.occurredAt)}</Text>
              <Text style={{ flex: 1, color: c.text, fontSize: 13 }}>
                <Text style={{ fontWeight: "600" }}>{userName(e.actorUserId)}</Text> <Text style={{ color: c.muted, fontFamily: MONO, fontSize: 12 }}>{e.action}</Text>
                {e.reason ? ` (reason: ${e.reason})` : ""}
              </Text>
            </View>
          ))}
          <Button small kind="ghost" label="Open the audit log" onPress={() => go("/admin/audit")} />
        </Card>
      ) : null}
      </Grid>
    </Body>
  );
}

