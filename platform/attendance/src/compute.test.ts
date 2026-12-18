import { describe, expect, it } from "vitest";
import { absMinute, attribute, computeDay, pairPunches, type DayInput, type ShiftSpec } from "./compute.js";

// AC-20: a golden punches dataset gives the expected worked, late, undertime, overtime and night-differential minutes.
// Every figure here is a synthetic example worked out by hand; none is a statutory number. Times are local (Manila).

const hm = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const D = "2025-03-03"; // a Monday
const at = (date: string, time: string): number => absMinute(date, hm(time));
const nextDay = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

const DAY: ShiftSpec = { kind: "fixed", startMin: hm("08:00"), endMin: hm("17:00"), breakMin: 60, graceMin: 5, requiredMin: 0 };
const NIGHT: ShiftSpec = { kind: "fixed", startMin: hm("22:00"), endMin: hm("22:00") + 480, breakMin: 0, graceMin: 0, requiredMin: 0 };
const FLEX: ShiftSpec = { kind: "flexible", startMin: hm("07:00"), endMin: hm("19:00"), breakMin: 0, graceMin: 0, requiredMin: 480 };

type Punch = [date: string, time: string, dir: "in" | "out"];
const run = (shift: ShiftSpec | null, punches: Punch[], over: Partial<DayInput> = {}) => {
  const paired = pairPunches(punches.map(([d, t, dir]) => ({ atAbs: at(d, t), direction: dir })));
  return computeDay({
    date: D, shift, restDay: false, holiday: null, sessions: paired.sessions, openIns: paired.openIns, orphanOuts: paired.orphanOuts,
    approvedOtMin: 0, onLeave: false, isPast: true, nd: { startMin: hm("22:00"), endMin: hm("06:00") }, ...over,
  });
};

describe("AC-20 daily computation (golden punches)", () => {
  const cases: Array<{ name: string; shift: ShiftSpec | null; punches: Punch[]; over?: Partial<DayInput>; expected: Record<string, unknown> }> = [
    { name: "on time, a few minutes either side", shift: DAY, punches: [[D, "07:55", "in"], [D, "17:02", "out"]],
      expected: { scheduledMinutes: 480, workedMinutes: 487, lateMinutes: 0, undertimeMinutes: 0, otAvailableMinutes: 2, otApprovedMinutes: 0, ndMinutes: 0, status: "present" } },
    { name: "late beyond the grace period: counted from the shift start", shift: DAY, punches: [[D, "08:20", "in"], [D, "17:00", "out"]],
      expected: { workedMinutes: 460, lateMinutes: 20, undertimeMinutes: 0, status: "present" } },
    { name: "within the grace period: not late", shift: DAY, punches: [[D, "08:05", "in"], [D, "17:00", "out"]],
      expected: { workedMinutes: 475, lateMinutes: 0 } },
    { name: "one minute past the grace period is late by six", shift: DAY, punches: [[D, "08:06", "in"], [D, "17:00", "out"]],
      expected: { lateMinutes: 6, workedMinutes: 474 } },
    { name: "undertime: leaving early", shift: DAY, punches: [[D, "08:00", "in"], [D, "16:30", "out"]],
      expected: { workedMinutes: 450, lateMinutes: 0, undertimeMinutes: 30, otAvailableMinutes: 0 } },
    { name: "a lunch break punched out and in: the break is not deducted twice", shift: DAY,
      punches: [[D, "08:00", "in"], [D, "12:00", "out"], [D, "13:00", "in"], [D, "17:00", "out"]],
      expected: { workedMinutes: 480, lateMinutes: 0, undertimeMinutes: 0 } },
    { name: "a short lunch: only the unpunched part of the break is deducted", shift: DAY,
      punches: [[D, "08:00", "in"], [D, "12:00", "out"], [D, "12:30", "in"], [D, "17:00", "out"]],
      expected: { workedMinutes: 510 - 30 } },
    { name: "approved overtime within what was worked", shift: DAY, punches: [[D, "08:00", "in"], [D, "19:30", "out"]], over: { approvedOtMin: 90 },
      expected: { workedMinutes: 630, otAvailableMinutes: 150, otApprovedMinutes: 90 } },
    { name: "approved overtime beyond what was worked is capped", shift: DAY, punches: [[D, "08:00", "in"], [D, "19:30", "out"]], over: { approvedOtMin: 240 },
      expected: { otAvailableMinutes: 150, otApprovedMinutes: 150 } },
    { name: "overtime worked but not approved is available, not approved", shift: DAY, punches: [[D, "08:00", "in"], [D, "19:30", "out"]],
      expected: { otAvailableMinutes: 150, otApprovedMinutes: 0 } },
    { name: "a night shift crossing midnight, a few minutes early and late", shift: NIGHT, punches: [[D, "21:58", "in"], [nextDay(D), "06:04", "out"]],
      expected: { scheduledMinutes: 480, workedMinutes: 486, lateMinutes: 0, undertimeMinutes: 0, otAvailableMinutes: 4, ndMinutes: 480, status: "present" } },
    { name: "a night shift, late", shift: NIGHT, punches: [[D, "22:30", "in"], [nextDay(D), "06:00", "out"]],
      expected: { workedMinutes: 450, lateMinutes: 30, ndMinutes: 450 } },
    { name: "a night shift with early departure", shift: NIGHT, punches: [[D, "22:00", "in"], [nextDay(D), "04:00", "out"]],
      expected: { workedMinutes: 360, undertimeMinutes: 120, ndMinutes: 360 } },
    { name: "a day shift worked partly into the night window", shift: DAY, punches: [[D, "08:00", "in"], [D, "23:30", "out"]],
      expected: { workedMinutes: 870, otAvailableMinutes: 390, ndMinutes: 90 } },
    { name: "an early-morning stretch inside the night window", shift: DAY, punches: [[D, "05:00", "in"], [D, "17:00", "out"]],
      expected: { workedMinutes: 660, ndMinutes: 60, lateMinutes: 0 } },
    { name: "flexible: full required time, a little over", shift: FLEX, punches: [[D, "09:00", "in"], [D, "17:30", "out"]],
      expected: { scheduledMinutes: 480, workedMinutes: 510, lateMinutes: 0, undertimeMinutes: 0, otAvailableMinutes: 30 } },
    { name: "flexible: short of the required time", shift: FLEX, punches: [[D, "09:00", "in"], [D, "16:00", "out"]],
      expected: { workedMinutes: 420, undertimeMinutes: 60, otAvailableMinutes: 0 } },
    { name: "a missing out-punch on a past day is incomplete", shift: DAY, punches: [[D, "08:00", "in"]],
      expected: { status: "incomplete", workedMinutes: 0, undertimeMinutes: 0, otAvailableMinutes: 0 } },
    { name: "an out-punch with no in-punch is incomplete", shift: DAY, punches: [[D, "17:00", "out"]],
      expected: { status: "incomplete", workedMinutes: 0 } },
    { name: "nobody punched on a scheduled day: absent", shift: DAY, punches: [], expected: { status: "absent", scheduledMinutes: 480, workedMinutes: 0 } },
    { name: "nobody punched but on approved leave", shift: DAY, punches: [], over: { onLeave: true }, expected: { status: "leave" } },
    { name: "worked while on leave counts as present", shift: DAY, punches: [[D, "08:00", "in"], [D, "17:00", "out"]], over: { onLeave: true }, expected: { status: "present" } },
    { name: "a regular holiday nobody worked", shift: DAY, punches: [], over: { holiday: "regular_holiday" }, expected: { status: "holiday", dayType: "regular_holiday" } },
    { name: "a regular holiday that was worked", shift: DAY, punches: [[D, "08:00", "in"], [D, "17:00", "out"]], over: { holiday: "regular_holiday" },
      expected: { status: "present", dayType: "regular_holiday", workedMinutes: 480 } },
    { name: "a special working day is treated like an ordinary one", shift: DAY, punches: [], over: { holiday: "special_working" }, expected: { status: "absent", dayType: "special_working" } },
    { name: "a rest day nobody worked", shift: null, punches: [], over: { restDay: true }, expected: { status: "restday", dayType: "rest_day", restDay: true } },
    { name: "a rest day that was worked: all of it is reported, none is overtime", shift: null, punches: [[D, "09:00", "in"], [D, "15:00", "out"]], over: { restDay: true },
      expected: { status: "present", dayType: "rest_day", restDay: true, scheduledMinutes: 0, workedMinutes: 360, lateMinutes: 0, undertimeMinutes: 0, otAvailableMinutes: 0 } },
    { name: "a holiday that falls on a rest day keeps both facts", shift: null, punches: [], over: { restDay: true, holiday: "special_nonworking" },
      expected: { status: "holiday", dayType: "special_nonworking", restDay: true } },
    { name: "today without punches yet is not absent", shift: DAY, punches: [], over: { isPast: false }, expected: { status: null } },
    { name: "today with an open in-punch is simply present so far", shift: DAY, punches: [[D, "08:00", "in"]], over: { isPast: false }, expected: { status: "present", undertimeMinutes: 0 } },
    { name: "an unscheduled person with no punches has no row", shift: null, punches: [], expected: { status: null } },
  ];

  for (const c of cases) {
    it(c.name, () => expect(run(c.shift, c.punches, c.over)).toMatchObject(c.expected));
  }
});

describe("pairing punches into sessions", () => {
  const p = (time: string, dir: "in" | "out", date = D) => ({ atAbs: at(date, time), direction: dir });
  it("pairs each in with the next out, in time order, whatever order they arrive", () => {
    const r = pairPunches([p("17:00", "out"), p("08:00", "in"), p("13:00", "in"), p("12:00", "out")]);
    expect(r.sessions).toEqual([{ inAbs: at(D, "08:00"), outAbs: at(D, "12:00") }, { inAbs: at(D, "13:00"), outAbs: at(D, "17:00") }]);
    expect(r.openIns).toEqual([]);
    expect(r.orphanOuts).toEqual([]);
  });
  it("an in followed by another in leaves the first open; an out with nothing before it is an orphan", () => {
    const r = pairPunches([p("07:00", "out"), p("08:00", "in"), p("09:00", "in"), p("17:00", "out")]);
    expect(r.orphanOuts).toEqual([at(D, "07:00")]);
    expect(r.openIns).toEqual([at(D, "08:00")]);
    expect(r.sessions).toEqual([{ inAbs: at(D, "09:00"), outAbs: at(D, "17:00") }]);
  });
  it("an out more than 24 hours after its in is not a session", () => {
    const r = pairPunches([p("08:00", "in"), p("10:00", "out", "2025-03-05")]);
    expect(r.sessions).toEqual([]);
    expect(r.openIns).toHaveLength(1);
    expect(r.orphanOuts).toHaveLength(1);
  });
});

describe("which work date a session belongs to", () => {
  const startAbs = (date: string) => (date === D || date === nextDay(D) ? at(date, "22:00") : null);
  it("a shift that crosses midnight belongs to the date it starts", () => {
    expect(attribute(at(D, "21:58"), startAbs)).toBe(D);
    expect(attribute(at(nextDay(D), "00:30"), startAbs)).toBe(D);
  });
  it("without a schedule the local calendar date is used", () => {
    expect(attribute(at(D, "09:00"), () => null)).toBe(D);
    expect(attribute(at(D, "23:59"), () => null)).toBe(D);
    expect(attribute(at(nextDay(D), "00:01"), () => null)).toBe(nextDay(D));
  });
});

describe("the same arrival or departure on the web and on a biometric clock (D332)", () => {
  const P = (d: string, t: string, direction: "in" | "out", source: string) => ({ atAbs: at(d, t), direction, source });
  const d = "2026-03-10";

  it("keeps the earliest in and the latest out when both sources recorded them", () => {
    const r = pairPunches([P(d, "08:05", "in", "web"), P(d, "07:55", "in", "device"), P(d, "17:00", "out", "web"), P(d, "17:10", "out", "device")]);
    expect(r.sessions).toEqual([{ inAbs: at(d, "07:55"), outAbs: at(d, "17:10") }]);
    expect(r.openIns).toEqual([]);
    expect(r.orphanOuts).toEqual([]);
  });

  it("works whichever source is earlier or later", () => {
    const r = pairPunches([P(d, "07:50", "in", "web"), P(d, "08:02", "in", "device"), P(d, "17:20", "out", "web"), P(d, "17:05", "out", "device")]);
    expect(r.sessions).toEqual([{ inAbs: at(d, "07:50"), outAbs: at(d, "17:20") }]);
  });

  it("a night shift crossing midnight keeps its earliest in and latest out", () => {
    const n = "2026-03-11";
    const r = pairPunches([P(d, "21:58", "in", "device"), P(d, "22:03", "in", "web"), P(n, "06:00", "out", "web"), P(n, "06:07", "out", "device")]);
    expect(r.sessions).toEqual([{ inAbs: at(d, "21:58"), outAbs: at(n, "06:07") }]);
  });

  it("one source repeating itself is still a forgotten punch, as before", () => {
    const r = pairPunches([P(d, "08:00", "in", "device"), P(d, "09:00", "in", "device"), P(d, "17:00", "out", "device")]);
    expect(r.openIns).toHaveLength(1);
    expect(r.sessions).toHaveLength(1);
  });

  it("a web punch and a clock scan more than two hours apart are two events, so a missing punch still shows", () => {
    const r = pairPunches([P(d, "08:00", "in", "web"), P(d, "13:00", "in", "device"), P(d, "17:00", "out", "device")]);
    expect(r.openIns).toHaveLength(1);
    const o = pairPunches([P(d, "08:00", "in", "device"), P(d, "17:00", "out", "web"), P(d, "19:30", "out", "device")]);
    expect(o.orphanOuts).toHaveLength(1);
  });

  it("two hours apart or less still merge", () => {
    const r = pairPunches([P(d, "08:00", "in", "web"), P(d, "09:55", "in", "device"), P(d, "17:00", "out", "web"), P(d, "18:50", "out", "device")]);
    expect(r.sessions).toEqual([{ inAbs: at(d, "08:00"), outAbs: at(d, "18:50") }]);
  });

  it("a web in on one day and a clock in the next morning are not merged", () => {
    const r = pairPunches([P(d, "08:00", "in", "web"), P("2026-03-11", "08:00", "in", "device")]);
    expect(r.openIns).toHaveLength(2);
  });

  it("punches without a source behave as before", () => {
    const r = pairPunches([{ atAbs: at(d, "08:00"), direction: "in" }, { atAbs: at(d, "08:03"), direction: "in" }, { atAbs: at(d, "17:00"), direction: "out" }]);
    expect(r.openIns).toHaveLength(1);
  });
});
