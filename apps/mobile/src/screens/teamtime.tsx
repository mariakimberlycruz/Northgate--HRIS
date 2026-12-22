import { useMemo, useState } from "react";
import { Linking, View } from "react-native";
import type { Me } from "../lib/access";
import { request } from "../lib/api";
import { addDays, fmtDate, fmtTime, mins, qs, todayIso } from "../lib/format";
import { mapUrl, teamDay, TEAM_STATE_LABEL, type TeamDay, type TeamPunch, type TeamState } from "../lib/ops";
import { Badge, Button, Card, Item, List, LoadState, RowWrap, T, useLoad, type Tone } from "../ui/kit";
import { useDirectoryNames } from "../ui/shared";

// The manager's view of their team's time in and time out for one day (same as the web app's card). It reads only what the API
// already lets a manager read for their own team (attendance.read, team scope): the team list and each person's punches.

interface Member {
  id: string;
  firstName?: string;
  lastName?: string;
  employeeNo?: string;
}

const TONE: Record<TeamState, Tone> = { in: "ok", out: "info", none: "warn", "missing-out": "danger" };
const ORDER: Record<TeamState, number> = { in: 0, "missing-out": 1, none: 2, out: 3 };

export function TeamTimeCard({ me }: { me: Me }) {
  const today = todayIso();
  const [date, setDate] = useState(today);
  const isToday = date === today;
  const name = useDirectoryNames();
  const team = useLoad(() => request<{ items: Member[] }>("GET", "/v1/employees?limit=200"), []);
  const members = useMemo(() => (team.data?.items ?? []).filter((m) => m.id !== me.employee?.id), [team.data, me.employee?.id]);
  const ids = members.map((m) => m.id).join(",");
  const rows = useLoad(
    () =>
      Promise.all(
        members.map((member) =>
          request<{ punches: TeamPunch[] }>("GET", `/v1/attendance/employees/${member.id}/punches${qs({ from: date, to: date })}`)
            .then((r) => ({ member, day: teamDay(r.punches, isToday) as TeamDay | null }))
            .catch(() => ({ member, day: null as TeamDay | null })),
        ),
      ),
    [ids, date, isToday],
  );
  const nameOf = (m: Member) => name(m.id) || [m.firstName, m.lastName].filter(Boolean).join(" ") || m.employeeNo || "Team member";
  const list = [...(rows.data ?? [])].sort((a, b) => (a.day ? ORDER[a.day.state] : 9) - (b.day ? ORDER[b.day.state] : 9) || nameOf(a.member).localeCompare(nameOf(b.member)));
  const count = (s: TeamState) => list.filter((r) => r.day?.state === s).length;

  return (
    <Card title={`Team time in / out · ${isToday ? "today" : fmtDate(date)}`} right={<Button small kind="ghost" icon="refresh-outline" label="Refresh" onPress={() => rows.reload()} />}>
      <RowWrap gap={8}>
        <Button small label="Previous day" icon="chevron-back-outline" onPress={() => setDate(addDays(date, -1))} />
        {!isToday ? <Button small label="Next day" icon="chevron-forward-outline" onPress={() => setDate(addDays(date, 1))} /> : null}
        {!isToday ? <Button small kind="ghost" label="Today" onPress={() => setDate(today)} /> : null}
      </RowWrap>
      <LoadState l={team} what="your team" empty="No one reports to you yet." isEmpty={() => members.length === 0} />
      {members.length > 0 ? <LoadState l={rows} what="your team's time" /> : null}
      {rows.data && members.length > 0 ? (
        <View style={{ gap: 6 }}>
          <T v="muted">
            {isToday ? `${count("in")} clocked in now · ` : ""}
            {count("out")} clocked out · {count("none")} no time in{count("missing-out") ? ` · ${count("missing-out")} no time out` : ""}
          </T>
          <List>
            {list.map(({ member, day }) => (
              <Item
                key={member.id}
                title={nameOf(member)}
                sub={
                  day
                    ? `In ${day.timeIn ? fmtTime(day.timeIn) : "—"} · Out ${day.timeOut ? fmtTime(day.timeOut) : day.state === "in" ? "still in" : "—"}${day.workedMin !== null ? ` · ${mins(day.workedMin)}` : ""}`
                    : "Could not load"
                }
                lines={[day && day.punches.length > 1 ? day.punches.map((p) => `${p.direction} ${fmtTime(p.punchedAt)}`).join(" · ") : null]}
                right={day ? <Badge text={TEAM_STATE_LABEL[day.state]} tone={TONE[day.state]} /> : undefined}
                extra={
                  day && day.punches.some((p) => p.location || p.locationStatus) ? (
                    <RowWrap gap={6}>
                      {day.punches.map((p) =>
                        p.location ? (
                          <Button
                            key={p.id}
                            small
                            kind="ghost"
                            icon="location-outline"
                            label={`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)} · map`}
                            onPress={() => void Linking.openURL(mapUrl(p.location!))}
                          />
                        ) : p.locationStatus ? (
                          <T key={p.id} v="small">
                            {`${p.direction === "in" ? "In" : "Out"} ${fmtTime(p.punchedAt)}: ${p.locationStatus === "denied" ? "location not allowed" : "location not available"}`}
                          </T>
                        ) : null,
                      )}
                    </RowWrap>
                  ) : undefined
                }
              />
            ))}
          </List>
        </View>
      ) : null}
    </Card>
  );
}
