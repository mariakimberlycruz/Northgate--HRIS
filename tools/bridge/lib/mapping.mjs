// Turns one raw row or object from a device or its software into a Northgate punch {pin, time, direction?}, by the mapping in the config.
// This is what makes the bridge dynamic: a new vendor is a new mapping in the config file, not new code.
import { getPath } from "./util.mjs";
import { formatProblem, toIso } from "./time.mjs";

export const PIN = /^[0-9A-Za-z]{1,24}$/;

/** A field spec: a name or dotted path ("user.id"), a column number, or a list of those joined with a space (a date column and a time column). */
function pick(raw, spec) {
  if (Array.isArray(spec)) {
    const parts = spec.map((s) => pick(raw, s));
    return parts.some((p) => p === undefined || p === null || p === "") ? undefined : parts.join(" ");
  }
  if (typeof spec === "number") return Array.isArray(raw) ? raw[spec] : raw?.[spec];
  return Array.isArray(raw) ? undefined : getPath(raw, spec);
}

export function mappingProblems(m, where = "fields") {
  const out = [];
  if (!m || typeof m !== "object") return [`${where}: a mapping object with "pin" and "time" is required`];
  for (const k of ["pin", "time"]) if (m[k] === undefined) out.push(`${where}.${k} is required`);
  if (m.timeFormat !== undefined) {
    const p = formatProblem(String(m.timeFormat));
    if (p) out.push(`${where}: ${p}`);
  }
  if (m.directionMap !== undefined && (typeof m.directionMap !== "object" || Object.values(m.directionMap).some((v) => !["in", "out"].includes(v)))) out.push(`${where}.directionMap values must be "in" or "out"`);
  return out;
}

/**
 * mapping: { pin, time, timeFormat?, direction?, directionMap?, stripLeadingZeros?, pinPrefix? }
 * @returns {{punch: {pin: string, time: string, direction?: string}} | {error: string}}
 */
export function mapRecord(raw, m, offset) {
  let pin = pick(raw, m.pin);
  if (pin === undefined || pin === null || String(pin).trim() === "") return { error: "no ID" };
  pin = String(pin).trim();
  if (m.stripLeadingZeros) pin = pin.replace(/^0+(?=.)/, "");
  if (m.pinPrefix) pin = `${m.pinPrefix}${pin}`;
  if (!PIN.test(pin)) return { error: "ID has characters or a length Northgate does not accept" };
  const time = toIso(pick(raw, m.time), m.timeFormat ?? "iso", offset);
  if (!time) return { error: "time not understood" };
  const punch = { pin, time };
  if (m.direction !== undefined) {
    const d = pick(raw, m.direction);
    const key = d === undefined || d === null ? undefined : String(d).trim();
    const dir = key === undefined ? undefined : (m.directionMap?.[key] ?? (["in", "out"].includes(key.toLowerCase()) ? key.toLowerCase() : undefined));
    if (dir) punch.direction = dir;
  }
  return { punch };
}
