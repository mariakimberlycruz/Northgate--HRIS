import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { CSP_HEADER, CSP_META } from "./csp";

// The app talks to the API on its own origin (/v1/...), so no CORS is needed: in development and preview the dev server forwards
// /v1 to the API; in a deployment a reverse proxy does the same (see SETUP.md and docs/web-hosting.md).
const apiTarget = { target: process.env["API_URL"] ?? "http://localhost:3000", changeOrigin: false };
// /iclock: biometric devices pushing punches (ADMS, D317) reach the API through the same address
const api = { "/v1": apiTarget, "/iclock": apiTarget };

// The Content-Security-Policy goes into the built page, and onto responses from the preview server. The development server is left alone: it
// injects inline script for hot reload, which the policy exists to forbid.
const csp = (): Plugin => ({
  name: "northgate-csp",
  apply: "build",
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP_META }, injectTo: "head-prepend" }],
});
const securityHeaders = { "Content-Security-Policy": CSP_HEADER, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" };

export default defineConfig({ plugins: [react(), tailwindcss(), csp()], server: { proxy: api }, preview: { proxy: api, headers: securityHeaders } });
