import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { platformSetup, type PlatformSetup } from "./rules-helpers";
import { staff } from "./hr-helpers";
import { loadManifest } from "../golden/ph/pack";

// "Get latest holidays": the Philippine national calendar comes from the Country Pack (built from the proclamations in inputs/holidays),
// is added without overwriting anything, respects a holiday HR removed, and can be added to or removed by hand afterwards.
let ctx: TestContext;
let P: PlatformSetup;
let T: TestTenant;
let hr: string;
let emp: string;
const api = (method: string, path: string, token: string, body?: unknown) => ctx.http(method, path, { token, ...(body !== undefined ? { body } : {}) });

beforeAll(async () => {
  ctx = await createTestContext();
  P = await platformSetup(ctx);
  T = await ctx.newTenant("holsync");
  const S = await staff(ctx, T);
  hr = (await ctx.signIn(T, { email: S.hr.user.email, password: PASSWORD })).accessToken;
  const u = await ctx.addUser(T, "employee");
  emp = (await ctx.signIn(T, { email: u.email, password: PASSWORD })).accessToken;
});
afterAll(() => ctx.close());

describe("Get latest holidays", () => {
  it("says so plainly when no calendar is loaded for the tenant yet", async () => {
    const r = await api("POST", "/v1/leave/holidays/sync", hr, { year: 2026 });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("no_calendar");
  });

  it("adds the 2026 calendar from the Country Pack, named and typed; only HR may; never overwrites; keeps a removal removed", async () => {
    await ctx.services.countryPacks.install(T.tenantId, P.admin1.principal, loadManifest());
    await ctx.services.countryPacks.publish(T.tenantId, P.admin2.principal, "ph", "v1");

    expect((await api("POST", "/v1/leave/holidays/sync", emp, { year: 2026 })).status).toBe(403);
    expect((await api("POST", "/v1/leave/holidays/sync", hr, { year: "2026" })).status).toBe(400);

    // HR already has one of them under their own name: it must stay as it is.
    expect((await api("POST", "/v1/leave/holidays", hr, { date: "2026-12-25", name: "Our Christmas", dayType: "regular_holiday" })).status).toBe(201);

    const first = await api("POST", "/v1/leave/holidays/sync", hr, { year: 2026 });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ year: 2026, added: 20, alreadyThere: 1, keptRemoved: 0 });
    const list = (await api("GET", "/v1/leave/holidays?year=2026", hr)).body.items as Array<{ id: string; date: string; name: string; dayType: string }>;
    expect(list).toHaveLength(21);
    expect(list.find((h) => h.date === "2026-12-25")!.name).toBe("Our Christmas");
    expect(list.find((h) => h.date === "2026-06-12")).toMatchObject({ name: "Independence Day", dayType: "regular_holiday" });
    expect(list.find((h) => h.date === "2026-02-25")).toMatchObject({ dayType: "special_working" });
    expect(list.find((h) => h.date === "2026-04-04")).toMatchObject({ name: "Black Saturday", dayType: "special_nonworking" });

    // Pressing it again changes nothing.
    expect((await api("POST", "/v1/leave/holidays/sync", hr, { year: 2026 })).body).toMatchObject({ added: 0, alreadyThere: 21 });

    // HR removes one on purpose; the next "get latest" does not bring it back. A holiday can still be added by hand.
    const labor = list.find((h) => h.date === "2026-05-01")!;
    expect((await api("DELETE", `/v1/leave/holidays/${labor.id}`, hr)).status).toBe(204);
    expect((await api("POST", "/v1/leave/holidays/sync", hr, { year: 2026 })).body).toMatchObject({ added: 0, alreadyThere: 20, keptRemoved: 1 });
    expect(((await api("GET", "/v1/leave/holidays?year=2026", hr)).body.items as unknown[]).length).toBe(20);
    expect((await api("POST", "/v1/leave/holidays", hr, { date: "2026-05-01", name: "Labor Day", dayType: "regular_holiday" })).status).toBe(201);
  });

  it("2027 is there too, and a year with no proclamation yet is refused with a clear message", async () => {
    expect((await api("POST", "/v1/leave/holidays/sync", hr, { year: 2027 })).body).toMatchObject({ year: 2027, added: 19 });
    const r = await api("POST", "/v1/leave/holidays/sync", hr, { year: 2028 });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("no_calendar");
  });
});
