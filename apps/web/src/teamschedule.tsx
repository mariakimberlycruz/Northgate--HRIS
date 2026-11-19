import { useMemo, useState } from "react";
import { qs, request, type DirectoryItem, type Me } from "./api";
import { clock12 } from "./ops";
import type { ScheduleDay } from "./schedule";
import { Dialog } from "./kit";
import { Card, DataTable, ErrorNote, Loading, todayIso, useLoad } from "./ui";

// The manager's team schedule (D238): a month calendar (each day: who works and their hours, who is on leave, the holiday) or a week
// grid (one row per person). From the same schedule each person sees for themselves (D225) and the team's leave; it reads only what
// the API already lets a manager read for their own team (attendance.read and leave.read, team scope). Nothing is written from here.

interface Member {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeNo?: string;
}
interface Holiday {
  date: string;
  name: string;
  dayType: string;
}
interface LeaveEntry {
  requestId: string;
  employeeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  status: string;
}
type View = "month" | "week";
type DayInfo = {
  working: Array<{ m: Member; s: ScheduleDay }>;
  leave: Array<{ m: Member; e: LeaveEntry }>;
  rest: Member[];
};

const DAY = 86_400_000;
const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The Monday of the week a date falls in. */
const mondayOf = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-PH", { ...o, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const nameOf = (m: Member) => [m.firstName, m.lastName].filter(Boolean).join(" ") || m.employeeNo || "Team member";
/** The weeks a month touches, Monday first. */
function monthGrid(ym: string): string[] {
  const first = `${ym}-01`;
  const start = mondayOf(first);
  const last = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const end = addDays(mondayOf(last), 6);
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
const shiftMonth = (ym: string, n: number) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);

export function TeamScheduleCard({ me }: { me: Me }) {
  const today = todayIso();
  const [view, setView] = useState<View>("month");
  // the day whose details are open in a window (D238); null when none is
  const [picked, setPicked] = useState<string | null>(null);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [week, setWeek] = useState(mondayOf(today));
  const days = useMemo(() => (view === "month" ? monthGrid(month) : Array.from({ length: 7 }, (_, i) => addDays(week, i))), [view, month, week]);
  const from = days[0]!;
  const to = days[days.length - 1]!;

  // only the viewer's reporting line, even for HR who may see everyone (D248)
  const team = useLoad(() => request<{ items: Member[] }>("GET", "/v1/employees?limit=200&team=mine"), []);
  const members = useMemo(() => (team.data?.items ?? []).filter((m) => m.id !== me.employee?.id).sort((a, b) => nameOf(a).localeCompare(nameOf(b))), [team.data, me.employee?.id]);
  const ids = members.map((m) => m.id).join(",");
  const sched = useLoad(
    () =>
      Promise.all(
        members.map((m) =>
          request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${m.id}/schedule${qs({ from, to })}`).then(
            (r) => [m.id, new Map(r.days.map((d) => [d.date, d]))] as const,
            () => [m.id, null] as const,
          ),
        ),
      ).then((pairs) => new Map(pairs)),
    [ids, from, to],
  );
  const years = [...new Set([from.slice(0, 4), to.slice(0, 4)])].join(",");
  const hol = useLoad(
    () => Promise.all(years.split(",").map((y) => request<{ items: Holiday[] }>("GET", `/v1/leave/holidays${qs({ year: y })}`).catch(() => ({ items: [] as Holiday[] })))).then((r) => new Map(r.flatMap((x) => x.items).map((h) => [h.date, h]))),
    [years],
  );
  // names for leave of people outside the team list whose leave the viewer may still see (as the old "Who is away" list showed)
  const dir = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] })), []);
  const leave = useLoad(() => request<{ entries: LeaveEntry[] }>("GET", `/v1/leave/calendar${qs({ from, to })}`).catch(() => ({ entries: [] as LeaveEntry[] })), [from, to]);

  /** Who works, who is on leave and who rests, day by day. Leave wins over a shift on the same day. */
  const info = useMemo(() => {
    const out = new Map<string, DayInfo>();
    if (!sched.data) return out;
    for (const d of days) {
      const di: DayInfo = { working: [], leave: [], rest: [] };
      const away = new Set<string>();
      for (const e of leave.data?.entries ?? []) {
        // only the team's leave (D248): HR may see everyone's, but this is "my team"
        if (e.startDate > d || e.endDate < d || away.has(e.employeeId) || !members.some((x) => x.id === e.employeeId)) continue;
        away.add(e.employeeId);
        const m = members.find((x) => x.id === e.employeeId) ?? { id: e.employeeId, firstName: dir.data?.items.find((p) => p.id === e.employeeId)?.name ?? "Someone" };
        di.leave.push({ m, e });
      }
      for (const m of members) {
        if (away.has(m.id)) continue;
        const s = sched.data.get(m.id)?.get(d);
        if (!s) continue;
        if (s.restDay) di.rest.push(m);
        else if (s.start && s.end) di.working.push({ m, s });
      }
      di.working.sort((a, b) => (a.s.start ?? "").localeCompare(b.s.start ?? "") || nameOf(a.m).localeCompare(nameOf(b.m)));
      out.set(d, di);
    }
    return out;
  }, [sched.data, leave.data, dir.data, days, members]);

  const label = view === "month" ? fmt(`${month}-01`, { month: "long", year: "numeric" }) : `${fmt(from, { day: "numeric", month: "short" })} to ${fmt(to, { day: "numeric", month: "short", year: "numeric" })}`;
  const go = (n: number) => {
    if (view === "month") {
      const next = shiftMonth(month, n);
      setMonth(next);
    } else {
      setWeek(addDays(week, 7 * n));
    }
  };
  const toToday = () => {
    setMonth(today.slice(0, 7));
    setWeek(mondayOf(today));
  };
  const atToday = view === "month" ? month === today.slice(0, 7) : week === mondayOf(today);

  return (
    <Card title="Team schedule" info={<p>How many people are scheduled each day, and how many are on leave. Pick a day to see who, with their hours; a day marked &ldquo;changed&rdquo; was changed for that person only.</p>}>
      <div className="ts-bar">
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === "month"} onClick={() => setView("month")}>
            Month
          </button>
          <button type="button" aria-pressed={view === "week"} onClick={() => setView("week")}>
            Week
          </button>
        </div>
        <strong className="ts-week" aria-live="polite">
          {label}
        </strong>
        <div className="ts-nav">
          <button type="button" className="ib ib-sm" onClick={() => go(-1)} aria-label={view === "month" ? "Previous month" : "Previous week"}>
            ‹
          </button>
          <button type="button" onClick={toToday} disabled={atToday}>
            Today
          </button>
          <button type="button" className="ib ib-sm" onClick={() => go(1)} aria-label={view === "month" ? "Next month" : "Next week"}>
            ›
          </button>
        </div>
      </div>
      {team.loading || sched.loading ? <Loading what="your team's schedule" /> : <ErrorNote error={team.error ?? sched.error} />}
      {team.data && members.length === 0 ? <p className="muted">No one reports to you yet.</p> : null}

      {sched.data && members.length > 0 && view === "month" ? (
        <table className="tcal" aria-label={`Team schedule, ${label}. Pick a day for the details.`}>
          <thead>
            <tr>
              {WD.map((w) => (
                <th key={w} scope="col">
                  {w}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)).map((wk) => (
              <tr key={wk[0]}>
                {wk.map((d) => {
                  const di = info.get(d);
                  const h = hol.data?.get(d);
                  const out = d.slice(0, 7) !== month;
                  const work = di?.working.length ?? 0;
                  const away = di?.leave.length ?? 0;
                  const waiting = di?.leave.filter((x) => x.e.status === "pending").length ?? 0;
                  const summary = [
                    fmt(d, { weekday: "long", day: "numeric", month: "long" }),
                    h ? h.name : "",
                    `${work} scheduled`,
                    away ? `${away} on leave${waiting ? `, ${waiting} waiting for approval` : ""}` : "",
                  ].filter(Boolean).join(", ");
                  return (
                    <td key={d}>
                      <button type="button" className={`tcal-d${out ? " out" : ""}${d === today ? " today" : ""}${h ? " hol" : ""}${work === 0 && away === 0 ? " empty" : ""}`} aria-label={summary} aria-haspopup="dialog" onClick={() => setPicked(d)}>
                        <span className="tcal-n" aria-hidden="true">
                          {Number(d.slice(8))}
                        </span>
                        {h ? (
                          <span className="tcal-hol" aria-hidden="true">
                            {h.name}
                          </span>
                        ) : null}
                        <span className="tcal-badges" aria-hidden="true">
                          {work > 0 ? (
                            <span className="tcal-b work">
                              <b>{work}</b> scheduled
                            </span>
                          ) : null}
                          {away > 0 ? (
                            <span className={`tcal-b leave${waiting ? " pending" : ""}`}>
                              <b>{away}</b> on leave
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {picked && info.get(picked) ? (
        <Dialog title={`${fmt(picked, { weekday: "long", day: "numeric", month: "long" })}${picked === today ? " (today)" : ""}`} onClose={() => setPicked(null)}>
          <DayDetails info={info.get(picked)!} holiday={hol.data?.get(picked) ?? null} />
          <div className="row">
            <button type="button" onClick={() => setPicked(null)}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {sched.data && members.length > 0 && view === "week" ? (
        <div className="ts-wrap">
          <DataTable caption={`Team schedule, ${label}`} filter={false}>
            <thead>
              <tr>
                <th scope="col" className="ts-name">
                  Name
                </th>
                {days.map((d) => {
                  const h = hol.data?.get(d);
                  return (
                    <th key={d} scope="col" className={`ts-day${d === today ? " ts-today" : ""}${h ? " ts-hol" : ""}`}>
                      <span>{fmt(d, { weekday: "short" })}</span>
                      <span className="ts-dm">{fmt(d, { day: "numeric", month: "short" })}</span>
                      {h ? <span className="ts-holname">{h.name}</span> : null}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const row = sched.data!.get(m.id);
                return (
                  <tr key={m.id}>
                    <th scope="row" className="ts-name">
                      {nameOf(m)}
                    </th>
                    {days.map((d) => {
                      const s = row?.get(d);
                      const lv = info.get(d)?.leave.find((x) => x.m.id === m.id);
                      const cls = `ts-cell${d === today ? " ts-today" : ""}${hol.data?.get(d) ? " ts-hol" : ""}`;
                      if (row === null) return <td key={d} className={cls}><span className="muted">—</span></td>;
                      if (lv) return <td key={d} className={cls}><span className="ts-leave">On leave</span></td>;
                      if (!s) return <td key={d} className={cls} />;
                      return (
                        <td key={d} className={cls}>
                          {s.restDay ? (
                            <span className="ts-rest">Rest day</span>
                          ) : s.start && s.end ? (
                            <span className="ts-shift" title={s.shiftName ?? undefined}>
                              <span>{clock12(s.start)}</span>
                              <span className="muted">to {clock12(s.end)}</span>
                            </span>
                          ) : (
                            <span className="muted">No shift</span>
                          )}
                          {s.source === "roster" ? <span className="ts-changed">changed</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        </div>
      ) : null}
      {sched.data && [...sched.data.values()].some((v) => v === null) ? <p className="muted">Some schedules could not be read.</p> : null}
    </Card>
  );
}

/** Who works on a day, grouped by their hours; who is on leave; who rests (D238). The list scrolls inside the window. */
function DayDetails({ info, holiday }: { info: DayInfo; holiday: Holiday | null }) {
  const byHours = new Map<string, Array<{ m: Member; s: ScheduleDay }>>();
  for (const w of info.working) {
    const k = `${clock12(w.s.start)} to ${clock12(w.s.end)}`;
    byHours.set(k, [...(byHours.get(k) ?? []), w]);
  }
  return (
    <div className="tdd">
      {holiday ? <p className="tdd-hol">{holiday.name}</p> : null}
      <div className="tdd-stats">
        <span>
          <b>{info.working.length}</b> scheduled
        </span>
        <span>
          <b>{info.leave.length}</b> on leave
        </span>
        <span>
          <b>{info.rest.length}</b> rest day
        </span>
      </div>
      <div className="tdd-scroll" tabIndex={0} role="region" aria-label="Who is scheduled, on leave and resting">
        {[...byHours.entries()].map(([hrs, people]) => (
          <section key={hrs} className="tdd-group">
            <h3 className="tdd-h">
              {hrs} <span className="muted">· {people.length}</span>
            </h3>
            <ul className="tdd-names">
              {people.map(({ m, s }) => (
                <li key={m.id}>
                  {nameOf(m)}
                  {s.source === "roster" ? <span className="tdd-tag">changed</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {info.leave.length > 0 ? (
          <section className="tdd-group">
            <h3 className="tdd-h">On leave</h3>
            <ul className="tdd-names">
              {info.leave.map(({ m, e }) => (
                <li key={m.id}>
                  {nameOf(m)} <span className="muted">{e.leaveType}</span>
                  {e.status === "pending" ? <span className="tdd-tag pending">waiting for approval</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {info.rest.length > 0 ? (
          <section className="tdd-group">
            <h3 className="tdd-h">Rest day</h3>
            <p className="tdd-rest">{info.rest.map(nameOf).join(", ")}</p>
          </section>
        ) : null}
      </div>
    </div>
  );
}
