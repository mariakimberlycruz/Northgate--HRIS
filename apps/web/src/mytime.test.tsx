// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { addDays } from "./mytime-data";
import { clocksInOut } from "./routes";
import { todayIso } from "./ui";

// The "My time" dashboard on the employee home page. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const today = todayIso();
const yday = addDays(today, -1);
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`).toISOString();
const me = {
  userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"],
  permissions: ["leave.request", "attendance.punch", "attendance.request", "payslip.read"],
  employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Analyst" }, isManager: true,
};
const byPrefix: Array<[string, unknown]> = [
  ["GET /v1/me/payslips", { items: [] }],
  ["GET /v1/me", me],
  ["GET /v1/attendance/employees/e1/punches", { punches: [
    { id: "p1", direction: "in", punchedAt: at(yday, "08:00") },
    { id: "p2", direction: "out", punchedAt: at(yday, "17:30") },
    { id: "p3", direction: "in", punchedAt: at(today, "08:30") },
  ] }],
  ["GET /v1/attendance/employees/e1/days", { days: [
    { employeeId: "e1", workDate: yday, status: "present", dayType: "ordinary", restDay: false, scheduledMinutes: 540, workedMinutes: 570, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 30, otMinutesApproved: 0, ndMinutes: 0, locked: false },
  ] }],
  ["GET /v1/leave/employees/e1/balance", { balances: [
    { leaveTypeId: "t1", code: "VL", name: "Vacation leave", balance: "10.00", pending: "1.00", available: "9.00" },
    { leaveTypeId: "t9", code: "OFS", name: "Offset", balance: "1.50", pending: "0.00", available: "1.50" },
  ] }],
  ["GET /v1/leave/requests", { items: [{ id: "r1", status: "pending" }, { id: "r2", status: "approved" }] }],
  ["GET /v1/attendance/overtime", { items: [{ id: "o1", status: "pending" }] }],
  ["GET /v1/attendance/corrections", { items: [] }],
  ["GET /v1/workflows/tasks", { tasks: [{ taskId: "k1" }, { taskId: "k2" }] }],
  ["GET /v1/employees", { items: [{ id: "e1", firstName: "Ana", lastName: "Reyes" }, { id: "e2", firstName: "Jun", lastName: "Cruz" }, { id: "e3", firstName: "Mia", lastName: "Flores" }, { id: "e4", firstName: "Leo", lastName: "Santos" }] }],
  ["GET /v1/directory", { items: [] }],
  ["GET /v1/attendance/employees/e2/punches", { punches: [{ id: "q1", direction: "in", punchedAt: at(today, "08:05") }] }],
  ["GET /v1/attendance/employees/e3/punches", { punches: [] }],
  ["GET /v1/attendance/employees/e3/days", { days: [
    { employeeId: "e3", workDate: yday, status: "restday", dayType: "ordinary", restDay: true, scheduledMinutes: 0, workedMinutes: 0, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 0, otMinutesApproved: 0, ndMinutes: 0, locked: false },
  ] }],
  ["GET /v1/attendance/employees/e4/punches", { punches: [
    { id: "q3", direction: "out", punchedAt: at(today, "12:00") },
    { id: "q2", direction: "in", punchedAt: at(today, "07:00") },
  ] }],
  ["GET /v1/notifications", { notifications: [], unread: 0 }],
  ["GET /v1/announcements", { items: [] }],
];

const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (method === "POST" && path !== "/v1/auth/refresh") {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    posts.push({ path, body });
    return json(path === "/v1/leave/requests" ? { id: "nr", status: "pending", days: "1.00", startDate: body["startDate"], endDate: body["endDate"] } : { id: "n1", status: "pending" }, 201);
  }
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  const key = `${method} ${path}`;
  const hit = byPrefix.find(([k]) => key === k || key.startsWith(`${k}?`));
  if (hit) return json(hit[1]);
  return json({ code: "not_found", message: `No fake for ${method} ${path}` }, 404);
}

let root: Root;
let host: HTMLElement;
beforeEach(async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.refresh", "r1");
  window.location.hash = "#/";
  posts.length = 0;
  await act(async () => { root.render(<App />); });
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("my time dashboard", () => {
  it("shows today, my pending requests and what waits for my approval", () => {
    const tiles = [...host.querySelectorAll(".mytime-kpis .kpi")].map((k) => k.textContent ?? "");
    expect(tiles.find((t) => t.startsWith("Today"))).toMatch(/In 8:30 AM/);
    expect(tiles.find((t) => t.startsWith("Leave left"))).toMatch(/9.*offset 1\.5/);
    const perType = [...host.querySelectorAll('[aria-label="Leave left by type"] li')].map((l) => l.textContent);
    expect(perType).toEqual(["VL9", "OFS1.5"]);
    expect(tiles.find((t) => t.startsWith("My requests"))).toMatch(/2.*1 leave · 1 OT · 0 fix/);
    expect(tiles.find((t) => t.startsWith("To approve"))).toMatch(/^To approve2/);
  });

  it("draws time in to time out per day, and lists the same days in the history table", () => {
    const chart = host.querySelector("ol.tl");
    const labels = [...(chart?.querySelectorAll(".tl-row") ?? [])].map((r) => r.getAttribute("aria-label") ?? "");
    expect(labels).toHaveLength(14);
    expect(labels[0]).toMatch(/in 8:30 AM, still in/);
    expect(labels[1]).toMatch(/in 8:00 AM, out 5:30 PM/);
    expect(chart?.querySelectorAll("rect.tl-work")).toHaveLength(1);
    expect(chart?.querySelectorAll("rect.tl-open")).toHaveLength(1);
    // the hour labels are page text, not drawn inside the stretched picture, so they keep their size
    expect(chart?.querySelector(".tl-scale")?.textContent).toMatch(/\d (AM|PM)/);
    expect(chart?.querySelector("svg text")).toBeNull();
  });

  it("shows a manager their team's time history on Home instead of their own (D219), without rest days that have no punches", () => {
    expect(host.querySelector('[aria-label="My time in and time out, newest first"]')).toBeNull();
    const rows = [...host.querySelectorAll('[aria-label="Time in and time out of the people on my team, newest first"] tbody tr')].map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(3 * 14 - 1); // Mia's rest day yesterday is left out
    expect(rows[0]).toMatch(/Jun Cruz.*8:05 AM.*still in.*Clocked in/);
    expect(rows[1]).toMatch(/Leo Santos.*7:00 AM.*12:00 PM.*5h 00m.*Present/);
    expect(rows[2]).toMatch(/Mia Flores.*No punches/);
    expect(rows.join(" ")).not.toMatch(/Ana Reyes/);
    expect(rows.filter((r) => r.includes("Mia Flores"))).toHaveLength(13);
  });

  it("files offset as the company's offset leave type, and opens the overtime form", async () => {
    const offset = [...host.querySelectorAll<HTMLAnchorElement>(".file-actions a")].find((a) => a.textContent?.startsWith("File offset"));
    expect(offset?.getAttribute("href")).toBe("#/leave?type=t9");
    const ot = [...host.querySelectorAll<HTMLButtonElement>(".file-actions button")].find((b) => b.textContent?.startsWith("File overtime"));
    await act(async () => { ot!.click(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toMatch(/Request overtime/);
  });

  it("files a punch fix, overtime or offset straight from a day on the chart, with that day filled in", async () => {
    const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
    const openDay = async () => {
      const btn = host.querySelectorAll<HTMLButtonElement>("ol.tl .tl-file")[1]!; // yesterday (newest first)
      expect(btn.getAttribute("aria-label")).toMatch(/^File a request for /);
      await act(async () => { btn.click(); });
      expect(dialog()?.textContent).toMatch(/in 8:00 AM, out 5:30 PM/);
    };
    const choose = async (name: RegExp) => {
      const b = [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((x) => name.test(x.textContent ?? ""))!;
      await act(async () => { b.click(); });
    };
    const submit = async () => {
      await act(async () => { dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
      for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    };
    const field = (label: string) => [...dialog()!.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.control as HTMLInputElement | undefined;

    // a punch fix for that day
    await openDay();
    await choose(/Fix a punch/);
    expect(field("Work date")?.value).toBe(yday);
    const reason = dialog()!.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "Forgot to tap out");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    expect(posts.at(-1)).toMatchObject({ path: "/v1/attendance/corrections", body: { workDate: yday } });

    // overtime for that day, starting from the minutes past the shift
    await openDay();
    await choose(/Overtime/);
    expect(field("Date")?.value).toBe(yday);
    expect(field("Hours")?.value).toBe("0");
    expect(field("Minutes")?.value).toBe("30");
    await submit();
    expect(posts.at(-1)).toMatchObject({ path: "/v1/attendance/overtime", body: { workDate: yday, minutes: 30 } });

    // offset for that day, as the company's offset leave type
    await openDay();
    await choose(/Offset/);
    await submit();
    expect(posts.at(-1)).toMatchObject({ path: "/v1/leave/requests", body: { leaveTypeId: "t9", startDate: yday, endDate: yday } });
    expect(host.textContent).toMatch(/Offset request sent/);
  });

  it("shows a manager each team member's time in and time out today, without the manager, on the Time clock page (D205)", async () => {
    expect(host.querySelector("#teamtime-h")).toBeNull();
    window.location.hash = "#/time";
    for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const table = host.querySelector('[aria-label^="Time in and time out of the people on my team"]');
    const rows = [...(table?.querySelectorAll("tbody tr") ?? [])].map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/Jun Cruz.*Clocked in.*8:05 AM.*still in.*in 8:05 AM/);
    expect(rows[1]).toMatch(/Mia Flores.*No time in/);
    expect(rows[2]).toMatch(/Leo Santos.*Clocked out.*7:00 AM.*12:00 PM.*5h 00m.*in 7:00 AM · out 12:00 PM/);
    expect(rows.join(" ")).not.toMatch(/Ana Reyes/);
    expect(host.querySelector("#teamtime-h")?.closest("section")?.textContent).toMatch(/1 clocked in now · 1 clocked out · 1 no time in/);
  });

  it("the side menu shows names by default (concept 03), folds to icons and opens again, and remembers the choice", async () => {
    const toggle = host.querySelector<HTMLButtonElement>(".nav-toggle")!;
    expect(host.querySelector(".shell")?.classList.contains("nav-wide")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toMatch(/Collapse menu/);
    await act(async () => { toggle.click(); });
    expect(host.querySelector(".shell")?.classList.contains("nav-wide")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toMatch(/Expand menu/);
    expect(localStorage.getItem("ng.nav")).toBe("narrow");
    await act(async () => { toggle.click(); });
    expect(host.querySelector(".shell")?.classList.contains("nav-wide")).toBe(true);
    expect(localStorage.getItem("ng.nav")).toBe("wide");
  });

  it("passes the automated accessibility checks", async () => {
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("Home for a person who does not clock in and out", () => {
  it("leaves out the clock, the Today and This week tiles, the time in and time out chart and the time history", async () => {
    const i = byPrefix.findIndex(([k]) => k === "GET /v1/me");
    const saved = byPrefix[i]!;
    byPrefix[i] = ["GET /v1/me", { ...me, isManager: false, employee: { ...me.employee, clocksInOut: false } }];
    try {
      act(() => root.unmount());
      root = createRoot(host);
      await act(async () => { root.render(<App />); });
      for (let n = 0; n < 8; n++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
      expect(host.querySelector(".clock-card")).toBeNull();
      expect(host.querySelector("#tchart-h")).toBeNull();
      expect(host.querySelector("ol.tl")).toBeNull();
      expect(host.querySelector('[aria-label="My time in and time out, newest first"]')).toBeNull();
      const tiles = [...host.querySelectorAll(".mytime-kpis .kpi h2")].map((h) => h.textContent);
      expect(tiles).toEqual(["Leave left", "My requests"]);
      // what is left moves up: filing a request, leave credits and payslips
      expect(host.querySelector("#file-h")).not.toBeNull();
      expect(host.querySelector("#credits-h")).not.toBeNull();
      expect(host.querySelector("#slips-h")).not.toBeNull();
    } finally {
      byPrefix[i] = saved;
    }
  });
});

describe("who sees the time clock (D194)", () => {
  it("a person who may punch and whose record says they clock in and out; HR can switch it off per person", () => {
    const base = { ...me, permissions: ["attendance.punch"] };
    expect(clocksInOut(base)).toBe(true); // older servers send no flag: it means yes
    expect(clocksInOut({ ...base, employee: { ...base.employee, clocksInOut: true } })).toBe(true);
    expect(clocksInOut({ ...base, employee: { ...base.employee, clocksInOut: false } })).toBe(false);
    expect(clocksInOut({ ...base, permissions: [] })).toBe(false);
    expect(clocksInOut({ ...base, employee: null })).toBe(false);
  });
});
