import { apiBase, jsdomWindow, net } from "./dom-install";
import axe from "axe-core";
import { createRoot, type Root } from "react-dom/client";
import { expect } from "vitest";
import { App } from "../src/App";
import { logout } from "../src/api";
import type { Creds, TestContext, TestTenant } from "../../../tests/integration/harness";

/** Runs `fn`, then gives React a moment to apply what it caused (these tests run React outside its act() test mode, so the app is polled, as a person would watch it). */
const act = async (fn: () => void | Promise<void>): Promise<void> => {
  await fn();
  await new Promise((r) => setTimeout(r, 10));
};

// Drives the real web app (React, the screens, the API client) against the real API and Postgres started by the integration harness.
// Everything a person does here goes over HTTP to the same server the integration tests use; nothing is faked except the browser.

export interface Page {
  host: HTMLElement;
  go(route: string): Promise<void>;
  settle(): Promise<void>;
  press(el: Element, key: string): Promise<void>;
  waitFor<T>(fn: () => T | null | undefined | false, what: string, ms?: number): Promise<T>;
  text(): string;
  /** A control by its visible text or aria-label (exact match, then contains). */
  button(name: string | RegExp): HTMLElement;
  link(name: string | RegExp): HTMLAnchorElement;
  field(label: string | RegExp): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  click(el: Element): Promise<void>;
  type(el: Element, value: string): Promise<void>;
  choose(el: Element, value: string): Promise<void>;
  check(el: Element, on?: boolean): Promise<void>;
  submit(form: Element): Promise<void>;
  attach(el: Element, file: File): Promise<void>;
  /** axe-core (WCAG 2.1 A and AA, best practice) on the page as it is now; returns the violations. */
  axe(): Promise<string[]>;
  /** Keyboard basics: no positive tabindex, every control named, every field labelled, dialogs labelled. */
  keyboardChecks(): string[];
  unmount(): Promise<void>;
}

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const matches = (hay: string, want: string | RegExp, exact: boolean) => (want instanceof RegExp ? want.test(hay) : exact ? hay === want : hay.includes(want));

const setValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof jsdomWindow.HTMLSelectElement ? jsdomWindow.HTMLSelectElement.prototype : el instanceof jsdomWindow.HTMLTextAreaElement ? jsdomWindow.HTMLTextAreaElement.prototype : jsdomWindow.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
};

/** Starts the app signed in as `creds` (the same tokens the sign-in screen would get), at `route`. */
export async function openApp(ctx: TestContext, tenant: Pick<TestTenant, "slug">, creds: Creds, route = "#/"): Promise<Page> {
  apiBase.url = ctx.baseUrl;
  const t = await ctx.signIn(tenant, creds);
  return build(t.refreshToken!, route);
}

/** The sign-in screen, with nobody signed in. */
export async function openLogin(ctx: TestContext): Promise<Page> {
  apiBase.url = ctx.baseUrl;
  return build(null, "#/");
}

let live: Page | null = null;
async function build(refreshToken: string | null, route: string): Promise<Page> {
  if (live) await live.unmount().catch(() => undefined); // one page at a time: two would mean two banners and two main regions
  live = null;
  await act(async () => {
    await logout();
  });
  sessionStorage.clear();
  if (refreshToken) sessionStorage.setItem("ng.refresh", refreshToken);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  window.location.hash = route;
  document.title = "";

  /** Waits until the app has no request outstanding for several polls in a row (a screen that has just loaded asks again as soon as its first answer arrives). Bounded, so a screen that polls does not hang the test. */
  const idle = async (ms = 10000) => {
    const end = Date.now() + ms;
    let quiet = 0;
    while (quiet < 3 && Date.now() < end) {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      quiet = net.inflight === 0 ? quiet + 1 : 0;
    }
  };
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    await idle();
  };
  const waitFor: Page["waitFor"] = async (fn, what, ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) {
        await idle(Math.max(1000, end - Date.now()));
        return (fn() || v) as never; // what was waited for, as the page now stands (it may have been redrawn once its data arrived)
      }
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. The page says: ${norm(host.textContent).slice(0, 400)}`);
      await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    }
  };
  const nameOf = (e: Element) => norm(e.getAttribute("aria-label") || e.textContent);
  // while a modal dialog is open it is the only thing a person can use, so controls are looked for inside it
  const scope = (): ParentNode => host.querySelector("[role='dialog']") ?? host;
  const page: Page = {
    host,
    settle,
    waitFor,
    text: () => norm(host.textContent),
    async go(r) {
      await act(async () => {
        window.location.hash = r;
        window.dispatchEvent(new jsdomWindow.HashChangeEvent("hashchange"));
      });
      await settle();
    },
    button(name) {
      const all = [...scope().querySelectorAll<HTMLElement>("button, a.button, input[type='submit']")];
      const hit = all.find((e) => matches(nameOf(e), name, true)) ?? all.find((e) => matches(nameOf(e), name, false));
      if (!hit) throw new Error(`No button "${String(name)}". Buttons: ${all.map(nameOf).join(" | ")}`);
      return hit;
    },
    link(name) {
      const all = [...scope().querySelectorAll<HTMLAnchorElement>("a[href]")];
      const hit = all.find((e) => matches(nameOf(e), name, true)) ?? all.find((e) => matches(nameOf(e), name, false));
      if (!hit) throw new Error(`No link "${String(name)}". Links: ${all.map(nameOf).join(" | ")}`);
      return hit;
    },
    field(label) {
      const labels = [...scope().querySelectorAll("label")];
      const l = labels.find((x) => matches(norm(x.textContent), label, true)) ?? labels.find((x) => matches(norm(x.textContent), label, false));
      const forId = l?.getAttribute("for");
      const el = l ? (forId ? document.getElementById(forId) as HTMLInputElement | null : l.querySelector<HTMLInputElement>("input, select, textarea")) : null;
      if (!el) throw new Error(`No field "${String(label)}". Labels: ${labels.map((x) => norm(x.textContent)).join(" | ")}`);
      return el;
    },
    async click(el) {
      // a real click gives the control focus first (jsdom's click() does not), which matters for where focus returns after a dialog
      (el as HTMLElement).focus?.();
      await act(async () => { (el as HTMLElement).click(); });
      await settle();
    },
    async type(el, value) {
      await act(async () => {
        setValue(el as HTMLInputElement, value);
        el.dispatchEvent(new jsdomWindow.Event("input", { bubbles: true }));
        el.dispatchEvent(new jsdomWindow.Event("change", { bubbles: true }));
      });
    },
    async choose(el, value) {
      await act(async () => {
        setValue(el as HTMLSelectElement, value);
        el.dispatchEvent(new jsdomWindow.Event("change", { bubbles: true }));
      });
    },
    async check(el, on = true) {
      if ((el as HTMLInputElement).checked !== on) await act(async () => { (el as HTMLElement).click(); });
    },
    async submit(form) {
      await act(async () => { form.dispatchEvent(new jsdomWindow.Event("submit", { bubbles: true, cancelable: true })); });
      await settle();
    },
    async press(el, key) {
      await act(async () => { el.dispatchEvent(new jsdomWindow.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    },
    async attach(el, file) {
      await act(async () => {
        Object.defineProperty(el, "files", { value: [file], configurable: true });
        el.dispatchEvent(new jsdomWindow.Event("change", { bubbles: true }));
      });
      await settle();
    },
    async axe() {
      const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
      return r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(" | ")})`);
    },
    keyboardChecks() {
      const problems: string[] = [];
      for (const el of host.querySelectorAll("[tabindex]")) if (Number(el.getAttribute("tabindex")) > 0) problems.push(`positive tabindex: ${el.outerHTML.slice(0, 80)}`);
      for (const b of host.querySelectorAll("button, a[href]")) if (!nameOf(b)) problems.push(`unnamed control: ${b.outerHTML.slice(0, 80)}`);
      for (const i of host.querySelectorAll<HTMLInputElement>("input:not([type='hidden']), select, textarea")) {
        const labelled = (i.id && host.querySelector(`label[for='${CSS.escape(i.id)}']`)) || i.closest("label") || i.getAttribute("aria-label") ? true : false;
        if (!labelled) problems.push(`unlabelled field: ${i.outerHTML.slice(0, 80)}`);
      }
      for (const d of host.querySelectorAll("[role='dialog']")) {
        if (!d.getAttribute("aria-labelledby") || d.getAttribute("aria-modal") !== "true") problems.push("dialog without a name or aria-modal");
      }
      if (host.querySelectorAll("div[onclick], span[onclick]").length > 0) problems.push("click handler on a plain element");
      return problems;
    },
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      sessionStorage.clear();
    },
  };
  await act(async () => { root.render(<App />); });
  await settle();
  live = page;
  if (refreshToken) await waitFor(() => host.querySelector("nav[aria-label='Main'] a"), "the signed-in shell");
  return page;
}

/** What every screen must satisfy, in one line each: structure, one h1, landmarks, keyboard basics. */
export async function expectAccessible(p: Page, heading: string | RegExp): Promise<void> {
  const h1 = p.host.querySelector("h1");
  expect(h1?.textContent, "the page heading").toMatch(heading);
  expect(p.host.querySelectorAll("h1")).toHaveLength(1);
  expect(p.host.querySelector("main")).not.toBeNull();
  expect(p.keyboardChecks()).toEqual([]);
  expect(await p.axe()).toEqual([]);
}
