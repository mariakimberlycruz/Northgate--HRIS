// The bridge's loop. For each device in the config: ask its driver for new punches (when due), queue them, and send the queue to Northgate in
// batches. The config is read again whenever the file changes, so devices, mappings and even driver files can be added while it runs.
//
// Safety rules, in order of importance:
//  1. A punch leaves the queue only after Northgate answered 200 for it. Until then it is kept on disk.
//  2. Every punch is checked here first, because Northgate refuses a whole batch for one bad row. Bad rows are counted and skipped.
//  3. A failing device waits longer each time (up to 15 minutes) and never stops the others.
//  4. A wrong token waits 10 minutes between tries instead of hammering Northgate.
import { appendFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { loadDrivers } from "./drivers/index.mjs";
import { readConfig } from "./config.mjs";
import { PIN } from "./mapping.mjs";
import { send as realSend } from "./sender.mjs";
import { deviceState, loadState, saveState } from "./state.mjs";
import { sleep } from "./util.mjs";

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
const MAX_BACKOFF_MS = 15 * 60_000;
const AUTH_WAIT_MS = 10 * 60_000;

export const validPunch = (p) => !!p && typeof p.pin === "string" && PIN.test(p.pin) && typeof p.time === "string" && TIME.test(p.time) && !Number.isNaN(new Date(p.time).getTime()) && (p.direction === undefined || p.direction === "in" || p.direction === "out");

export function createEngine({ configPath, log, now = () => new Date(), send = realSend, env = process.env }) {
  let cfg = null;
  let drivers = null;
  let mtimeMs = -1;
  let state = null;
  let stopped = false;
  let saving = Promise.resolve();

  const persist = () => (saving = saving.then(() => saveState(cfg.stateFile, state)).catch((e) => log.error("state not saved", { error: e.message })));

  async function load(first) {
    const here = dirname(configPath);
    const loaded = await readConfig(configPath, (parsed) => loadDrivers(parsed.driversDir ? resolve(here, parsed.driversDir) : undefined, log), env);
    cfg = { ...loaded.config, stateFile: resolve(here, loaded.config.stateFile ?? `${configPath}.state.json`) };
    drivers = loaded.drivers;
    mtimeMs = loaded.mtimeMs;
    if (!state) state = await loadState(cfg.stateFile);
    log.info(first ? "config loaded" : "config reloaded", { devices: cfg.devices.map((d) => d.name), server: cfg.server });
  }

  /** Picks up a changed config file. A bad one is reported once and the old settings keep running. */
  async function reloadIfChanged() {
    let st;
    try {
      st = await stat(configPath);
    } catch (e) {
      log.error("config file cannot be read", { error: e.message });
      return;
    }
    if (st.mtimeMs === mtimeMs) return;
    const before = mtimeMs;
    mtimeMs = st.mtimeMs; // so a broken file is not reported on every pass
    try {
      await load(false);
    } catch (e) {
      mtimeMs = st.mtimeMs;
      log.error("config not reloaded; still using the previous settings", { error: e.message });
      if (before < 0) throw e;
    }
  }

  const backoff = (ds, t) => {
    ds.failures = (ds.failures ?? 0) + 1;
    ds.retryAt = t + Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** (ds.failures - 1));
  };

  async function flush(d, ds, dryRun) {
    while (ds.pending.length > 0 && !stopped) {
      const batch = ds.pending.slice(0, cfg.batchSize);
      if (dryRun) return;
      const r = await send({ server: cfg.server, token: d.token, punches: batch });
      const t = now().getTime();
      if (r.kind === "ok") {
        ds.pending.splice(0, batch.length);
        ds.failures = 0;
        ds.retryAt = 0;
        ds.lastOk = new Date(t).toISOString();
        log.info("sent", { device: d.name, ...r.counts });
        await persist();
      } else if (r.kind === "rejected") {
        ds.pending.splice(0, batch.length);
        await appendFile(`${cfg.stateFile}.rejected.jsonl`, batch.map((p) => JSON.stringify({ device: d.name, at: new Date(t).toISOString(), reason: r.reason, punch: p })).join("\n") + "\n").catch(() => undefined);
        log.error("batch set aside", { device: d.name, punches: batch.length, reason: r.reason, file: `${cfg.stateFile}.rejected.jsonl` });
        await persist();
      } else if (r.kind === "auth") {
        ds.retryAt = t + AUTH_WAIT_MS;
        log.error("device token not accepted; waiting 10 minutes", { device: d.name, queued: ds.pending.length, reason: r.reason });
        await persist();
        return;
      } else {
        backoff(ds, t);
        log.warn("send failed; will retry", { device: d.name, queued: ds.pending.length, reason: r.reason, retryInSeconds: Math.round((ds.retryAt - t) / 1000) });
        await persist();
        return;
      }
    }
  }

  async function runDevice(d, { force, dryRun }) {
    if (d.enabled === false) return { device: d.name, skipped: "disabled" };
    const ds = deviceState(state, d.name);
    const t = now().getTime();
    if (!force && t < ds.retryAt) return { device: d.name, skipped: "waiting" };
    const out = { device: d.name, read: 0, rejected: 0, queued: ds.pending.length };
    const due = force || t - ds.lastRun >= (d.intervalSeconds ?? cfg.intervalSeconds) * 1000;
    if (due) {
      if (ds.pending.length >= cfg.maxPending) {
        log.error("queue is full; not reading until Northgate takes the queued punches", { device: d.name, queued: ds.pending.length });
      } else {
        try {
          const res = await drivers.get(d.driver).poll({ options: d.options ?? {}, cursor: ds.cursor, now: now(), offset: d.utcOffset ?? "+08:00", log });
          const good = [];
          let bad = res.rejected ?? 0;
          for (const p of res.punches ?? []) (validPunch(p) ? good : { push: () => bad++ }).push(p);
          out.read = good.length;
          out.rejected = bad;
          out.sample = dryRun ? good.slice(0, 5) : undefined;
          if (!dryRun) {
            ds.pending.push(...good);
            ds.cursor = res.cursor ?? ds.cursor;
            ds.lastRun = t;
            if (good.length > 0 || bad > 0) log.info("read", { device: d.name, punches: good.length, skipped: bad, queued: ds.pending.length });
            if (bad > 0) log.warn("some rows were skipped (no ID, an ID Northgate does not accept, or a time that is not understood)", { device: d.name, skipped: bad });
            await persist();
          }
        } catch (e) {
          if (!dryRun) {
            ds.lastRun = t;
            backoff(ds, t);
            await persist();
          }
          log.warn("could not read the device", { device: d.name, error: e.message, retryInSeconds: Math.round((ds.retryAt - t) / 1000) });
          out.error = e.message;
          return out;
        }
      }
    }
    await flush(d, ds, dryRun);
    out.queued = ds.pending.length;
    return out;
  }

  return {
    /** One pass over every device. `force` ignores each device's interval and wait; `dryRun` reads but sends and saves nothing. */
    async cycle({ force = false, dryRun = false, only } = {}) {
      await (cfg ? reloadIfChanged() : load(true));
      const devices = cfg.devices.filter((d) => !only || d.name === only);
      if (only && devices.length === 0) throw new Error(`no device named "${only}" in the config`);
      return Promise.all(devices.map((d) => runDevice(d, { force, dryRun })));
    },
    async run() {
      let beat = 0;
      while (!stopped) {
        await this.cycle().catch((e) => {
          if (!cfg) throw e;
          log.error("cycle failed", { error: e.message });
        });
        if (now().getTime() - beat > 5 * 60_000) {
          beat = now().getTime();
          log.info("alive", { devices: Object.fromEntries(cfg.devices.map((d) => [d.name, { queued: state.devices[d.name]?.pending.length ?? 0, lastOk: state.devices[d.name]?.lastOk ?? null }])) });
        }
        await sleep(1000);
      }
    },
    async stop() {
      stopped = true;
      await saving;
    },
    status: () => (state ? Object.fromEntries(Object.entries(state.devices).map(([n, s]) => [n, { queued: s.pending.length, lastOk: s.lastOk ?? null, failures: s.failures }])) : {}),
  };
}
