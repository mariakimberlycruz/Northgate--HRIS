import { useMemo, useState } from "react";
import { request } from "../api";
import { SelectField, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Status, todayIso } from "../ui";
import { orgLabel, useOrg, usePeople } from "./shared";
import { clock12 } from "../ops";

// D276: HR changes a whole team's schedule at once: a department, a branch, or a manager's direct reports.
//   "From a date": a new regular shift for everyone (each person's old shift ends the day before).
//   "Day by day": a month as a list, day 1 to the last day, each day a shift, a day off, or "keep usual". After the last day everyone is
//   back on their usual shift. Check first (nothing is kept), leave people out if needed, then apply.

export interface ShiftOption {
  id: string;
  code: string;
  name: string;
  start: string;
  end: string;
  restDays: number[] | null;
  active: boolean;
}
interface TeamReport {
  dryRun: boolean;
  mode: "from" | "days";
  total: number;
  changed: number;
  skipped: number;
  people: Array<{ employeeId: string; employeeNo: string; name: string; outcome: "changed" | "skipped"; note?: string; keptDays?: string[] }>;
}
type TeamBy = "department" | "branch" | "manager";
/** A day's choice: "" keeps the person's usual schedule (not sent), "off" is a day off, else a shift id. */
type DayChoice = string;

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** Every date of a month ("2026-12") in order. */
export function monthDays(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return [];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}
/** Fill every day with one shift; its own rest days become days off (a shift with none keeps the usual rest days). */
export function fillWith(dates: string[], shift: ShiftOption): Record<string, DayChoice> {
  const out: Record<string, DayChoice> = {};
  for (const d of dates) out[d] = shift.restDays && shift.restDays.includes(weekdayOf(d)) ? "off" : shift.id;
  return out;
}
const shiftLabel = (s: ShiftOption) => `${s.name} (${clock12(s.start)} to ${clock12(s.end)}${s.end <= s.start ? " next day" : ""})`;
const shiftHours = (s: ShiftOption) => `${clock12(s.start)} – ${clock12(s.end)}${s.end <= s.start ? " +1" : ""}`;

/** The month as a calendar, a week to a row: each day a compact pick of "keep usual", a day off, or a shift. */
function MonthCalendar({ month, dates, choice, shifts, onPick }: { month: string; dates: string[]; choice: Record<string, DayChoice>; shifts: ShiftOption[]; onPick: (date: string, v: DayChoice) => void }) {
  if (dates.length === 0) return null;
  const lead = weekdayOf(dates[0]!);
  const byId = new Map(shifts.map((s) => [s.id, s]));
  const offs = dates.filter((d) => choice[d] === "off").length;
  const set = dates.filter((d) => (choice[d] ?? "") !== "" && choice[d] !== "off").length;
  const title = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <div className="mcal">
      <div className="mcal-head">
        <strong>{title}</strong>
        <span className="muted">
          {set} on a shift · {offs} off · {dates.length - set - offs} usual
        </span>
      </div>
      <div className="mcal-grid" role="group" aria-label={`Shift for each day of ${title}`}>
        {WEEKDAY_SHORT.map((w) => (
          <div key={w} className="mcal-wd" aria-hidden="true">
            {w}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`b${i}`} className="mcal-blank" aria-hidden="true" />
        ))}
        {dates.map((d, i) => {
          const v = choice[d] ?? "";
          const wd = weekdayOf(d);
          const s = v && v !== "off" ? byId.get(v) : undefined;
          return (
            <div key={d} className={`mcal-day${v === "off" ? " is-off" : s ? " is-set" : ""}${wd === 0 || wd === 6 ? " is-weekend" : ""}`}>
              <div className="mcal-num">
                <span>{i + 1}</span>
                <span className="mcal-wd-inline">{WEEKDAY_SHORT[wd]}</span>
              </div>
              <select
                aria-label={`Shift on ${WEEKDAY_SHORT[wd]} ${d}`}
                title={s ? shiftLabel(s) : v === "off" ? "Day off" : "Keep usual"}
                value={v}
                onChange={(e) => onPick(d, e.target.value)}
              >
                <option value="">Usual</option>
                <option value="off">Day off</option>
                {shifts.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <div className="mcal-sub">{s ? shiftHours(s) : v === "off" ? "Rest day" : " "}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TeamScheduleCard({ shifts, onDone }: { shifts: ShiftOption[]; onDone: () => void }) {
  const org = useOrg();
  const people = usePeople();
  const [by, setBy] = useState<TeamBy>("department");
  const [teamId, setTeamId] = useState("");
  const [mode, setMode] = useState<"from" | "days">("days");
  const [shiftId, setShiftId] = useState("");
  const [from, setFrom] = useState(todayIso());
  const nextMonth = useMemo(() => {
    const t = new Date();
    return new Date(Date.UTC(t.getFullYear(), t.getMonth() + 1, 1)).toISOString().slice(0, 7);
  }, []);
  const [month, setMonth] = useState(nextMonth);
  const [choice, setChoice] = useState<Record<string, DayChoice>>({});
  const [fill, setFill] = useState("");
  const [replace, setReplace] = useState(false);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<TeamReport | null>(null);
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const act = useAction();

  const active = shifts.filter((s) => s.active);
  const options = active.map((s) => ({ value: s.id, label: shiftLabel(s) }));
  const dates = monthDays(month);
  const teamOptions =
    by === "department"
      ? org.data?.departments.map((d) => ({ value: d.id, label: orgLabel(d) })) ?? []
      : by === "branch"
        ? org.data?.branches.map((d) => ({ value: d.id, label: orgLabel(d) })) ?? []
        : people.list.map((p) => ({ value: p.id, label: `${p.firstName} ${p.lastName} (${p.employeeNo})` }));
  const sentDays = dates.filter((d) => (choice[d] ?? "") !== "").map((d) => ({ date: d, shiftId: choice[d] === "off" ? null : choice[d]! }));
  const body = {
    team: { by, id: teamId },
    ...(mode === "from" ? { mode, shiftId, effectiveFrom: from } : { mode, days: sentDays, replaceExisting: replace }),
    exclude: [...left],
  };
  const key = JSON.stringify(body);
  const ready = teamId !== "" && (mode === "from" ? shiftId !== "" && from !== "" : sentDays.length > 0);
  const stale = () => {
    setReport(null);
    setCheckedKey(null);
  };

  async function run(dryRun: boolean) {
    const r = await act.run(() => request<TeamReport>("POST", "/v1/attendance/team-schedule", { ...body, dryRun }));
    if (!r) return;
    setReport(r);
    setCheckedKey(dryRun ? key : null);
    if (!dryRun) {
      setLeft(new Set());
      onDone();
    }
  }

  return (
    <Card
      title="Change a team's schedule"
      info={
        <>
          <p>For a whole department, branch, or a manager's direct reports, as they are today.</p>
          <ul>
            <li>From a date: everyone moves to a new regular shift; their old shift ends the day before.</li>
            <li>Day by day: pick a month, then a shift or a day off for each day. "Usual" leaves that day as it is. After the last day everyone is back on their usual shift.</li>
            <li>Days a person already has changed (an approved swap or day off) are kept unless you tick "Replace".</li>
            <li>Check first: nothing changes until you apply. You can leave people out after the check.</li>
          </ul>
        </>
      }
    >
      <div className="row">
        <SelectField
          label="Team by"
          value={by}
          onChange={(v) => {
            setBy(v as TeamBy);
            setTeamId("");
            setLeft(new Set());
            stale();
          }}
          options={[
            { value: "department", label: "Department" },
            { value: "branch", label: "Branch" },
            { value: "manager", label: "Manager's direct reports" },
          ]}
        />
        <SelectField
          label={by === "manager" ? "Manager" : by === "branch" ? "Branch" : "Department"}
          value={teamId}
          onChange={(v) => {
            setTeamId(v);
            setLeft(new Set());
            stale();
          }}
          options={teamOptions}
          empty="Choose…"
        />
      </div>
      <fieldset>
        <legend>What changes</legend>
        <label className="check">
          <input type="radio" name="team-mode" checked={mode === "days"} onChange={() => { setMode("days"); stale(); }} />
          Day by day for a month
        </label>
        <label className="check">
          <input type="radio" name="team-mode" checked={mode === "from"} onChange={() => { setMode("from"); stale(); }} />
          A new regular shift from a date
        </label>
      </fieldset>

      {mode === "from" ? (
        <div className="row">
          <SelectField label="New shift" value={shiftId} onChange={(v) => { setShiftId(v); stale(); }} options={options} empty="Choose a shift" />
          <TextField label="From" type="date" value={from} onChange={(v) => { setFrom(v); stale(); }} required />
        </div>
      ) : (
        <>
          <div className="row toolbar">
            <div className="tb-month">
              <TextField label="Month" type="month" value={month} onChange={(v) => { setMonth(v); setChoice({}); stale(); }} required />
            </div>
            <div className="tb-grow">
              <SelectField label="Fill every day with" value={fill} onChange={setFill} options={options} empty="Choose a shift" />
            </div>
            <button
              type="button"
              disabled={!fill}
              onClick={() => {
                const s = active.find((x) => x.id === fill);
                if (s) setChoice(fillWith(dates, s));
                stale();
              }}
            >
              Fill
            </button>
            <button type="button" onClick={() => { setChoice({}); stale(); }}>
              Clear
            </button>
          </div>
          <MonthCalendar
            month={month}
            dates={dates}
            choice={choice}
            shifts={active}
            onPick={(d, v) => {
              setChoice((c) => ({ ...c, [d]: v }));
              stale();
            }}
          />
          <label className="check">
            <input type="checkbox" checked={replace} onChange={(e) => { setReplace(e.target.checked); stale(); }} />
            Replace days a person already has changed (approved swaps and days off)
          </label>
        </>
      )}

      <div className="row">
        <button type="button" onClick={() => void run(true)} disabled={!ready || act.busy}>
          Check (dry run)
        </button>
        <button type="button" className="primary" onClick={() => void run(false)} disabled={!ready || checkedKey !== key || act.busy}>
          Apply to the team
        </button>
      </div>
      <ErrorNote error={act.error} />
      {report ? (
        <div role="status">
          <Status
            message={`${report.dryRun ? "Check finished" : "Schedule changed"}: ${report.total} in the team, ${report.changed} ${report.dryRun ? "would change" : "changed"}, ${report.skipped} skipped.`}
          />
          <DataTable caption="People in the team" filter={false}>
            <thead>
              <tr>
                {report.dryRun ? <th scope="col">Include</th> : null}
                <th scope="col">Employee</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {report.people.length === 0 ? (
                <tr>
                  <td colSpan={3}>No one is in this team today.</td>
                </tr>
              ) : (
                report.people.map((p) => (
                  <tr key={p.employeeId}>
                    {report.dryRun ? (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Include ${p.name}`}
                          checked={!left.has(p.employeeId)}
                          onChange={(e) => {
                            const next = new Set(left);
                            if (e.target.checked) next.delete(p.employeeId);
                            else next.add(p.employeeId);
                            setLeft(next);
                          }}
                        />
                      </td>
                    ) : null}
                    <th scope="row">
                      {p.name} ({p.employeeNo})
                    </th>
                    <td>
                      {p.outcome === "changed" ? (report.dryRun ? "Will change" : "Changed") : `Skipped: ${p.note ?? ""}`}
                      {p.keptDays && p.keptDays.length > 0 ? ` (keeps ${p.keptDays.length} day${p.keptDays.length === 1 ? "" : "s"} already changed)` : ""}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          {report.dryRun && left.size > 0 ? <p className="muted">You changed who is included. Check again before you apply.</p> : null}
        </div>
      ) : null}
    </Card>
  );
}
