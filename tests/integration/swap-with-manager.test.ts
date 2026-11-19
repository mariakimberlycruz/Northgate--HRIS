import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";

// D247: a person and their manager change places in one step. G is the top; M reports to G; X and Y report to M; Z reports to X.
// After X swaps with M: X reports to G and has Y; M reports to X and has Z; with positions swapped, X holds M's one-person position.
// All in one transaction, every change in each person's history. Made-up people.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
const ids: Record<string, string> = {};
let P_DBA: string;
let P_ASST: string;
const E = () => ctx.services.employees;
const lineOf = async (id: string) =>
  (await ctx.admin.query(`SELECT manager_employee_id AS m, position_id AS p FROM employment WHERE employee_id = $1 AND deleted_at IS NULL AND (effective_to IS NULL OR effective_to >= CURRENT_DATE) ORDER BY effective_from DESC LIMIT 1`, [id])).rows[0] as { m: string | null; p: string | null };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(ctx.clock.now());

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("swap", { seatLimit: 50 });
  S = await staff(ctx, T);
  const org = ctx.services.org;
  P_DBA = (await org.create(T.tenantId, S.owner.principal, "position", { code: "DBA", title: "DBA", headcount: 1 }))["id"] as string;
  P_ASST = (await org.create(T.tenantId, S.owner.principal, "position", { code: "ASST", title: "Database Admin assistance" }))["id"] as string;
  const mk = async (k: string, over: Record<string, unknown> = {}) => (ids[k] = (await E().create(T.tenantId, S.hr.principal, employeeInput({ firstName: k, dateHired: "2024-01-02", ...over })))["id"] as string);
  await mk("G");
  await mk("M", { managerEmployeeId: ids["G"], positionId: P_DBA });
  await mk("X", { managerEmployeeId: ids["M"], positionId: P_ASST });
  await mk("Y", { managerEmployeeId: ids["M"] });
  await mk("Z", { managerEmployeeId: ids["X"] });
});
afterAll(() => ctx.close());

describe("swap a person with their manager (D247)", () => {
  it("refuses a future date, no reason, an odd kind of change, and someone without a manager, changing nothing", async () => {
    const tomorrow = new Date(Date.parse(`${today()}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await expect(E().swapWithManager(T.tenantId, S.hr.principal, ids["X"]!, { reason: "Swap", effectiveFrom: tomorrow })).rejects.toMatchObject({ code: "future_swap" });
    await expect(E().swapWithManager(T.tenantId, S.hr.principal, ids["X"]!, { reason: "" })).rejects.toMatchObject({ status: 400 });
    await expect(E().swapWithManager(T.tenantId, S.hr.principal, ids["X"]!, { reason: "Swap", eventType: "separation" })).rejects.toMatchObject({ status: 400 });
    await expect(E().swapWithManager(T.tenantId, S.hr.principal, ids["G"]!, { reason: "Swap" })).rejects.toMatchObject({ code: "no_manager" });
    expect((await lineOf(ids["X"]!)).m).toBe(ids["M"]);
  });

  it("swaps places, the people under each, and the positions (even a one-person position)", async () => {
    const r = await E().swapWithManager(T.tenantId, S.hr.principal, ids["X"]!, { reason: "X becomes the DBA" });
    expect(r).toMatchObject({ person: ids["X"], manager: ids["M"], moved: 2 });
    expect(await lineOf(ids["X"]!)).toEqual({ m: ids["G"], p: P_DBA });
    expect(await lineOf(ids["M"]!)).toEqual({ m: ids["X"], p: P_ASST });
    expect((await lineOf(ids["Y"]!)).m).toBe(ids["X"]);
    expect((await lineOf(ids["Z"]!)).m).toBe(ids["M"]);
    const audit = (await ctx.admin.query(`SELECT action, entity_id FROM audit_log WHERE tenant_id = $1 AND action LIKE 'employment.%' AND reason = 'X becomes the DBA'`, [T.tenantId])).rows;
    expect(audit.filter((a) => a.action === "employment.promotion").map((a) => a.entity_id)).toEqual([ids["X"]]);
    expect(audit.length).toBe(4);
  });

  it("swaps back with the positions kept when asked, as a correction", async () => {
    await E().swapWithManager(T.tenantId, S.hr.principal, ids["M"]!, { reason: "Undo the swap", eventType: "correction", swapPositions: false });
    expect(await lineOf(ids["M"]!)).toEqual({ m: ids["G"], p: P_ASST });
    expect(await lineOf(ids["X"]!)).toEqual({ m: ids["M"], p: P_DBA });
    expect((await lineOf(ids["Y"]!)).m).toBe(ids["M"]);
    expect((await lineOf(ids["Z"]!)).m).toBe(ids["X"]);
  });

  it("over HTTP needs the right to manage employees", async () => {
    const outsider = await ctx.newTenant("swap2", { seatLimit: 5 });
    void outsider;
    const tok = (await ctx.signIn(T, { email: S.hr.user.email, password: PASSWORD })).accessToken;
    const ok = await ctx.http("POST", `/v1/employees/${ids["X"]}/swap-with-manager`, { token: tok, body: { reason: "Again", eventType: "correction", swapPositions: false } });
    expect(ok.status).toBe(200);
    const anon = await ctx.http("POST", `/v1/employees/${ids["X"]}/swap-with-manager`, { body: { reason: "x" } });
    expect(anon.status).toBe(401);
  });
});
