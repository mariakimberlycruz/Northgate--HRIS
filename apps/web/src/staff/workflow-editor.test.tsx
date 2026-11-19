// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalTreePage, WorkflowEditPage } from "./workflow-editor";

// Approval workflows you set yourself (D199). All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEF = { id: "d1", key: "leave_request", version: 1, status: "published", definition: { key: "leave_request", on_approve: "post_leave_ledger", steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" }, { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" }] } };
const MAP = {
  key: "leave_request", version: 1, steps: DEF.definition.steps.map((s) => ({ id: s.id, approver: s.approver, condition: s.condition ?? null })),
  people: [
    { employeeId: "e1", userId: "u1", name: "Ana Reyes", employeeNo: "E-1", steps: [{ stepId: "mgr", approvers: [{ userId: "u9", name: "Ben Aquino" }], via: "direct_manager" }, { stepId: "hr", approvers: [{ userId: "u7", name: "Liza Ramos" }], via: "role" }] },
    { employeeId: "e2", userId: "u2", name: "Jun Cruz", employeeNo: "E-2", steps: [{ stepId: "mgr", approvers: [{ userId: "u7", name: "Liza Ramos" }], via: "named" }, { stepId: "hr", approvers: [{ userId: "u7", name: "Liza Ramos" }], via: "role" }] },
  ],
};
const calls: Array<{ method: string; path: string; body: unknown }> = [];
function fake(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r", scope: "full" });
  if (path === "/v1/workflows/definitions/d1") return json(DEF);
  if (path.startsWith("/v1/workflows/approval-map/")) return json(MAP);
  if (path === "/v1/users") return json({ users: [{ id: "u7", email: "liza@example.test", displayName: "Liza Ramos", status: "active", roles: ["hr_admin"] }] });
  if (path === "/v1/roles") return json({ roles: [{ key: "hr_admin", name: "HR Admin" }, { key: "owner", name: "Owner" }] });
  if (path === "/v1/workflows/definitions" && method === "POST") return json({ id: "d2", key: "leave_request", version: 2, status: "draft" }, 201);
  if (path === "/v1/workflows/definitions/d2/publish") return json({ id: "d2", key: "leave_request", version: 2, status: "published" });
  return json({ code: "not_found" }, 404);
}

let root: Root;
let host: HTMLElement;
const mount = async (el: React.ReactElement) => {
  calls.length = 0;
  vi.stubGlobal("fetch", fake);
  sessionStorage.setItem("ng.refresh", "r1");
  host = document.createElement("main");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(el); });
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const a11y = async () => {
  const r = await axe.run(host, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
};

describe("approval tree", () => {
  it("groups people under their first approver and shows each person's whole chain, named approvers marked", async () => {
    await mount(<ApprovalTreePage />);
    // the diagram is the first view (D245); this checks the list
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".seg button")].find((b) => b.textContent === "List")!.click());
    const groups = [...host.querySelectorAll(".wf-tree > li")].map((li) => li.textContent ?? "");
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.startsWith("Ben Aquino"))).toMatch(/approves 1 person.*Ana Reyes.*1\. Ben Aquino.*2\. Liza Ramos/);
    expect(groups.find((g) => g.startsWith("Liza Ramos"))).toMatch(/Jun Cruz.*named approver/);
    expect(await a11y()).toEqual([]);
  });
});

describe("editing the steps", () => {
  it("shows the steps with the simple condition as a number, and publishing posts a new version and publishes it", async () => {
    await mount(<WorkflowEditPage id="d1" />);
    expect(host.querySelectorAll(".card")).toHaveLength(2);
    const daysInput = [...host.querySelectorAll("input")].find((i) => (i as HTMLInputElement).value === "5") as HTMLInputElement;
    expect(daysInput).toBeDefined();
    const publish = [...host.querySelectorAll("button")].find((b) => b.textContent === "Publish these steps")!;
    await act(async () => { publish.click(); });
    const confirm = [...host.querySelectorAll("button")].find((b) => b.textContent === "Publish")!;
    await act(async () => { confirm.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const posted = calls.find((c) => c.method === "POST" && c.path === "/v1/workflows/definitions")!;
    expect(posted.body).toMatchObject({ key: "leave_request", on_approve: "post_leave_ledger", steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48 }, { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" }] });
    expect(calls.some((c) => c.path === "/v1/workflows/definitions/d2/publish")).toBe(true);
    expect(await a11y()).toEqual([]);
  });

  it("a step can go to the first manager up the line at a level, with an optional level number (D260)", async () => {
    await mount(<WorkflowEditPage id="d1" />);
    const setSelect = async (el: HTMLSelectElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    const selectLabelled = (text: string) => [...host.querySelectorAll<HTMLSelectElement>("select")].find((s) => s.labels?.[0]?.textContent?.startsWith(text))!;
    await setSelect(selectLabelled("Who approves"), "manager_at_level");
    expect(selectLabelled("Level").value).toBe("supervisory");
    await setSelect(selectLabelled("Level"), "managerial");
    const num = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.labels?.[0]?.textContent?.startsWith("Level number at least"))!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(num, "4");
      num.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(await a11y()).toEqual([]);
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Publish these steps")!.click(); });
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Publish")!.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const posted = calls.find((c) => c.method === "POST" && c.path === "/v1/workflows/definitions")!;
    expect((posted.body as { steps: Array<{ approver: unknown }> }).steps[0]!.approver).toEqual({ type: "manager_at_level", min_category: "managerial", min_rank: 4 });
  });
});
