// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApproversPage } from "./workflow-editor";

// Approver per employee (D242): HR sets an employee's approvers in order (1st, 2nd, ...), moves them up and down, and sees each chain
// listed in order. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const puts: Array<Record<string, unknown>> = [];
let saved = [
  { id: "o1", employeeId: "e9", approverUserId: "u-sup", workflowKey: null, note: null, position: 1 },
  { id: "o2", employeeId: "e9", approverUserId: "u-mgr", workflowKey: null, note: null, position: 2 },
];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  if (method === "PUT" && path === "/v1/workflows/approvers/chain") {
    puts.push(JSON.parse(String(init?.body)));
    return json({ ids: ["n1", "n2"] });
  }
  if (path === "/v1/workflows/approvers") return json({ items: saved });
  if (path.startsWith("/v1/users")) return json({ users: [{ id: "u-sup", displayName: "Sam Supervisor", email: "sam@example.test", status: "active" }, { id: "u-mgr", displayName: "Mona Manager", email: "mona@example.test", status: "active" }, { id: "u-hr", displayName: "Hana HR", email: "hana@example.test", status: "active" }] });
  if (path.startsWith("/v1/employees")) return json({ items: [{ id: "e1", firstName: "Ana", lastName: "Reyes", employeeNo: "E-1" }, { id: "e9", firstName: "Jun", lastName: "Cruz", employeeNo: "E-9" }] });
  return json({});
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const select = (label: string) => [...host.querySelectorAll<HTMLSelectElement>("select")].find((s) => s.labels?.[0]?.textContent?.startsWith(label))!;
function choose(el: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
const btn = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").startsWith(text))!;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.access", "a");
  puts.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("approvers in order (D242)", () => {
  it("lists a saved chain in order, sets a new one of three, reorders it, and saves the order", async () => {
    act(() => root.render(<ApproversPage />));
    await settle();
    const row = [...host.querySelectorAll("tbody tr")].find((r) => r.textContent?.includes("Jun Cruz"))!;
    expect([...row.querySelectorAll(".chain-view li")].map((li) => li.textContent)).toEqual(["1Sam Supervisor", "2Mona Manager"]);

    await act(async () => choose(select("Employee"), "e1"));
    await act(async () => choose(select("1st approver"), "u-sup"));
    expect(btn("+ Add another approver").disabled).toBe(false);
    await act(async () => btn("+ Add another approver").click());
    await act(async () => choose(select("2nd approver"), "u-hr"));
    await act(async () => btn("+ Add another approver").click());
    await act(async () => choose(select("3rd approver"), "u-mgr"));
    // the manager should come second: move the 3rd up
    await act(async () => btn("Move the 3rd approver up").click());
    await act(async () => btn("Save approvers").click());
    await settle();
    expect(puts.at(-1)).toEqual({ employeeId: "e1", approverUserIds: ["u-sup", "u-mgr", "u-hr"] });
    expect(host.textContent).toMatch(/Ana Reyes's requests now go to Sam Supervisor, then Mona Manager, then Hana HR, one after the other/);
    const result = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it("will not save the same person twice", async () => {
    act(() => root.render(<ApproversPage />));
    await settle();
    await act(async () => choose(select("Employee"), "e1"));
    await act(async () => choose(select("1st approver"), "u-sup"));
    await act(async () => btn("+ Add another approver").click());
    await act(async () => choose(select("2nd approver"), "u-sup"));
    expect(host.textContent).toMatch(/The same person is in the list twice/);
    expect(btn("Save approvers").disabled).toBe(true);
    saved = [];
  });
});
