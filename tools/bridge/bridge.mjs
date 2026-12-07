#!/usr/bin/env node
// Northgate on-site bridge. Reads biometric devices (or the software that holds their logs) on the company's own network and sends only
// "this ID scanned at this time" to Northgate over HTTPS, using each device's secret token. No fingerprints or faces are read or sent.
//
//   node bridge.mjs run   --config bridge.config.json     keep running (use this as a service)
//   node bridge.mjs once  --config bridge.config.json     one pass over every device now, then exit (for a scheduled task)
//   node bridge.mjs check --config bridge.config.json [--device NAME]   read each device but send and save nothing; show what it would send
//   node bridge.mjs drivers [--config ...]                list the drivers that can be used
import { resolve } from "node:path";
import { createEngine } from "./lib/engine.mjs";
import { loadDrivers } from "./lib/drivers/index.mjs";
import { makeLogger } from "./lib/util.mjs";

const args = process.argv.slice(2);
const command = args[0] && !args[0].startsWith("--") ? args[0] : "run";
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const configPath = resolve(flag("config") ?? "bridge.config.json");
const log = makeLogger();

async function main() {
  if (command === "drivers") {
    const d = await loadDrivers(flag("drivers-dir"), log);
    for (const x of d.values()) console.log(`${x.name.padEnd(12)} ${x.describe ?? ""}`);
    return;
  }
  if (!["run", "once", "check"].includes(command)) throw new Error(`unknown command "${command}". Use run, once, check or drivers`);
  const engine = createEngine({ configPath, log });
  if (command === "check") {
    const out = await engine.cycle({ force: true, dryRun: true, ...(flag("device") ? { only: flag("device") } : {}) });
    console.log(JSON.stringify(out, null, 2));
    process.exitCode = out.some((r) => r.error) ? 1 : 0;
    return;
  }
  if (command === "once") {
    const out = await engine.cycle({ force: true });
    await engine.stop();
    const left = Object.values(engine.status()).reduce((n, s) => n + s.queued, 0);
    log.info("pass finished", { devices: out.length, stillQueued: left });
    process.exitCode = out.some((r) => r.error) || left > 0 ? 1 : 0;
    return;
  }
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => void engine.stop().then(() => process.exit(0)));
  await engine.run();
}

main().catch((e) => {
  log.error("bridge stopped", { error: e.message });
  process.exit(2);
});
