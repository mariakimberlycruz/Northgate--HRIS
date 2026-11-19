// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartCard } from "./orgchart";

// Swap a person with their manager on the org chart (D247): a "Swap ↑" button on a box with a manager, a preview of before and after,
// and one request to the server. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
const people = [
  { employeeId: "g", employeeNo: "E-1", name: "Ron Gascon", managerEmployeeId: null, departmentId: null, positionTitle: "IT Head" },
  { employeeId: "m", employeeNo: "E-2", name: "Kim Castillo", managerEmployeeId: "g", departmentId: null, positionTitle: "DBA" },
  { employeeId: "x", employeeNo: "E-3", name: "Kim Cruz", managerEmployeeId: "m", departmentId: null, positionTitle: "Database Admin assistance" },
];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  if ((init?.method ?? "GET") === "POST") {
    posts.push({ path, body: JSON.parse(String(init?.body)) });
    return json({ person: "x", manager: "m", moved: 0 });
  }
  if (path.startsWith("/v1/org/chart")) return json({ people });
  return json({ items: [] });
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
  posts.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("swap with manager on the org chart (D247)", () => {
  it("offers Swap only where there is a manager, previews the result, and swaps in one request", async () => {
    act(() => root.render(<ChartCard org={null} canMove />));
    await settle();
    const swaps = [...host.querySelectorAll<HTMLButtonElement>(".oc-swap")].map((b) => b.getAttribute("aria-label"));
    expect(swaps).toEqual(expect.arrayContaining(["Swap Kim Cruz with their manager, Kim Castillo", "Swap Kim Castillo with their manager, Ron Gascon"]));
    expect(swaps.some((l) => l?.startsWith("Swap Ron Gascon"))).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Swap Kim Cruz with their manager, Kim Castillo"]')!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const after = dialog.querySelectorAll(".swap-col")[1]!;
    expect([...after.querySelectorAll(".swap-box")].map((b) => b.textContent)).toEqual(["Kim CruzDBA", "Kim CastilloDatabase Admin assistance"]);
    expect(dialog.textContent).toMatch(/Kim Cruz will report to Ron Gascon/);
    const reason = [...dialog.querySelectorAll<HTMLInputElement>("input")].find((i) => i.labels?.[0]?.textContent?.startsWith("Reason"))!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reason, "Kim Cruz becomes the DBA");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const result = await axe.run(dialog, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
    await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Swap them")!.click());
    await settle();
    expect(posts).toEqual([{ path: "/v1/employees/x/swap-with-manager", body: expect.objectContaining({ eventType: "promotion", reason: "Kim Cruz becomes the DBA", swapPositions: true }) }]);
  });

  it("shows no Swap button to someone who may not move people", async () => {
    act(() => root.render(<ChartCard org={null} canMove={false} />));
    await settle();
    expect(host.querySelectorAll(".oc-swap")).toHaveLength(0);
  });
});
