// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { MyDetailsCard } from "./mydetails";

// Birthday greetings (D209): drawn festive on Home and as a toast at the bottom with fireworks for the birthday person (D217), the decoration hidden from screen readers, and switched on by
// the person in My details. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let birthDate: string | null = "1992-11-19";
const me = () => ({
  userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"],
  permissions: ["leave.request", "attendance.punch", "attendance.request", "payslip.read", "directory.read", "employee.read"],
  employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Analyst", celebrateBirthday: false }, isManager: false,
});
let forMe = false;
const items = () => [
  { id: "b1", kind: "birthday", forMe, title: "Happy birthday, Jun!", body: "Today is Jun Cruz's birthday. Send your best wishes!", publishAt: "2026-11-18T23:00:00Z", postedBy: null },
  { id: "a1", kind: "manual", title: "Payroll cut-off on Friday", body: "Please file your requests by Friday.", publishAt: "2026-11-18T01:00:00Z", postedBy: { name: "Liza Ramos", position: "HR Manager" } },
];
const puts: Array<{ path: string; body: unknown }> = [];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  if (method === "PUT") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { on: boolean };
    puts.push({ path, body });
    return json({ celebrateBirthday: body.on });
  }
  const table: Array<[string, unknown]> = [
    ["GET /v1/me/payslips", { items: [] }], ["GET /v1/me", me()], ["GET /v1/announcements", { items: items() }],
    ["GET /v1/employees/e1", { id: "e1", employeeNo: "E-1", firstName: "Ana", middleName: null, lastName: "Reyes", emailWork: null, mobile: null, status: "active", dateHired: "2024-01-15", birthDate, sex: "F", civilStatus: null, separatedOn: null, employment: null, govIds: {} }],
    ["GET /v1/directory", { items: [] }], ["GET /v1/notifications", { notifications: [], unread: 0 }],
    ["GET /v1/attendance/employees/e1/punches", { punches: [] }], ["GET /v1/attendance/employees/e1/days", { days: [] }],
    ["GET /v1/leave/employees/e1/balance", { balances: [] }], ["GET /v1/leave/requests", { items: [] }],
    ["GET /v1/attendance/overtime", { items: [] }], ["GET /v1/attendance/corrections", { items: [] }],
  ];
  const key = `${method} ${path}`;
  const hit = table.find(([k]) => key === k || key.startsWith(`${k}?`));
  return hit ? json(hit[1]) : json({ code: "not_found", message: `No fake for ${key}` }, 404);
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.refresh", "r1");
  localStorage.removeItem("ng.ann.dismissed");
  puts.length = 0;
  birthDate = "1992-11-19";
  forMe = false;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("birthday greetings (D209)", () => {
  it("are drawn festive on Home and in the top bar, with the decoration hidden from screen readers", async () => {
    window.location.hash = "#/";
    await act(async () => { root.render(<App />); });
    await settle();
    const card = host.querySelector<HTMLElement>(".home-news-list .announcement-bday");
    expect(card?.textContent).toMatch(/Happy birthday, Jun!.*Birthday greeting/);
    expect(card?.querySelector(".bday-burst")?.getAttribute("aria-hidden")).toBe("true");
    expect(card?.querySelectorAll(".bday-cf").length).toBeGreaterThan(0);
    // an ordinary announcement stays plain
    expect([...host.querySelectorAll(".home-news-list .announcement")].filter((a) => !a.classList.contains("announcement-bday")).map((a) => a.querySelector("h3")?.textContent)).toEqual(["Payroll cut-off on Friday"]);
    let r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    // a birthday is not in the top bar: it pops up as a toast at the bottom of every screen, Home too, with an x to close it (D217)
    const toast = () => host.querySelector<HTMLElement>(".bday-toasts .bday-toast");
    expect(toast()?.textContent).toMatch(/Happy birthday, Jun!.*Send your best wishes!/);
    expect(toast()?.getAttribute("aria-label")).toBe("Birthday greeting");
    expect(toast()?.querySelector(".bday-burst")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector(".fw")).toBeNull(); // not my birthday: no fireworks
    window.location.hash = "#/directory";
    await settle();
    expect(host.querySelector(".ann-bar")?.textContent).toMatch(/Payroll cut-off on Friday/);
    expect(host.querySelector(".ann-bar")?.textContent).not.toMatch(/birthday/i);
    expect(toast()).not.toBeNull();
    r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    // x closes it, and it stays closed when the screen is opened again
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close the birthday greeting: Happy birthday, Jun!"]')!.click(); });
    expect(toast()).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => { root.render(<App />); });
    await settle();
    expect(toast()).toBeNull();
  });

  it("give the birthday person fireworks on their own screen, hidden from screen readers and never in the way (D217)", async () => {
    forMe = true;
    window.location.hash = "#/directory";
    await act(async () => { root.render(<App />); });
    await settle();
    const fw = host.querySelector<HTMLElement>(".fw");
    expect(fw?.getAttribute("aria-hidden")).toBe("true");
    expect(fw?.querySelectorAll(".fw-s").length).toBe(72);
    expect(fw?.querySelector(".fw-gift")?.textContent).toBe("🎁");
    expect(host.querySelector(".bday-toast-mine")?.textContent).toMatch(/Happy birthday, Jun!.*have a wonderful day/);
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await act(async () => { host.querySelector<HTMLButtonElement>(".bday-toast-x")!.click(); });
    expect(host.querySelector(".fw")).toBeNull();
  });

  it("are switched on and off by the person in My details", async () => {
    await act(async () => { root.render(<MyDetailsCard />); });
    await settle();
    const box = () => host.querySelector<HTMLInputElement>(".bday-opt input")!;
    expect(box().checked).toBe(false);
    expect(host.textContent).toMatch(/Only the day is shown, never the year or your age/);
    await act(async () => { box().click(); });
    await settle();
    expect(puts).toEqual([{ path: "/v1/me/birthday-celebration", body: { on: true } }]);
    expect(box().checked).toBe(true);
    expect(host.textContent).toMatch(/Your birthday will be celebrated/);
    await act(async () => { box().click(); });
    await settle();
    expect(puts[1]).toEqual({ path: "/v1/me/birthday-celebration", body: { on: false } });
    expect(box().checked).toBe(false);
  });

  it("cannot be switched on without a birth date on file", async () => {
    birthDate = null;
    await act(async () => { root.render(<MyDetailsCard />); });
    await settle();
    expect(host.querySelector<HTMLInputElement>(".bday-opt input")!.disabled).toBe(true);
    expect(host.textContent).toMatch(/Your birth date is not on file/);
  });
});
