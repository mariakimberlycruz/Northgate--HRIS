import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SeatLimitExceededError } from "@northgate/platform-tenant";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-05: adding an employee beyond the seat limit is blocked with a message; existing payroll is unaffected.
// Employees arrive in Block 6, so seats are counted through the ActiveSeatCounter port, faked here.
// Re-verify end to end in Block 6 when the real employee-backed counter is wired.
const fake = { used: 0, async count() { return this.used; } };
let ctx: TestContext;
let T: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext({ seatCounter: fake });
  T = await ctx.newTenant("seat", { seatLimit: 2 });
});
afterAll(() => ctx.close());

describe("AC-05 seat limit", () => {
  it("allows activation while seats remain", async () => {
    fake.used = 1;
    await expect(ctx.services.seats.assertCanActivate(T.tenantId)).resolves.toBeUndefined();
  });

  it("blocks activation beyond the limit with a clear message", async () => {
    fake.used = 2;
    const err = await ctx.services.seats.assertCanActivate(T.tenantId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SeatLimitExceededError);
    expect((err as Error).message).toMatch(/seat limit of 2/i);
  });

  it("blocks a bulk activation that would cross the limit", async () => {
    fake.used = 1;
    await expect(ctx.services.seats.assertCanActivate(T.tenantId, 2)).rejects.toBeInstanceOf(SeatLimitExceededError);
  });

  it("reports usage over the API", async () => {
    fake.used = 2;
    const owner = await ctx.signIn(T, T.owner);
    const res = await ctx.http("GET", "/v1/tenant/seats", { token: owner.accessToken });
    expect(res.body).toEqual({ limit: 2, used: 2, available: 0 });
  });

  it("does not block login accounts or reading existing data when seats are full", async () => {
    fake.used = 2;
    const user = await ctx.addUser(T, "employee");
    const login = await ctx.signIn(T, user);
    expect(login.scope).toBe("full");
    expect((await ctx.http("GET", "/v1/tenant/seats", { token: login.accessToken })).status).toBe(403);
    const owner = await ctx.signIn(T, T.owner);
    expect((await ctx.http("GET", "/v1/users", { token: owner.accessToken })).status).toBe(200);
  });

  it("meters nightly usage into a snapshot, one row per tenant per day", async () => {
    fake.used = 2;
    await ctx.services.seats.meter(T.tenantId);
    fake.used = 1;
    await ctx.services.seats.meter(T.tenantId); // same day: updated, not duplicated
    const rows = (await ctx.admin.query(`SELECT active_seats, seat_limit FROM tenant_seat_snapshot WHERE tenant_id=$1`, [T.tenantId])).rows;
    expect(rows).toEqual([{ active_seats: 1, seat_limit: 2 }]);
  });
});
