// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

// The Help hub (D346): the "?" in the top bar opens one screen with Ask, Guide, Video and Processes, and a search. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = {
  userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"],
  permissions: ["leave.request", "attendance.punch", "attendance.request", "payslip.read", "directory.read"],
  employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Analyst" }, isManager: false,
};
const topic = { key: "requests", part: 2, partTitle: "Part 2: For every employee", articleKey: "requests", articleTitle: "Asking for leave", title: "Asking for leave", roles: ["employee"] };
const asked: string[] = [];
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url).split("?")[0]!;
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  if (path === "/v1/me") return json(me);
  if (path === "/v1/help/contents") return json({ topics: [topic] });
  if (path === "/v1/help/articles/requests") return json({ key: "requests", title: "Asking for leave", partTitle: topic.partTitle, topics: [{ ...topic, blocks: [{ t: "p", text: "Click Requests in the menu." }, { t: "steps", items: ["Click Request leave.", "Click Send request."] }] }] });
  if (path.startsWith("/v1/help/search")) return json({ hits: [{ ...topic, snippet: "Click [[Requests]] in the menu." }] });
  if (method === "POST" && path === "/v1/help/ask") {
    asked.push(JSON.parse(String(init?.body)).question);
    return json({ found: true, answer: [{ kind: "p", text: "Click Request leave at the top right." }], sources: [{ key: "requests", title: "Asking for leave", articleTitle: "Asking for leave" }], related: [] });
  }
  if (path.startsWith("/v1/")) return json({ items: [], announcements: [], notifications: [], unread: 0, balances: [], punches: [], days: [] });
  return json({ code: "not_found", message: `No fake for ${method} ${path}` }, 404);
}
let root: Root;
let host: HTMLElement;
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const mount = async (hash: string) => { window.location.hash = hash; await act(async () => { root.render(<App />); }); await settle(); };
beforeEach(() => { localStorage.removeItem("ng.help.lang"); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); vi.stubGlobal("fetch", fakeFetch); sessionStorage.setItem("ng.refresh", "r1"); asked.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("Help hub (D346)", () => {
  it("has one Help icon in the top bar that opens the hub with its four sections", async () => {
    await mount("#/");
    const btn = host.querySelector<HTMLAnchorElement>("a.help-btn")!;
    expect(btn.getAttribute("aria-label")).toBe("Help");
    expect(btn.getAttribute("href")).toBe("#/help");
    await mount("#/help");
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Ask", "Guide", "Video", "Processes"]);
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("answers a typed question from the manual and links to the chapter", async () => {
    await mount("#/help?tab=ask");
    const input = host.querySelector<HTMLInputElement>("#hp-q")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "how do I ask for leave?"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".hp-ask button")!.click(); });
    await settle();
    expect(asked).toEqual(["how do I ask for leave?"]);
    expect(host.querySelector(".hp-log")?.textContent).toMatch(/Click Request leave at the top right/);
    expect(host.querySelector(".hp-log")?.textContent).toMatch(/Read more: Asking for leave/);
  });

  it("shows the guide chapter, and the process diagrams mark what the company sets up", async () => {
    await mount("#/help?tab=guide&topic=requests");
    expect(host.querySelector(".hp-art h2")?.textContent).toBe("Asking for leave");
    expect(host.querySelectorAll(".hp-steps li").length).toBe(2);
    await mount("#/help?tab=process");
    expect(host.querySelectorAll(".hp-flow").length).toBeGreaterThan(3);
    expect(host.querySelectorAll(".hp-dg svg[role='img']").length).toBeGreaterThan(3);
    expect(host.textContent).toMatch(/Set by your company/);
    const steps = [...host.querySelectorAll<HTMLButtonElement>(".hp-seg button")].find((b) => b.textContent === "Steps")!;
    await act(async () => { steps.click(); });
    expect(host.querySelectorAll(".hp-step.dyn").length).toBeGreaterThan(0);
  });

  it("searches the help and shows the matched words", async () => {
    await mount("#/help");
    const input = host.querySelector<HTMLInputElement>(".hp-search input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "requests"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    await settle();
    expect(host.querySelector(".hp-hit mark")?.textContent).toBe("Requests");
  });

  it("switches the whole hub to Tagalog and asks the API for Tagalog", async () => {
    const urls: string[] = [];
    const base = fakeFetch;
    vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) => { urls.push(String(url) + (init?.body ? ` ${String(init.body)}` : "")); return base(url, init); });
    await mount("#/help?tab=ask");
    const tl = [...host.querySelectorAll<HTMLButtonElement>(".hp-lang button")].find((b) => b.textContent === "Tagalog")!;
    await act(async () => { tl.click(); });
    await settle();
    expect(localStorage.getItem("ng.help.lang")).toBe("tl");
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Ask", "Guide", "Video", "Processes"]);
    expect(host.textContent).toMatch(/Kumusta!/);
    const input = host.querySelector<HTMLInputElement>("#hp-q")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "paano mag-request ng leave"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".hp-ask button")!.click(); });
    await settle();
    expect(urls.some((u) => u.includes("/v1/help/ask") && u.includes('"lang":"tl"'))).toBe(true);
    await mount("#/help?tab=guide&topic=requests");
    expect(urls.some((u) => u.includes("/v1/help/contents?lang=tl"))).toBe(true);
    expect(urls.some((u) => u.includes("/v1/help/articles/requests?lang=tl"))).toBe(true);
    expect(host.querySelector(".hp-toc")?.getAttribute("aria-label")).toBe("Chapters");
    expect(host.querySelector(".hp-toc")?.textContent).toMatch(/For you/);
    await mount("#/help?tab=process");
    expect(host.textContent).toMatch(/Itinakda ng kumpanya mo/);
    expect(host.textContent).toMatch(/Mag-clock in at out/);
    await mount("#/help?tab=video");
    expect(host.textContent).toMatch(/Chapters/);
    expect(host.querySelector(".hp-vfoot")?.textContent).toMatch(/English/);
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("keeps the Tagalog diagrams and video chapters in step with the English ones", async () => {
    const { STRINGS } = await import("./help-i18n");
    const en = STRINGS.en, tl = STRINGS.tl;
    expect(tl.video.map((c) => c.start)).toEqual(en.video.map((c) => c.start));
    expect(tl.flows.map((r) => r.id)).toEqual(en.flows.map((r) => r.id));
    for (const [i, r] of en.flows.entries()) {
      expect(tl.flows[i]!.flows.map((f) => f.id)).toEqual(r.flows.map((f) => f.id));
      for (const [j, f] of r.flows.entries()) {
        const g = tl.flows[i]!.flows[j]!;
        expect(g.chapter).toBe(f.chapter);
        expect(g.steps.map((s) => [s.who, !!s.dynamic, !!s.or])).toEqual(f.steps.map((s) => [s.who, !!s.dynamic, !!s.or]));
      }
    }
  });
});

describe("Floating assistant (D352)", () => {
  it("is on every screen except Help, opens the chat, keeps the conversation, and is accessible", async () => {
    await mount("#/");
    const btn = host.querySelector<HTMLButtonElement>(".hf-btn")!;
    expect(btn.getAttribute("aria-label")).toBe("Ask the assistant");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".hf-panel")).toBeNull(); // not built until opened
    await act(async () => { btn.click(); });
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    const input = host.querySelector<HTMLInputElement>(".hf-panel #hp-q")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "what is the status of my leave"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".hf-panel .hp-ask button")!.click(); });
    await settle();
    expect(asked).toEqual(["what is the status of my leave"]);
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    // Escape closes it; the conversation is still there on another screen
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(host.querySelector<HTMLElement>(".hf-panel")!.hidden).toBe(true);
    await mount("#/requests");
    expect(host.querySelector(".hf-btn")).not.toBeNull();
    expect(host.querySelector(".hf-panel .hp-log")?.textContent).toMatch(/what is the status of my leave/);
    // the Help screen already has the chat, so no second one
    await mount("#/help");
    expect(host.querySelector(".hf-btn")).toBeNull();
  });
});
