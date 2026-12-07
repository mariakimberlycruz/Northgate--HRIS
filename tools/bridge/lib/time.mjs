// Turns whatever time a device or its software writes into the one form Northgate accepts: ISO 8601 with an offset or Z.
// A time with no zone is the device's local time, so the device's offset (default +08:00, the Philippines) is attached.

const pad = (n, w = 2) => String(n).padStart(w, "0");
export const OFFSET = /^[+-]\d{2}:\d{2}$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})?$/;

const TOKENS = { yyyy: "(\\d{4})", yy: "(\\d{2})", MM: "(\\d{1,2})", dd: "(\\d{1,2})", HH: "(\\d{1,2})", hh: "(\\d{1,2})", mm: "(\\d{1,2})", ss: "(\\d{1,2})", a: "(AM|PM|am|pm)" };
const NAMES = ["yyyy", "yy", "MM", "dd", "HH", "hh", "mm", "ss", "a"];
const compiled = new Map();

/** "dd/MM/yyyy hh:mm:ss a" becomes a matcher. Characters outside the tokens are matched literally. */
function compile(format) {
  let c = compiled.get(format);
  if (c) return c;
  const order = [];
  let re = "";
  for (let i = 0; i < format.length; ) {
    const tok = NAMES.find((t) => format.startsWith(t, i));
    if (tok) {
      order.push(tok);
      re += TOKENS[tok];
      i += tok.length;
    } else {
      re += format[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i++;
    }
  }
  c = { re: new RegExp(`^${re}$`), order };
  compiled.set(format, c);
  return c;
}

/** Null when `format` is usable ("iso", "epoch", "epochMs", or a pattern that names a year, month and day); otherwise the reason. */
export function formatProblem(format) {
  if (["iso", "epoch", "epochMs"].includes(format)) return null;
  const { order } = compile(format);
  if (!order.includes("yyyy") && !order.includes("yy")) return `time format "${format}" must contain yyyy (or yy)`;
  if (!order.includes("MM")) return `time format "${format}" must contain MM`;
  if (!order.includes("dd")) return `time format "${format}" must contain dd`;
  return null;
}

function localToIso(y, mo, d, h, mi, s, zone) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null; // 30 February and the like
  return `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}${zone}`;
}

/**
 * @param value  what the source holds (string or number)
 * @param format "iso" (default), "epoch" (seconds), "epochMs", or a pattern such as "dd/MM/yyyy HH:mm:ss" or "MM/dd/yyyy hh:mm:ss a"
 * @param offset the device's offset from UTC, "+08:00", used when the time carries no zone
 * @returns an ISO 8601 string with an offset, or null when the value is not a real time
 */
export function toIso(value, format = "iso", offset = "+08:00") {
  if (value === undefined || value === null || value === "") return null;
  if (format === "epoch" || format === "epochMs") {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    const d = new Date(format === "epoch" ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const text = String(value).trim();
  if (format === "iso") {
    const m = ISO.exec(text);
    if (!m) return null;
    const zone = m[7] ? (m[7] === "Z" ? "Z" : m[7].length === 5 ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : m[7]) : offset;
    return localToIso(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], zone);
  }
  const { re, order } = compile(format);
  const m = re.exec(text);
  if (!m) return null;
  const v = {};
  order.forEach((t, i) => (v[t] = m[i + 1]));
  const year = v.yyyy !== undefined ? +v.yyyy : 2000 + +v.yy;
  let hour = v.HH !== undefined ? +v.HH : v.hh !== undefined ? +v.hh : 0;
  if (v.a !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (v.a.toUpperCase() === "PM" ? 12 : 0);
  }
  return localToIso(year, +v.MM, +v.dd, hour, v.mm !== undefined ? +v.mm : 0, v.ss !== undefined ? +v.ss : 0, offset);
}

/** The same instant written in the device's own offset, for a request to the device ("2026-11-27T08:00:00+08:00"). */
export function instantInOffset(date, offset) {
  const sign = offset[0] === "-" ? -1 : 1;
  const mins = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  const l = new Date(date.getTime() + mins * 60_000);
  return `${pad(l.getUTCFullYear(), 4)}-${pad(l.getUTCMonth() + 1)}-${pad(l.getUTCDate())}T${pad(l.getUTCHours())}:${pad(l.getUTCMinutes())}:${pad(l.getUTCSeconds())}${offset}`;
}
