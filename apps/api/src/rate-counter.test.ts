// RB-07 / RB-16: the sign-in limit is one limit for all API replicas, not one per replica.
import { describe, expect, it } from "vitest";
import { authRateLimiter, MemoryRateCounter, RedisRateCounter, type RateCounter, type RedisLike, type RedisMulti } from "./security.js";

const clock = { now: () => new Date(Date.UTC(2026, 11, 22, 3, 0, 30)) } as never;
const limits = { login: 5, refresh: 60, activate: 10, token: 30, windowSeconds: 60 };

/** A tiny stand-in for Redis: one shared map, INCR and PEXPIRE through MULTI, like ioredis. */
function fakeRedis(): RedisLike & { store: Map<string, number>; down: boolean } {
  const store = new Map<string, number>();
  const self = {
    store,
    down: false,
    multi() {
      const ops: Array<() => [Error | null, unknown]> = [];
      const m: RedisMulti = {
        incr: (k: string) => (ops.push(() => [null, store.set(k, (store.get(k) ?? 0) + 1).get(k)]), m),
        pexpire: () => (ops.push(() => [null, 1]), m),
        exec: async () => {
          if (self.down) throw new Error("ECONNREFUSED");
          return ops.map((f) => f());
        },
      };
      return m;
    },
  };
  return self;
}

async function attempt(limiter: ReturnType<typeof authRateLimiter>): Promise<number> {
  return new Promise((resolve) => {
    let status = 200;
    const res = { status: (n: number) => ((status = n), res), setHeader: () => res, json: () => resolve(status) };
    limiter({ method: "POST", path: "/v1/auth/login", ip: "203.0.113.9", headers: {} }, res as never, () => resolve(200));
  });
}

async function run(counterA: RateCounter, counterB: RateCounter): Promise<number[]> {
  const a = authRateLimiter(limits, clock, counterA);
  const b = authRateLimiter(limits, clock, counterB);
  const out: number[] = [];
  for (let i = 0; i < 4; i++) out.push(await attempt(a), await attempt(b)); // an attacker alternates between two replicas
  return out;
}

describe("shared sign-in rate limit (RB-07, RB-16)", () => {
  it("in-memory counters: two replicas let through twice the limit (the old behaviour)", async () => {
    const r = await run(new MemoryRateCounter(), new MemoryRateCounter());
    expect(r.filter((s) => s === 200)).toHaveLength(8);
  });
  it("Redis counter: the 6th attempt across both replicas is refused with 429", async () => {
    const redis = fakeRedis();
    const r = await run(new RedisRateCounter(redis), new RedisRateCounter(redis));
    expect(r.filter((s) => s === 200)).toHaveLength(5);
    expect(r.slice(5)).toEqual([429, 429, 429]);
  });
  it("Redis down: falls back to counting per replica, reports it, and still limits", async () => {
    const redis = fakeRedis();
    redis.down = true;
    const errors: unknown[] = [];
    const c = new RedisRateCounter(redis, "rl:", (e) => errors.push(e));
    const limiter = authRateLimiter(limits, clock, c);
    const r: number[] = [];
    for (let i = 0; i < 7; i++) r.push(await attempt(limiter));
    expect(r).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(errors.length).toBeGreaterThan(0);
  });
});
