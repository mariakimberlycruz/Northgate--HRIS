// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { QrCode } from "./qr-code";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("QrCode", () => {
  it("draws the setup address as an SVG with dark squares and an accessible label, using fake data only", async () => {
    const host = document.createElement("div");
    await act(async () => createRoot(host).render(<QrCode value="otpauth://totp/Northgate:demo?secret=AAAABBBBCCCCDDDD&issuer=Northgate" label="QR code for your authenticator app" />));
    const svg = host.querySelector("svg");
    expect(svg?.getAttribute("aria-label")).toBe("QR code for your authenticator app");
    expect((svg?.querySelector("path")?.getAttribute("d") ?? "").length).toBeGreaterThan(100);
  });
});
