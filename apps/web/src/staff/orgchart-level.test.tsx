// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartCard } from "./orgchart";
import { levelLabel } from "./shared";

// The position's level on the org chart (D249): a DBA on a Supervisory, Level 3 grade shows "Supervisory · L3" on their box and
// "Supervisory · Level 3" in the list view. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const people = [
  { employeeId: "g", employeeNo: "E-1", name: "Ron Gascon", managerEmployeeId: null, departmentId: null, positionTitle: "IT Head", level: { grade: "Manager 5", rank: 5, category: "managerial" } },
  { employeeId: "m", employeeNo: "E-2", name: "Kim Castillo", managerEmployeeId: "g", departmentId: null, positionTitle: "DBA", level: { grade: "Supervisor 3", rank: 3, category: "supervisory" } },
  { employeeId: "x", employeeNo: "E-3", name: "Kim Cruz", managerEmployeeId: "m", departmentId: null, positionTitle: "Database Admin assistance", level: null },
];
function fakeFetch(url: string | URL | Request): Promise<Response> {
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  return String(url).startsWith("/v1/org/chart") ? json({ people }) : json({ items: [] });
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
  localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("position level on the org chart (D249)", () => {
  it("labels a level with its group and number", () => {
    expect(levelLabel("supervisory", 3)).toBe("Supervisory · Level 3");
    expect(levelLabel(null, 2)).toBe("Level 2");
    expect(levelLabel("rank_and_file", 0)).toBe("Rank and file · Level 0");
  });

  it("shows the level on each box that has one, coloured by group, and nothing for a position without a grade", async () => {
    act(() => root.render(<ChartCard org={null} canMove={false} />));
    await settle();
    const box = (name: string) => [...host.querySelectorAll(".oc-node")].find((n) => n.querySelector(".oc-name")?.textContent === name)!;
    const dba = box("Kim Castillo").querySelector(".oc-level")!;
    expect(dba.className).toContain("oc-lv-supervisory");
    expect(dba.querySelector('[aria-hidden="true"]')!.textContent).toBe("Supervisory · L3");
    expect(dba.querySelector(".sr-only")!.textContent).toBe("Supervisory · Level 3");
    expect(box("Ron Gascon").querySelector(".oc-level")!.className).toContain("oc-lv-managerial");
    expect(box("Kim Cruz").querySelector(".oc-level")).toBeNull();
    const result = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it("counts people per level and can colour the boxes by level (D254)", async () => {
    act(() => root.render(<ChartCard org={null} canMove={false} />));
    await settle();
    const counts = host.querySelector('[aria-label="People by level"]')!;
    expect([...counts.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Supervisory 1", "Managerial 1", "No level 1"]);
    const byLevel = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "By level")!;
    await act(async () => byLevel.click());
    const box = (name: string) => [...host.querySelectorAll(".oc-node")].find((n) => n.querySelector(".oc-name")?.textContent === name)!;
    expect(box("Kim Castillo").className).toContain("oc-lvc-supervisory");
    expect(box("Kim Cruz").className).toContain("oc-lvc-none");
    expect(byLevel.getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem("ng.orgchart")!).colorBy).toBe("level");
  });

  it("puts the level in the list view too", async () => {
    act(() => root.render(<ChartCard org={null} canMove={false} />));
    await settle();
    const listBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "List");
    expect(listBtn).toBeDefined();
    await act(async () => listBtn!.click());
    expect(host.textContent).toContain("DBA · Supervisory · Level 3");
  });
});
