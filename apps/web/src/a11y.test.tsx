// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logout } from "./api";
import { App } from "./App";

// AC-34: keyboard and screen-reader basics on the core flows (WCAG 2.1 AA). axe-core checks the structure of every screen: names,
// labels, landmarks, headings, table markup, ARIA. jsdom has no layout, so colour contrast is checked separately below from the real
// stylesheet, and the phone layout and the keyboard walk were checked in a browser (see progress.md). All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = {
  userId: "u1", email: "maria@example.test", displayName: "Maria Santos", roles: ["manager"],
  permissions: ["leave.request", "payslip.read", "directory.read", "report.read"],
  employee: { id: "e1", employeeNo: "E-1", name: "Maria Santos", department: "Operations", position: "Supervisor" }, isManager: true,
};
const routes: Record<string, unknown> = {
  "GET /v1/me": me,
  "GET /v1/leave/employees/e1/balance": { balances: [{ leaveTypeId: "t1", code: "VL", name: "Vacation leave", balance: "12.00", pending: "1.00", available: "11.00" }] },
  "GET /v1/leave/requests?employeeId=e1": { items: [{ id: "r1", employeeId: "e1", leaveTypeId: "t1", leaveType: "VL", startDate: "2026-12-02", endDate: "2026-12-03", dayPart: "full", days: "2.00", reason: null, status: "pending", workflowInstanceId: "w1" }] },
  "GET /v1/workflows/tasks": { tasks: [{ taskId: "k1", instanceId: "w2", definitionKey: "leave_request", stepKey: "mgr", entityType: "leave_request", entityId: "r2", dueAt: "2026-11-14T00:00:00Z" }] },
  "GET /v1/leave/requests/r2": { id: "r2", employeeId: "e2", leaveTypeId: "t1", leaveType: "VL", startDate: "2026-12-10", endDate: "2026-12-10", dayPart: "full", days: "1.00", reason: "Appointment", status: "pending", workflowInstanceId: "w2" },
  "GET /v1/directory?limit=200": { total: 2, items: [{ id: "e1", name: "Maria Santos", position: "Supervisor", department: "Operations", email: "maria@example.test", manager: null }, { id: "e2", name: "Juan Dela Cruz", position: "Analyst", department: "Operations", email: "juan@example.test", manager: "Maria Santos" }] },
  "GET /v1/directory?limit=20&offset=0": { total: 2, items: [{ id: "e1", name: "Maria Santos", position: "Supervisor", department: "Operations", email: "maria@example.test", manager: null }, { id: "e2", name: "Juan Dela Cruz", position: "Analyst", department: "Operations", email: "juan@example.test", manager: "Maria Santos" }] },
  "GET /v1/notifications?unread=true&limit=1": { notifications: [], unread: 1 },
  "GET /v1/notifications?limit=50": { notifications: [{ id: "n1", category: "leave", templateKey: "x", title: "Leave approved", body: "Your leave was approved.", urgent: false, data: {}, readAt: null, createdAt: "2026-11-10T00:00:00Z" }], unread: 1 },
  "GET /v1/me/payslips": { items: [{ id: "p1", runId: "r", periodStart: "2026-10-16", periodEnd: "2026-10-31", payDate: "2026-11-05" }] },
  "GET /v1/announcements": { items: [{ id: "a1", title: "Holiday schedule", body: "Offices close on 24 December.", audience: "all", publishAt: "2026-11-01T00:00:00Z", expiresAt: null }] },
  "GET /v1/employees?limit=200": { items: [{ id: "e2", firstName: "Juan", lastName: "Dela Cruz" }] },
};
const calendarEntries = { entries: [{ requestId: "c1", employeeId: "e2", leaveTypeId: "t1", leaveType: "VL", startDate: "2026-11-20", endDate: "2026-11-21", dayPart: "full", days: "2.00", status: "approved" }] };

let root: Root;
let host: HTMLElement;
let failNext: { status: number; code: string; message: string } | null = null;

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (failNext && method === "POST") {
    const f = failNext;
    failNext = null;
    return json({ code: f.code, message: f.message }, f.status);
  }
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  if (path === "/v1/auth/logout") return Promise.resolve(new Response(null, { status: 204 }));
  if (path.startsWith("/v1/leave/calendar")) return json(calendarEntries);
  const hit = routes[`${method} ${path}`];
  if (hit !== undefined) return json(hit);
  return json({ code: "not_found", message: `No fake for ${method} ${path}` }, 404);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
}
async function mount(route: string, signedIn = true): Promise<void> {
  if (signedIn) sessionStorage.setItem("ng.refresh", "r1");
  else {
    sessionStorage.removeItem("ng.refresh");
    await act(async () => { await logout(); }); // the session is module state, so earlier screens must not leak into the sign-in screen
  }
  window.location.hash = route;
  await act(async () => { root.render(<App />); });
  await settle();
}
const violations = async () => {
  const r = await axe.run(host, { rules: { "color-contrast": { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
  return r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(" | ")})`);
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  document.title = "";
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("AC-34 every core screen passes the automated WCAG 2.1 AA structure checks", () => {
  const screens: Array<[string, string, boolean, string]> = [
    ["sign in", "#/", false, "Sign in to Northgate HRIS"],
    ["home", "#/", true, "Hello, Maria Santos"],
    ["requests", "#/leave", true, "Requests"],
    ["approvals", "#/approvals", true, "Approvals"],
    ["payslips", "#/payslips", true, "Payslips"],
    ["team", "#/team", true, "My team"],
    ["directory", "#/directory", true, "Directory"],
    ["notifications", "#/notifications", true, "Notifications"],
  ];
  for (const [name, route, signedIn, heading] of screens) {
    it(`${name}: no violations, one h1, landmarks, and the page has a title`, async () => {
      await mount(route, signedIn);
      expect(host.querySelector("h1")?.textContent).toBe(heading);
      expect(host.querySelectorAll("h1")).toHaveLength(1);
      expect(host.querySelector("main")).not.toBeNull();
      if (signedIn) {
        expect(host.querySelector("nav[aria-label='Main']")).not.toBeNull();
        expect(host.querySelector("header")).not.toBeNull();
        expect(host.querySelector("a.skip")?.getAttribute("href")).toBe("#main");
      }
      expect(document.title).toMatch(/Northgate HRIS/);
      expect(await violations()).toEqual([]);
    });
  }
});

describe("keyboard and screen-reader behaviour", () => {
  it("the skip link is the first thing in the tab order, and moving to another page puts focus on its heading", async () => {
    await mount("#/", true);
    const focusable = [...host.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex='0']")];
    expect(focusable[0]!.className).toContain("skip");
    await act(async () => { window.location.hash = "#/payslips"; window.dispatchEvent(new HashChangeEvent("hashchange")); });
    await settle();
    expect(document.activeElement?.tagName).toBe("H1");
    expect(document.activeElement?.textContent).toBe("Payslips");
    // the current page is marked in the navigation
    expect(host.querySelector("nav a[aria-current='page']")?.textContent).toBe("Payslips");
  });

  it("everything is a real control: no click handlers on plain elements, every button has a name", async () => {
    await mount("#/approvals", true);
    for (const b of host.querySelectorAll("button")) expect((b.textContent ?? "").trim() || b.getAttribute("aria-label"), b.outerHTML).toBeTruthy();
    expect(host.querySelectorAll("div[onclick], span[onclick]").length).toBe(0);
  });

  it("each action button says what it acts on", async () => {
    await mount("#/leave", true);
    expect([...host.querySelectorAll("button")].some((b) => /Cancel the request for/.test(b.getAttribute("aria-label") ?? ""))).toBe(true);
    await mount("#/payslips", true);
    expect([...host.querySelectorAll("button")].some((b) => /Download the payslip for/.test(b.getAttribute("aria-label") ?? ""))).toBe(true);
  });

  it("tables have a caption, column headers with scope, and can be reached and scrolled by keyboard", async () => {
    await mount("#/directory", true);
    const region = host.querySelector(".table-wrap")!;
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("aria-label")).toBe("Company directory");
    expect(host.querySelector("table caption")?.textContent).toBe("Company directory");
    for (const th of host.querySelectorAll("thead th")) expect(th.getAttribute("scope")).toBe("col");
  });

  it("the leave request modal opens with the type picked: from a link with ?type=, and from a balance tile", async () => {
    await mount("#/leave?type=t1", true);
    let select = host.querySelector<HTMLSelectElement>("[role='dialog'] select");
    expect(select?.value).toBe("t1");
    const close = [...host.querySelectorAll<HTMLButtonElement>("[role='dialog'] button")].find((b) => b.textContent?.trim() === "Cancel")!;
    await act(async () => { close.click(); });
    expect(host.querySelector("[role='dialog']")).toBeNull();
    const tile = host.querySelector<HTMLButtonElement>(".leave-tile")!;
    expect(tile.getAttribute("aria-label")).toBe("Request Vacation leave: 11 left of 12 days");
    await act(async () => { tile.click(); });
    select = host.querySelector<HTMLSelectElement>("[role='dialog'] select");
    expect(select?.value).toBe("t1");
    expect(await violations()).toEqual([]);
  });

  it("a failed request is announced as an alert, and a success as a polite status", async () => {
    await mount("#/leave", true);
    expect(host.querySelector("[role='status'][aria-live='polite']")).not.toBeNull();
    failNext = { status: 400, code: "validation_error", message: "That leave type has no policy for you." };
    // the request form is a modal opened from the page heading (or from a balance tile, with that type picked)
    expect(host.querySelector("[role='dialog']")).toBeNull();
    const openBtn = [...host.querySelectorAll<HTMLButtonElement>(".ph-a button")].find((b) => /Request leave/.test(b.textContent ?? ""))!;
    await act(async () => { openBtn.click(); });
    const dialog = host.querySelector("[role='dialog']")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toMatch(/Request leave/);
    const form = dialog.querySelector("form")!;
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(host.querySelector("[role='alert']")?.textContent).toBe("That leave type has no policy for you.");
    expect(await violations()).toEqual([]);
  });

  it("every field has a visible label tied to it, and hints are linked with aria-describedby", async () => {
    await mount("#/", false);
    for (const input of host.querySelectorAll<HTMLInputElement>("input")) {
      const label = host.querySelector(`label[for='${input.id}']`);
      expect(label, input.outerHTML).not.toBeNull();
      expect((label!.textContent ?? "").trim().length).toBeGreaterThan(0);
    }
    const company = host.querySelector<HTMLInputElement>("input")!;
    expect(company.getAttribute("aria-describedby")).toBeTruthy();
    expect(host.querySelector(`#${CSS.escape(company.getAttribute("aria-describedby")!)}`)?.textContent).toMatch(/short name/);
  });

  it("the page tells the browser its language and that it fits a phone", () => {
    const html = readFileSync(join(__dirname, "..", "index.html"), "utf8");
    expect(html).toMatch(/<html lang="en-PH">/);
    expect(html).toMatch(/name="viewport" content="width=device-width, initial-scale=1.0"/);
    expect(html).not.toMatch(/maximum-scale|user-scalable=no/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Colour contrast, worked out from the real stylesheet (jsdom cannot lay the page out)
// ---------------------------------------------------------------------------------------------------------------------
describe("colour contrast from the stylesheet, light and dark themes (WCAG 1.4.3 and 1.4.11)", () => {
  const css = readFileSync(join(__dirname, "styles.css"), "utf8");
  // each theme is one block of custom properties: light is :root (the default), dark is :root[data-theme="dark"]
  const block = (selector: string): Record<string, string> => {
    const start = css.indexOf(`${selector} {`);
    const body = css.slice(start, css.indexOf("}", start));
    return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!]));
  };
  const lum = (hex: string): number => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  for (const [theme, selector] of [["light", ":root"], ["dark", ':root[data-theme="dark"]']] as const) {
    const v = block(selector);
    it(`${theme}: every colour the checks need is defined`, () => {
      for (const k of ["bg", "surface", "surface2", "ink", "muted", "faint", "brand", "brand-ink", "brand-hover", "brand-soft", "line", "soft", "ok-bg", "ok-ink", "err-bg", "err-ink", "warn-bg", "warn-ink", "info-bg", "info-ink", "focus"]) expect(v[k], `${theme} --${k}`).toMatch(/^#/);
    });
    const text: Array<[string, string, string]> = [
      ["body text on the page", v["ink"]!, v["bg"]!], ["body text on a card", v["ink"]!, v["surface"]!], ["body text in a field", v["ink"]!, v["surface2"]!],
      ["muted text on a card", v["muted"]!, v["surface"]!], ["muted text on the page", v["muted"]!, v["bg"]!], ["muted text on the soft background", v["muted"]!, v["soft"]!], ["faint text on a card", v["faint"]!, v["surface"]!],
      ["brand text and links on a card", v["brand"]!, v["surface"]!], ["brand text on the page", v["brand"]!, v["bg"]!], ["current navigation item", v["brand"]!, v["brand-soft"]!],
      ["primary button", v["brand-ink"]!, v["brand"]!], ["primary button, hovered", v["brand-ink"]!, v["brand-hover"]!],
      ["success note and badge", v["ok-ink"]!, v["ok-bg"]!], ["error note and badge", v["err-ink"]!, v["err-bg"]!], ["warning banner and badge", v["warn-ink"]!, v["warn-bg"]!], ["information banner and badge", v["info-ink"]!, v["info-bg"]!],
      ["navigation text", v["muted"]!, v["surface"]!],
    ];
    for (const [what, fg, bg] of text) it(`${theme}: ${what} is at least 4.5:1`, () => expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5));
    const nonText: Array<[string, string, string]> = [["input borders", v["line"]!, v["surface2"]!], ["focus ring on a card", v["focus"]!, v["surface"]!], ["focus ring on the page", v["focus"]!, v["bg"]!]];
    for (const [what, fg, bg] of nonText) it(`${theme}: ${what} are at least 3:1`, () => expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3));
  }
  it("the queue count on the navigation is readable", () => {
    expect(css).toContain("background: #f59e0b; color: #1a1200;");
    expect(ratio("#1a1200", "#f59e0b")).toBeGreaterThanOrEqual(4.5);
  });
});
