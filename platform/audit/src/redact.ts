// RB-18 / RB-50 (Manual v1.8): what goes to stdout ends up in the log store (Log Analytics / CloudWatch), which more people can read than
// the database. Every operational log line goes through redactLog first. It removes secrets and personal data that can hide inside error
// messages (a Postgres "Key (email)=(...)" detail, a connection string, a bearer token) and blanks fields whose NAME says they are sensitive.

const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|otp|totp|mfa[-_]?code|tin|sss|philhealth|pag[-_]?ibig|hdmf|gov(ernment)?[-_]?id|bank|account[-_]?(no|number)|salary|basic[-_]?pay|gross|net[-_]?pay|amount|birth|address|phone|mobile/i;

const RULES: Array<[RegExp, string]> = [
  // connection strings and URLs with credentials: scheme://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1[REDACTED]@"],
  // bearer / basic tokens
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "[REDACTED_JWT]"],
  // Postgres constraint details: Key (col)=(value) and "Failing row contains (...)"
  [/\bKey \(([^)]*)\)=\((?:[^()]|\([^)]*\))*\)/g, "Key ($1)=([REDACTED])"],
  [/Failing row contains \((?:[^()]|\([^)]*\))*\)/g, "Failing row contains ([REDACTED])"],
  // e-mail addresses
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
  // Philippine government numbers as usually written (SSS 34-1234567-8, TIN 123-456-789-000, PhilHealth 12-345678901-2, Pag-IBIG 1234-5678-9012)
  [/\b\d{2}-\d{7}-\d\b|\b\d{3}-\d{3}-\d{3}(-\d{3,5})?\b|\b\d{2}-\d{9}-\d\b|\b\d{4}-\d{4}-\d{4}\b/g, "[REDACTED_ID]"],
  // long digit runs (bank accounts, card-like numbers, unformatted IDs)
  [/\b\d{10,19}\b/g, "[REDACTED_NUMBER]"],
];

/** Redacts one string. */
export function redactText(s: string): string {
  let out = s;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

/** Redacts any value: strings are cleaned, fields with a sensitive name are blanked, nested objects and arrays are walked (to depth 6). */
export function redactLog(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return "[TRUNCATED]";
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
  if (Array.isArray(value)) return value.map((v) => redactLog(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) && v !== null && v !== undefined && typeof v !== "boolean" && typeof v !== "number" ? "[REDACTED]" : redactLog(v, depth + 1);
  }
  return out;
}

/** One JSON log line, redacted. */
export function logLine(fields: Record<string, unknown>): string {
  return JSON.stringify(redactLog(fields));
}
