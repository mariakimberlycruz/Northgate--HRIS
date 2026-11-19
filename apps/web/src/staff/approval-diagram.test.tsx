// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalTreePage } from "./workflow-editor";

// The approval tree as a diagram (D245): the final approver at the top, each person's approvers below in order, people at the
// bottom; a chain (D242) is one box per approver; a step that applies only sometimes is marked. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const map = {
  key: "leave_request",
  version: 3,
  steps: [
    { id: "mgr", approver: { type: "direct_manager" }, condition: null },
    { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" },
  ],
  people: [
    { employeeId: "e1", userId: "u1", name: "Ana Reyes", employeeNo: "E-1", steps: [{ stepId: "mgr", via: "chain", approvers: [{ userId: "s", name: "Sam Supervisor" }, { userId: "m", name: "Mona Manager" }] }, { stepId: "hr", via: "role", approvers: [{ userId: "h", name: "Hana HR" }] }] },
    { employeeId: "e2", userId: "u2", name: "Jun Cruz", employeeNo: "E-2", steps: [{ stepId: "mgr", via: "direct_manager", approvers: [{ userId: "m", name: "Mona Manager" }] }, { stepId: "hr", via: "role", approvers: [{ userId: "h", name: "Hana HR" }] }] },
    { employeeId: "e3", userId: "u3", name: "Mia Flores", employeeNo: "E-3", steps: [{ stepId: "mgr", via: "direct_manager", approvers: [{ userId: "m", name: "Mona Manager" }] }, { stepId: "hr", via: "role", approvers: [{ userId: "h", name: "Hana HR" }] }] },
  ],
};
function fakeFetch(url: string | URL | Request): Promise<Response> {
  const path = String(url);
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  if (path.startsWith("/v1/workflows/approval-map/")) return json(map);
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
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("approval diagram (D245)", () => {
  it("draws the final approver at the top, the steps below in order, and the people at the bottom", async () => {
    act(() => root.render(<ApprovalTreePage />));
    await settle();
    const trees = host.querySelectorAll(".ad-tree");
    expect(trees).toHaveLength(1);
    const top = trees[0]!.querySelector(":scope > li > .ad-node")!;
    expect(top.textContent).toMatch(/Step 2.*Hana HR.*only when days more than 5/);
    expect(top.classList.contains("ad-cond")).toBe(true);
    // under HR: Mona (their manager) for Jun and Mia; for Ana, Mona as the 2nd in her chain with Sam, the 1st, under her
    const nodes = [...host.querySelectorAll(".ad-node")].map((n) => n.textContent);
    expect(nodes).toEqual(expect.arrayContaining([expect.stringMatching(/Step 1Mona Manager/), expect.stringMatching(/Step 1 · 2ndMona Manager/), expect.stringMatching(/Step 1 · 1stSam Supervisor/)]));
    const leaves = [...host.querySelectorAll(".ad-people")].map((l) => l.textContent);
    expect(leaves).toEqual(expect.arrayContaining([expect.stringMatching(/2 people start here.*Jun Cruz.*Mia Flores/), expect.stringMatching(/1 person starts here.*Ana Reyes/)]));
    const result = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it("keeps the list as the other view", async () => {
    act(() => root.render(<ApprovalTreePage />));
    await settle();
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".seg button")].find((b) => b.textContent === "List")!.click());
    expect(host.querySelector(".ad-tree")).toBeNull();
    expect(host.querySelector(".wf-tree")?.textContent).toMatch(/Ana Reyes/);
  });
});
