import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEngine, validPunch } from "../../tools/bridge/lib/engine.mjs";
import { loadDrivers } from "../../tools/bridge/lib/drivers/index.mjs";
import fileDriver from "../../tools/bridge/lib/drivers/file.mjs";
import httpDriver from "../../tools/bridge/lib/drivers/http.mjs";
import { mapRecord } from "../../tools/bridge/lib/mapping.mjs";
import { toIso } from "../../tools/bridge/lib/time.mjs";
import { check } from "../../tools/bridge/lib/config.mjs";
import { expandEnv, makeLogger } from "../../tools/bridge/lib/util.mjs";

// The on-site bridge (D321). No database and no real device: made-up files, and small local web servers that play the device's software
// and Northgate. All IDs, names and times are invented.
const dir = mkdtempSync(join(tmpdir(), "bridge-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const quiet = makeLogger(() => undefined);
const TOKEN = "ngd_testtokenaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const listen = (handler) =>
  new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => resolve({ server: s, url: `http://127.0.0.1:${s.address().port}` }));
  });
const readBody = (req) => new Promise((resolve) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => resolve(b)); });

describe("times from any device", () => {
  it("reads ISO, epoch and patterns, attaching the device's offset when the time has none", () => {
    expect(toIso("2026-11-27 08:01:12")).toBe("2026-11-27T08:01:12+08:00");
    expect(toIso("2026-11-27T08:01:12.500Z")).toBe("2026-11-27T08:01:12Z");
    expect(toIso("2026-11-27T08:01:12+0800")).toBe("2026-11-27T08:01:12+08:00");
    expect(toIso("2026-11-27 08:01:12", "iso", "+09:00")).toBe("2026-11-27T08:01:12+09:00");
    expect(toIso(1796000000, "epoch")).toMatch(/^2026-.*Z$/);
    expect(toIso("27/11/2026 08:01:12", "dd/MM/yyyy HH:mm:ss")).toBe("2026-11-27T08:01:12+08:00");
    expect(toIso("11/27/2026 05:30:00 PM", "MM/dd/yyyy hh:mm:ss a")).toBe("2026-11-27T17:30:00+08:00");
    expect(toIso("11/27/2026 12:05:00 AM", "MM/dd/yyyy hh:mm:ss a")).toBe("2026-11-27T00:05:00+08:00");
  });
  it("refuses what is not a real time", () => {
    for (const v of ["", "tomorrow", "2026-02-30 08:00:00", "2026-13-01 08:00:00", "2026-11-27 25:00:00"]) expect(toIso(v)).toBeNull();
    expect(toIso("13/27/2026", "dd/MM/yyyy")).toBeNull();
  });
});

describe("mapping a row to a punch", () => {
  const m = { pin: "UserID", time: ["Date", "Time"], direction: "State", directionMap: { "C/In": "in", "C/Out": "out" }, stripLeadingZeros: true };
  it("combines columns, maps in/out, and trims IDs", () => {
    expect(mapRecord({ UserID: "00042", Date: "2026-11-27", Time: "08:01:12", State: "C/In" }, m, "+08:00")).toEqual({ punch: { pin: "42", time: "2026-11-27T08:01:12+08:00", direction: "in" } });
    expect(mapRecord({ UserID: "7", Date: "2026-11-27", Time: "17:00:00", State: "?" }, m, "+08:00").punch).not.toHaveProperty("direction");
  });
  it("reports what is wrong with a row", () => {
    expect(mapRecord({ UserID: "", Date: "2026-11-27", Time: "08:00:00" }, m, "+08:00")).toEqual({ error: "no ID" });
    expect(mapRecord({ UserID: "a b", Date: "2026-11-27", Time: "08:00:00" }, m, "+08:00").error).toMatch(/ID/);
    expect(mapRecord({ UserID: "1", Date: "x", Time: "y" }, m, "+08:00").error).toMatch(/time/);
  });
  it("validPunch matches what Northgate accepts", () => {
    expect(validPunch({ pin: "101", time: "2026-11-27T08:00:00+08:00", direction: "in" })).toBe(true);
    expect(validPunch({ pin: "1 1", time: "2026-11-27T08:00:00+08:00" })).toBe(false);
    expect(validPunch({ pin: "101", time: "2026-11-27 08:00:00" })).toBe(false);
    expect(validPunch({ pin: "101", time: "2026-11-27T08:00:00Z", direction: "sideways" })).toBe(false);
  });
});

describe("driver: file", () => {
  const f = join(dir, "export.csv");
  const o = { path: f, fields: { pin: "UserID", time: ["Date", "Time"], direction: "State", directionMap: { In: "in", Out: "out" } } };
  let cursor = null;
  it("reads a header and the first rows, and nothing twice", async () => {
    writeFileSync(f, "UserID,Date,Time,State\n101,2026-11-27,08:00:00,In\n102,2026-11-27,08:01:00,In\n");
    const a = await fileDriver.poll({ options: o, cursor, offset: "+08:00" });
    expect(a.punches.map((p) => p.pin)).toEqual(["101", "102"]);
    cursor = a.cursor;
    const b = await fileDriver.poll({ options: o, cursor, offset: "+08:00" });
    expect(b.punches).toEqual([]);
  });
  it("waits for a half-written line, then reads it, and counts a bad row", async () => {
    appendFileSync(f, "103,2026-11-27,17:00:00,Out\n104,2026-11-27,17:0");
    let r = await fileDriver.poll({ options: o, cursor, offset: "+08:00" });
    expect(r.punches.map((p) => p.pin)).toEqual(["103"]);
    cursor = r.cursor;
    appendFileSync(f, "1:00,Out\nbad id,2026-11-27,17:02:00,Out\n");
    r = await fileDriver.poll({ options: o, cursor, offset: "+08:00" });
    expect(r.punches.map((p) => p.pin)).toEqual(["104"]);
    expect(r.rejected).toBe(1);
  });
  it("reads a replaced (shorter) file from the start, and reads a folder of daily files", async () => {
    let cur = null;
    writeFileSync(f, "UserID,Date,Time,State\n201,2026-11-28,08:00:00,In\n");
    const r1 = await fileDriver.poll({ options: o, cursor, offset: "+08:00" });
    expect(r1.punches.map((p) => p.pin)).toEqual(["201"]);
    const d = join(dir, "daily");
    mkdirSync(d);
    writeFileSync(join(d, "a.txt"), "301\t2026-11-27 08:00:00\n");
    writeFileSync(join(d, "b.txt"), "302\t2026-11-27 08:05:00\n");
    writeFileSync(join(d, "skip.bin"), "ignored");
    const od = { dir: d, format: "tsv", header: false, fields: { pin: 0, time: 1 } };
    const r2 = await fileDriver.poll({ options: od, cursor: cur, offset: "+08:00" });
    expect(r2.punches.map((p) => p.pin)).toEqual(["301", "302"]);
    cur = r2.cursor;
    appendFileSync(join(d, "b.txt"), "303\t2026-11-27 08:06:00\n");
    expect((await fileDriver.poll({ options: od, cursor: cur, offset: "+08:00" })).punches.map((p) => p.pin)).toEqual(["303"]);
  });
  it("checks its options", () => {
    expect(fileDriver.validate({ fields: { pin: "a", time: "b" } })).toEqual([expect.stringContaining("path")]);
    expect(fileDriver.validate({ path: "x", fields: { pin: "a" } })).toEqual([expect.stringContaining("fields.time")]);
    expect(fileDriver.validate({ path: "x", fields: { pin: "a", time: "b", timeFormat: "HH:mm" } })[0]).toMatch(/yyyy/);
  });
});

describe("driver: http (with Digest sign-in, a body template and paging)", () => {
  let dev;
  const seen = [];
  const events = Array.from({ length: 5 }, (_, i) => ({ employeeNo: String(500 + i), time: `2026-11-27T08:0${i}:00+08:00`, status: i % 2 ? "out" : "in" }));
  beforeAll(async () => {
    dev = await listen(async (req, res) => {
      const body = await readBody(req);
      const auth = req.headers.authorization;
      if (!auth) {
        res.writeHead(401, { "www-authenticate": 'Digest realm="dev", nonce="abc123", qop="auth", algorithm=MD5' });
        return res.end();
      }
      const p = Object.fromEntries([...auth.replace("Digest ", "").matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map((m) => [m[1], m[2] ?? m[3]]));
      const md5 = (s) => createHash("md5").update(s).digest("hex");
      const ha1 = md5("admin:dev:secret");
      const ha2 = md5(`POST:${req.url}`);
      if (p.response !== md5(`${ha1}:abc123:${p.nc}:${p.cnonce}:auth:${ha2}`)) {
        res.writeHead(401);
        return res.end();
      }
      const j = JSON.parse(body);
      seen.push(j);
      const pos = j.AcsEventCond.searchResultPosition;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ AcsEvent: { totalMatches: events.length, InfoList: events.slice(pos, pos + 2) } }));
    });
  });
  afterAll(() => dev.server.close());

  it("signs in with Digest, fills the window into the body, pages through every page, and maps the fields", async () => {
    const o = {
      url: `${dev.url}/ISAPI/AccessControl/AcsEvent?format=json`,
      method: "POST",
      auth: { type: "digest", username: "admin", password: "secret" },
      body: { AcsEventCond: { searchID: "1", major: 5, startTime: "{{fromOffset}}", endTime: "{{toOffset}}" } },
      paging: { in: "body", offsetKey: "AcsEventCond.searchResultPosition", limitKey: "AcsEventCond.maxResults", limit: 2, totalPath: "AcsEvent.totalMatches" },
      recordsPath: "AcsEvent.InfoList",
      fields: { pin: "employeeNo", time: "time", direction: "status" },
    };
    expect(httpDriver.validate(o)).toEqual([]);
    const now = new Date("2026-11-27T10:00:00Z");
    const r = await httpDriver.poll({ options: o, cursor: null, now, offset: "+08:00" });
    expect(r.punches.map((p) => p.pin)).toEqual(["500", "501", "502", "503", "504"]);
    expect(r.punches[1].direction).toBe("out");
    expect(seen).toHaveLength(3);
    expect(seen[0].AcsEventCond.endTime).toBe("2026-11-27T18:00:00+08:00");
    expect(seen[0].AcsEventCond.startTime).toBe("2026-11-26T18:00:00+08:00"); // first run looks back a day
    expect(r.cursor.lastTime).toBe("2026-11-27T00:04:00.000Z");
    const next = await httpDriver.poll({ options: o, cursor: r.cursor, now: new Date("2026-11-27T10:05:00Z"), offset: "+08:00" });
    expect(seen.at(-1).AcsEventCond.startTime).toBe("2026-11-27T08:02:00+08:00"); // newest punch less the 2 minute overlap
    expect(next.cursor.lastTime).toBe("2026-11-27T00:04:00.000Z");
  });
  it("fails clearly on a wrong password and checks its options", async () => {
    const o = { url: `${dev.url}/x`, method: "POST", auth: { type: "digest", username: "admin", password: "wrong" }, body: {}, fields: { pin: "a", time: "b" } };
    await expect(httpDriver.poll({ options: o, cursor: null, now: new Date(), offset: "+08:00" })).rejects.toThrow(/401/);
    expect(httpDriver.validate({ url: "nope", auth: { type: "digest" }, fields: {} }).length).toBeGreaterThan(2);
  });
});

describe("config", () => {
  const drivers = new Map([[fileDriver.name, fileDriver], [httpDriver.name, httpDriver]]);
  const base = { server: "https://hris.example.test", devices: [{ name: "Gate", driver: "file", token: TOKEN, options: { path: "x", fields: { pin: "a", time: "b" } } }] };
  it("accepts a good config and lists every problem of a bad one", () => {
    expect(check(base, drivers)).toEqual([]);
    const bad = check({ server: "http://hris.example.test", batchSize: 9000, devices: [{ name: "A", driver: "zzz", token: "no" }, { name: "A", driver: "file", token: TOKEN, utcOffset: "8", options: {} }] }, drivers);
    expect(bad.join("\n")).toMatch(/https/);
    expect(bad.join("\n")).toMatch(/batchSize/);
    expect(bad.join("\n")).toMatch(/unknown driver "zzz"/);
    expect(bad.join("\n")).toMatch(/used twice/);
    expect(bad.join("\n")).toMatch(/ngd_/);
    expect(bad.join("\n")).toMatch(/utcOffset/);
    expect(check({ ...base, server: "http://localhost:3000" }, drivers)).toEqual([]);
  });
  it("keeps secrets in the environment", () => {
    expect(expandEnv({ token: "${ENV:NG_TOK}" }, { NG_TOK: "ngd_x" })).toEqual({ token: "ngd_x" });
    expect(() => expandEnv("${ENV:MISSING_ONE}", {})).toThrow(/MISSING_ONE/);
  });
});

describe("the bridge end to end, against a stand-in for Northgate", () => {
  let ng;
  let mode = "ok";
  const received = [];
  beforeAll(async () => {
    ng = await listen(async (req, res) => {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (req.url !== "/v1/devices/ingest") { res.writeHead(404); return res.end(); }
      const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (mode === "401") return send(401, { code: "invalid_device_token" });
      if (mode === "500") return send(500, {});
      if (mode === "400") return send(400, { code: "validation_error" });
      received.push({ auth: req.headers.authorization, punches: body.punches });
      send(200, { received: body.punches.length, stored: body.punches.length, duplicates: 0, held: 0, skipped: 0, bad: 0 });
    });
  });
  afterAll(() => ng.server.close());

  const writeConfig = (path, devices, extra = {}) => writeFileSync(path, JSON.stringify({ server: ng.url, intervalSeconds: 5, batchSize: 2, ...extra, devices }));

  it("sends in batches with the device's own token, skips bad rows, and survives an outage without losing a punch", async () => {
    const src = join(dir, "e2e.csv");
    writeFileSync(src, "id,when\n1,2026-11-27 08:00:00\n2,2026-11-27 08:01:00\nbad id,2026-11-27 08:02:00\n3,2026-11-27 08:03:00\n");
    const cfg = join(dir, "e2e.json");
    writeConfig(cfg, [{ name: "Gate", driver: "file", token: TOKEN, options: { path: src, fields: { pin: "id", time: "when" } } }]);
    const engine = createEngine({ configPath: cfg, log: quiet });

    mode = "500";
    const down = await engine.cycle({ force: true });
    expect(down[0]).toMatchObject({ read: 3, rejected: 1, queued: 3 });
    expect(received).toHaveLength(0);
    const saved = JSON.parse(readFileSync(`${cfg}.state.json`, "utf8"));
    expect(saved.devices.Gate.pending).toHaveLength(3); // on disk, so a restart loses nothing

    mode = "ok";
    const restarted = createEngine({ configPath: cfg, log: quiet });
    const up = await restarted.cycle({ force: true });
    expect(up[0].queued).toBe(0);
    expect(received.map((r) => r.punches.length)).toEqual([2, 1]); // batchSize 2
    expect(received.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(received.flatMap((r) => r.punches.map((p) => p.pin))).toEqual(["1", "2", "3"]);

    appendFileSync(src, "4,2026-11-27 08:04:00\n");
    received.length = 0;
    await restarted.cycle({ force: true });
    expect(received.flatMap((r) => r.punches.map((p) => p.pin))).toEqual(["4"]); // only what is new
  });

  it("waits after a wrong token and sets aside a batch Northgate refuses", async () => {
    const src = join(dir, "e2e2.csv");
    writeFileSync(src, "id,when\n9,2026-11-27 09:00:00\n");
    const cfg = join(dir, "e2e2.json");
    writeConfig(cfg, [{ name: "Dock", driver: "file", token: TOKEN, options: { path: src, fields: { pin: "id", time: "when" } } }]);
    const engine = createEngine({ configPath: cfg, log: quiet });
    mode = "401";
    await engine.cycle({ force: true });
    const state = JSON.parse(readFileSync(`${cfg}.state.json`, "utf8")).devices.Dock;
    expect(state.pending).toHaveLength(1);
    expect(state.retryAt).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect((await engine.cycle())[0]).toMatchObject({ skipped: "waiting" }); // not hammering Northgate

    mode = "400";
    await engine.cycle({ force: true });
    expect(JSON.parse(readFileSync(`${cfg}.state.json`, "utf8")).devices.Dock.pending).toHaveLength(0);
    expect(readFileSync(`${cfg}.state.json.rejected.jsonl`, "utf8")).toContain('"pin":"9"');
    mode = "ok";
  });

  it("is dynamic: a driver dropped in a folder and a device added to the config both work while it runs", async () => {
    mkdirSync(join(dir, "drivers"));
    writeFileSync(join(dir, "drivers", "demo.mjs"), `export default { name: "demo", describe: "test", validate: (o) => (o.ids ? [] : ["options.ids is required"]),
      async poll({ options, cursor, now }) { const n = (cursor?.n ?? 0) + 1; return { punches: options.ids.map((id) => ({ pin: id, time: now.toISOString().replace(/\\.\\d{3}Z$/, "Z") })), rejected: 0, cursor: { n } }; } };`);
    const cfg = join(dir, "dyn.json");
    writeConfig(cfg, [{ name: "Custom", driver: "demo", token: TOKEN, options: { ids: ["70"] } }], { driversDir: "drivers" });
    const engine = createEngine({ configPath: cfg, log: quiet });
    received.length = 0;
    await engine.cycle({ force: true });
    expect(received.flatMap((r) => r.punches.map((p) => p.pin))).toEqual(["70"]);

    // a second device is added to the file; the running engine picks it up on the next pass, no restart
    const more = join(dir, "more.csv");
    writeFileSync(more, "1\t2026-11-27 07:00:00\n");
    await new Promise((r) => setTimeout(r, 20));
    writeConfig(cfg, [{ name: "Custom", driver: "demo", token: TOKEN, options: { ids: ["70"] } }, { name: "Late", driver: "file", token: TOKEN, options: { path: more, format: "tsv", header: false, fields: { pin: 0, time: 1 } } }], { driversDir: "drivers" });
    received.length = 0;
    const out = await engine.cycle({ force: true });
    expect(out.map((r) => r.device)).toEqual(["Custom", "Late"]);
    expect(received.flatMap((r) => r.punches.map((p) => p.pin)).sort()).toEqual(["1", "70"]);

    // a broken edit is reported and the old settings keep running
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(cfg, "{ not json");
    const still = await engine.cycle({ force: true });
    expect(still.map((r) => r.device)).toEqual(["Custom", "Late"]);
    expect(existsSync(`${cfg}.state.json`)).toBe(true);
  });

  it("check mode reads and shows punches but sends and saves nothing", async () => {
    const src = join(dir, "dry.csv");
    writeFileSync(src, "id,when\n5,2026-11-27 10:00:00\n");
    const cfg = join(dir, "dry.json");
    writeConfig(cfg, [{ name: "Dry", driver: "file", token: TOKEN, options: { path: src, fields: { pin: "id", time: "when" } } }]);
    received.length = 0;
    const out = await createEngine({ configPath: cfg, log: quiet }).cycle({ force: true, dryRun: true });
    expect(out[0].sample).toEqual([{ pin: "5", time: "2026-11-27T10:00:00+08:00" }]);
    expect(received).toHaveLength(0);
    expect(existsSync(`${cfg}.state.json`)).toBe(false);
  });

  it("drivers in a folder that are broken are reported and skipped, not fatal", async () => {
    mkdirSync(join(dir, "bad"));
    writeFileSync(join(dir, "bad", "oops.mjs"), "export default { name: 'Bad Name' };");
    const logs = [];
    const map = await loadDrivers(join(dir, "bad"), makeLogger((l) => logs.push(l)));
    expect([...map.keys()].sort()).toEqual(["file", "http"]);
    expect(logs.join("\n")).toContain("driver not loaded");
  });
});

describe("the shipped examples stay valid", () => {
  it("the example config and the example driver pass the bridge's own checks", async () => {
    const here = join(process.cwd(), "tools", "bridge", "examples");
    const raw = JSON.parse(readFileSync(join(here, "bridge.config.example.json"), "utf8"));
    const env = { NORTHGATE_TOKEN_GATE: TOKEN, NORTHGATE_TOKEN_WAREHOUSE: TOKEN, WAREHOUSE_USER: "u", WAREHOUSE_PASSWORD: "p" };
    const drivers = await loadDrivers(join(here, "drivers"), quiet);
    expect(drivers.has("example")).toBe(true);
    expect(check(expandEnv(raw, env), drivers)).toEqual([]);
    const r = await drivers.get("example").poll({ options: { ids: ["1", "bad id"] }, cursor: null, now: new Date("2026-11-27T01:00:00Z"), offset: "+08:00" });
    expect(r.punches).toHaveLength(1);
    expect(r.rejected).toBe(1);
  });
});
