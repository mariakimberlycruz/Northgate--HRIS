// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addMonths, lateByMonth, lateRows, monthRange } from "./lates-data";
import { LateCard } from "./lates";
import { todayIso } from "./ui";

// "Late arrivals" (D198). All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`).toISOString();

describe("late arrival figures", () => {
  const days = [
    { workDate: "2026-11-03", lateMinutes: 12 },
    { workDate: "2026-11-10", lateMinutes: 0 },
    { workDate: "2026-11-17", lateMinutes: 25 },
    { workDate: "2026-10-30", lateMinutes: 5 },
  ];
  it("lists one month's late days newest first, with the first time in of each day", () => {
    const punches = [
      { id: "1", direction: "in", punchedAt: at("2026-11-17", "08:25") },
      { id: "2", direction: "in", punchedAt: at("2026-11-17", "13:05") },
      { id: "3", direction: "out", punchedAt: at("2026-11-03", "07:00") },
      { id: "4", direction: "in", punchedAt: at("2026-11-03", "08:12") },
    ];
    expect(lateRows(days, punches, "2026-11")).toEqual([
      { date: "2026-11-17", minutes: 25, timeIn: at("2026-11-17", "08:25") },
      { date: "2026-11-03", minutes: 12, timeIn: at("2026-11-03", "08:12") },
    ]);
  });
  it("counts times and minutes late per month", () => {
    expect(lateByMonth(days, ["2026-10", "2026-11", "2026-12"])).toEqual([
      { month: "2026-10", count: 1, minutes: 5 },
      { month: "2026-11", count: 2, minutes: 37 },
      { month: "2026-12", count: 0, minutes: 0 },
    ]);
  });
  it("does month arithmetic across a year end, and caps the current month at today", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(monthRange("2026-02", "2026-11-18")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2026-11", "2026-11-18")).toEqual({ from: "2026-11-01", to: "2026-11-18" });
  });
});

describe("the late arrivals card", () => {
  let root: Root;
  let host: HTMLElement;
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("shows this month's count, total and average, the last six months, and each late day; passes the accessibility checks", async () => {
    const today = todayIso();
    const d1 = `${today.slice(0, 7)}-02`;
    vi.stubGlobal("fetch", (url: string) => {
      const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
      if (url === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r", scope: "full" });
      if (String(url).includes("/days")) return json({ days: [{ workDate: d1, lateMinutes: 18 }, { workDate: today, lateMinutes: 6 }] });
      if (String(url).includes("/punches")) return json({ punches: [{ id: "p", direction: "in", punchedAt: at(d1, "08:18") }] });
      return Promise.resolve(new Response("{}", { status: 404 }));
    });
    sessionStorage.setItem("ng.refresh", "r1");
    host = document.createElement("main");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<LateCard employeeId="e1" />); });
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const kpis = [...host.querySelectorAll(".late-kpis .kpi")].map((k) => k.textContent ?? "");
    expect(kpis[0]).toMatch(/Times late2/);
    expect(kpis[1]).toMatch(/0h 24m/);
    expect(kpis[2]).toMatch(/12 min/);
    expect(host.querySelectorAll(".late-month")).toHaveLength(6);
    const rows = [...host.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => /0?8:18.*18 min/.test(r))).toBe(true);
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});
