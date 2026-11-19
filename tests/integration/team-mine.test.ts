import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// D248: "My team" shows the viewer's own reporting line (their reports, and the reports of those reports), even for HR, who may see everyone.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const E = () => ctx.services.employees;
const hire = async (over: Record<string, unknown> = {}) => (await E().create(T.tenantId, S.hr.principal, employeeInput(over))) as Record<string, any>;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("teammine", { seatLimit: 100 });
  S = await staff(ctx, T);
});
afterAll(() => ctx.close());

describe("team=mine", () => {
  it("limits the list and the chart to the reporting line, at every level below, while HR still sees everyone without it", async () => {
    const hrRecord = await hire({ userId: S.hr.user.userId });
    const lead = await hire({ managerEmployeeId: hrRecord["id"] });
    const member = await hire({ managerEmployeeId: lead["id"] });
    const outsider = await hire();

    const all = (await E().list(T.tenantId, S.hr.principal, { limit: 200 })).items.map((x) => x["id"]);
    expect(all).toEqual(expect.arrayContaining([lead["id"], member["id"], outsider["id"]]));

    const mine = (await E().list(T.tenantId, S.hr.principal, { limit: 200, team: "mine" })).items.map((x) => x["id"]).sort();
    expect(mine).toEqual([lead["id"], member["id"]].sort());

    const chart = (await E().orgChart(T.tenantId, S.hr.principal, { team: "mine" })).people.map((x) => x["employeeId"]).sort();
    expect(chart).toEqual([hrRecord["id"], lead["id"], member["id"]].sort());
    expect((await E().orgChart(T.tenantId, S.hr.principal)).people.map((x) => x["employeeId"])).toContain(outsider["id"]);
  });

  it("is empty for someone with no reports or no record, and refuses anything but mine", async () => {
    expect((await E().list(T.tenantId, S.payroll.principal, { limit: 200, team: "mine" })).items).toEqual([]);
    await expect(E().list(T.tenantId, S.hr.principal, { team: "all" })).rejects.toMatchObject({ status: 400 });
    const r = await ctx.http("GET", "/v1/org/chart?team=everyone", { token: (await ctx.signIn(T, S.hr.user)).accessToken });
    expect(r.status).toBe(400);
  });
});
