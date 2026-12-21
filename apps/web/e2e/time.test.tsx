import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "../../../tests/integration/attendance-helpers";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// 13b-2 end to end: leave setup, balances and ledger, adjustments, calendar, shifts and schedules, attendance days, requests, the approvals
// inbox for every kind of request, and the workflow viewer. The real web app, the real API, the real Postgres. Synthetic people only.
let ctx: TestContext;
let W: AttWorld;
let vlId: string;
const hrCreds = () => W.S.hr.user;
const mgrCreds = () => ({ email: W.mgr.email, password: PASSWORD });
const empCreds = () => ({ email: W.emp.email, password: PASSWORD });
const pages: Page[] = [];
const open = async (who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, W.T, who, route);
  pages.push(p);
  return p;
};
const api = (who: { email: string; password: string }) => async (method: string, path: string, body?: unknown) => ctx.http(method, path, { token: (await ctx.signIn(W.T, who)).accessToken, ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "e2e-time");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("HR: leave setup", () => {
  let p: Page;
  it("adds a leave type, a policy and a holiday, and sets the rest days", async () => {
    p = await open(hrCreds(), "#/leave-admin");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Leave setup", "the page");
    await p.waitFor(() => p.text().includes("No leave types yet"), "the empty type list");
    await expectAccessible(p, "Leave setup");

    await p.click(p.button("Add leave type"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "VL");
    await p.type(p.field("Name"), "Vacation leave");
    await p.click(p.button("Add leave type"));
    await p.waitFor(() => p.text().includes("Vacation leave"), "the new type");
    vlId = (await ctx.admin.query(`SELECT id FROM leave_type WHERE tenant_id = $1 AND code = 'VL'`, [W.T.tenantId])).rows[0].id;

    await p.click(p.button("Add leave policy"));
    expect(await p.axe()).toEqual([]);
    await p.choose(p.field("Leave type"), vlId);
    await p.type(p.field("Policy name"), "Vacation, everyone");
    await p.choose(p.field("Schedule"), "front_loaded");
    await p.type(p.field("Days per period"), "15");
    await p.type(p.field("Accrue from"), "2026-01-01");
    await p.click(p.button("Add policy"));
    await p.waitFor(() => p.text().includes("Vacation, everyone"), "the new policy");
    expect(p.text()).toContain("15 days"); // amounts are written with their unit (D270)

    await p.click(p.button("Add holiday"));
    await p.type(p.field("Date"), "2030-12-25");
    await p.type(p.field("Name"), "Christmas Day");
    await p.choose(p.field("Kind"), "regular_holiday");
    await p.click(p.button("Add holiday"));
    await p.type(p.field("Year"), "2030");
    await p.waitFor(() => p.text().includes("Christmas Day"), "the holiday");

    await p.check(p.field("Saturday"));
    await p.check(p.field("Sunday"));
    await p.click(p.button("Save rest days"));
    await p.waitFor(() => p.text().includes("Rest days saved"), "the saved message");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM leave_policy WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].n).toBe(1);
    await expectAccessible(p, "Leave setup");
  });

  it("a holiday can be changed, and a leave type's cash tax setting is saved (D344)", async () => {
    await p.click(p.button("Change Christmas Day"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Change holiday");
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Name"), "Christmas Day (moved)");
    await p.click(p.button("Save changes"));
    await p.waitFor(() => p.text().includes("Christmas Day (moved)"), "the new name");
    await p.click(p.button("Change Christmas Day (moved)"));
    await p.type(p.field("Name"), "Christmas Day");
    await p.click(p.button("Save changes"));
    await p.waitFor(() => !p.text().includes("(moved)"), "the name to go back");

    await p.click(p.button("Change Vacation leave"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.field("Leave paid in cash is taxable income"));
    await p.click(p.button("Save changes"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the dialog to close");
    expect((await ctx.admin.query(`SELECT convert_taxable FROM leave_type WHERE tenant_id = $1 AND code = 'VL'`, [W.T.tenantId])).rows[0].convert_taxable).toBe(false);
  });

  it("removing a holiday asks first", async () => {
    await p.click(p.button("Remove Christmas Day"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Remove holiday");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Cancel"));
    expect(p.text()).toContain("Christmas Day");
    await p.click(p.button("Remove Christmas Day"));
    await p.click(p.button("Remove holiday"));
    await p.waitFor(() => !p.text().includes("Christmas Day"), "the holiday to go");
  });

  it("a policy can be changed, and the change shows in the list and is saved (D342)", async () => {
    await p.click(p.button("Change Vacation, everyone"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Change leave policy");
    expect(await p.axe()).toEqual([]);
    expect(p.host.querySelector("[role='dialog']")?.textContent).not.toContain("Add policy");
    await p.type(p.field("Policy name"), "Vacation, all staff");
    await p.type(p.field("Carry-over limit in days (optional)"), "5");
    await p.click(p.button("Save changes"));
    await p.waitFor(() => p.text().includes("Vacation, all staff"), "the new name");
    const row = (await ctx.admin.query(`SELECT name, carry_over_max_days::text AS c FROM leave_policy WHERE tenant_id = $1`, [W.T.tenantId])).rows[0];
    expect(row).toMatchObject({ name: "Vacation, all staff", c: "5.00" });
    // emptying an optional box clears it
    await p.click(p.button("Change Vacation, all staff"));
    await p.type(p.field("Carry-over limit in days (optional)"), "");
    await p.click(p.button("Save changes"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the dialog to close");
    expect((await ctx.admin.query(`SELECT carry_over_max_days FROM leave_policy WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].carry_over_max_days).toBeNull();
  });
});

describe("HR: balances, ledger and adjustments", () => {
  it("shows an employee's balance and ledger, and an adjustment needs a reason and appears in the ledger", async () => {
    await ctx.services.leave.runDaily(W.T.tenantId, "2030-03-01");
    const p = await open(hrCreds(), "#/leave-admin/balances");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Leave balances and ledger", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await expectAccessible(p, "Leave balances and ledger");
    await p.choose(p.field("Employee"), W.emp.empId);
    await p.waitFor(() => /15 days/.test(p.text()), "the balances");
    await p.waitFor(() => p.host.querySelector("table[aria-hidden]") === null && p.text().includes("Accrual"), "the ledger");
    await expectAccessible(p, "Leave balances and ledger");

    await p.choose(p.field("Leave type"), vlId);
    await p.type(p.field(/^Days/), "2");
    await p.type(p.field("Effective date"), "2030-03-01");
    expect((p.button("Record adjustment") as HTMLButtonElement).disabled, "no reason yet").toBe(true);
    await p.type(p.field("Reason"), "Opening balance carried from the old system");
    await p.click(p.button("Record adjustment"));
    await p.waitFor(() => p.text().includes("Opening balance carried from the old system"), "the adjustment in the ledger");
    expect(p.text()).toContain("Adjustment recorded");
    const row = (await ctx.admin.query(`SELECT reason, days::text AS days FROM leave_ledger WHERE tenant_id = $1 AND employee_id = $2 AND entry_type = 'adjustment'`, [W.T.tenantId, W.emp.empId])).rows;
    expect(row).toEqual([{ reason: "Opening balance carried from the old system", days: "2.00" }]);
  });
});

describe("Everyone's requests reach the approvals inbox", () => {
  let reqId: string;
  it("a leave request, an overtime request and a correction wait for the manager, each shown with its details", async () => {
    await W.punches(W.emp, [["2025-03-05", "08:00", "in"], ["2025-03-05", "19:00", "out"], ["2025-03-06", "08:20", "in"]]);
    const asEmp = api(empCreds());
    reqId = (await asEmp("POST", "/v1/leave/requests", { leaveTypeId: vlId, startDate: "2030-03-11", endDate: "2030-03-11", reason: "Dental appointment" })).body.id;
    expect((await asEmp("POST", "/v1/attendance/overtime", { workDate: "2025-03-05", minutes: 120, reason: "Month-end close" })).status).toBe(201);
    expect((await asEmp("POST", "/v1/attendance/corrections", { workDate: "2025-03-06", direction: "out", correctedAt: "2025-03-06T17:00:00+08:00", reason: "Forgot to punch out" })).status).toBe(201);

    const p = await open(mgrCreds(), "#/approvals");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Approvals", "the page");
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 3 && p.text().includes("Dental appointment") && p.text().includes("Forgot to punch out"), "three requests with their details", 10000);
    const text = p.text();
    expect(text).toContain("Dental appointment");
    expect(text).toContain("Month-end close");
    expect(text).toContain("120 minutes");
    expect(text).toContain("Forgot to punch out");
    await expectAccessible(p, "Approvals");

    // filter the list: words in the reason, then a kind chip; the chip counts follow the words; clear brings all three back
    await p.type(p.host.querySelector<HTMLInputElement>(".ap-search input")!, "dental");
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 1, "only the dental request");
    expect(p.host.querySelector(".ap-list")?.textContent).toContain("Dental appointment");
    expect(p.text()).toContain("Showing 1 of 3");
    expect(p.host.querySelector(".chips")?.textContent).toMatch(/All\s*1/);
    await p.click(p.button("Clear filters"));
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 3, "all three again");
    const chip = [...p.host.querySelectorAll<HTMLButtonElement>(".chips button")].find((b) => b.textContent!.startsWith("Overtime"))!;
    await p.click(chip);
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 1 && p.text().includes("Month-end close"), "only the overtime");
    await p.type(p.host.querySelector<HTMLInputElement>(".ap-search input")!, "nobody matches this");
    await p.waitFor(() => p.text().includes("No requests match these filters."), "the empty message");
    await expectAccessible(p, "Approvals");
  });

  it("declining needs a reason; approving works; the request status follows", async () => {
    const p = await open(mgrCreds(), "#/approvals");
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 3 && p.text().includes("Dental appointment") && p.text().includes("Month-end close"), "three requests with their details", 10000);
    // pick a request in the list; the decision is made in the detail pane beside it
    const pick = async (needle: string) => {
      const item = [...p.host.querySelectorAll<HTMLElement>(".ap-list li button")].find((b) => b.textContent!.includes(needle))!;
      await p.click(item);
      await p.waitFor(() => item.getAttribute("aria-pressed") === "true", `the request "${needle}" to be chosen`);
    };
    const pane = () => p.host.querySelector<HTMLElement>(".detail")!;
    const within = (label: string) => [...pane().querySelectorAll<HTMLElement>("button")].find((b) => b.textContent!.trim() === label)!;

    // decline the overtime without a reason: refused on the screen, nothing sent
    await pick("Month-end close");
    await p.click(within("Decline"));
    expect(p.text()).toContain("Give a reason to decline");
    expect((await ctx.admin.query(`SELECT status FROM overtime_request WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].status).toBe("pending");
    await p.type(pane().querySelector("textarea")!, "Not needed, the work was done in hours");
    await p.click(within("Decline"));
    await p.waitFor(() => !p.text().includes("Month-end close"), "the declined request to leave the inbox");

    await pick("Dental appointment");
    await p.click(within("Approve"));
    await p.waitFor(() => !p.text().includes("Dental appointment"), "the approved request to leave the inbox");
    await W.dispatch();
    const leaveStatus = (await ctx.admin.query(`SELECT status FROM leave_request WHERE id = $1`, [reqId])).rows[0].status;
    expect(leaveStatus).toBe("approved");
    expect((await ctx.admin.query(`SELECT status FROM overtime_request WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].status).toBe("rejected");
    await expectAccessible(p, "Approvals");
  });

  it("a request can be opened to see its steps and history", async () => {
    const p = await open(mgrCreds(), "#/approvals");
    await p.waitFor(() => p.host.querySelectorAll(".ap-list li").length === 1, "the correction", 10000);
    await p.click(p.button(/^Details/));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toMatch(/Submitted|submit/i);
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Close"));
  });

  it("Decided by me (D223): the manager sees what they decided and changes their mind on leave that is still ahead", async () => {
    // a leave of its own, approved by the manager (the calendar test below keeps the dental appointment)
    const own = (await api(empCreds())("POST", "/v1/leave/requests", { leaveTypeId: vlId, startDate: "2030-03-25", endDate: "2030-03-25", reason: "Team offsite" })).body as { id: string; workflowInstanceId: string };
    expect((await api(mgrCreds())("POST", `/v1/workflows/instances/${own.workflowInstanceId}/approve`, {})).status).toBe(200);
    await W.dispatch();
    const p = await open(mgrCreds(), "#/approvals");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Approvals", "the page");
    await p.click(p.button("Decided by me"));
    await p.waitFor(() => p.text().includes("Team offsite") && p.text().includes("You approved") && p.text().includes("You declined"), "the decisions with their details", 10000);
    // the overtime of a past day is final; leave in 2030 can still be changed
    expect(p.text()).toContain("The day has come: final");
    const row = [...p.host.querySelectorAll<HTMLElement>(".dec-it")].find((li) => li.textContent!.includes("Team offsite"))!;
    await p.click(row.querySelector("button")!);
    expect(await p.axe()).toEqual([]);
    const confirm = () => [...p.host.querySelectorAll<HTMLButtonElement>("[role='dialog'] button")].find((b) => b.textContent!.trim() === "Change to declined")!;
    expect(confirm().disabled).toBe(true); // a reason first
    await p.type(p.field("Reason for the change"), "The audit was moved to that day");
    await p.click(confirm());
    await p.waitFor(() => p.text().includes("is now declined"), "the change confirmed");
    expect((await ctx.admin.query(`SELECT status FROM leave_request WHERE id = $1`, [own.id])).rows[0].status).toBe("rejected");
    await p.waitFor(() => p.text().includes("Changed"), "the row marked as changed");
    await expectAccessible(p, "Approvals");
  });
});

// The workflow pages became an editor for people who manage workflows (D199); this follows that page (D266): the list of flows in use,
// then one flow's steps with who approves each and the button to publish a change.
describe("HR: approval workflows", () => {
  it("lists every approval flow in use and opens the steps of one, which HR may change", async () => {
    const p = await open(hrCreds(), "#/workflows");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Approval workflows", "the page");
    await p.waitFor(() => !!p.host.querySelector('a[href^="#/workflows/"]') && p.text().includes("Overtime"), "the list");
    await expectAccessible(p, "Approval workflows");
    await p.click(p.link(/^Leave$/));
    await p.waitFor(() => p.text().includes("Who approves"), "the steps");
    expect(p.button(/Publish these steps/)).toBeTruthy();
    await expectAccessible(p, /Leave/);
  });
});

describe("HR: calendar", () => {
  it("shows leave in the month, with who and what", async () => {
    const p = await open(hrCreds(), "#/calendar");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Leave calendar", "the page");
    await p.type(p.field("Month"), "2030-03");
    await p.waitFor(() => !p.text().includes("Loading the calendar") && !p.text().includes("No leave in this month"), "the entry");
    expect(p.text()).toContain("Approved");
    expect(p.text()).toContain("VL");
    await expectAccessible(p, "Leave calendar");
  });
});

describe("HR: shifts and schedules", () => {
  it("creates a shift, assigns it, changes one day, and sets the night differential hours", async () => {
    const p = await open(hrCreds(), "#/shifts");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Shifts and schedules", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await expectAccessible(p, "Shifts and schedules");
    await p.click(p.button("Add shift"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "DAY");
    await p.type(p.field("Name"), "Day shift");
    await p.type(p.field("Starts"), "08:00");
    await p.type(p.field("Ends"), "17:00");
    await p.type(p.field("Break (minutes)"), "60");
    await p.click(p.button("Add shift"));
    await p.waitFor(() => p.text().includes("Day shift"), "the new shift");
    const shiftId = (await ctx.admin.query(`SELECT id FROM shift WHERE tenant_id = $1 AND code = 'DAY'`, [W.T.tenantId])).rows[0].id;

    await p.choose(p.field("Employee"), W.emp.empId);
    await p.choose(p.field("Shift"), shiftId);
    await p.type(p.field("Effective from"), "2025-01-01");
    await p.click(p.button("Assign shift"));
    await p.waitFor(() => p.text().includes("Jan 1, 2025"), "the assignment");

    await p.type(p.field("Date"), "2025-03-12");
    await p.choose(p.field("Shift for that day"), "");
    await p.click(p.button("Save roster change"));
    await p.waitFor(() => p.text().includes("Roster change saved"), "the roster message");

    await p.type(p.field("Starts at"), "21:00");
    await p.click(p.button("Save night differential hours"));
    await p.waitFor(() => p.text().includes("Night differential hours saved"), "the settings message");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM shift_assignment WHERE tenant_id = $1`, [W.T.tenantId])).rows[0].n).toBe(1);
    await expectAccessible(p, "Shifts and schedules");
  });
});

describe("HR: attendance days and requests", () => {
  it("recomputes a person's days and flags a missing punch and overtime, and the day view lists everyone", async () => {
    const p = await open(hrCreds(), "#/attendance");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Attendance", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await expectAccessible(p, "Attendance");
    await p.choose(p.field("Employee"), W.emp.empId);
    await p.type(p.field("From"), "2025-03-04");
    await p.type(p.field("To"), "2025-03-08");
    await p.click(p.button("Recompute days"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Work out attendance again");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Recompute days"));
    await p.waitFor(() => p.text().includes("Missing punch"), "the flags", 10000);
    expect(p.text()).toContain("Overtime available");
    await expectAccessible(p, "Attendance");
    await p.type(p.field("Date"), "2025-03-05");
    await p.waitFor(() => /Worked/.test(p.text()) && p.host.querySelectorAll("table").length >= 2, "the day view");
  });

  it("the Time entries check lists a person's in and out, says what is missing, and opens the punches behind a day (D333)", async () => {
    const p = await open(hrCreds(), "#/attendance");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Attendance", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await p.choose(p.field("Person to check"), W.emp.empId);
    await p.type(p.field("Entries from"), "2025-03-03");
    await p.type(p.field("Entries to"), "2025-03-08");
    await p.click(p.button("Show time entries"));
    await p.waitFor(() => p.text().includes("Time in") && p.text().includes("Missing time out"), "the entries", 10000);
    expect(p.text()).toMatch(/\d+ days? (has|have) a missing punch/);
    expect(await p.axe()).toEqual([]);
    await p.click(p.host.querySelector("button[aria-label^='Show the']") as HTMLButtonElement);
    await p.waitFor(() => p.host.querySelectorAll(".entry-punches li").length > 0, "the punches behind a day");
    expect(p.host.querySelector(".entry-punches")?.textContent).toMatch(/(In|Out) \d+:\d{2} (AM|PM)/);
    expect(await p.axe()).toEqual([]);
  });

  it("the requests screen shows overtime and corrections with their status", async () => {
    const p = await open(hrCreds(), "#/attendance/requests");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Time requests", "the page");
    await p.waitFor(() => p.text().includes("Rejected"), "the overtime status");
    expect(p.text()).toContain("Month-end close");
    expect(p.text()).toContain("Forgot to punch out");
    await expectAccessible(p, "Time requests");
  });
});

describe("HR: leave to be used and cash conversion (D340)", () => {
  it("shows who has leave still to use, and records a request to be paid unused days in cash", async () => {
    const t = (await ctx.services.leave.createType(W.T.tenantId, W.hr, { code: "SLX", name: "Sick leave X", dayCount: "working" })).id;
    await ctx.services.leave.createPolicy(W.T.tenantId, W.hr, { leaveTypeId: t, name: "Sick X", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2020-01-01", minUseDays: "5", minUseAction: "forfeit", convertMaxDays: "3", convertMode: "on_request" });
    await ctx.services.leave.runDaily(W.T.tenantId);
    const p = await open(hrCreds(), "#/leave-admin");
    await p.waitFor(() => p.text().includes("Leave still to be used") && p.text().includes("Cash conversion requests"), "the two cards");
    await p.waitFor(() => p.text().includes("use at least 5, forfeit if not"), "the policy's year-end rules");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 2, "the employee list");
    await expectAccessible(p, "Leave setup");
    await p.choose(p.field("Employee"), W.emp.empId);
    await p.type(p.field("Days to be paid"), "2");
    await p.click(p.button("Save request"));
    await p.waitFor(() => p.text().includes("Sick leave X"), "the request in the list");
    const year = new Date().getFullYear();
    expect((await ctx.admin.query(`SELECT days::text FROM leave_conversion_election WHERE employee_id = $1 AND year = $2 AND deleted_at IS NULL`, [W.emp.empId, year])).rows).toEqual([{ days: "2.00" }]);
  });
});
