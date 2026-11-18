import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { request } from "../lib/api";
import { fmtDate, fmtTime, mins, qs, todayIso } from "../lib/format";
import { addMonth, lateByMonth, lateRows, type LateDay } from "../lib/ops";
import { Button, Card, Item, List, LoadState, RowWrap, T, useLoad } from "../ui/kit";
import { useTheme } from "../ui/theme";

// "Late arrivals" on the phone's Home and Time screens (D198), same as the web app: times late this month, total and average, the last
// six months, and each late day with the time in. Own records only.

const MONTHS = 6;
const monthName = (m: string, long = true) => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString("en-PH", { month: long ? "long" : "short", ...(long ? { year: "numeric" } : {}), timeZone: "UTC" });
};

export function LateCard({ employeeId }: { employeeId: string }) {
  const { c } = useTheme();
  const today = todayIso();
  const thisMonth = today.slice(0, 7);
  const first = addMonth(thisMonth, -(MONTHS - 1));
  const [month, setMonth] = useState(thisMonth);
  const days = useLoad(() => request<{ days: LateDay[] }>("GET", `/v1/attendance/employees/${employeeId}/days${qs({ from: `${first}-01`, to: today })}`), [employeeId, first, today]);
  const [y, mo] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  const to = last < today ? last : today;
  const punches = useLoad(
    () => request<{ punches: Array<{ direction: string; punchedAt: string }> }>("GET", `/v1/attendance/employees/${employeeId}/punches${qs({ from: `${month}-01`, to })}`).catch(() => ({ punches: [] })),
    [employeeId, month, to],
  );
  const byMonth = lateByMonth(days.data?.days ?? [], Array.from({ length: MONTHS }, (_, i) => addMonth(first, i)));
  const rows = lateRows(days.data?.days ?? [], punches.data?.punches ?? [], month);
  const total = rows.reduce((n, r) => n + r.minutes, 0);
  const max = Math.max(1, ...byMonth.map((m) => m.count));

  return (
    <Card title={`Late arrivals · ${monthName(month)}`}>
      <LoadState l={days} what="your attendance" />
      {days.data ? (
        <View style={{ gap: 12 }}>
          <RowWrap gap={8}>
            {[
              ["Times late", String(rows.length)],
              ["Total late", rows.length ? mins(total) : "0"],
              ["Average", rows.length ? `${Math.round(total / rows.length)} min` : "—"],
            ].map(([k, v]) => (
              <View key={k} style={{ flex: 1, minWidth: 90, padding: 10, borderRadius: 10, backgroundColor: c.surface2 }}>
                <T v="small">{k}</T>
                <Text style={{ color: k === "Times late" && rows.length ? c.warn : c.text, fontSize: 22, fontWeight: "700" }}>{v}</Text>
              </View>
            ))}
          </RowWrap>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, height: 96 }} accessibilityLabel="Times late per month">
            {byMonth.map((m) => (
              <Pressable
                key={m.month}
                onPress={() => setMonth(m.month)}
                accessibilityRole="button"
                accessibilityState={{ selected: m.month === month }}
                accessibilityLabel={`${monthName(m.month)}: ${m.count} times late`}
                style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", height: "100%", borderRadius: 8, borderWidth: 1, borderColor: m.month === month ? c.accent : "transparent", paddingVertical: 4 }}
              >
                <View style={{ width: "50%", height: Math.max(3, Math.round((m.count / max) * 52)), backgroundColor: c.warn, borderRadius: 3 }} />
                <Text style={{ color: c.text, fontWeight: "700", fontSize: 13 }}>{m.count}</Text>
                <Text style={{ color: c.muted, fontSize: 11 }}>{monthName(m.month, false)}</Text>
              </Pressable>
            ))}
          </View>
          {rows.length === 0 ? (
            <T v="muted">No late arrivals in {monthName(month)}.</T>
          ) : (
            <List>
              {rows.map((r) => (
                <Item key={r.date} title={fmtDate(r.date)} sub={`Time in ${r.timeIn ? fmtTime(r.timeIn) : "—"}`} right={<T style={{ color: c.warn, fontWeight: "700" }}>{r.minutes} min late</T>} />
              ))}
            </List>
          )}
          <RowWrap gap={8}>
            <Button small label="Previous month" icon="chevron-back-outline" disabled={month <= first} onPress={() => setMonth(addMonth(month, -1))} />
            <Button small label="Next month" icon="chevron-forward-outline" disabled={month >= thisMonth} onPress={() => setMonth(addMonth(month, 1))} />
          </RowWrap>
        </View>
      ) : null}
    </Card>
  );
}
