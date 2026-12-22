// The app's side of the API, the same contract as apps/web/src/api.ts. The access token lives in memory only.
// iOS and Android: the refresh token is kept in the device keychain / keystore (expo-secure-store, "this device only"), and is read only
// after the biometric unlock when that is switched on.
// Web (the same app built with Expo for the browser): exactly like apps/web — the refresh token is in sessionStorage (cleared when the tab
// closes), other preferences in localStorage, and the API is on the page's own origin (a reverse proxy forwards /v1), so no CORS.
// The refresh token is sent only to /v1/auth/refresh.
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import { Directory, File, Paths } from "expo-file-system";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { checkServerUrl, defaultServer } from "./server-url";

const WEB = Platform.OS === "web";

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

const KEY = { refresh: "ng.refresh", server: "ng.server", company: "ng.company", biometric: "ng.biometric", theme: "ng.theme" } as const;
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const webStore = (k: keyof typeof KEY): Storage | null => {
  try {
    return k === "refresh" ? globalThis.sessionStorage : globalThis.localStorage;
  } catch {
    return null;
  }
};

export const prefs = {
  get: async (k: keyof typeof KEY): Promise<string | null> => {
    try {
      if (WEB) return webStore(k)?.getItem(KEY[k]) ?? null;
      return await SecureStore.getItemAsync(KEY[k], OPTS);
    } catch {
      return null;
    }
  },
  set: async (k: keyof typeof KEY, v: string | null): Promise<void> => {
    try {
      if (WEB) {
        const st = webStore(k);
        if (v === null) st?.removeItem(KEY[k]);
        else st?.setItem(KEY[k], v);
        return;
      }
      if (v === null) await SecureStore.deleteItemAsync(KEY[k], OPTS);
      else await SecureStore.setItemAsync(KEY[k], v, OPTS);
    } catch {
      /* the session simply lasts until the app is closed */
    }
  },
};

// On the web the default is the page's own origin ("" = relative /v1/... paths). On a phone it is EXPO_PUBLIC_API_URL at build time, else
// extra.apiUrl from app.json; a release build accepts only https:// (RB-09/10/11, see server-url.ts).
const DEV = typeof __DEV__ !== "undefined" && __DEV__;
const DEFAULT_SERVER = WEB ? "" : defaultServer(process.env["EXPO_PUBLIC_API_URL"], (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl, DEV);
let server = DEFAULT_SERVER;
export const getServer = () => server || (WEB && typeof location !== "undefined" ? location.origin : server);
export async function loadServer(): Promise<string> {
  const stored = await prefs.get("server");
  // a value saved by an older or development build that this build may not use (plain http) is dropped
  server = stored && (WEB || checkServerUrl(stored, DEV).ok) ? stored : DEFAULT_SERVER;
  return server;
}
export async function setServer(url: string): Promise<void> {
  if (!WEB && url.trim()) {
    const c = checkServerUrl(url, DEV);
    if (!c.ok) throw new ApiError(0, "server_address", c.reason);
  }
  server = url.trim().replace(/\/+$/, "") || DEFAULT_SERVER;
  if (WEB && typeof location !== "undefined" && server === location.origin) server = "";
  await prefs.set("server", server);
}

let access: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(signedIn: boolean) => void>();
export const onSession = (fn: (signedIn: boolean) => void): (() => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const announce = (v: boolean) => listeners.forEach((f) => f(v));

async function raw(method: string, path: string, body?: unknown, token?: string | null, idemKey?: string): Promise<Response> {
  return fetch(`${server}${path}`, {
    method,
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(idemKey ? { "idempotency-key": idemKey } : {}) },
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

const network = (e: unknown): never => {
  if (e instanceof ApiError) throw e;
  throw new ApiError(0, "network", `Cannot reach the server at ${getServer()}. Check the server address and your connection.`);
};

async function refresh(): Promise<boolean> {
  const token = await prefs.get("refresh");
  if (!token) return false;
  refreshing ??= (async () => {
    try {
      const res = await raw("POST", "/v1/auth/refresh", { refreshToken: token });
      if (!res.ok) return false;
      const t = (await res.json()) as Tokens;
      access = t.accessToken;
      if (t.refreshToken) await prefs.set("refresh", t.refreshToken);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export const hasStoredSession = async (): Promise<boolean> => !!(await prefs.get("refresh"));

/** True when there is a session to resume (after the app was closed). */
export async function resume(): Promise<boolean> {
  if (access) return true;
  const ok = await refresh();
  announce(ok);
  return ok;
}

/** Forget the in-memory token (the app went to the background with biometric lock on); the keychain copy stays. */
export function dropAccess(): void {
  access = null;
}

// RB-19: a random key per action (only unique per person is needed; the server scopes it to the signed-in user)
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

async function authed(method: string, path: string, body?: unknown): Promise<Response> {
  // one key per action, reused by the retry after a token refresh, so the server does the write once
  const key = method === "GET" ? undefined : newKey();
  let res = await raw(method, path, body, access, key).catch(network);
  if (res.status === 401 && (await refresh())) res = await raw(method, path, body, access, key).catch(network);
  if (res.status === 401) {
    access = null;
    await prefs.set("refresh", null);
    announce(false);
  }
  return res;
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await authed(method, path, body);
  if (!res.ok) return fail(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Is the API up? (the "api" dot in the header) */
export async function health(): Promise<boolean> {
  try {
    const res = await fetch(`${server}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

const safeName = (n: string) => n.replace(/[^A-Za-z0-9._-]+/g, "_");

// RB-22 / RB-50: payslips and exports are written to their own cache folder, which is emptied when the app starts and when the person
// signs out, so a copy of a payslip does not stay on the phone after it was shared or saved.
const exportsDir = () => new Directory(Paths.cache, "exports");
function exportFile(filename: string): File {
  const dir = exportsDir();
  if (!dir.exists) dir.create();
  const file = new File(dir, safeName(filename));
  if (file.exists) file.delete();
  file.create();
  return file;
}
/** Deletes every payslip or export this app left in its cache. Never throws. */
export function clearExports(): void {
  if (WEB) return;
  try {
    const dir = exportsDir();
    if (dir.exists) dir.delete();
  } catch {
    /* best effort */
  }
}

/** Fetches a file (a payslip, an export) with the session, saves it in the app's cache and opens the share sheet to save or open it. */
export async function download(path: string, filename: string): Promise<void> {
  const res = await authed("GET", path);
  if (!res.ok) return fail(res);
  if (WEB) return webSave(await res.blob(), filename);
  const file = exportFile(filename);
  await file.write(new Uint8Array(await res.arrayBuffer()));
  await share(file.uri, res.headers.get("content-type") ?? undefined);
}

/** Saves text the screen built (an error report, recovery codes, an export) as a file and opens the share sheet. */
export async function saveText(filename: string, text: string, type = "text/csv"): Promise<void> {
  if (WEB) return webSave(new Blob([text], { type }), filename);
  const file = exportFile(filename);
  await file.write(text);
  await share(file.uri, type);
}

/** In the browser a file is saved through the browser's own download. */
function webSave(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName(filename);
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** The content of a file chosen with expo-document-picker, as base64 or text, on a phone or in the browser. */
export async function readPicked(asset: { uri: string; file?: Blob }, as: "base64" | "text"): Promise<string> {
  if (WEB) {
    const blob = asset.file ?? (await (await fetch(asset.uri)).blob());
    if (as === "text") return blob.text();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const f = new File(asset.uri);
  return as === "text" ? f.text() : f.base64();
}

async function share(uri: string, mimeType?: string): Promise<void> {
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, mimeType ? { mimeType } : {});
  else throw new ApiError(0, "share", "This device cannot share files.");
}

async function acceptTokens(t: Tokens): Promise<{ needsEnrollment: boolean; needsPasswordChange?: boolean }> {
  access = t.accessToken;
  // signed in with the company's starting password (D239): a short-lived token that may only choose the person's own password
  if (t.scope === "password_change") return { needsEnrollment: false, needsPasswordChange: true };
  if (t.scope === "mfa_enrollment") return { needsEnrollment: true };
  if (t.refreshToken) await prefs.set("refresh", t.refreshToken);
  announce(true);
  return { needsEnrollment: false };
}

export async function login(input: { tenantSlug: string; email: string; password: string; totpCode?: string }): Promise<{ needsEnrollment: boolean; needsPasswordChange?: boolean }> {
  const res = await raw("POST", "/v1/auth/login", { tenantSlug: input.tenantSlug, email: input.email, password: input.password, ...(input.totpCode ? { totpCode: input.totpCode } : {}) }).catch(network);
  if (!res.ok) return fail(res);
  return acceptTokens((await res.json()) as Tokens);
}

// ---- Sign in with Microsoft or Google (D324). The phone opens the provider in the browser; the provider returns to an address on the API,
// which hands the answer back to this app by its link (northgate://sso). Finishing needs a secret the app was given at the start, so another
// app that caught the link cannot sign in with it.
export type SsoProvider = "microsoft" | "google";
export interface SignInOptions {
  password: boolean;
  microsoft: boolean;
  google: boolean;
}
export const SSO_LINK_PREFIX = "northgate://sso";

export async function signInOptions(tenantSlug: string): Promise<SignInOptions> {
  const res = await raw("GET", `/v1/auth/options?app=1&tenant=${encodeURIComponent(tenantSlug.trim())}`).catch(network);
  if (!res.ok) return fail(res);
  return (await res.json()) as SignInOptions;
}

let pendingSso: { state: string; verifier: string } | null = null;

/** The address to open in the browser. The state and secret stay here until the app is opened again by the return link. */
export async function startSso(provider: SsoProvider, tenantSlug: string): Promise<string> {
  const res = await raw("POST", `/v1/auth/sso/${provider}/start`, { tenantSlug: tenantSlug.trim(), app: true }).catch(network);
  if (!res.ok) return fail(res);
  const b = (await res.json()) as { url: string; state: string; verifier: string };
  pendingSso = { state: b.state, verifier: b.verifier };
  return b.url;
}

/** The app was opened by northgate://sso?...: finish the sign-in. Null: that link is not an answer we are waiting for. */
export async function finishSso(link: string): Promise<{ needsEnrollment: boolean; needsPasswordChange?: boolean } | null> {
  if (!link.startsWith(SSO_LINK_PREFIX)) return null;
  const q = new URLSearchParams(link.includes("?") ? link.slice(link.indexOf("?") + 1) : "");
  const pending = pendingSso;
  pendingSso = null;
  if (!pending) return null;
  if (q.get("error")) throw new ApiError(401, "sso_cancelled", "The sign-in was cancelled or refused by the provider.");
  const code = q.get("code");
  if (!code || q.get("state") !== pending.state) throw new ApiError(400, "sso_state_invalid", "The sign-in did not start in this app. Please try again.");
  const res = await raw("POST", "/v1/auth/sso/complete", { code, state: pending.state, appVerifier: pending.verifier }).catch(network);
  if (!res.ok) return fail(res);
  return acceptTokens((await res.json()) as Tokens);
}

/** The first sign-in with a starting password (D239): the person's own password replaces it, and the session starts (or two-step set-up does). */
export async function changeStartingPassword(password: string): Promise<{ needsEnrollment: boolean }> {
  const res = await raw("POST", "/v1/auth/starting-password", { password }, access).catch(network);
  if (!res.ok) return fail(res);
  const t = (await res.json()) as Tokens;
  access = t.accessToken;
  if (t.scope === "mfa_enrollment") return { needsEnrollment: true };
  if (t.refreshToken) await prefs.set("refresh", t.refreshToken);
  announce(true);
  return { needsEnrollment: false };
}

export async function beginEnrollment(): Promise<{ secret: string; otpauthUri: string }> {
  return request<{ secret: string; otpauthUri: string }>("POST", "/v1/auth/mfa/enroll");
}

let pendingSession: Tokens | null = null;
export async function confirmEnrollment(code: string): Promise<string[]> {
  const res = await raw("POST", "/v1/auth/mfa/verify", { code: code.trim() }, access).catch(network);
  if (!res.ok) return fail(res);
  const t = (await res.json()) as Tokens & { recoveryCodes?: string[] };
  pendingSession = t;
  return t.recoveryCodes ?? [];
}
export async function startSession(): Promise<void> {
  if (!pendingSession) return;
  access = pendingSession.accessToken;
  if (pendingSession.refreshToken) await prefs.set("refresh", pendingSession.refreshToken);
  pendingSession = null;
  announce(true);
}

export async function activate(input: { tenantSlug: string; token: string; password: string }): Promise<void> {
  const res = await raw("POST", "/v1/auth/activate", input).catch(network);
  if (!res.ok) return fail(res);
}

export async function logout(): Promise<void> {
  try {
    if (access) await raw("POST", "/v1/auth/logout", undefined, access);
  } catch {
    /* signing out must never fail */
  }
  access = null;
  pendingSession = null;
  clearExports();
  await prefs.set("refresh", null);
  announce(false);
}

export const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

// ---------------------------------------------------------------------------------------------------------------------
// Shapes the screens share
// ---------------------------------------------------------------------------------------------------------------------

export type { Me } from "./access";

/** "1 day", "2.5 days", "1 hour", "20 hours": an amount of leave in its own unit (D270, same as the website). */
export const leaveAmount = (n: number | string, unit: string | undefined): string => {
  const v = Number(n) || 0;
  const s = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
  return `${s} ${unit === "hours" ? "hour" : "day"}${v === 1 ? "" : "s"}`;
};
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
  /** With "required": the file is needed only above this amount, in the type's unit; null or missing: always (D323). */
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
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  workflowInstanceId: string;
}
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
}
export interface Notice {
  id: string;
  /** e.g. workflow.task_assigned, announcement.published */
  templateKey?: string;
  title: string;
  body: string;
  /** Ids to open what the notice is about; newer notices also carry details.action.path (D194). */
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
export interface Overtime {
  id: string;
  workflowInstanceId?: string | null;
  employeeId: string;
  workDate: string;
  minutes: number;
  /** Paid, or added to offset hours (D270). */
  creditAs?: "pay" | "offset";
  reason: string | null;
  status: string;
}
export interface Correction {
  id: string;
  workflowInstanceId?: string | null;
  employeeId: string;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
}
export interface Run {
  id: string;
  payGroupId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: string;
  preparedBy: string;
  computedBy: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  postedAt: string | null;
  voidReason: string | null;
  reviewComment: string | null;
  counts: { employees: number; computed: number; errors: number; excluded: number; flagged: number };
}
export interface PayGroup {
  id: string;
  code: string;
  name: string;
  frequency: string;
  hoursPerDay?: string;
  active?: boolean;
}
export interface RunEmployee {
  id: string;
  employeeId: string;
  status: string;
  gross: string;
  totalDeductions: string;
  net: string;
  employerCost: string;
  error: string | null;
  exclusionReason: string | null;
  reviewFlags: Array<Record<string, unknown>>;
}
