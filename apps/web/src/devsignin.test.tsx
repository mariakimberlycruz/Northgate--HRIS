// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { DEMO_PEOPLE, DevSignIn } from "./devsignin";

// The developer sign-in buttons (dev server only; csp.test.ts proves they are not in a production build).
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("developer sign-in", () => {
  it("offers one button per demo person and hands back that person's e-mail", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onPick = vi.fn();
    await act(async () => { root.render(<DevSignIn busy={false} onPick={onPick} />); });
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons).toHaveLength(DEMO_PEOPLE.length);
    expect(DEMO_PEOPLE.every((p) => p.email.endsWith("@acme-demo.test"))).toBe(true);
    const ben = buttons.find((b) => b.textContent?.startsWith("Ben Aquino"));
    await act(async () => { ben!.click(); });
    expect(onPick).toHaveBeenCalledWith("ben.aquino@acme-demo.test");
    act(() => root.unmount());
    host.remove();
  });
});

describe("developer sign-in two-step code", () => {
  it("gives the same code as an authenticator app (the project's demo-totp script) for a key in .env.local, and nothing for other people", async () => {
    const script = "../../../scripts/demo-totp.mjs"; // plain JavaScript, typed here
    const { totpNow } = (await import(/* @vite-ignore */ script)) as { totpNow: (key: string) => string };
    const { demoCode } = await import("./devsignin");
    const key = "JBSWY3DPEHPK3PXP"; // a made-up key, used in authenticator documentation everywhere
    vi.stubEnv("VITE_DEMO_TOTP_KEYS", `owner@acme-demo.test=${key}`);
    const got = await demoCode("Owner@acme-demo.test");
    expect(got?.code).toBe(totpNow(key));
    expect(got!.msLeft).toBeGreaterThan(0);
    expect(got!.msLeft).toBeLessThanOrEqual(30_000);
    expect(await demoCode("ana.reyes@acme-demo.test")).toBeNull();
    vi.unstubAllEnvs();
  });
});
