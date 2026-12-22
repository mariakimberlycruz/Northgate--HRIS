import type { Clock } from "@northgate/platform-db";
import type { IdempotencyStore } from "./idempotency.js";

// The HTTP edge's own defences, in front of every route (BRS 7.5): security headers, request-size limits, and rate limits on the
// endpoints anyone can call without signing in. Written as plain middleware so it runs before the body is read.

type Req = { method: string; path: string; ip?: string; headers: Record<string, string | string[] | undefined> };
type Res = { status(n: number): Res; setHeader(k: string, v: string | number): unknown; json(b: unknown): unknown };
type Next = () => void;

export interface AuthRateLimits {
  /** Requests per address per window for each group. */
  login: number;
  refresh: number;
  activate: number;
  token: number;
  windowSeconds: number;
}
/** Used in production unless the environment says otherwise. Per address, per minute. */
export const DEFAULT_AUTH_LIMITS: AuthRateLimits = { login: 20, refresh: 60, activate: 10, token: 30, windowSeconds: 60 };

export interface HttpOptions {
  /** Rate limits on the unauthenticated endpoints. Off when not given (tests turn it on). */
  authRateLimit?: AuthRateLimits;
  /** How many reverse proxies sit in front, so the client address is read from X-Forwarded-For correctly. 0 = none. */
  trustProxyHops?: number;
  /** Where the rate-limit counts live. Default: this process's memory. Production with several API replicas: Redis (RB-07, RB-16). */
  rateCounter?: RateCounter;
  /** Where Idempotency-Key answers are kept (RB-19). Default: this process's memory. Production: Redis, shared by all replicas. */
  idempotencyStore?: IdempotencyStore;
  /** RB-06: host names the API answers to; empty = any. */
  allowedHosts?: string[];
}

/** Counts hits on a key within a window; returns the count after this hit. Shared by every API replica when backed by Redis. */
export interface RateCounter {
  hit(key: string, windowMs: number, now: number): Promise<number>;
}

/** One process only: with two replicas an attacker gets twice the limit. Used in development and as the fallback when Redis is down. */
export class MemoryRateCounter implements RateCounter {
  private windows = new Map<string, { start: number; count: number }>();
  async hit(key: string, windowMs: number, now: number): Promise<number> {
    const start = now - (now % windowMs);
    const w = this.windows.get(key);
    if (this.windows.size > 20_000) for (const [k, v] of this.windows) if (v.start !== start) this.windows.delete(k);
    if (!w || w.start !== start) {
      this.windows.set(key, { start, count: 1 });
      return 1;
    }
    return ++w.count;
  }
}

/** The part of an ioredis client this needs (kept small so the API does not depend on a Redis SDK type here). */
export interface RedisMulti {
  incr(k: string): RedisMulti;
  pexpire(k: string, ms: number): RedisMulti;
  exec(): Promise<Array<[Error | null, unknown]> | null>;
}
export interface RedisLike {
  multi(): RedisMulti;
}

/**
 * Shared across replicas (RB-07 step on rate limits, RB-16 throttling): INCR on a key named after the window, which expires with it.
 * If Redis cannot be reached the count falls back to this process's memory, so sign-in keeps working and is still limited per replica.
 */
export class RedisRateCounter implements RateCounter {
  private fallback = new MemoryRateCounter();
  constructor(private readonly redis: RedisLike, private readonly prefix = "rl:auth:", private readonly onError: (e: unknown) => void = () => {}) {}
  async hit(key: string, windowMs: number, now: number): Promise<number> {
    const start = now - (now % windowMs);
    const k = `${this.prefix}${key}|${start}`;
    try {
      const r = await this.redis.multi().incr(k).pexpire(k, windowMs + 1000).exec();
      const n = Number(r?.[0]?.[1]);
      if (r?.[0]?.[0] || !Number.isFinite(n)) throw r?.[0]?.[0] ?? new Error("bad redis reply");
      return n;
    } catch (e) {
      this.onError(e);
      return this.fallback.hit(key, windowMs, now);
    }
  }
}

export const securityHeaders = (_req: Req, res: Res, next: Next): void => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
  next();
};

/**
 * RB-06 (trusted hosts): answers only requests addressed to our own host names, so a forged Host header cannot make the API build links
 * or cache entries for someone else's domain. /health stays open for the platform's probes. An empty list switches the check off (dev).
 */
export function hostAllowList(hosts: string[]): (req: Req & { hostname?: string }, res: Res, next: Next) => void {
  const allowed = new Set(hosts.map((h) => h.toLowerCase()));
  return (req, res, next) => {
    if (allowed.size === 0 || req.path === "/health") return next();
    const host = (req.hostname ?? "").toLowerCase();
    if (!allowed.has(host)) {
      res.status(421).json({ code: "misdirected_request", message: "This server does not answer for that host name." });
      return;
    }
    next();
  };
}

const MB = 1024 * 1024;
/** The only endpoints that take file or import-sized bodies. Everything else is small. */
const LARGE = /^\/v1\/(employees\/[^/]+\/documents|documents\/[^/]+\/versions|employees\/import|attendance\/punches\/import|payroll\/parallel-imports|leave\/requests|rules\/sources)\/?$/;
const PUBLIC = /^\/v1\/(auth|oauth)\//;

export const bodyLimitFor = (path: string): number => (LARGE.test(path) ? 16 * MB : PUBLIC.test(path) ? 16 * 1024 : MB);

/**
 * Refuses a request whose body is bigger than its route allows, before anything reads it. A body that does not say how long it is
 * (chunked) is refused outside the large routes, so the limit cannot be dodged by leaving the length out.
 */
export const bodyLimits = (req: Req, res: Res, next: Next): void => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const limit = bodyLimitFor(req.path);
  const len = req.headers["content-length"];
  const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked");
  if (typeof len === "string" && Number(len) > limit) {
    res.status(413).json({ code: "payload_too_large", message: "The request is too large." });
    return;
  }
  if (chunked && limit < 16 * MB) {
    res.status(411).json({ code: "length_required", message: "The request must say how long it is." });
    return;
  }
  next();
};

const GROUPS: Array<[RegExp, keyof Omit<AuthRateLimits, "windowSeconds">]> = [
  [/^\/v1\/auth\/(login|mfa\/verify|sso\/complete|sso\/(microsoft|google)\/start)\/?$/, "login"],
  [/^\/v1\/auth\/refresh\/?$/, "refresh"],
  [/^\/v1\/auth\/activate\/?$/, "activate"],
  [/^\/v1\/oauth\/token\/?$/, "token"],
];

/** A fixed window per address and endpoint group. In memory: with several API replicas each counts for itself. */
export function authRateLimiter(limits: AuthRateLimits, clock: Clock, counter: RateCounter = new MemoryRateCounter()): (req: Req, res: Res, next: Next) => void {
  return (req, res, next) => {
    if (req.method !== "POST") return next();
    const group = GROUPS.find(([re]) => re.test(req.path))?.[1];
    if (!group) return next();
    const now = clock.now().getTime();
    const span = limits.windowSeconds * 1000;
    const start = now - (now % span);
    const key = `${group}|${req.ip ?? "unknown"}`;
    void counter.hit(key, span, now).then((count) => {
      if (count > limits[group]) {
        res.setHeader("Retry-After", Math.max(1, Math.ceil((start + span - now) / 1000)));
        res.status(429).json({ code: "rate_limited", message: "Too many attempts. Please wait a moment and try again." });
        return;
      }
      next();
    });
  };
}

const hasNul = (v: unknown, depth = 0): boolean => {
  if (typeof v === "string") return v.includes("\u0000");
  if (depth > 20 || v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => hasNul(x, depth + 1));
  return Object.entries(v as Record<string, unknown>).some(([k, x]) => k.includes("\u0000") || hasNul(x, depth + 1));
};

/** A NUL character cannot be stored in text columns and used to turn into a 500. Refused as bad input, in the address or the body. */
export const rejectNulBytes = (req: Req & { url?: string; body?: unknown }, res: Res, next: Next): void => {
  if (/%00/i.test(req.url ?? "") || hasNul(req.body)) {
    res.status(400).json({ code: "invalid_input", message: "The request contains characters that are not allowed." });
    return;
  }
  next();
};
