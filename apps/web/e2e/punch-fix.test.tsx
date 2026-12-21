import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "../../../tests/integration/attendance-helpers";
import { createTestContext, type TestContext } from "../../../tests/integration/harness";
import { businessDate } from "@northgate/platform-hr";
import { expectAccessible, openApp, type Page } from "./driver";

// D343: HR fixes a day on the Time entries check (adds the missing time out, removes a wrong punch), and the HR policy card shows the settings.
// Real web app, real API, real Postgres. Synthetic people only.
let ctx: TestContext;
let W: AttWorld;
let day = "";
const pages: Page[] = [];
const hr = () => W.S.hr.user;
const open = async (route: string) => {
  const p = await openApp(ctx, W.T, hr(), route);
  pages.push(p);
  return p;
};
const weekdayOnOrBefore = (d: string) => {
  let t = Date.parse(`${d}T00:00:00Z`);
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

beforeAll(async () => {
  ctx = await createTestContext();
  day = weekdayOnOrBefore(new Date(Date.parse(`${businessDate(ctx.clock.now())}T00:00:00Z`) - 5 * 86_400_000).toISOString().slice(0, 10));
  W = await attWorld(ctx, "e2e-fix");
  const shift = (await ctx.services.attendance.createShift(W.T.tenantId, W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  await ctx.services.attendance.assignShift(W.T.tenantId, W.hr, W.emp.empId, { shiftId: shift, effectiveFrom: "2025-01-01" });
  await W.punches(W.emp, [[day, "06:10", "in"], [day, "08:00", "in"]]); // a stray early scan, and no time out
  await ctx.services.attendance.recompute(W.T.tenantId, W.hr, W.emp.empId, { from: day, to: day });
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("HR: fix a day on the time card", () => {
  it("adds the missing time out and removes the stray scan, with a reason", async () => {
    const p = await open("#/attendance");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Attendance", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await p.choose(p.field("Person to check"), W.emp.empId);
    await p.type(p.field("Entries from"), day);
    await p.type(p.field("Entries to"), day);
    await p.click(p.button("Show time entries"));
    await p.waitFor(() => p.text().includes("Missing time out"), "the entries", 10000);
    await p.click(p.button(/Fix the time card on/));
    await p.waitFor(() => p.field("Reason"), "the fix dialog");
    expect(p.text()).toContain("Remove in at 6:10 AM");
    expect(await p.axe()).toEqual([]);
    expect(p.button("Save the fix").disabled).toBe(true); // nothing chosen yet
    await p.click(p.field(/Remove in at 6:10 AM/));
    await p.type(p.field("Time"), "17:00");
    await p.type(p.field("Reason"), "Trainee scanned in by mistake and forgot to scan out");
    await p.click(p.button("Save the fix"));
    await p.waitFor(() => !p.text().includes("Missing time out") && p.text().includes("5:00 PM"), "the fixed day", 10000);
    const entry = (await ctx.services.attendance.timeEntries(W.T.tenantId, W.hr, W.emp.empId, { from: day, to: day })).days.find((d) => d.date === day)!;
    expect(entry.problems).toEqual([]);
    expect(entry.punches.map((x) => [x.direction, x.source])).toEqual([["in", "import"], ["out", "manual"]]);
  });

  it("is hidden for an employee and when HR switches the direct entry off", async () => {
    await ctx.services.hrPolicy.updatePolicy(W.T.tenantId, W.hr, { hrPunchEntry: false });
    const p = await open("#/attendance");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await p.choose(p.field("Person to check"), W.emp.empId);
    await p.type(p.field("Entries from"), day);
    await p.type(p.field("Entries to"), day);
    await p.click(p.button("Show time entries"));
    await p.waitFor(() => p.text().includes("Time in") && p.text().includes("Worked"), "the entries", 10000);
    expect(p.host.querySelector("button[aria-label^='Fix the time card']")).toBeNull();
    await ctx.services.hrPolicy.updatePolicy(W.T.tenantId, W.hr, { hrPunchEntry: true });
    await expectAccessible(p, /attendance/i);
  });
});
