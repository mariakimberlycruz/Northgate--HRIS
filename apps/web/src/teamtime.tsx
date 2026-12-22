import { useMemo, useState } from "react";
import { request, qs, type DirectoryItem, type Me } from "./api";
import { PunchPlaces } from "./punch-places";
import { addDays, hm, teamDay, TEAM_STATE_LABEL, type RawPunch, type TeamDay, type TeamState } from "./mytime-data";
import { hhmm } from "./ops";
import { DataTable, ErrorNote, Field, fmtDate, Loading, todayIso, useLoad } from "./ui";

// The manager's view of their team's time in and time out for one day. It reads only what the API already lets a manager read for
// their own team (attendance.read, team scope): the team list and each person's punches. Nothing is written from here.

interface Member {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeNo?: string;
}
interface Row {
  member: Member;
  day: TeamDay | null; // null: the punches could not be read for this person
}

const TONE: Record<TeamState, string> = { in: "ok", out: "info", none: "warn", "missing-out": "danger" };
const ORDER: Record<TeamState, number> = { in: 0, "missing-out": 1, none: 2, out: 3 };

/** `everyone`: all the people the viewer may see (HR's Overview); otherwise only the viewer's reporting line (D248). */
export function TeamTimeCard({ me, everyone = false }: { me: Me; everyone?: boolean }) {
  const today = todayIso();
  const [date, setDate] = useState(today);
  const isToday = date === today;
  const people = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] })), []);
  const team = useLoad(() => request<{ items: Member[] }>("GET", `/v1/employees?limit=200${everyone ? "" : "&team=mine"}`), [everyone]);
  const members = useMemo(() => (team.data?.items ?? []).filter((m) => m.id !== me.employee?.id), [team.data, me.employee?.id]);
  const ids = members.map((m) => m.id).join(",");
  const rows = useLoad(
    async (): Promise<Row[]> =>
      Promise.all(
        members.map((member) =>
          request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${member.id}/punches${qs({ from: date, to: date })}`)
            .then((r) => ({ member, day: teamDay(r.punches, isToday) }))
            .catch(() => ({ member, day: null })),
        ),
      ),
    [ids, date, isToday],
  );
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);
  const nameOf = (m: Member) => name.get(m.id) ?? ([m.firstName, m.lastName].filter(Boolean).join(" ") || m.employeeNo || "Team member");

  const list = [...(rows.data ?? [])].sort((a, b) => (a.day ? ORDER[a.day.state] : 9) - (b.day ? ORDER[b.day.state] : 9) || nameOf(a.member).localeCompare(nameOf(b.member)));
  const count = (s: TeamState) => list.filter((r) => r.day?.state === s).length;

  return (
    <section className="card" aria-labelledby="teamtime-h">
      <div className="card-head">
        <h2 id="teamtime-h">Team time in / time out · {isToday ? "today" : fmtDate(date)}</h2>
        <div className="teamtime-tools">
          <Field label="Day">{(p) => <input {...p} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} />}</Field>
          <button type="button" className="small" onClick={() => setDate(addDays(date, -1))}>
            Previous day
          </button>
          <button type="button" className="small" onClick={() => rows.reload()}>
            Refresh
          </button>
        </div>
      </div>
      {team.loading || rows.loading ? <Loading what="your team's time" /> : <ErrorNote error={team.error ?? rows.error} />}
      {team.data && members.length === 0 ? <p className="muted">No one reports to you yet.</p> : null}
      {rows.data && members.length > 0 ? (
        <>
          <p className="muted" aria-live="polite">
            {isToday ? `${count("in")} clocked in now · ` : ""}
            {count("out")} clocked out · {count("none")} no time in{count("missing-out") ? ` · ${count("missing-out")} no time out` : ""}
          </p>
          <DataTable caption={`Time in and time out of the people on my team, ${fmtDate(date)}`} limit={8}>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Status</th>
                <th scope="col">Time in</th>
                <th scope="col">Time out</th>
                <th scope="col">Worked</th>
                <th scope="col">All punches</th>
                <th scope="col">Location</th>
              </tr>
            </thead>
            <tbody>
              {list.map(({ member, day }) => (
                <tr key={member.id}>
                  <th scope="row">{nameOf(member)}</th>
                  <td>{day ? <span className={`badge badge-${TONE[day.state]}`}>{TEAM_STATE_LABEL[day.state]}</span> : <span className="muted">Could not load</span>}</td>
                  <td>{day?.timeIn ? hhmm(day.timeIn) : "—"}</td>
                  <td>{day?.timeOut ? hhmm(day.timeOut) : day?.state === "in" ? "still in" : "—"}</td>
                  <td>{day?.workedMin !== null && day?.workedMin !== undefined ? hm(day.workedMin) : "—"}</td>
                  <td>{day && day.punches.length > 0 ? day.punches.map((p) => `${p.direction} ${hhmm(p.punchedAt)}`).join(" · ") : "—"}</td>
                  <td>
                    <PunchPlaces punches={(day?.punches ?? []).filter((p) => p.location || p.locationStatus)} who={nameOf(member)} empty={day && day.punches.length > 0 ? "Not recorded" : "—"} />
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
    </section>
  );
}
