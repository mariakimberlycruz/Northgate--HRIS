// DEVELOPMENT ONLY. Screenshots of the website for the fake demo company, for before/after design reviews.
//
//   node scripts/ui-shots.mjs before            (writes outputs/ui-upgrade/before/*.png)
//   node scripts/ui-shots.mjs after employee     (only one person's screens)
//
// Needs: the dev stack running (web on http://localhost:5181, see logs/demo-access-*.txt), Chrome or Edge installed, and the
// "Developer sign-in" buttons enabled (apps/web/.env.local). It signs in by clicking those buttons, exactly as a person would, in a
// fresh private browser context per person; two-step verification is answered by the dev page itself where a key is configured.
// No package is needed: it speaks the Chrome DevTools Protocol over Node's built-in WebSocket. Demo data only, never a real deployment.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BASE = process.env.UI_SHOTS_URL ?? "http://localhost:5181";
const label = process.argv[2] ?? "shots";
const only = process.argv[3];
const outDir = resolve("outputs/ui-upgrade", label);

// who, the name on their dev sign-in button, and the screens to capture. HR admin screens are taken as the owner, who sees every HR
// screen (Liza's demo account has no stored two-step key, and setting one up would change the demo data).
const PEOPLE = [
  { key: "employee", button: "Ana Reyes", routes: ["/", "/time", "/leave", "/payslips", "/certificates", "/directory", "/my-data"] },
  { key: "manager", button: "Ben Aquino", routes: ["/", "/approvals", "/team"] },
  { key: "hr", button: "Olivia Santos", routes: ["/", "/people", "/org", "/leave-admin", "/leave-admin/balances", "/calendar", "/shifts", "/attendance", "/attendance/requests", "/workflows", "/reports/dashboard", "/admin/users", "/admin/settings"] },
];
// UI_SHOTS_SIZES=desktop,tablet,phone picks the widths (default desktop and phone)
const ALL_SIZES = [
  { key: "desktop", width: 1440, height: 900, mobile: false },
  { key: "tablet", width: 768, height: 1024, mobile: true },
  { key: "phone", width: 390, height: 844, mobile: true },
];
const SIZES = ALL_SIZES.filter((x) => (process.env.UI_SHOTS_SIZES ?? "desktop,phone").split(",").includes(x.key));

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p));
if (!chrome) throw new Error("No Chrome or Edge found.");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "ui-shots-"));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });

let ws;
let seq = 0;
const waiting = new Map();
function send(method, params = {}, sessionId) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((ok, fail) => waiting.set(id, { ok, fail, method }));
}

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      ws = new WebSocket(v.webSocketDebuggerUrl);
      await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        const w = m.id ? waiting.get(m.id) : null;
        if (!w) return;
        waiting.delete(m.id);
        if (m.error) w.fail(new Error(`${w.method}: ${m.error.message}`));
        else w.ok(m.result);
      };
      return;
    } catch { await sleep(200); }
  }
  throw new Error("Chrome did not start.");
}

const evaluate = async (s, expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, s)).result.value;
async function waitFor(s, expr, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await evaluate(s, expr)) return true; await sleep(250); }
  return false;
}
// wait until the page stops showing "Loading" text and nothing has changed for a moment
async function settle(s) {
  await waitFor(s, `!document.querySelector('[aria-busy="true"]') && !/Loading /.test(document.body.innerText)`, 12000);
  await sleep(900);
}

async function shoot(person) {
  for (const size of SIZES) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId: s } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Page.enable", {}, s);
    await send("Runtime.enable", {}, s);
    await send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile }, s);
    await send("Page.navigate", { url: `${BASE}/` }, s);
    if (!(await waitFor(s, `[...document.querySelectorAll('.dev-signin button')].some(b => b.textContent.includes(${JSON.stringify(person.button)}))`))) throw new Error("No developer sign-in buttons: is apps/web/.env.local set and the dev server running?");
    await evaluate(s, `[...document.querySelectorAll('.dev-signin button')].find(b => b.textContent.includes(${JSON.stringify(person.button)})).click()`);
    if (!(await waitFor(s, `!document.querySelector('.dev-signin')`, 45000))) throw new Error(`Sign-in as ${person.button} did not finish.`);
    // UI_SHOTS_ROUTES="/certificates,/admin/documents?tab=types" takes only those screens (with the person given as the second argument)
    const routes = process.env.UI_SHOTS_ROUTES ? process.env.UI_SHOTS_ROUTES.split(",").map((r) => r.trim()).filter(Boolean) : person.routes;
    for (const route of routes) {
      await evaluate(s, `location.hash = ${JSON.stringify(`#${route}`)}`);
      await sleep(400);
      await settle(s);
      // UI_SHOTS_CLICK="Add pay group|Print time card" clicks, in order, the buttons or links whose label or text contains each phrase
      for (const phrase of (process.env.UI_SHOTS_CLICK ?? "").split("|").map((x) => x.trim()).filter(Boolean)) {
        await evaluate(s, `(() => { const q = ${JSON.stringify(phrase)}; const el = [...document.querySelectorAll('button, a')].find((b) => ((b.getAttribute('aria-label') ?? '') + ' ' + b.textContent).includes(q)); if (el) el.click(); return !!el; })()`);
        await sleep(700);
      }
      // UI_SHOTS_TYPE="what is my leave balance" types that into the first help-chat box on the page and sends it
      if (process.env.UI_SHOTS_TYPE) {
        await evaluate(s, `(() => { const i = document.querySelector('.hp-ask input'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(process.env.UI_SHOTS_TYPE)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await sleep(200);
        await evaluate(s, `document.querySelector('.hp-ask button')?.click()`);
        await sleep(2500);
        await settle(s);
      }
      const { cssContentSize } = await send("Page.getLayoutMetrics", {}, s);
      const height = Math.min(Math.ceil(cssContentSize.height), 6000);
      const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height, scale: 1 } }, s);
      const name = `${person.key}-${size.key}-${route === "/" ? "home" : route.slice(1).replace(/[/?=&]+/g, "-")}.png`;
      writeFileSync(join(outDir, name), Buffer.from(shot.data, "base64"));
      // a page wider than the screen scrolls sideways (the phone check in AC-K10 and D266)
      const wide = await evaluate(s, `document.documentElement.scrollWidth`);
      console.log(`  ${name}${wide > size.width ? `  WIDER THAN THE SCREEN: ${wide}px` : ""}`);
    }
    await send("Target.disposeBrowserContext", { browserContextId });
  }
}

mkdirSync(outDir, { recursive: true });
try {
  await connect();
  for (const p of PEOPLE.filter((x) => !only || x.key === only)) {
    console.log(`${p.key} (${p.button})`);
    await shoot(p);
  }
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
