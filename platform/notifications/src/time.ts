/**
 * Local-time arithmetic for quiet hours and digests, using the platform's own time zone data (Intl), so a person's
 * "22:00 to 07:00" means their own clock whatever the server's zone is. Instants are always UTC Dates.
 */

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidHm(s: string): boolean {
  return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s);
}

const minutesOf = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

interface Local {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function localParts(date: Date, tz: string): Local {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(date)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p["year"]!, mo: p["month"]!, d: p["day"]!, h: p["hour"]!, mi: p["minute"]!, s: p["second"]! };
}

/** Local wall-clock minus UTC, in ms, at the given instant. */
function offsetMs(date: Date, tz: string): number {
  const l = localParts(date, tz);
  return Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant at which the wall clock in `tz` reads this date and time. */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** The next time the wall clock in `tz` reads `hm`, strictly after `now`. */
export function nextLocalTime(now: Date, hm: string, tz: string): Date {
  const l = localParts(now, tz);
  const h = Number(hm.slice(0, 2));
  const m = Number(hm.slice(3, 5));
  const today = zonedToUtc(l.y, l.mo, l.d, h, m, tz);
  if (today > now) return today;
  const tomorrow = new Date(Date.UTC(l.y, l.mo - 1, l.d + 1));
  return zonedToUtc(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), h, m, tz);
}

export interface QuietHours {
  start: string;
  end: string;
}

/** Start inclusive, end exclusive; a window with start later than end runs across midnight. */
export function inQuietHours(now: Date, quiet: QuietHours | null, tz: string): boolean {
  if (!quiet) return false;
  const l = localParts(now, tz);
  const m = l.h * 60 + l.mi;
  const s = minutesOf(quiet.start);
  const e = minutesOf(quiet.end);
  if (s === e) return false;
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/** Now, or, if now is inside quiet hours, the moment they end. */
export function nextAllowed(now: Date, quiet: QuietHours | null, tz: string): Date {
  return inQuietHours(now, quiet, tz) ? nextLocalTime(now, quiet!.end, tz) : now;
}
