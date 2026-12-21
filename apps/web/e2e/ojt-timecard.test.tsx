import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "../../../tests/integration/attendance-helpers";
import { createTestContext, type TestContext } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// OJT time card: People > OJT trainees can print each trainee's time in and out for a period (no pay anywhere on it), one page per trainee.
// Real web app, real API, real Postgres. Synthetic people only.
let ctx: TestContext;
let W: AttWorld;
const pages: Page[] = [];
const hr = () => W.S.hr.user;
const open = async (route: string) => {
  const p = await openApp(ctx, W.T, hr(), route);
  pages.push(p);
  return p;
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "e2e-ojt");
  const t = W.T.tenantId;
  await ctx.services.hrPolicy.saveOjt(t, W.hr, { employeeId: W.emp.empId, school: "Test State University", course: "BS Information Technology", requiredHours: 300, startDate: "2025-03-03", supervisorEmployeeId: W.mgr.empId });
  await ctx.services.hrPolicy.saveOjt(t, W.hr, { employeeId: W.emp2.empId, school: "Sample College", requiredHours: 200, startDate: "2025-03-03" });
  await W.punches(W.emp, [
    ["2025-03-03", "08:00", "in"], ["2025-03-03", "17:00", "out"],
    ["2025-03-04", "21:30", "in"], ["2025-03-05", "06:00", "out"], // a night shift across midnight
    ["2025-03-06", "08:05", "in"], // no time out
  ]);
  // the first day is worked out by the system; the night one is not yet (the card then shows the plain time between in and out)
  await ctx.services.attendance.recompute(t, W.hr, W.emp.empId, { from: "2025-03-03", to: "2025-03-03" });
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("HR: print an OJT time card", () => {
  it("the OJT list offers Print time card and Print all trainees", async () => {
    const p = await open("#/people/ojt");
    await p.waitFor(() => p.text().includes("Test State University"), "the trainees");
    expect(p.button("Print all trainees")).toBeTruthy();
    await p.click(p.button(/Print time card for/));
    await p.waitFor(() => p.field("From"), "the period dialog");
    expect(await p.axe()).toEqual([]);
  });

  it("one trainee: details, one row per day with time in and out, hours, total and signature lines; no pay", async () => {
    const p = await open(`#/people/ojt/timecard?employeeId=${W.emp.empId}&from=2025-03-03&to=2025-03-07`);
    await p.waitFor(() => p.text().includes("Total hours"), "the card", 15000);
    const t = p.text();
    expect(t).toContain("Test State University");
    expect(t).toContain("BS Information Technology");
    expect(t).toContain("300");
    expect(t).toContain("8:00 AM");
    expect(t).toContain("5:00 PM");
    const worked = Number((await W.day(W.emp, "2025-03-03"))["workedMinutes"]) / 60;
    expect(worked).toBeGreaterThan(0);
    expect(t).toContain(worked.toFixed(2)); // hours the system worked out
    expect(t).toContain("8.50"); // a day not worked out yet: the time between in and out
    expect(t).toContain(`${(worked + 8.5).toFixed(2)}`); // the total
    expect(t).toContain("9:30 PM");
    expect(t).toContain("6:00 AM");
    expect(t).toMatch(/next day/i); // the night shift ends after midnight
    expect(t).toMatch(/Missing time out|no time out/i); // the day with only a time in
    expect(t).toContain("Trainee signature");
    expect(t).toContain("Supervisor signature");
    expect(t).not.toMatch(/salary|peso|PHP|pay rate|₱|gross|net pay/i);
    expect(p.host.querySelectorAll(".otc-sheet").length).toBe(1);
    expect(p.button("Print")).toBeTruthy();
    await expectAccessible(p, /time card/i);
  });

  it("all trainees: one sheet each, and a period over 62 days is refused with a plain message", async () => {
    const p = await open("#/people/ojt/timecard?all=1&from=2025-03-03&to=2025-03-07");
    await p.waitFor(() => p.host.querySelectorAll(".otc-sheet").length >= 2, "two sheets", 15000);
    expect(p.host.querySelectorAll(".otc-sheet").length).toBe(2);
    const long = await open(`#/people/ojt/timecard?employeeId=${W.emp.empId}&from=2025-01-01&to=2025-06-30`);
    await long.waitFor(() => long.text().includes("62 days"), "the limit message", 15000);
  });
});
