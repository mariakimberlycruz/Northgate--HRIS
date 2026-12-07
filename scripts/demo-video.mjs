// DEVELOPMENT ONLY. Records a demo video of the website for the fake demo company: a computer version (1440x900) and a phone version
// (390x844, touch, bottom tabs). It only navigates and scrolls: it never submits a form, so the demo data is not changed.
//
//   node scripts/demo-video.mjs            (both)      node scripts/demo-video.mjs web      node scripts/demo-video.mjs mobile
//
// Needs: the dev stack running (web on http://localhost:5181 with the "Developer sign-in" buttons, see scripts/ui-shots.mjs), Chrome,
// and an ffmpeg that can write H.264 (DEMO_FFMPEG=path to override; falls back to the one bundled with CapCut or Playwright).
// Speaks the Chrome DevTools Protocol over Node's built-in WebSocket; no package needed. Output: outputs/demo/video/*.mp4
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BASE = process.env.UI_SHOTS_URL ?? "http://localhost:5181";
const which = process.argv[2] ?? "all";
const outDir = resolve("outputs/demo/video");
const FPS = 30;

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find((p) => existsSync(p));
if (!chrome) throw new Error("No Chrome or Edge found.");
const ffmpegCandidates = [process.env.DEMO_FFMPEG, ...findIn(join(homedir(), "AppData/Local/CapCut/Apps"), "ffmpeg.exe"), ...findIn(join(homedir(), "AppData/Local/ms-playwright"), "ffmpeg-win64.exe"), "ffmpeg"].filter(Boolean);
function findIn(dir, name) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name, name)).filter(existsSync); } catch { return []; }
}

// who, the name on their dev sign-in button, and the tour: [route, caption, seconds on screen, scroll the page down?]
const TOURS = {
  web: [
    { key: "employee", button: "Ana Reyes", title: "Employee", steps: [
      ["/", "Home: leave balance, latest payslip and what needs attention", 4, true],
      ["/time", "Time clock: clock in and out, today's hours and late minutes", 4, true],
      ["/leave", "Requests: leave, overtime and attendance corrections", 4, false],
      ["/payslips", "Payslips: every pay period, kept private to the employee", 4, true],
      ["/kpi", "My KPIs: the employee enters their own goals, weights and results", 6, true],
      ["/directory", "Company directory", 3.5, false],
    ] },
    { key: "manager", button: "Ben Aquino", title: "Manager", steps: [
      ["/", "Manager home", 3.5, false],
      ["/approvals", "Approvals: leave and attendance requests from the team, one place", 5, false],
      ["/team", "My team: who is in, who is on leave", 4, true],
      ["/kpi/team", "Team KPIs: score each person's scorecard", 5, true],
    ] },
    { key: "hr", button: "Olivia Santos", title: "HR and owner", steps: [
      ["/", "HR home", 3.5, false],
      ["/people", "People: the employee records", 4.5, true],
      ["/org", "Organization chart and departments", 4, false],
      ["/leave-admin", "Leave administration: policies, balances and approvals", 4, false],
      ["/attendance", "Attendance: daily time records and exceptions", 4.5, true],
      ["/reports/dashboard", "Reports dashboard", 5, true],
      ["/kpi/review", "KPI scorecards: HR screens, sends to managers, finalizes", 5, true],
      ["/admin/settings", "Company settings", 4, true],
    ] },
  ],
  mobile: [
    { key: "employee", button: "Ana Reyes", title: "Employee", steps: [
      ["/", "Home", 3.5, true],
      ["/time", "Time clock", 3.5, true],
      ["/leave", "Requests", 3.5, false],
      ["/payslips", "Payslips", 3.5, true],
      ["/kpi", "My KPIs on the phone", 5, true],
    ] },
    { key: "manager", button: "Ben Aquino", title: "Manager", steps: [
      ["/", "Manager home", 3, false],
      ["/approvals", "Approvals", 4, false],
      ["/team", "My team", 3.5, true],
    ] },
    { key: "hr", button: "Olivia Santos", title: "HR and owner", steps: [
      ["/", "HR home", 3, false],
      ["/people", "People", 4, true],
      ["/attendance", "Attendance", 4, true],
      ["/reports/dashboard", "Reports dashboard", 4.5, true],
    ] },
  ],
};
const SIZES = {
  web: { width: 1440, height: 900, dpr: 1, mobile: false },
  mobile: { width: 390, height: 844, dpr: 2, mobile: true },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "demo-video-"));
const work = mkdtempSync(join(tmpdir(), "demo-frames-"));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--mute-audio", "about:blank"], { stdio: "ignore" });

let ws;
let seq = 0;
const waiting = new Map();
const listeners = [];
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
        if (!m.id) { for (const l of listeners) l(m); return; }
        const w = waiting.get(m.id);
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

// ---- what is drawn on top of the page while recording: a caption at the bottom, a cursor (computer) and a tap ring (phone)
const OVERLAY = `(() => {
  if (document.getElementById('demo-cap')) return;
  const st = document.createElement('style');
  st.textContent = \`
    #demo-cap{position:fixed;left:50%;bottom:22px;transform:translateX(-50%) translateY(0);z-index:2147483647;max-width:min(92vw,900px);
      background:rgba(15,23,42,.92);color:#fff;font:600 17px/1.35 Inter,system-ui,sans-serif;padding:11px 20px;border-radius:999px;text-align:center;
      box-shadow:0 8px 28px rgba(0,0,0,.28);transition:opacity .35s,transform .35s;pointer-events:none}
    #demo-cap.hide{opacity:0;transform:translateX(-50%) translateY(12px)}
    #demo-cap.phone{bottom:84px;font-size:14px;padding:9px 16px;border-radius:16px;width:max-content}
    #demo-cur{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transition:transform .55s cubic-bezier(.4,0,.2,1);transform:translate(-40px,-40px)}
    #demo-cur svg{filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
    .demo-ring{position:fixed;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:3px solid #2563eb;background:rgba(37,99,235,.25);z-index:2147483646;pointer-events:none;animation:demoRing .6s ease-out forwards}
    @keyframes demoRing{from{transform:scale(.5);opacity:1}to{transform:scale(3);opacity:0}}\`;
  document.head.appendChild(st);
  const cap = document.createElement('div'); cap.id = 'demo-cap'; cap.className = 'hide'; document.body.appendChild(cap);
  const cur = document.createElement('div'); cur.id = 'demo-cur';
  cur.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9-7 2-3 7z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(cur);
  window.__demo = {
    caption(t, phone) { cap.className = phone ? 'phone' : ''; cap.textContent = t; },
    clear() { cap.classList.add('hide'); },
    cursor(x, y, show) { cur.style.display = show ? '' : 'none'; cur.style.transform = 'translate(' + x + 'px,' + y + 'px)'; },
    ring(x, y) { const r = document.createElement('div'); r.className = 'demo-ring'; r.style.left = x + 'px'; r.style.top = y + 'px'; document.body.appendChild(r); setTimeout(() => r.remove(), 700); },
    scroller() {
      const cands = [document.scrollingElement, ...document.querySelectorAll('main, .main, [class*=scroll], body, #root')].filter(Boolean);
      let best = null, bestRoom = 40;
      for (const el of cands) { const room = el.scrollHeight - el.clientHeight; const oy = getComputedStyle(el).overflowY; if (room > bestRoom && (el === document.scrollingElement || /auto|scroll/.test(oy))) { best = el; bestRoom = room; } }
      return best;
    },
    scroll(ms) {
      return new Promise((done) => {
        const el = this.scroller(); if (!el) return done(0);
        const max = Math.min(el.scrollHeight - el.clientHeight, 1400), t0 = performance.now();
        const step = (t) => { const k = Math.min(1, (t - t0) / ms); const e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; el.scrollTop = max * e; if (k < 1) requestAnimationFrame(step); else done(max); };
        requestAnimationFrame(step);
      });
    },
    top() { const el = this.scroller(); if (el) el.scrollTop = 0; window.scrollTo(0, 0); }
  };
})()`;

// ---- one browser tab for one segment of the video
async function openTab(size) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId: s } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, s);
  await send("Runtime.enable", {}, s);
  await send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: size.dpr, mobile: size.mobile }, s);
  if (size.mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, s);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `document.addEventListener('DOMContentLoaded', () => { ${OVERLAY} })` }, s);
  return { s, browserContextId };
}
const evaluate = async (s, expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, s)).result.value;
async function waitFor(s, expr, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await evaluate(s, expr)) return true; await sleep(250); }
  return false;
}
async function settle(s) {
  await waitFor(s, `!document.querySelector('[aria-busy="true"]') && !/Loading /.test(document.body.innerText)`, 12000);
  await sleep(500);
}

// ---- recording: Chrome sends a frame whenever the page changes; each frame lasts until the next one
function startRecording(s, size, name) {
  const frames = [];
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const onEvent = (m) => {
    if (m.method !== "Page.screencastFrame" || m.sessionId !== s) return;
    const i = frames.length;
    if (i === 0) console.log(`    frame ${m.params.metadata.deviceWidth}x${m.params.metadata.deviceHeight} css`);
    const file = join(dir, `f${String(i).padStart(6, "0")}.jpg`);
    writeFileSync(file, Buffer.from(m.params.data, "base64"));
    frames.push({ t: m.params.metadata.timestamp, file });
    send("Page.screencastFrameAck", { sessionId: m.params.sessionId }, s).catch(() => {});
  };
  listeners.push(onEvent);
  return send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: size.width * size.dpr, maxHeight: size.height * size.dpr, everyNthFrame: 1 }, s).then(() => ({
    async stop() {
      await sleep(400);
      await send("Page.stopScreencast", {}, s);
      listeners.splice(listeners.indexOf(onEvent), 1);
      return frames;
    },
  }));
}

function encode(frames, out) {
  if (frames.length < 2) throw new Error(`Only ${frames.length} frame(s) recorded for ${out}.`);
  const lines = [];
  frames.forEach((f, i) => {
    const d = i + 1 < frames.length ? Math.max(0.001, frames[i + 1].t - f.t) : 0.8;
    lines.push(`file '${f.file.replace(/\\/g, "/")}'`, `duration ${d.toFixed(4)}`);
  });
  lines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, "/")}'`);
  const list = `${out}.txt`;
  writeFileSync(list, lines.join("\n"));
  for (const exe of ffmpegCandidates) {
    for (const codec of [["-c:v", "libx264", "-crf", "20", "-preset", "medium"], ["-c:v", "h264_mf", "-b:v", "8M"], ["-c:v", "mpeg4", "-q:v", "3"]]) {
      const r = spawnSync(exe, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-vf", `fps=${FPS},scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`, ...codec, "-movflags", "+faststart", out], { encoding: "utf8" });
      if (r.status === 0 && existsSync(out)) { rmSync(list, { force: true }); return `${exe} ${codec[1]}`; }
    }
  }
  throw new Error("No ffmpeg could write the video (set DEMO_FFMPEG to an ffmpeg with H.264).");
}

// ---- what a person does on screen
const rectOf = (s, expr) => evaluate(s, `(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
async function pointAndClick(s, size, p) {
  await evaluate(s, `window.__demo && window.__demo.cursor(${p.x}, ${p.y}, ${!size.mobile})`);
  await sleep(size.mobile ? 150 : 700);
  if (size.mobile) {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] }, s);
    await evaluate(s, `window.__demo.ring(${p.x}, ${p.y})`);
    await sleep(70);
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, s);
  } else {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
    await evaluate(s, `window.__demo.ring(${p.x}, ${p.y})`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  }
}
async function go(s, size, route) {
  // click the real menu link when it is on screen (side menu on the computer, bottom tabs on the phone); otherwise open the route
  const here = await evaluate(s, `(location.hash.replace(/^#/, '') || '/') === ${JSON.stringify(route)}`);
  if (here) { await sleep(300); await settle(s); return; }
  const link = `[...document.querySelectorAll('nav a[href="#${route}"]')].find((a) => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden'; })`;
  const p = await rectOf(s, link);
  // only tap it if that spot really is the menu link (a sticky bar or a sheet may be on top of it)
  const hit = p && (await evaluate(s, `(() => { const e = document.elementFromPoint(${p.x}, ${p.y}); return !!(e && e.closest('a[href="#${route}"]')); })()`));
  if (hit) await pointAndClick(s, size, p);
  else await evaluate(s, `location.hash = ${JSON.stringify(`#${route}`)}`);
  await sleep(500);
  await settle(s);
  await evaluate(s, `window.__demo.top()`);
}

async function segment(kind, size, person, outFile) {
  const { s, browserContextId } = await openTab(size);
  await send("Page.navigate", { url: `${BASE}/` }, s);
  const btn = `[...document.querySelectorAll('.dev-signin button')].find((b) => b.textContent.includes(${JSON.stringify(person.button)}))`;
  if (!(await waitFor(s, `!!(${btn})`))) throw new Error("No developer sign-in buttons: is apps/web/.env.local set and the dev server running?");
  await evaluate(s, `(${btn}).click()`);
  if (!(await waitFor(s, `!document.querySelector('.dev-signin')`, 45000))) throw new Error(`Sign-in as ${person.button} did not finish.`);
  await settle(s);
  await evaluate(s, OVERLAY);
  await evaluate(s, `window.__demo.top()`);
  const phone = size.mobile;
  const rec = await startRecording(s, size, `${kind}-${person.key}`);
  await sleep(500);
  for (const [route, caption, seconds, scroll] of person.steps) {
    await go(s, size, route);
    await evaluate(s, `window.__demo.caption(${JSON.stringify(caption)}, ${phone}); document.getElementById('demo-cap').classList.remove('hide')`);
    const total = seconds * 1000;
    if (scroll) {
      await sleep(total * 0.3);
      await evaluate(s, `window.__demo.scroll(${Math.round(total * 0.5)})`);
      await sleep(total * 0.2);
    } else await sleep(total);
    await evaluate(s, `window.__demo.clear()`);
    await sleep(350);
  }
  const frames = await rec.stop();
  await send("Target.disposeBrowserContext", { browserContextId });
  const used = encode(frames, outFile);
  console.log(`  ${person.key}: ${frames.length} frames, ${used}`);
}

// ---- opening and closing cards (plain page, same recording path)
async function card(kind, size, name, html, seconds, outFile) {
  const { s, browserContextId } = await openTab(size);
  const page = `<!doctype html><meta charset=utf-8><style>
    html,body{margin:0;height:100%;font-family:Inter,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#1e3a8a,#2563eb 55%,#7c3aed);display:flex;align-items:center;justify-content:center;text-align:center;overflow:hidden}
    .c{padding:0 ${size.mobile ? 28 : 80}px;animation:in .9s ease-out both}
    h1{margin:0 0 14px;font-size:${size.mobile ? 36 : 64}px;letter-spacing:-.02em} p{margin:8px 0;font-size:${size.mobile ? 17 : 24}px;opacity:.92;line-height:1.4}
    small{display:block;margin-top:26px;font-size:${size.mobile ? 12 : 15}px;opacity:.75}
    ul{list-style:none;padding:0;margin:20px 0 0;font-size:${size.mobile ? 16 : 22}px;line-height:1.9}
    @keyframes in{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}</style><div class=c>${html}</div>`;
  await send("Page.navigate", { url: `data:text/html;charset=utf-8,${encodeURIComponent(page)}` }, s);
  await sleep(600);
  const rec = await startRecording(s, size, name);
  await sleep(seconds * 1000);
  const frames = await rec.stop();
  await send("Target.disposeBrowserContext", { browserContextId });
  encode(frames, outFile);
}

function concat(files, out) {
  const list = `${out}.txt`;
  writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"));
  for (const exe of ffmpegCandidates) {
    for (const codec of [["-c:v", "libx264", "-crf", "20", "-preset", "medium"], ["-c:v", "h264_mf", "-b:v", "8M"], ["-c:v", "mpeg4", "-q:v", "3"]]) {
      const r = spawnSync(exe, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, ...codec, "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], { encoding: "utf8" });
      if (r.status === 0 && existsSync(out)) { rmSync(list, { force: true }); return; }
    }
  }
  throw new Error("Could not join the segments.");
}

async function make(kind) {
  const size = SIZES[kind];
  const tour = TOURS[kind];
  const label = kind === "web" ? "on the computer" : "on the phone";
  console.log(`${kind} (${size.width}x${size.height})`);
  const parts = [];
  const part = (n) => join(work, `${kind}-${n}.mp4`);
  await card(kind, size, `${kind}-intro`, `<h1>Northgate HRIS</h1><p>People, time, leave, payslips and KPIs in one place</p><p>A tour ${label}</p><small>Demo company. Every person and number shown is made up.</small>`, 4, part("0intro"));
  parts.push(part("0intro"));
  let n = 1;
  for (const person of tour) {
    await card(kind, size, `${kind}-t${n}`, `<h1>${person.title}</h1><p>${person.button}</p>`, 2, part(`${n}a`));
    parts.push(part(`${n}a`));
    await segment(kind, size, person, part(`${n}b`));
    parts.push(part(`${n}b`));
    n++;
  }
  await card(kind, size, `${kind}-outro`, `<h1>Northgate HRIS</h1><ul><li>One sign-in for every role</li><li>Works on the computer and on the phone</li><li>Approvals, time, leave, payslips and KPIs</li></ul><small>Demo data. Statutory pay rules are marked unverified until a payroll specialist checks them.</small>`, 5, part("9outro"));
  parts.push(part("9outro"));
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `northgate-demo-${kind === "web" ? "web" : "mobile"}.mp4`);
  concat(parts, out);
  console.log(`  wrote ${out}`);
}

try {
  await connect();
  for (const kind of which === "all" ? ["web", "mobile"] : [which]) await make(kind);
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
  await sleep(500);
  for (const d of [profile, work]) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
}
