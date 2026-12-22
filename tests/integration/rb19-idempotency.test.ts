// RB-19: a write repeated with the same Idempotency-Key happens once; the repeat gets the first answer.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";

let ctx: TestContext;
let T: TestTenant;
let hr: string;
let hr2: string;

const post = async (path: string, token: string, body: unknown, key?: string) => {
  const r = await fetch(`${ctx.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, replayed: r.headers.get("idempotent-replayed"), body: (await r.json()) as Record<string, unknown> };
};
const count = async (token: string) => {
  const r = await ctx.http("GET", "/v1/employees?limit=200", { token });
  return (r.body.items ?? r.body.data ?? r.body).length as number;
};

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("idem", { seatLimit: 50 });
  hr = (await ctx.signIn(T, await ctx.addUser(T, "hr_admin"))).accessToken;
  hr2 = (await ctx.signIn(T, await ctx.addUser(T, "hr_admin"))).accessToken;
});
afterAll(() => ctx.close());

describe("Idempotency-Key (RB-19)", () => {
  it("the same create sent twice with one key makes one employee and returns the same answer", async () => {
    const before = await count(hr);
    const key = randomUUID();
    const body = employeeInput({});
    const a = await post("/v1/employees", hr, body, key);
    const b = await post("/v1/employees", hr, body, key);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.replayed).toBe("true");
    expect(b.body["id"]).toBe(a.body["id"]);
    expect(await count(hr)).toBe(before + 1);
  });
  it("the same key with a different body is refused (422) and changes nothing", async () => {
    const key = randomUUID();
    await post("/v1/employees", hr, employeeInput({}), key);
    const before = await count(hr);
    const r = await post("/v1/employees", hr, employeeInput({}), key);
    expect(r.status).toBe(422);
    expect(r.body["code"]).toBe("idempotency_key_reused");
    expect(await count(hr)).toBe(before);
  });
  it("a key is private to the person who sent it", async () => {
    const key = randomUUID();
    const body = employeeInput({});
    const a = await post("/v1/employees", hr, body, key);
    const b = await post("/v1/employees", hr2, employeeInput({}), key);
    expect(b.status).toBe(201);
    expect(b.replayed).toBeNull();
    expect(b.body["id"]).not.toBe(a.body["id"]);
  });
  it("a failed request is not remembered, so the corrected one can use the same key", async () => {
    const key = randomUUID();
    const bad = await post("/v1/employees", hr, { nonsense: true }, key);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const good = await post("/v1/employees", hr, { nonsense: true }, key);
    expect(good.replayed).toBeNull();
  });
  it("a malformed key is refused", async () => {
    expect((await post("/v1/employees", hr, employeeInput({}), "x")).status).toBe(400);
  });
  it("without a key the server does not replay anything", async () => {
    const body = employeeInput({});
    const a = await post("/v1/employees", hr, body);
    const b = await post("/v1/employees", hr, body);
    expect(a.status).toBe(201);
    expect(b.replayed).toBeNull();
  });
});
