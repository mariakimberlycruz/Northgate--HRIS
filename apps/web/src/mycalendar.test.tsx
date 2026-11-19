// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "./api";
import { CalendarButton } from "./mycalendar";
import { todayIso } from "./ui";

// My calendar in the top bar (D228): the person's schedule, the company's holidays and birthdays of people who switched greetings on,
// in a month they can move through. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const today = todayIso();
const ym = today.slice(0, 7);
const at = (day: number) => `${ym}-${String(day).padStart(2, "0")}`;
const me: Me = {
  userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"], permissions: ["directory.read", "attendance.punch"],
  employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Analyst" }, isManager: false,
};
const asked: string[] = [];
function fakeFetch(url: string | URL | Request): Promise<Response> {
  const path = String(url);
  asked.push(path);
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  const q = new URLSearchParams(path.split("?")[1] ?? "");
  if (path.startsWith("/v1/attendance/employees/e1/schedule")) {
    const days = [];
    for (let d = q.get("from")!; d <= q.get("to")!; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      const rest = wd === 0 || wd === 6;
      days.push({ date: d, shiftId: rest ? null : "s1", shiftCode: rest ? null : "DAY", shiftName: rest ? null : "Day shift", start: rest ? null : "08:00", end: rest ? null : "17:00", restDay: rest, source: "assignment" });
    }
    return json({ days });
  }
  if (path.startsWith("/v1/leave/holidays")) return json({ items: q.get("year") === ym.slice(0, 4) ? [{ id: "h1", date: at(10), name: "Sample: company founding day", dayType: "special_working", source: "Demo data" }] : [] });
  if (path.startsWith("/v1/birthdays")) return json({ items: [{ employeeId: "e2", name: "Jun Dela Cruz", date: at(12), mine: false }] });
  return json({ code: "not_found", message: `No fake for ${path}` }, 404);
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").startsWith(label));
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.access", "a");
  asked.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("my calendar (D228)", () => {
  it("opens from the top bar on this month and shows work days, holidays and birthdays, each named in full for screen readers", async () => {
    act(() => root.render(<CalendarButton me={me} routeKey="#/" />));
    const open = host.querySelector<HTMLButtonElement>('button[aria-label="My calendar"]')!;
    expect(open.getAttribute("aria-expanded")).toBe("false");
    await act(async () => open.click());
    await settle();
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".cal-grid tbody td").length % 7).toBe(0);
    expect(host.querySelectorAll(".cal-grid tbody tr").length).toBeGreaterThanOrEqual(4);
    expect(host.querySelectorAll(".cal-grid tbody tr").length).toBeLessThanOrEqual(6);
    expect(asked.some((p) => p.startsWith("/v1/birthdays?from="))).toBe(true);
    const tenth = [...host.querySelectorAll<HTMLButtonElement>(".cal-d")].find((b) => b.getAttribute("aria-label")!.includes("Sample: company founding day"))!;
    expect(tenth.getAttribute("aria-label")).toContain("Special working day");
    const twelfth = [...host.querySelectorAll<HTMLButtonElement>(".cal-d")].find((b) => b.getAttribute("aria-label")!.includes("Jun Dela Cruz's birthday"));
    expect(twelfth).toBeTruthy();
    expect(host.querySelector(".cal-events")?.textContent).toMatch(/Sample: company founding day.*Jun Dela Cruz's birthday/);
    // picking a day says what is on it
    await act(async () => twelfth!.click());
    expect(twelfth!.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".cal-day")?.textContent).toMatch(/Jun Dela Cruz's birthday/);
    expect(host.querySelector(".cal-day")?.textContent).toMatch(/Day shift, 8:00 AM to 5:00 PM|Rest day/);
    const result = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it("moves to the next month and closes on Escape", async () => {
    act(() => root.render(<CalendarButton me={me} routeKey="#/" />));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="My calendar"]')!.click());
    await settle();
    const before = host.querySelector(".cal-month")!.textContent;
    await act(async () => button("Next month")!.click());
    await settle();
    expect(host.querySelector(".cal-month")!.textContent).not.toBe(before);
    expect(host.querySelector(".cal-events")?.textContent).not.toMatch(/founding day/);
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(host.querySelector(".cal-panel")).toBeNull();
  });
});
