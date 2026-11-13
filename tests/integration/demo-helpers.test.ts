import { describe, expect, it } from "vitest";
import { ROLE_SETUP_ATTEMPTS, retryOnConcurrentRoleUpdate } from "./demo-helpers";

// The role-setup retry used by the tests that make throwaway databases. It must retry ONE error only, a fixed small number of times, and then
// give the caller the original error, so that it can never hide a real failure. Fake data only.
const TUPLE = () => new Error("tuple concurrently updated");
const noSleep = async () => undefined;
const counting = (failures: Array<() => unknown>, value = "done") => {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    step: async () => {
      const f = failures[calls++];
      if (f) throw f();
      return value;
    },
  };
};

describe("retryOnConcurrentRoleUpdate", () => {
  it("has a small fixed number of attempts", () => {
    expect(ROLE_SETUP_ATTEMPTS).toBe(6);
  });

  it("runs the step once when it works, and returns its value", async () => {
    const c = counting([]);
    expect(await retryOnConcurrentRoleUpdate(c.step, { sleep: noSleep })).toBe("done");
    expect(c.calls).toBe(1);
  });

  it("tries again when the error is exactly 'tuple concurrently updated', and returns the value once it works", async () => {
    const c = counting([TUPLE, TUPLE]);
    const waits: number[] = [];
    expect(await retryOnConcurrentRoleUpdate(c.step, { sleep: async (ms) => void waits.push(ms) })).toBe("done");
    expect(c.calls).toBe(3);
    expect(waits).toHaveLength(2); // it waited between tries, and not after the last
  });

  it("gives up after exactly the fixed number of attempts and throws THE ORIGINAL error object, not a new one", async () => {
    const errors: Error[] = [];
    const c = { calls: 0 };
    const step = async () => {
      c.calls++;
      const e = TUPLE();
      errors.push(e);
      throw e;
    };
    const thrown = await retryOnConcurrentRoleUpdate(step, { sleep: noSleep }).catch((e) => e);
    expect(c.calls).toBe(ROLE_SETUP_ATTEMPTS);
    expect(thrown).toBe(errors[errors.length - 1]); // the last one, unchanged (same object, same message)
    expect(thrown.message).toBe("tuple concurrently updated");
  });

  it("does NOT retry anything else: other errors are thrown at once, unchanged, after a single attempt, without waiting", async () => {
    const others: Array<[string, () => unknown]> = [
      ["a migration that fails because something already exists", () => new Error('relation "tenant" already exists')],
      ["a role that already exists", () => new Error('role "northgate_app" already exists')],
      ["a deadlock", () => new Error("deadlock detected")],
      ["a permission error", () => new Error("permission denied for table tenant")],
      ["the right words with more after them", () => new Error("tuple concurrently updated while doing something else")],
      ["the right words in another case", () => new Error("Tuple Concurrently Updated")],
      ["something that is not an Error", () => "tuple concurrently updated"],
    ];
    for (const [what, make] of others) {
      const thrown = make();
      let calls = 0;
      let waited = 0;
      const err = await retryOnConcurrentRoleUpdate(async () => { calls++; throw thrown; }, { sleep: async () => void waited++ }).catch((e) => e);
      expect(calls, `${what}: one attempt`).toBe(1);
      expect(waited, `${what}: no waiting`).toBe(0);
      expect(err, `${what}: the same error comes back`).toBe(thrown);
    }
  });

  it("an ordinary error after some collisions is thrown at once too (the retries do not make it retryable)", async () => {
    const real = new Error('relation "tenant" already exists');
    const c = counting([TUPLE, TUPLE, () => real]);
    await expect(retryOnConcurrentRoleUpdate(c.step, { sleep: noSleep })).rejects.toBe(real);
    expect(c.calls).toBe(3);
  });
});
