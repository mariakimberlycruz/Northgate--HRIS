import { useEffect, useId, useRef, useState } from "react";
import { qs, request, type Me } from "./api";
import { Icon } from "./icons";
import type { ScheduleDay } from "./schedule";
import { clock12 } from "./ops";
import { messageOf, todayIso } from "./ui";

// My calendar (D228): a calendar button in the top bar opens a month with the person's own schedule (their shift's hours, or a rest
// day), the company's holidays, and birthdays of people who switched greetings on (and their own). Pick a day to read what is on it;
// below the month, the holidays and birthdays in it are listed. Closes on Escape, a click outside it, or a screen change, like the bell.

interface Holiday {
  id: string;
  date: string;
  name: string;
  dayType: "regular_holiday" | "special_nonworking" | "special_working";
}
interface Birthday {
  employeeId: string;
  name: string;
  date: string;
  mine: boolean;
}
interface MonthData {
  schedule: Map<string, ScheduleDay>;
  holidays: Map<string, Holiday>;
  birthdays: Map<string, Birthday[]>;
  scheduleError: string | null;
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_TYPE: Record<Holiday["dayType"], string> = { regular_holiday: "Regular holiday", special_nonworking: "Special non-working day", special_working: "Special working day" };
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monthName = (ym: string) => new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
const longDay = (iso: string) => new Intl.DateTimeFormat("en-PH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const shiftMonth = (ym: string, n: number) => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
/** The weeks a month touches (four to six), Sunday first, so the panel stays short. */
function gridOf(ym: string): string[] {
  const first = `${ym}-01`;
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const inMonth = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const start = addDays(first, -lead);
  return Array.from({ length: Math.ceil((lead + inMonth) / 7) * 7 }, (_, i) => addDays(start, i));
}

async function loadMonth(ym: string, employeeId: string | null): Promise<MonthData> {
  const days = gridOf(ym);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const years = [...new Set([from.slice(0, 4), to.slice(0, 4)])];
  const [sched, hol, bd] = await Promise.all([
    employeeId
      ? request<{ days: ScheduleDay[] }>("GET", `/v1/attendance/employees/${employeeId}/schedule${qs({ from, to })}`).then(
          (r) => ({ days: r.days, error: null as string | null }),
          (e: unknown) => ({ days: [] as ScheduleDay[], error: messageOf(e) }),
        )
      : Promise.resolve({ days: [] as ScheduleDay[], error: null }),
    Promise.all(years.map((y) => request<{ items: Holiday[] }>("GET", `/v1/leave/holidays${qs({ year: y })}`).catch(() => ({ items: [] as Holiday[] })))),
    request<{ items: Birthday[] }>("GET", `/v1/birthdays${qs({ from, to })}`).catch(() => ({ items: [] as Birthday[] })),
  ]);
  const birthdays = new Map<string, Birthday[]>();
  for (const b of bd.items) birthdays.set(b.date, [...(birthdays.get(b.date) ?? []), b]);
  return {
    schedule: new Map(sched.days.map((d) => [d.date, d])),
    holidays: new Map(hol.flatMap((h) => h.items).map((h) => [h.date, h])),
    birthdays,
    scheduleError: sched.error,
  };
}

const workText = (d: ScheduleDay | undefined): string | null => (!d ? null : d.restDay ? "Rest day" : d.start && d.end ? `${d.shiftName ?? "Shift"}, ${clock12(d.start)} to ${clock12(d.end)}` : "No shift set");
const birthdayText = (b: Birthday) => (b.mine ? "Your birthday" : `${b.name}'s birthday`);

export function CalendarButton({ me, routeKey }: { me: Me; routeKey: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => setOpen(false), [routeKey]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="nb cal" ref={box}>
      <button ref={btn} type="button" className="ib" aria-label="My calendar" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <Icon name="calendar" />
      </button>
      {open ? <CalendarPanel id={panelId} me={me} /> : null}
    </div>
  );
}

function CalendarPanel({ id, me }: { id: string; me: Me }) {
  const today = todayIso();
  const [ym, setYm] = useState(today.slice(0, 7));
  const [picked, setPicked] = useState(today);
  const [data, setData] = useState<MonthData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const employeeId = me.employee?.id ?? null;

  useEffect(() => {
    let live = true;
    setData(null);
    loadMonth(ym, employeeId).then(
      (d) => live && (setData(d), setError(null)),
      (e: unknown) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [ym, employeeId]);

  const days = gridOf(ym);
  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const go = (n: number) => {
    const next = shiftMonth(ym, n);
    setYm(next);
    setPicked(next === today.slice(0, 7) ? today : `${next}-01`);
  };
  const toToday = () => {
    setYm(today.slice(0, 7));
    setPicked(today);
  };
  const labelOf = (d: string) => {
    const parts = [longDay(d)];
    if (d === today) parts.push("today");
    const w = workText(data?.schedule.get(d));
    if (w) parts.push(w);
    const h = data?.holidays.get(d);
    if (h) parts.push(`${h.name} (${DAY_TYPE[h.dayType]})`);
    for (const b of data?.birthdays.get(d) ?? []) parts.push(birthdayText(b));
    return parts.join(", ");
  };
  const sel = {
    work: workText(data?.schedule.get(picked)),
    holiday: data?.holidays.get(picked),
    birthdays: data?.birthdays.get(picked) ?? [],
  };
  const inMonth = (d: string) => d.slice(0, 7) === ym;
  const events = data
    ? [
        ...[...data.holidays.values()].filter((h) => inMonth(h.date)).map((h) => ({ date: h.date, kind: "holiday" as const, text: h.name, sub: DAY_TYPE[h.dayType] })),
        ...[...data.birthdays.values()].flat().filter((b) => inMonth(b.date)).map((b) => ({ date: b.date, kind: "birthday" as const, text: birthdayText(b), sub: "" })),
      ].sort((a, b) => a.date.localeCompare(b.date))
    : [];

  return (
    <section id={id} className="nb-panel cal-panel" aria-labelledby={headingId}>
      <div className="nb-head cal-head">
        <h2 id={headingId} className="h3">
          My calendar
        </h2>
        <span className="cal-month" aria-live="polite">
          {monthName(ym)}
        </span>
        <span className="cal-nav">
          <button type="button" className="ib ib-sm" onClick={() => go(-1)} aria-label="Previous month">
            <Icon name="chev-left" />
          </button>
          <button type="button" className="nb-link" onClick={toToday}>
            Today
          </button>
          <button type="button" className="ib ib-sm" onClick={() => go(1)} aria-label="Next month">
            <Icon name="chev" />
          </button>
        </span>
      </div>
      <div className="cal-body">
        {error ? (
          <p className="nb-empty" role="alert">
            {error}
          </p>
        ) : null}
        {data?.scheduleError ? <p className="nb-empty muted">Your schedule could not be shown: {data.scheduleError}</p> : null}
        <table className="cal-grid" aria-busy={!data}>
          <caption className="sr-only">{monthName(ym)}: pick a day to see your schedule, holidays and birthdays on it</caption>
          <thead>
            <tr>
              {WD.map((w) => (
                <th key={w} scope="col" abbr={w}>
                  {w.slice(0, 2)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((wk) => (
              <tr key={wk[0]}>
                {wk.map((d) => {
                  const s = data?.schedule.get(d);
                  const h = data?.holidays.get(d);
                  const b = data?.birthdays.get(d);
                  const cls = ["cal-d", inMonth(d) ? "" : "cal-out", d === today ? "cal-today" : "", d === picked ? "cal-picked" : "", s?.restDay ? "cal-rest" : "", h ? `cal-hol cal-${h.dayType}` : ""].filter(Boolean).join(" ");
                  return (
                    <td key={d}>
                      <button type="button" className={cls} aria-pressed={d === picked} aria-label={labelOf(d)} onClick={() => setPicked(d)}>
                        <span className="cal-n">{Number(d.slice(8))}</span>
                        <span className="cal-dots" aria-hidden="true">
                          {s && !s.restDay && s.start ? <i className="dot-work" /> : null}
                          {h ? <i className="dot-hol" /> : null}
                          {b ? <i className="dot-bday" /> : null}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="cal-legend" aria-label="What the marks mean">
          <li>
            <i className="dot-work" aria-hidden="true" /> Work day
          </li>
          <li>
            <i className="dot-hol" aria-hidden="true" /> Holiday
          </li>
          <li>
            <i className="dot-bday" aria-hidden="true" /> Birthday
          </li>
        </ul>
        <div className="cal-day" aria-live="polite">
          <strong>
            {longDay(picked)}
            {picked === today ? " (today)" : ""}
          </strong>
          {!data ? <span className="muted">Loading…</span> : null}
          {data ? (
            <ul>
              {employeeId ? (
                <li>
                  <Icon name="clock" />
                  <span>{sel.work ?? "Outside your schedule"}</span>
                </li>
              ) : null}
              {sel.holiday ? (
                <li className="cal-ev-hol">
                  <Icon name="award" />
                  <span>
                    {sel.holiday.name} <span className="muted">· {DAY_TYPE[sel.holiday.dayType]}</span>
                  </span>
                </li>
              ) : null}
              {sel.birthdays.map((b) => (
                <li key={b.employeeId} className="cal-ev-bday">
                  <span aria-hidden="true">🎂</span>
                  <span>{birthdayText(b)}</span>
                </li>
              ))}
              {!employeeId && !sel.holiday && sel.birthdays.length === 0 ? <li className="muted">Nothing on this day.</li> : null}
            </ul>
          ) : null}
        </div>
        <div className="cal-events">
          <h3 className="cal-sub">Holidays and birthdays in {monthName(ym)}</h3>
          {data && events.length === 0 ? <p className="muted">None this month.</p> : null}
          <ul>
            {events.map((e) => (
              <li key={`${e.kind}-${e.date}-${e.text}`} className={`cal-ev-${e.kind === "holiday" ? "hol" : "bday"}`}>
                <button type="button" className="cal-ev" onClick={() => setPicked(e.date)}>
                  <span className="cal-ev-date">{new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${e.date}T00:00:00Z`))}</span>
                  <span className="cal-ev-text">
                    <span className="cal-ev-name">
                      {e.kind === "birthday" ? <span aria-hidden="true">🎂 </span> : null}
                      {e.text}
                    </span>
                    {e.sub ? <span className="cal-ev-kind">{e.sub}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
