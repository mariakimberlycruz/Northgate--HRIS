// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "./api";
import { TeamScheduleCard } from "./teamschedule";
import { todayIso } from "./ui";

const today = todayIso();

// My team's schedule for a week (D238): one row per person, the shift's hours in 12-hour time, rest days, one-day changes and holidays.
// All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me: Me = { userId: "u0", email: "ben@example.test", displayName: "Ben Aquino", roles: ["manager"], permissions: ["attendance.read"], employee: { id: "boss", employeeNo: "E-0", name: "Ben Aquino", department: "Ops", position: "Manager" }, isManager: true };
const asked: string[] = [];
function fakeFetch(url: string | URL | Request): Promise<Response> {
  const path = String(url);
  asked.push(path);
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  const q = new URLSearchParams(path.split("?")[1] ?? "");
  if (path.startsWith("/v1/employees")) return json({ items: [{ id: "boss", firstName: "Ben", lastName: "Aquino" }, { id: "e2", firstName: "Jun", lastName: "Dela Cruz" }, { id: "e1", firstName: "Ana", lastName: "Reyes" }] });
  const m = /^\/v1\/attendance\/employees\/(\w+)\/schedule/.exec(path);
  if (m) {
    const days = [];
    for (let d = q.get("from")!, i = 0; d <= q.get("to")!; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), i++) {
      const rest = i >= 5;
      days.push({ date: d, shiftId: rest ? null : "s", shiftCode: "DAY", shiftName: "Day shift", start: rest ? null : m[1] === "e1" ? "08:00" : "13:00", end: rest ? null : m[1] === "e1" ? "17:00" : "22:00", restDay: rest, source: m[1] === "e2" && i === 2 ? "roster" : "assignment" });
    }
    return json({ days });
  }
  if (path.startsWith("/v1/leave/holidays")) return json({ items: [] });
  if (path.startsWith("/v1/leave/calendar")) return json({ entries: [{ requestId: "r1", employeeId: "e1", leaveType: "VL", startDate: today, endDate: today, status: "pending" }, { requestId: "r2", employeeId: "x9", leaveType: "SL", startDate: today, endDate: today, status: "approved" }] });
  if (path.startsWith("/v1/directory")) return json({ items: [{ id: "x9", name: "Rina Bautista" }] });
  return json({});
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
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

describe("team schedule (D238)", () => {
  it("opens as a month calendar with only counts per day, and a day's details (grouped by hours, leave, rest) open in a window that scrolls", async () => {
    act(() => root.render(<TeamScheduleCard me={me} />));
    await settle();
    expect(host.querySelectorAll(".tcal tbody td").length % 7).toBe(0);
    const day = host.querySelector<HTMLButtonElement>(".tcal-d.today")!;
    // today: Jun works, Ana (pending) is on leave; Rina is outside the team, so her leave is not counted (D248); only the numbers show in the box
    expect(day.querySelector(".tcal-b.leave.pending")?.textContent).toBe("1 on leave");
    expect(day.getAttribute("aria-label")).toMatch(/1 on leave, 1 waiting for approval/);
    expect(day.querySelectorAll(".tcal-p")).toHaveLength(0);
    await act(async () => day.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector(".tdd-scroll")).toBeTruthy();
    expect(dialog.textContent).toMatch(/Ana Reyes VL.*waiting for approval/);
    expect(dialog.textContent).not.toMatch(/Rina Bautista/);
    const result = await axe.run(dialog, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
    await act(async () => [...dialog.querySelectorAll("button")].find((x) => x.textContent === "Close")!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("in the week view shows each person on the team for the week, not the manager, with 12-hour times, rest days and one-day changes", async () => {
    act(() => root.render(<TeamScheduleCard me={me} />));
    await settle();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".seg button")].find((b) => b.textContent === "Week")!.click());
    await settle();
    const rows = [...host.querySelectorAll("tbody tr")];
    expect(rows.map((r) => r.querySelector("th")?.textContent)).toEqual(["Ana Reyes", "Jun Dela Cruz"]);
    expect(rows[0]!.textContent).toMatch(/8:00 AMto 5:00 PM/);
    expect(rows[1]!.textContent).toMatch(/1:00 PMto 10:00 PM/);
    expect(rows[0]!.querySelectorAll(".ts-rest")).toHaveLength(2);
    expect(rows[1]!.querySelectorAll(".ts-changed")).toHaveLength(1);
    expect(host.querySelectorAll("thead th")).toHaveLength(8);
    expect(asked.some((p) => p.startsWith("/v1/attendance/employees/boss/"))).toBe(false);
    const before = asked.filter((p) => p.includes("/schedule")).length;
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Next week"]')!.click());
    await settle();
    expect(asked.filter((p) => p.includes("/schedule")).length).toBe(before + 2);
    const result = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
