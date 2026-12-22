import { createHash } from "node:crypto";
import type { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import { DomainError } from "@northgate/validation";
import { from, of, type Observable } from "rxjs";
import { catchError, mergeMap } from "rxjs/operators";

// RB-19 (Manual v1.8): "Require an idempotency key for operations that must happen once." A client sends `Idempotency-Key: <random>`
// with a POST/PUT/PATCH/DELETE. The first request runs; a repeat with the same key (a double tap, a retry after a dropped connection)
// gets the first answer back and changes nothing. The key is scoped to the company and the signed-in user, so one person's key never
// reaches another person's answer. Runs after the auth guard. Errors are not remembered, so a corrected request can be sent again.

export type IdemState = { state: "new" } | { state: "pending" } | { state: "done"; fingerprint: string; body: unknown } | { state: "mismatch" };

export interface IdempotencyStore {
  /** Claims the key for this request, or reports what is already there. */
  begin(key: string, fingerprint: string, ttlMs: number): Promise<IdemState>;
  finish(key: string, fingerprint: string, body: unknown, ttlMs: number): Promise<void>;
  abandon(key: string): Promise<void>;
}

type Entry = { fp: string; done: boolean; body?: unknown; until: number };

export class MemoryIdempotencyStore implements IdempotencyStore {
  private m = new Map<string, Entry>();
  constructor(private readonly now: () => number = Date.now) {}
  async begin(key: string, fingerprint: string, ttlMs: number): Promise<IdemState> {
    const t = this.now();
    if (this.m.size > 50_000) for (const [k, v] of this.m) if (v.until < t) this.m.delete(k);
    const e = this.m.get(key);
    if (!e || e.until < t) {
      this.m.set(key, { fp: fingerprint, done: false, until: t + ttlMs });
      return { state: "new" };
    }
    return toState(e, fingerprint);
  }
  async finish(key: string, fingerprint: string, body: unknown, ttlMs: number): Promise<void> {
    this.m.set(key, { fp: fingerprint, done: true, body, until: this.now() + ttlMs });
  }
  async abandon(key: string): Promise<void> {
    this.m.delete(key);
  }
}

function toState(e: { fp: string; done: boolean; body?: unknown }, fingerprint: string): IdemState {
  if (e.fp !== fingerprint) return { state: "mismatch" };
  return e.done ? { state: "done", fingerprint: e.fp, body: e.body } : { state: "pending" };
}

/** The part of an ioredis client this needs. */
export interface RedisKv {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<"OK" | null>;
  set(key: string, value: string, px: "PX", ms: number): Promise<"OK" | null>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
}

/** Shared by every API replica. */
export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(private readonly redis: RedisKv, private readonly prefix = "idem:") {}
  async begin(key: string, fingerprint: string, ttlMs: number): Promise<IdemState> {
    const k = this.prefix + key;
    if ((await this.redis.set(k, JSON.stringify({ fp: fingerprint, done: false }), "PX", ttlMs, "NX")) === "OK") return { state: "new" };
    const raw = await this.redis.get(k);
    if (!raw) return this.begin(key, fingerprint, ttlMs); // expired between the two calls
    return toState(JSON.parse(raw) as Entry, fingerprint);
  }
  async finish(key: string, fingerprint: string, body: unknown, ttlMs: number): Promise<void> {
    await this.redis.set(this.prefix + key, JSON.stringify({ fp: fingerprint, done: true, body }), "PX", ttlMs);
  }
  async abandon(key: string): Promise<void> {
    await this.redis.del(this.prefix + key);
  }
}

const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const TTL_MS = 24 * 60 * 60 * 1000;
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type Req = { method: string; originalUrl?: string; url: string; headers: Record<string, string | string[] | undefined>; body?: unknown; auth?: { claims: { tenantId?: unknown }; principal: { userId?: string } } };
type Res = { setHeader(k: string, v: string): unknown; headersSent?: boolean };

export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly store: IdempotencyStore) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<Req>();
    const res = http.getResponse<Res>();
    const header = req.headers["idempotency-key"];
    if (!WRITES.has(req.method) || header === undefined) return next.handle();
    const key = Array.isArray(header) ? header[0] ?? "" : header;
    if (!KEY.test(key)) throw new DomainError(400, "idempotency_key_invalid", "Idempotency-Key must be 8 to 128 letters, digits, - or _.");
    // without a signed-in person there is nothing to scope the key to; the request runs normally
    if (!req.auth) return next.handle();
    const scope = `${String(req.auth.claims.tenantId ?? "-")}:${req.auth.principal.userId ?? "-"}:${key}`;
    const fingerprint = createHash("sha256").update(`${req.method} ${req.originalUrl ?? req.url}\n${JSON.stringify(req.body ?? null)}`).digest("hex");

    return from(this.store.begin(scope, fingerprint, TTL_MS)).pipe(
      mergeMap((s) => {
        if (s.state === "mismatch") throw new DomainError(422, "idempotency_key_reused", "This Idempotency-Key was already used for a different request.");
        if (s.state === "pending") throw new DomainError(409, "idempotency_in_progress", "The same request is still being processed. Please wait.");
        if (s.state === "done") {
          res.setHeader("Idempotent-Replayed", "true");
          return of(s.body);
        }
        return next.handle().pipe(
          mergeMap((body) =>
            from(
              // a handler that wrote the response itself (a file) is not remembered; the key is released
              (res.headersSent || body === undefined ? this.store.abandon(scope) : this.store.finish(scope, fingerprint, body, TTL_MS)).then(() => body),
            ),
          ),
          catchError((err: unknown) => from(this.store.abandon(scope).then(() => Promise.reject(err)))),
        );
      }),
    );
  }
}
