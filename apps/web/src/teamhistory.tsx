import { useMemo } from "react";
import { request, qs, type DirectoryItem, type Me } from "./api";
import { PunchPlaces, placesByDay, type PlacedPunch } from "./punch-places";
import { hm, punchDays, type PunchDay, type RawPunch } from "./mytime-data";
import { dayState, weekday } from "./mytime";
import { hhmm, type Day } from "./ops";
import { DataTable, ErrorNote, fmtDate, Loading, useLoad } from "./ui";

// A manager's Home shows their team's time history in place of their own (D219): each person on the team, each day of the last two
// weeks, newest first, with the same columns and status words as the employee's own Time history. It reads only what the API already
// lets a manager read for their team (attendance.read, team scope): the team list and each person's punches and computed days. Rest days
// with no punches are left out, so the table shows the days that matter; the table's own filters pick a person, a status or a day.
// The manager's own history stays on the Time clock page.

interface Member {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeNo?: string;
}
interface PersonDays {
  member: Member;
  rows: PunchDay[];
  places: Map<string, PlacedPunch[]>;
  days: Map<string, Day>;
  failed: boolean;
}

export function TeamHistoryCard({ me, from, today }: { me: Me; from: string; today: string }) {
  const people = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] })), []);
  // only the viewer's reporting line (D248)
  const team = useLoad(() => request<{ items: Member[] }>("GET", "/v1/employees?limit=200&team=mine"), []);
  const members = useMemo(() => (team.data?.items ?? []).filter((m) => m.id !== me.employee?.id), [team.data, me.employee?.id]);
  const ids = members.map((m) => m.id).join(",");
  const data = useLoad(
    async (): Promise<PersonDays[]> =>
      Promise.all(
        members.map(async (member) => {
          try {
            const [p, d] = await Promise.all([
              request<{ punches: RawPunch[] }>("GET", `/v1/attendance/employees/${member.id}/punches${qs({ from, to: today })}`),
              request<{ days: Day[] }>("GET", `/v1/attendance/employees/${member.id}/days${qs({ from, to: today })}`).catch(() => ({ days: [] as Day[] })),
            ]);
            return { member, rows: punchDays(p.punches, from, today), places: placesByDay(p.punches), days: new Map(d.days.map((x) => [x.workDate, x])), failed: false };
          } catch {
            return { member, rows: [], places: new Map(), days: new Map(), failed: true };
          }
        }),
      ),
    [ids, from, today],
  );
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);
  const nameOf = (m: Member) => name.get(m.id) ?? ([m.firstName, m.lastName].filter(Boolean).join(" ") || m.employeeNo || "Team member");

  const lines = (data.data ?? [])
    .flatMap((p) =>
      p.rows.map((r) => ({ p, r, d: p.days.get(r.date) })).filter(({ r, d }) => r.timeIn || !(d?.restDay || d?.status === "restday")),
    )
    .sort((a, b) => b.r.date.localeCompare(a.r.date) || nameOf(a.p.member).localeCompare(nameOf(b.p.member)));
  const failed = (data.data ?? []).filter((p) => p.failed).map((p) => nameOf(p.member));

  return (
    <section className="card mt-hist" aria-labelledby="teamhist-h">
      <div className="card-head">
        <h2 id="teamhist-h">My team's time history</h2>
        <a className="button small" href="#/time">
          My own history and team time
        </a>
      </div>
      {team.loading || data.loading ? <Loading what="your team's time" /> : <ErrorNote error={team.error ?? data.error} />}
      {team.data && members.length === 0 ? <p className="muted">No one reports to you yet.</p> : null}
      {failed.length > 0 ? <p className="muted">Could not load the time of {failed.join(", ")}.</p> : null}
      {data.data && members.length > 0 ? (
        <DataTable caption="Time in and time out of the people on my team, newest first" limit={14}>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Name</th>
              <th scope="col">Time in</th>
              <th scope="col">Time out</th>
              <th scope="col">Worked</th>
              <th scope="col">Status</th>
              <th scope="col">Location</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ p, r, d }) => {
              const worked = d ? d.workedMinutes : r.inMin !== null && r.outMin !== null ? Math.max(0, r.outMin - r.inMin) : null;
              const st = dayState(r, d, today);
              return (
                <tr key={`${p.member.id}:${r.date}`}>
                  <th scope="row">
                    {weekday(r.date)} {fmtDate(r.date)}
                  </th>
                  <td>{nameOf(p.member)}</td>
                  <td>{r.timeIn ? hhmm(r.timeIn) : "—"}</td>
                  <td>{r.timeOut ? hhmm(r.timeOut) : r.timeIn ? (r.date === today ? "still in" : "missing") : "—"}</td>
                  <td>{worked !== null && (r.timeIn || worked > 0) ? hm(worked) : "—"}</td>
                  <td>
                    <span className={`pill pill-${st.tone}`}>{st.label}</span>
                  </td>
                  <td>
                    <PunchPlaces punches={p.places.get(r.date) ?? []} who={nameOf(p.member)} empty={r.timeIn ? "Not recorded" : "—"} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      ) : null}
    </section>
  );
}
