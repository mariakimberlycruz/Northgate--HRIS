// The browser's side of the API: one place that holds the session and turns failures into messages a person can read.
// The access token lives in memory only. The refresh token is kept in sessionStorage (cleared when the tab closes) so a reload does not
// sign the person out; it is sent only to /v1/auth/refresh.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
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

async function raw(method: string, path: string, body?: unknown, token?: string | null): Promise<Response> {
  return fetch(path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function fail(res: Response): Promise<never> {
  let code = "error";
  let message = "Something went wrong. Please try again.";
  try {
    const j = (await res.json()) as { code?: string; message?: string };
    code = j.code ?? code;
    message = j.message ?? message;
  } catch {
    /* not JSON */
  }
  if (res.status === 429) message = "Too many requests. Please wait a moment and try again.";
  throw new ApiError(res.status, code, message);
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
  let res = await raw(method, path, body, access);
  if (res.status === 401 && (await refresh())) res = await raw(method, path, body, access);
  if (res.status === 401) {
    access = null;
    store.set(null);
    announce(false);
  }
  if (!res.ok) return fail(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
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

export async function login(input: { tenantSlug: string; email: string; password: string; totpCode?: string }): Promise<{ needsEnrollment: boolean }> {
  const res = await raw("POST", "/v1/auth/login", { ...input, ...(input.totpCode ? { totpCode: input.totpCode } : {}) });
  if (!res.ok) return fail(res);
  const t = (await res.json()) as Tokens;
  if (t.scope === "mfa_enrollment") return { needsEnrollment: true };
  access = t.accessToken;
  if (t.refreshToken) store.set(t.refreshToken);
  announce(true);
  return { needsEnrollment: false };
}

export async function logout(): Promise<void> {
  try {
    if (access) await raw("POST", "/v1/auth/logout", undefined, access);
  } catch {
    /* signing out must never fail */
  }
  access = null;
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
  employee: { id: string; employeeNo: string; name: string; department: string | null; position: string | null } | null;
  isManager: boolean;
}
export interface BalanceLine {
  leaveTypeId: string;
  code: string;
  name: string;
  balance: string;
  pending: string;
  available: string;
}
export interface LeaveRequest {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  dayPart: string;
  days: string;
  reason: string | null;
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
  title: string;
  body: string;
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
