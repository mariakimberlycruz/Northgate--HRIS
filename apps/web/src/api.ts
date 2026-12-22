// The browser's side of the API: one place that holds the session and turns failures into messages a person can read.
// The access token lives in memory only. The refresh token is kept in sessionStorage (cleared when the tab closes) so a reload does not
// sign the person out; it is sent only to /v1/auth/refresh.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface Tokens {
  accessToken: string;
  refreshToken?: string;
  scope?: string;
}

const REFRESH_KEY = "ng.refresh";
let access: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(signedIn: boolean) => void>();

export const onSession = (fn: (signedIn: boolean) => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const announce = (v: boolean) => listeners.forEach((f) => f(v));

const store = {
  get: (): string | null => {
    try {
      return sessionStorage.getItem(REFRESH_KEY);
    } catch {
      return null;
    }
  },
  set: (v: string | null) => {
    try {
      if (v) sessionStorage.setItem(REFRESH_KEY, v);
      else sessionStorage.removeItem(REFRESH_KEY);
    } catch {
      /* private mode: the session simply lasts until reload */
    }
  },
};

async function raw(method: string, path: string, body?: unknown, token?: string | null, idemKey?: string): Promise<Response> {
  return fetch(path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(idemKey ? { "idempotency-key": idemKey } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function fail(res: Response): Promise<never> {
  let code = "error";
  let details: unknown;
  let message = "Something went wrong. Please try again.";
  try {
    const j = (await res.json()) as { code?: string; message?: string; details?: unknown };
    code = j.code ?? code;
    message = j.message ?? message;
    details = j.details;
  } catch {
    /* not JSON */
  }
  if (res.status === 429) message = "Too many requests. Please wait a moment and try again.";
  throw new ApiError(res.status, code, message, details);
}

async function refresh(): Promise<boolean> {
  const token = store.get();
  if (!token) return false;
  refreshing ??= (async () => {
    try {
      const res = await raw("POST", "/v1/auth/refresh", { refreshToken: token });
      if (!res.ok) return false;
      const t = (await res.json()) as Tokens;
      access = t.accessToken;
      if (t.refreshToken) store.set(t.refreshToken);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** True when there is a session to resume (after a reload). */
export async function resume(): Promise<boolean> {
  if (access) return true;
  const ok = await refresh();
  announce(ok);
  return ok;
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // RB-19: one key per action, reused by the retry after a token refresh, so the server does the write once
  const key = method === "GET" ? undefined : crypto.randomUUID();
  let res = await raw(method, path, body, access, key);
  if (res.status === 401 && (await refresh())) res = await raw(method, path, body, access, key);
  if (res.status === 401) {
    access = null;
    store.set(null);
    announce(false);
  }
  if (!res.ok) return fail(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A query string from the parameters that have a value. */
export const qs = (p: Record<string, string | number | boolean | null | undefined>): string => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const t = u.toString();
  return t ? `?${t}` : "";
};

/** Saves text that the screen built (an error report) as a file. */
export function saveText(filename: string, text: string, type = "text/csv"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Fetches a file (a payslip) with the session and hands it to the browser to save. */
export async function download(path: string, filename: string): Promise<void> {
  let res = await raw("GET", path, undefined, access);
  if (res.status === 401 && (await refresh())) res = await raw("GET", path, undefined, access);
  if (!res.ok) return fail(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Sends a body and opens the file that comes back (a document preview) in a new tab; saves it if the browser blocks the tab. */
export async function openPosted(path: string, body: unknown, filename: string): Promise<void> {
  let res = await raw("POST", path, body, access);
  if (res.status === 401 && (await refresh())) res = await raw("POST", path, body, access);
  if (!res.ok) return fail(res);
  const url = URL.createObjectURL(await res.blob());
  const tab = window.open(url, "_blank", "noopener");
  if (!tab) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function acceptTokens(t: Tokens): { needsEnrollment: boolean; needsPasswordChange?: boolean } {
  if (t.scope === "password_change") {
    // signed in with the company's starting password (D239): a short-lived token that may only choose the person's own password
    access = t.accessToken;
    return { needsEnrollment: false, needsPasswordChange: true };
  }
  if (t.scope === "mfa_enrollment") {
    // a short-lived token that may only enrol two-step verification; held in memory, and the person is not "signed in" until they finish
    access = t.accessToken;
    return { needsEnrollment: true };
  }
  access = t.accessToken;
  if (t.refreshToken) store.set(t.refreshToken);
  announce(true);
  return { needsEnrollment: false };
}

export async function login(input: { tenantSlug: string; email: string; password: string; totpCode?: string }): Promise<{ needsEnrollment: boolean; needsPasswordChange?: boolean }> {
  const res = await raw("POST", "/v1/auth/login", { ...input, ...(input.totpCode ? { totpCode: input.totpCode } : {}) });
  if (!res.ok) return fail(res);
  return acceptTokens((await res.json()) as Tokens);
}

export type SsoProvider = "microsoft" | "google";
export interface SignInOptions {
  password: boolean;
  microsoft: boolean;
  google: boolean;
}

/** Which ways a company allows people to sign in (Microsoft, Google, password). Asked once the company is typed. */
export async function signInOptions(tenantSlug: string): Promise<SignInOptions> {
  const res = await raw("GET", `/v1/auth/options?tenant=${encodeURIComponent(tenantSlug.trim())}`);
  if (!res.ok) return fail(res);
  return (await res.json()) as SignInOptions;
}

const SSO_STATE_KEY = "ng.sso.state";

/** Sends the person to Microsoft or Google. The signed state we get back is kept for this tab only, to check it when they return. */
export async function startSso(provider: SsoProvider, tenantSlug: string): Promise<void> {
  const res = await raw("POST", `/v1/auth/sso/${provider}/start`, { tenantSlug: tenantSlug.trim() });
  if (!res.ok) return fail(res);
  const { url, state } = (await res.json()) as { url: string; state: string };
  sessionStorage.setItem(SSO_STATE_KEY, state);
  window.location.assign(url);
}

/** If the address carries a Microsoft / Google answer (?code=…&state=…), the pieces, with the address cleaned so a reload cannot repeat it. */
export function takeSsoReturn(): { code: string; state: string; ok: boolean } | null {
  const q = new URLSearchParams(window.location.search);
  const code = q.get("code");
  const state = q.get("state");
  if (!code || !state) return null;
  const mine = sessionStorage.getItem(SSO_STATE_KEY);
  sessionStorage.removeItem(SSO_STATE_KEY);
  window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  return { code, state, ok: mine === state };
}

export async function completeSso(code: string, state: string): Promise<{ needsEnrollment: boolean; needsPasswordChange?: boolean }> {
  const res = await raw("POST", "/v1/auth/sso/complete", { code, state });
  if (!res.ok) return fail(res);
  return acceptTokens((await res.json()) as Tokens);
}

/** The first sign-in with a starting password (D239): the person's own password replaces it, and the session starts (or two-step enrolment does). */
export async function changeStartingPassword(password: string): Promise<{ needsEnrollment: boolean }> {
  const res = await raw("POST", "/v1/auth/starting-password", { password }, access);
  if (!res.ok) return fail(res);
  const t = (await res.json()) as Tokens;
  access = t.accessToken;
  if (t.scope === "mfa_enrollment") return { needsEnrollment: true };
  if (t.refreshToken) store.set(t.refreshToken);
  announce(true);
  return { needsEnrollment: false };
}

/** Staff accounts must enrol in two-step verification before they can use the system. Step 1: get a key for the authenticator app. */
export async function beginEnrollment(): Promise<{ secret: string; otpauthUri: string }> {
  return request<{ secret: string; otpauthUri: string }>("POST", "/v1/auth/mfa/enroll");
}

let pendingSession: Tokens | null = null;
/** Step 2: prove the app works with a first code. The recovery codes come back once; the session starts when the person has seen them. */
export async function confirmEnrollment(code: string): Promise<string[]> {
  const res = await raw("POST", "/v1/auth/mfa/verify", { code: code.trim() }, access);
  if (!res.ok) return fail(res);
  const t = (await res.json()) as Tokens & { recoveryCodes?: string[] };
  pendingSession = t;
  return t.recoveryCodes ?? [];
}
/** Step 3: the person has saved their recovery codes. */
export function startSession(): void {
  if (!pendingSession) return;
  access = pendingSession.accessToken;
  if (pendingSession.refreshToken) store.set(pendingSession.refreshToken);
  pendingSession = null;
  announce(true);
}

export async function logout(): Promise<void> {
  try {
    if (access) await raw("POST", "/v1/auth/logout", undefined, access);
  } catch {
    /* signing out must never fail */
  }
  access = null;
  pendingSession = null;
  store.set(null);
  announce(false);
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes the screens use
// ---------------------------------------------------------------------------------------------------------------------

export interface Me {
  userId: string;
  email: string | null;
  displayName: string | null;
  roles: string[];
  permissions: string[];
  /** held over the whole company, not only the person's own record */
  broadPermissions?: string[];
  employee: {
    id: string; employeeNo: string; name: string; department: string | null; position: string | null; clocksInOut?: boolean; celebrateBirthday?: boolean;
    /** Overtime paid, taken as offset hours, or the person's choice per request (D270). */
    overtimeHandling?: "paid" | "offset" | "choice";
  } | null;
  isManager: boolean;
}
export interface BalanceLine {
  leaveTypeId: string;
  code: string;
  name: string;
  /** What the amounts are counted in (D270). Older servers send nothing: days. */
  unit?: "days" | "hours";
  /** The company's offset type, earned from overtime (D270). */
  earnedFromOvertime?: boolean;
  /** Whether filing this type takes a file: off, optional or required (D322). Older servers send nothing: off. */
  attachment?: "off" | "optional" | "required";
  /** With "required": the file is needed only above this amount, in the type's unit; null or missing: always (D324). */
  attachmentAfter?: string | null;
  balance: string;
  pending: string;
  available: string;
}
/** A file attached to a leave request (D322). */
export interface LeaveFile {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}
export interface LeaveRequest {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  dayPart: string;
  /** The amount, in the type's unit. */
  days: string;
  unit?: "days" | "hours";
  /** Hours leave filed for part of one day (D270). */
  startTime?: string | null;
  endTime?: string | null;
  reason: string | null;
  attachments?: LeaveFile[];
  /** D338: filed after the leave began, past the type's threshold. */
  filedLate?: boolean;
  lateDays?: number | null;
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  workflowInstanceId: string;
}

/** "1 day", "2.5 days", "1 hour", "3.5 hours": an amount of leave in its own unit (D270). */
export const leaveAmount = (n: number | string, unit: string | undefined): string => {
  const v = Number(n) || 0;
  const s = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
  const word = unit === "hours" ? "hour" : "day";
  return `${s} ${word}${v === 1 ? "" : "s"}`;
};
export interface Task {
  taskId: string;
  instanceId: string;
  definitionKey: string;
  stepKey: string;
  entityType: string;
  entityId: string;
  dueAt: string | null;
}
export interface Announcement {
  id: string;
  title: string;
  body: string;
  publishAt: string;
  /** Who posted it (D197): name and current position. */
  postedBy?: { name: string; position: string | null } | null;
  /** "birthday": posted by the system for someone who opted in (D209); otherwise written by a person. */
  kind?: "manual" | "birthday";
  /** True on the viewer's own birthday greeting (D217): their screen gets fireworks. */
  forMe?: boolean;
}
export interface Notice {
  id: string;
  /** e.g. workflow.task_assigned, announcement.published */
  templateKey?: string;
  title: string;
  body: string;
  /** Ids a client needs to open what the notice is about; newer notices also carry details.action.path (D194). */
  data?: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}
export interface Payslip {
  id: string;
  runId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
}
export interface DirectoryItem {
  id: string;
  name: string;
  position: string | null;
  department: string | null;
  email: string;
  manager: string | null;
}
