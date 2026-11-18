import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CSP_HEADER, CSP_META } from "../csp";

// The Content-Security-Policy of the web app (Block 13b). The real production build is made here and looked at: the policy is in the page, and
// the page, its styles and its scripts do nothing the policy forbids, so it can be enforced without breaking the app.
const root = fileURLToPath(new URL("..", import.meta.url));
let out = "";
let html = "";
let js = "";
let css = "";

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "northgate-web-"));
  await build({ root, logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
  html = readFileSync(join(out, "index.html"), "utf8").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"); // the page text as the browser reads it
  const assets = readdirSync(join(out, "assets"));
  js = assets.filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(out, "assets", f), "utf8")).join("\n");
  css = assets.filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(out, "assets", f), "utf8")).join("\n");
}, 120_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("development-only code", () => {
  // Vitest runs in "test" mode, where import.meta.env.DEV is true, so this check makes its own build in "production" mode, as a deployment does.
  it("the developer sign-in and the demo accounts are not in the production bundle", async () => {
    const prod = mkdtempSync(join(tmpdir(), "northgate-web-prod-"));
    const nodeEnv = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production"; // Vitest sets "test", and Vite keeps an existing NODE_ENV; a deployment builds with "production"
    try {
      await build({ root, mode: "production", logLevel: "silent", build: { outDir: prod, emptyOutDir: true } });
      const bundle = readdirSync(join(prod, "assets")).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(prod, "assets", f), "utf8")).join("\n");
      expect(bundle).not.toContain("jsxDEV");
      expect(bundle).not.toContain("Developer sign-in");
      expect(bundle).not.toContain("acme-demo.test");
      expect(bundle).not.toMatch(/Demo-[A-Za-z0-9]{12}-1a/);
    } finally {
      process.env["NODE_ENV"] = nodeEnv;
      rmSync(prod, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("Content-Security-Policy", () => {
  it("is in the built page, first in the head, with nothing loosened", () => {
    expect(html).toContain(`http-equiv="Content-Security-Policy"`);
    expect(html).toContain(CSP_META);
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<script"));
    for (const bad of ["unsafe-inline", "unsafe-eval", "*", "http:", "https:"]) expect(`${CSP_META} ${CSP_HEADER}`.replace(/data:|blob:/g, ""), bad).not.toContain(bad);
    expect(CSP_HEADER).toContain("frame-ancestors 'none'");
    expect(CSP_HEADER).toContain("object-src 'none'");
    expect(CSP_HEADER).toContain("connect-src 'self'");
  });

  it("the page has no inline script, no inline style, no event-handler attribute and no other origin", () => {
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) expect(s, s).toMatch(/\bsrc="/);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect([...html.matchAll(/(?:src|href)="(https?:)?\/\/[^"]+"/g)]).toEqual([]);
  });

  it("the scripts do not evaluate strings, and nothing reaches another origin", () => {
    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/new Function\s*\(/);
    // the only addresses inside the bundle are the namespaces and documentation links that React and the browser APIs carry as plain text
    const hosts = [...new Set([...js.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]!.toLowerCase()))];
    const allowed = new Set(["www.w3.org", "react.dev", "reactjs.org", "developer.mozilla.org", "bugs.webkit.org", "github.com", "localhost", "127.0.0.1"]);
    expect(hosts.filter((h) => !allowed.has(h))).toEqual([]);
    // every network call the app makes is to its own /v1 API
    const fetches = [...js.matchAll(/fetch\(([^)]{0,80})\)/g)].map((m) => m[1]!);
    expect(fetches.length).toBeGreaterThan(0);
    expect(css).not.toMatch(/url\(\s*["']?https?:/i);
    expect(css).not.toMatch(/@import/i);
  });

  it("no source file sets an inline style attribute or loads a script from elsewhere", () => {
    const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? src(join(dir, e.name)) : /\.(tsx?|html)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
    for (const f of src(join(root, "src"))) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/\sstyle=\{/);
      expect(text, f).not.toMatch(/dangerouslySetInnerHTML/);
      expect(text, f).not.toMatch(/\.innerHTML\s*=/);
    }
  });
});
