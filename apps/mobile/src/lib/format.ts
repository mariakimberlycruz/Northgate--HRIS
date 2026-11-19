// Formatting shared by every screen. Pure functions (no React Native), so they are unit tested with `npm test`.
// Money is never turned into a floating-point number for arithmetic: sums are done in whole centavos with BigInt.

const MANILA = "Asia/Manila";

export const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
};
export const fmtShort = (iso: string): string => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
};
export const fmtRange = (a: string, b: string): string => (a === b ? fmtDate(a) : `${fmtDate(a)} to ${fmtDate(b)}`);
export const fmtInstant = (iso: string | null | undefined): string =>
  iso ? new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: MANILA }).format(new Date(iso)) : "";
const hm24 = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: MANILA });
/** A clock time kept as 24-hour "HH:MM" (a shift's start or end), shown 12-hour: "08:00" → "8:00 AM". */
export const clock12 = (hm: string | null | undefined): string => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hm ?? "");
  if (!m) return hm ?? "";
  const h = Number(m[1]) % 24;
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
};
/** Manila clock time, 12-hour: "8:30 AM", "5:05 PM". */
export const fmtTime = (iso: string): string => {
  const [h = 0, m = 0] = hm24.format(new Date(iso)).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
export const todayIso = (now: Date = new Date()): string => new Intl.DateTimeFormat("en-CA", { timeZone: MANILA }).format(now);
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const isIsoDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const monthRange = (month: string): { from: string; to: string } | null => {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
};

/** "Event stream" style relative stamp: today -> 9:42 AM, yesterday -> Yesterday, older -> Nov 15. */
export const streamStamp = (iso: string, now: Date = new Date()): string => {
  const day = todayIso(new Date(iso));
  const today = todayIso(now);
  if (day === today) return fmtTime(iso);
  if (day === addDays(today, -1)) return "Yesterday";
  return fmtShort(day);
};

export const statusLabel = (s: string): string => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
export const mins = (n: number): string => (n === 0 ? "0" : `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`);
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** Pesos for display from an exact decimal string, grouped with two decimals. */
export const peso = (v: string | null | undefined): string => {
  if (v === null || v === undefined || v === "") return "";
  const neg = v.startsWith("-");
  const [whole = "0", frac = ""] = (neg ? v.slice(1) : v).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}.${(frac + "00").slice(0, 2)}`;
};

/** Exact decimal string -> whole centavos (truncates beyond two places, as the register shows). */
export const toCentavos = (v: string | null | undefined): bigint => {
  if (!v) return 0n;
  const s = v.trim();
  const neg = s.startsWith("-");
  const [w = "0", f = ""] = (neg || s.startsWith("+") ? s.slice(1) : s).split(".");
  if (!/^\d+$/.test(w || "0") || !/^\d*$/.test(f)) return 0n;
  const c = BigInt(w || "0") * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -c : c;
};
export const fromCentavos = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
};
export const sumMoney = (values: Array<string | null | undefined>): string => fromCentavos(values.reduce((n, v) => n + toCentavos(v), 0n));

/** Compact peso figure for a KPI tile: 514300.25 -> ₱514.3k, 1250000 -> ₱1.25M. Display only. */
export const pesoCompact = (v: string): string => {
  const c = toCentavos(v);
  const neg = c < 0n;
  const whole = Number((neg ? -c : c) / 100n);
  const s = whole >= 1_000_000 ? `${(whole / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : whole >= 1000 ? `${(whole / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(whole);
  return `${neg ? "-" : ""}₱${s}`;
};

/** Percent change between two exact decimal strings, one decimal place, e.g. "+2.3%". Null when there is no base. */
export const pctChange = (now: string, before: string | null | undefined): string | null => {
  const b = toCentavos(before);
  if (b === 0n) return null;
  const diff = toCentavos(now) - b;
  const tenths = (diff * 1000n) / (b < 0n ? -b : b);
  const sign = tenths > 0n ? "+" : tenths < 0n ? "-" : "";
  const a = tenths < 0n ? -tenths : tenths;
  return `${sign}${a / 10n}.${a % 10n}%`;
};

export const qs = (p: Record<string, string | number | boolean | null | undefined>): string => {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "") parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join("&")}` : "";
};
