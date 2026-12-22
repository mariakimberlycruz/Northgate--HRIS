// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginPage } from "./pages";

// Sign in with Microsoft / Google next to the password (D324): the page shows what the company allows, and the buttons start the trip.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function show(options: { password: boolean; microsoft: boolean; google: boolean }) {
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    if (String(url).includes("/v1/auth/options")) return json(options);
    if (String(url).includes("/start")) return json({ url: "https://login.example.test/authorize?x=1", state: "signed-state" });
    return json({ code: "not_found", message: "no" }, 404);
  }));
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<LoginPage />); });
  const company = host.querySelector<HTMLInputElement>('input[autocomplete="organization"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(company, "acme");
    company.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  vi.useRealTimers();
  return { host, calls, close: () => { act(() => root.unmount()); host.remove(); } };
}

afterEach(() => vi.unstubAllGlobals());

describe("sign-in page choices", () => {
  it("shows both buttons and the password form when the company allows all three", async () => {
    const { host, calls, close } = await show({ password: true, microsoft: true, google: true });
    const labels = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["Continue with Microsoft", "Continue with Google", "Sign in"]));
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    expect(calls.some((c) => c.url.includes("/v1/auth/options?tenant=acme"))).toBe(true);
    close();
  });

  it("always shows the Microsoft and Google buttons, even when no provider is on", async () => {
    const { host, close } = await show({ password: true, microsoft: false, google: false });
    const labels = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["Continue with Microsoft", "Continue with Google"]));
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    close();
  });

  it("hides the password form when the company turned it off", async () => {
    const { host, close } = await show({ password: false, microsoft: true, google: false });
    expect(host.querySelector('input[type="password"]')).toBeNull();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent?.trim()).filter((t) => t?.startsWith("Continue with"))).toEqual(["Continue with Microsoft", "Continue with Google"]);
    close();
  });

  it("a button asks the API to start, keeps the state for this tab and sends the person to the provider", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, search: "", pathname: "/", hash: "" });
    const { host, calls, close } = await show({ password: true, microsoft: true, google: false });
    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Microsoft"))!;
    await act(async () => { btn.click(); });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/v1/auth/sso/microsoft/start"))).toBe(true);
    expect(sessionStorage.getItem("ng.sso.state")).toBe("signed-state");
    expect(assign).toHaveBeenCalledWith("https://login.example.test/authorize?x=1");
    close();
  });
});
