// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { addDays } from "./mytime-data";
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
  ["GET /v1/attendance/employees/e1/days", { days: [] }],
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
  ["GET /v1/attendance/employees/e4/punches", { punches: [
    { id: "q3", direction: "out", punchedAt: at(today, "12:00") },
    { id: "q2", direction: "in", punchedAt: at(today, "07:00") },
  ] }],
  ["GET /v1/notifications", { notifications: [], unread: 0 }],
  ["GET /v1/announcements", { items: [] }],
];

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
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
    expect(tiles.find((t) => t.startsWith("Today"))).toMatch(/In 08:30/);
    expect(tiles.find((t) => t.startsWith("Leave left"))).toMatch(/9.*offset 1\.5/);
    expect(tiles.find((t) => t.startsWith("My requests"))).toMatch(/2.*1 leave · 1 OT · 0 fix/);
    expect(tiles.find((t) => t.startsWith("To approve"))).toMatch(/^To approve2/);
  });

  it("draws time in to time out per day, and lists the same days in the history table", () => {
    const chart = host.querySelector("svg.tchart");
    expect(chart?.getAttribute("aria-label")).toMatch(/08:00 to 17:30/);
    expect(chart?.getAttribute("aria-label")).toMatch(/08:30 to no time out/);
    expect(chart?.querySelectorAll("rect.span")).toHaveLength(1);
    expect(chart?.querySelectorAll("circle.open")).toHaveLength(1);
    const rows = [...host.querySelectorAll('[aria-label="My time in and time out, newest first"] tbody tr')];
    expect(rows).toHaveLength(14);
    expect(rows[0]?.textContent).toMatch(/08:30.*still in/);
    expect(rows[1]?.textContent).toMatch(/08:00.*17:30.*9h 30m/);
  });

  it("files offset as the company's offset leave type, and opens the overtime form", async () => {
    const offset = [...host.querySelectorAll<HTMLAnchorElement>(".file-actions a")].find((a) => a.textContent?.startsWith("File offset"));
    expect(offset?.getAttribute("href")).toBe("#/leave?type=t9");
    const ot = [...host.querySelectorAll<HTMLButtonElement>(".file-actions button")].find((b) => b.textContent?.startsWith("File overtime"));
    await act(async () => { ot!.click(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toMatch(/Request overtime/);
  });

  it("shows a manager each team member's time in and time out today, without the manager", () => {
    const table = host.querySelector('[aria-label^="Time in and time out of the people on my team"]');
    const rows = [...(table?.querySelectorAll("tbody tr") ?? [])].map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/Jun Cruz.*Clocked in.*08:05.*still in.*in 08:05/);
    expect(rows[1]).toMatch(/Mia Flores.*No time in/);
    expect(rows[2]).toMatch(/Leo Santos.*Clocked out.*07:00.*12:00.*5h 00m.*in 07:00 · out 12:00/);
    expect(rows.join(" ")).not.toMatch(/Ana Reyes/);
    expect(host.querySelector("#teamtime-h")?.closest("section")?.textContent).toMatch(/1 clocked in now · 1 clocked out · 1 no time in/);
  });

  it("passes the automated accessibility checks", async () => {
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});
