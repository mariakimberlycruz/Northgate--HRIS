// The driver registry. Built-in drivers load first; every .mjs file in the config's "driversDir" is loaded next, so a vendor that needs real
// code (a binary protocol, a database) is one file dropped in a folder, with no change to the bridge. A driver with the same name as a built-in
// replaces it. A driver file exports default:
//   { name: "myvendor",
//     describe: "one line",
//     validate(options) -> string[]                 // problems with the device's options; [] when fine
//     async poll({ options, cursor, now, offset, log }) -> { punches: [{pin, time, direction?}], rejected: number, cursor }
//   }
// `time` is ISO 8601 with an offset or Z (lib/time.mjs toIso and lib/mapping.mjs mapRecord do the conversion). `cursor` is any JSON the driver
// wants handed back next time. A thrown error is logged and retried with a growing wait; nothing else is affected.
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import file from "./file.mjs";
import http from "./http.mjs";

const valid = (d) => d && typeof d.name === "string" && /^[a-z][a-z0-9-]{1,30}$/.test(d.name) && typeof d.validate === "function" && typeof d.poll === "function";

export async function loadDrivers(driversDir, log) {
  const map = new Map([file, http].map((d) => [d.name, d]));
  if (driversDir) {
    for (const f of (await readdir(driversDir)).filter((n) => n.endsWith(".mjs")).sort()) {
      try {
        // the query string makes Node read the file again when the config is reloaded after a driver was edited
        const mod = await import(`${pathToFileURL(resolve(driversDir, f)).href}?v=${Date.now()}`);
        if (!valid(mod.default)) throw new Error("must export default { name, validate(options), poll(ctx) } with a name of lower-case letters, digits and -");
        map.set(mod.default.name, mod.default);
        log.info("driver loaded", { driver: mod.default.name, file: f });
      } catch (e) {
        log.error("driver not loaded", { file: f, error: e.message });
      }
    }
  }
  return map;
}
