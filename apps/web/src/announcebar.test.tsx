// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

// The newest announcement first on every screen (D199): a bar on top until dismissed, and first on Home. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = {
  userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"],
  permissions: ["leave.request", "attendance.punch", "attendance.request", "payslip.read", "directory.read"],
  employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Analyst" }, isManager: false,
};
const by = { name: "Liza Ramos", position: "HR Manager" };
const items = [
  { id: "a2", title: "Payroll cut-off on Friday", body: "Please file your requests by Friday.", publishAt: "2026-11-18T01:00:00Z", postedBy: by },
  { id: "a1", title: "Welcome, Joy", body: "Joy joins the HR team.", publishAt: "2026-11-17T01:00:00Z", postedBy: by },
];
const byPrefix: Array<[string, unknown]> = [
  ["GET /v1/me/payslips", { items: [] }], ["GET /v1/me", me], ["GET /v1/announcements", { items }],
  ["GET /v1/directory", { items: [] }], ["GET /v1/notifications", { notifications: [], unread: 0 }],
  ["GET /v1/attendance/employees/e1/punches", { punches: [] }], ["GET /v1/attendance/employees/e1/days", { days: [] }],
  ["GET /v1/leave/employees/e1/balance", { balances: [] }], ["GET /v1/leave/requests", { items: [] }],
  ["GET /v1/attendance/overtime", { items: [] }], ["GET /v1/attendance/corrections", { items: [] }],
];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  const key = `${method} ${path}`;
  const hit = byPrefix.find(([k]) => key === k || key.startsWith(`${k}?`));
  return hit ? json(hit[1]) : json({ code: "not_found", message: `No fake for ${key}` }, 404);
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const mount = async (hash: string) => {
  window.location.hash = hash;
  await act(async () => { root.render(<App />); });
  await settle();
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.refresh", "r1");
  localStorage.removeItem("ng.ann.dismissed");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("announcements come first (D199)", () => {
  it("the newest one is on top of any screen, with who posted it; Read opens it, Dismiss hides it and it stays hidden", async () => {
    await mount("#/directory");
    const bar = () => host.querySelector<HTMLElement>(".ann-bar");
    expect(bar()?.textContent).toMatch(/Payroll cut-off on Friday.*Liza Ramos, HR Manager/);
    expect(bar()?.textContent).toMatch(/\+1 more/);
    expect(bar()?.querySelector(".ann-bar-body")).toBeNull(); // the message opens on Read
    // it comes before the screen's own heading
    const order = [...host.querySelectorAll("main .ann-bar, main h1")].map((e) => e.tagName);
    expect(order[0]).toBe("SECTION");
    const read = [...bar()!.querySelectorAll("button")].find((b) => b.textContent === "Read")!;
    await act(async () => { read.click(); });
    expect(bar()?.querySelector(".ann-bar-body")?.textContent).toBe("Please file your requests by Friday.");
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    // dismissing shows the next one; dismissing that leaves no bar, also after the page is opened again
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Dismiss the announcement: Payroll cut-off on Friday"]')!.click(); });
    expect(bar()?.textContent).toMatch(/Welcome, Joy/);
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Dismiss the announcement: Welcome, Joy"]')!.click(); });
    expect(bar()).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await mount("#/directory");
    expect(bar()).toBeNull();
  });

  it("on Home the announcements share the greeting's row, before my time (D213)", async () => {
    await mount("#/");
    const cards = [...host.querySelectorAll("main section.card, main .card")].map((c) => c.querySelector("h2")?.textContent ?? "");
    const ann = cards.findIndex((t) => /Announcements/.test(t));
    const clock = cards.findIndex((t) => /Time clock/.test(t));
    expect(ann).toBeGreaterThanOrEqual(0);
    expect(clock).toBeGreaterThan(ann);
    expect(host.querySelector(".home-news-top")?.textContent).toMatch(/Payroll cut-off on Friday.*Posted by Liza Ramos, HR Manager/);
    expect(host.querySelector(".home-head > .home-hero + .home-news-top")).not.toBeNull();
    expect([...host.querySelectorAll("main h2")].some((h) => /^Notifications/.test(h.textContent ?? ""))).toBe(false); // D206
  });

  it("on Home there is no announcements card when nothing is posted (D206)", async () => {
    const i = byPrefix.findIndex(([k]) => k === "GET /v1/announcements");
    const saved = byPrefix[i]![1];
    byPrefix[i]![1] = { items: [] };
    try {
      await mount("#/");
      expect(host.querySelector(".home-news-top")).toBeNull();
      expect(host.querySelector(".home-head > .home-hero:only-child")).not.toBeNull(); // the greeting has the row to itself
    } finally {
      byPrefix[i]![1] = saved;
    }
  });
  it("on Home a manager's \"Waiting for you\" sits on top of my time's right column, above the payslips (D214)", async () => {
    const meAt = byPrefix.findIndex(([k]) => k === "GET /v1/me");
    const saved = byPrefix[meAt]![1];
    byPrefix[meAt]![1] = { ...me, isManager: true };
    byPrefix.push(["GET /v1/workflows/tasks", { tasks: [] }]);
    try {
      await mount("#/");
      const side = host.querySelector(".mt-side");
      const heads = [...(side?.querySelectorAll("h2") ?? [])].map((h) => h.textContent ?? "");
      expect(heads[0]).toBe("Waiting for you");
      expect(heads.findIndex((t) => t === "Payslips")).toBeGreaterThan(0);
      expect(host.querySelector(".home-top #queue-h")).toBeNull();
    } finally {
      byPrefix[meAt]![1] = saved;
      byPrefix.pop();
    }
  });
});

