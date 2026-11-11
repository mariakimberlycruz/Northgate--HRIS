import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// AC-21: a punch on a regular holiday (or a rest day, or any other kind of day) is typed from the calendar. The calendar is the
// tenant's holidays and rest days from Block 8. Synthetic holidays only; Monday 3 March 2025 is the first day.
// 2025: Mar 3 Mon, 5 Wed, 6 Thu, 8 Sat, 9 Sun; Apr 12 Sat, Apr 14 Mon, Apr 16 Wed.
let ctx: TestContext;
let W: AttWorld;
let dayShift: string;
const A = () => ctx.services.attendance;
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

const work = (date: string) => [[date, "08:00", "in"], [date, "17:00", "out"]] as Array<[string, string, "in" | "out"]>;
const recompute = (from: string, to = from) => A().recompute(T(), W.hr, W.emp.empId, { from, to });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "ac21");
  dayShift = (await A().createShift(T(), W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  await A().assignShift(T(), W.hr, W.emp.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
  await L().addHoliday(T(), W.hr, { date: "2025-03-05", name: "Test regular holiday", dayType: "regular_holiday" });
  await L().addHoliday(T(), W.hr, { date: "2025-04-12", name: "Test special non-working (a Saturday)", dayType: "special_nonworking" });
  await L().addHoliday(T(), W.hr, { date: "2025-04-16", name: "Test special working", dayType: "special_working" });
});
afterAll(() => ctx.close());

describe("AC-21 holiday and rest-day typing from the calendar", () => {
  it("a punch on a regular holiday is a regular_holiday day", async () => {
    await W.punches(W.emp, work("2025-03-05"));
    await recompute("2025-03-05");
    expect(await W.day(W.emp, "2025-03-05")).toMatchObject({ status: "present", dayType: "regular_holiday", restDay: false, workedMinutes: 480 });
  });

  it("the same holiday with nobody working is a holiday, not an absence", async () => {
    await A().assignShift(T(), W.hr, W.emp2.empId, { shiftId: dayShift, effectiveFrom: "2025-01-01" });
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-03-05", to: "2025-03-05" });
    expect(await W.day(W.emp2, "2025-03-05")).toMatchObject({ status: "holiday", dayType: "regular_holiday", workedMinutes: 0 });
  });

  it("a punch on a rest day is a rest_day day", async () => {
    await W.punches(W.emp, work("2025-03-08"));
    await recompute("2025-03-08");
    expect(await W.day(W.emp, "2025-03-08")).toMatchObject({ status: "present", dayType: "rest_day", restDay: true, scheduledMinutes: 0, workedMinutes: 540 });
  });

  it("a holiday that is also a rest day keeps both facts", async () => {
    await W.punches(W.emp, work("2025-04-12"));
    await recompute("2025-04-12");
    expect(await W.day(W.emp, "2025-04-12")).toMatchObject({ dayType: "special_nonworking", restDay: true, status: "present" });
  });

  it("a special working day is typed as such (and is an ordinary working day)", async () => {
    await W.punches(W.emp, work("2025-04-16"));
    await recompute("2025-04-16");
    expect(await W.day(W.emp, "2025-04-16")).toMatchObject({ dayType: "special_working", restDay: false, scheduledMinutes: 480, workedMinutes: 480 });
  });

  it("an ordinary day is ordinary", async () => {
    await W.punches(W.emp, work("2025-03-03"));
    await recompute("2025-03-03");
    expect(await W.day(W.emp, "2025-03-03")).toMatchObject({ dayType: "ordinary", restDay: false });
  });
});

describe("the calendar changes, the typing follows", () => {
  it("a holiday added later retypes the day on recompute; removing it puts it back", async () => {
    await W.punches(W.emp, work("2025-03-06"));
    await recompute("2025-03-06");
    expect((await W.day(W.emp, "2025-03-06")).dayType).toBe("ordinary");
    const h = await L().addHoliday(T(), W.hr, { date: "2025-03-06", name: "Local holiday added afterwards", dayType: "special_nonworking" });
    const r = await recompute("2025-03-06");
    expect(r.changed).toBe(1);
    expect((await W.day(W.emp, "2025-03-06")).dayType).toBe("special_nonworking");
    await L().removeHoliday(T(), W.hr, h.id);
    await recompute("2025-03-06");
    expect((await W.day(W.emp, "2025-03-06")).dayType).toBe("ordinary");
  });

  it("the tenant's rest days decide which weekdays are rest days; a shift can have its own", async () => {
    await L().setRestDays(T(), W.hr, [0]); // only Sunday
    await recompute("2025-03-08");
    expect(await W.day(W.emp, "2025-03-08")).toMatchObject({ dayType: "ordinary", restDay: false, scheduledMinutes: 480 });
    await L().setRestDays(T(), W.hr, [0, 6]);
    // a shift that rests on Wednesdays only
    const wed = (await A().createShift(T(), W.hr, { code: "WED", name: "Wednesdays off", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60, restDays: [3] })).id;
    await A().assignShift(T(), W.hr, W.emp2.empId, { shiftId: wed, effectiveFrom: "2025-05-01" });
    await W.punches(W.emp2, [["2025-05-10", "08:00", "in"], ["2025-05-10", "17:00", "out"], ["2025-05-14", "08:00", "in"], ["2025-05-14", "17:00", "out"]]); // Sat and Wed
    await A().recompute(T(), W.hr, W.emp2.empId, { from: "2025-05-10", to: "2025-05-14" });
    expect(await W.day(W.emp2, "2025-05-10")).toMatchObject({ dayType: "ordinary", restDay: false }); // Saturday is not a rest day under this shift
    expect(await W.day(W.emp2, "2025-05-14")).toMatchObject({ dayType: "rest_day", restDay: true });
  });

  it("the recomputed figures do not depend on when the job runs: the same punches and calendar give the same day", async () => {
    const before = await W.day(W.emp, "2025-03-05");
    await recompute("2025-03-05");
    await recompute("2025-03-05");
    expect(await W.day(W.emp, "2025-03-05")).toEqual(before);
  });
});
