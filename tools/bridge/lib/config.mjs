// Reads and checks the bridge's config file. A bad file is reported with every problem at once and the running bridge keeps its old settings.
import { readFile, stat } from "node:fs/promises";
import { OFFSET } from "./time.mjs";
import { expandEnv } from "./util.mjs";

export const DEFAULTS = { intervalSeconds: 60, batchSize: 500, maxPending: 200_000 };

/**
 * @param loadDriversFn async (parsedConfig) => Map of drivers; called after the file is read, because the config says where extra drivers live
 * @returns {{config, drivers, mtimeMs}} or throws an Error whose message lists every problem.
 */
export async function readConfig(path, loadDriversFn, env = process.env) {
  const st = await stat(path);
  let parsed;
  try {
    parsed = expandEnv(JSON.parse(await readFile(path, "utf8")), env);
  } catch (e) {
    throw new Error(`config ${path}: ${e.message}`);
  }
  const drivers = await loadDriversFn(parsed);
  const problems = check(parsed, drivers);
  if (problems.length > 0) throw new Error(`config ${path} has ${problems.length} problem(s):\n - ${problems.join("\n - ")}`);
  return { config: { ...DEFAULTS, ...parsed }, drivers, mtimeMs: st.mtimeMs };
}

export function check(c, drivers) {
  const out = [];
  if (!c || typeof c !== "object") return ["the config must be a JSON object"];
  let url = null;
  try {
    url = new URL(c.server);
  } catch {
    out.push('"server" must be the full address of Northgate, for example https://hris.example.com');
  }
  if (url && url.protocol !== "https:" && !(c.allowInsecureHttp === true || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    out.push('"server" must be https (the device token is a secret). For a test on this computer use localhost, or set "allowInsecureHttp": true knowingly');
  }
  for (const k of ["intervalSeconds", "batchSize", "maxPending"]) if (c[k] !== undefined && !(Number.isInteger(c[k]) && c[k] > 0)) out.push(`"${k}" must be a whole number above 0`);
  if (c.batchSize > 5000) out.push('"batchSize" is at most 5000 (the most Northgate takes in one request)');
  if (c.intervalSeconds !== undefined && c.intervalSeconds < 5) out.push('"intervalSeconds" is at least 5');
  if (!Array.isArray(c.devices) || c.devices.length === 0) {
    out.push('"devices" must list at least one device');
    return out;
  }
  const names = new Set();
  c.devices.forEach((d, i) => {
    const w = `devices[${i}]${d?.name ? ` (${d.name})` : ""}`;
    if (!d || typeof d !== "object") return out.push(`${w}: must be an object`);
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.,()/-]{0,59}$/.test(d.name ?? "")) out.push(`${w}: "name" is required (letters, digits, spaces and . , ( ) / _ -, up to 60)`);
    else if (names.has(d.name)) out.push(`${w}: the name is used twice`);
    names.add(d.name);
    if (typeof d.token !== "string" || !d.token.startsWith("ngd_")) out.push(`${w}: "token" must be the device token from Northgate's Biometric devices screen (starts with ngd_); use "\${ENV:NAME}" to keep it out of the file`);
    if (d.utcOffset !== undefined && !OFFSET.test(d.utcOffset)) out.push(`${w}: "utcOffset" must look like +08:00`);
    if (d.intervalSeconds !== undefined && !(Number.isInteger(d.intervalSeconds) && d.intervalSeconds >= 5)) out.push(`${w}: "intervalSeconds" must be a whole number, at least 5`);
    const driver = drivers.get(d.driver);
    if (!driver) out.push(`${w}: unknown driver "${d.driver}". Available: ${[...drivers.keys()].join(", ")}`);
    else for (const p of driver.validate(d.options ?? {})) out.push(`${w}: ${p}`);
  });
  return out;
}
