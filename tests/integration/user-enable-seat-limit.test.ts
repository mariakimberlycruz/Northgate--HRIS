import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, staff, type Staff } from "./hr-helpers";
import { platformSetup } from "./rules-helpers";

// D168 (the seat rule for D163): an account is not brought back while the company is at or over its seat limit. A seat is an active employee, so
// the check counts employees; it is made inside the same transaction as the change, so two re-enables cannot both take the last place. Fake data only.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let owner: string;
const post = (path: string, token: string) => ctx.http("POST", path, { token });
const statusOf = async (userId: string) => (await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [userId])).rows[0].status as string;
const enabledEvents = async (userId: string) => (await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'user.enabled' AND entity_id = $2`, [T.tenantId, userId])).rows.length;
const setLimit = (n: number) => ctx.admin.query(`UPDATE tenant SET seat_limit = $2 WHERE id = $1`, [T.tenantId, n]);
const used = async () => (await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND status IN ('active','on_leave') AND deleted_at IS NULL`, [T.tenantId])).rows[0].n as number;
const hire = () => ctx.services.employees.create(T.tenantId, S.hr.principal, employeeInput());
/** A disabled person (a login with no employee record, so they hold no seat themselves). */
const disabledPerson = async () => {
  const u = await ctx.addUser(T, "employee");
  expect((await post(`/v1/users/${u.userId}/disable`, owner)).status).toBe(200);
  return u;
};

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("seatenable", { seatLimit: 3 });
  S = await staff(ctx, T);
  owner = (await ctx.signIn(T, T.owner)).accessToken;
});
afterAll(() => ctx.close());

describe("re-enabling an account and the seat limit", () => {
  it("works while there is a seat free (one under the limit is still allowed)", async () => {
    await hire();
    await hire();
    expect(await used()).toBe(2);
    const u = await disabledPerson();
    const r = await post(`/v1/users/${u.userId}/enable`, owner);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await statusOf(u.userId)).toBe("active");
    expect(await enabledEvents(u.userId)).toBe(1);
  });

  it("is refused at the limit, with a clear error that names the numbers and what to do, and changes nothing", async () => {
    await hire();
    expect(await used()).toBe(3);
    const u = await disabledPerson();
    const r = await post(`/v1/users/${u.userId}/enable`, owner);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("seat_limit_exceeded");
    expect(r.body.message).toMatch(/seat limit/i);
    expect(r.body.message).toContain("3 of 3");
    expect(r.body.message).toMatch(/add seats|end someone/i);
    expect(await statusOf(u.userId), "still disabled").toBe("disabled");
    expect(await enabledEvents(u.userId), "no audit entry for something that did not happen").toBe(0);
    expect((await ctx.rawLogin(T.slug, u)).status, "and still cannot sign in").not.toBe(200);
  });

  it("is refused when the company is over its limit, too (the plan was reduced below the seats in use)", async () => {
    await setLimit(2);
    const u = await disabledPerson();
    const r = await post(`/v1/users/${u.userId}/enable`, owner);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("seat_limit_exceeded");
    expect(r.body.message).toContain("3 of 2");
    expect(await statusOf(u.userId)).toBe("disabled");
  });

  it("works again as soon as there is room (seats added), and the person can sign in", async () => {
    const u = await disabledPerson();
    expect((await post(`/v1/users/${u.userId}/enable`, owner)).status).toBe(409);
    await setLimit(4);
    const r = await post(`/v1/users/${u.userId}/enable`, owner);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await ctx.rawLogin(T.slug, u)).status).toBe(200);
    expect(await enabledEvents(u.userId)).toBe(1);
  });

  it("works again when someone's employment ends and frees a seat", async () => {
    await setLimit(3);
    const emp = await hire().catch(() => null); // the company is at 3 of 3 here, so a hire is refused: this is the seat rule for hiring (AC-05)
    expect(emp).toBeNull();
    const u = await disabledPerson();
    expect((await post(`/v1/users/${u.userId}/enable`, owner)).status).toBe(409);
    const one = (await ctx.admin.query(`SELECT id FROM employee WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at LIMIT 1`, [T.tenantId])).rows[0].id as string;
    await ctx.admin.query(`UPDATE employee SET status = 'separated' WHERE id = $1`, [one]);
    expect(await used()).toBe(2);
    expect((await post(`/v1/users/${u.userId}/enable`, owner)).status).toBe(200);
  });

  it("the earlier refusals still come first: not an owner, yourself, not disabled, an erased person (no seat error leaks who or what)", async () => {
    await setLimit(1); // far over the limit
    const hrTok = (await ctx.signIn(T, await ctx.addUser(T, "hr_admin"))).accessToken;
    const u = await disabledPerson();
    expect([403, 404]).toContain((await post(`/v1/users/${u.userId}/enable`, hrTok)).status);
    const ownerId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id as string;
    expect((await post(`/v1/users/${ownerId}/enable`, owner)).body.code).toBe("cannot_act_on_self");
    const active = await ctx.addUser(T, "employee");
    expect((await post(`/v1/users/${active.userId}/enable`, owner)).body.code).toBe("wrong_user_state");
    expect((await post(`/v1/users/${u.userId}/enable`, owner)).body.code).toBe("seat_limit_exceeded");
    await setLimit(10);
  });

  it("simultaneous re-enables are decided against the same count: both allowed below the limit, both refused at it", async () => {
    await ctx.admin.query(`UPDATE employee SET status = 'separated' WHERE tenant_id = $1`, [T.tenantId]);
    await setLimit(1);
    const a = await disabledPerson();
    const b = await disabledPerson();
    // a re-enabled account holds no seat itself (a seat is an employee), so below the limit both succeed; once the limit is met by an employee, neither does
    expect(await used()).toBe(0);
    const [ra, rb] = await Promise.all([post(`/v1/users/${a.userId}/enable`, owner), post(`/v1/users/${b.userId}/enable`, owner)]);
    expect([ra.status, rb.status].sort(), "with a seat free both are allowed: accounts are not seats").toEqual([200, 200]);
    await hire();
    const c = await disabledPerson();
    const [rc, rd] = await Promise.all([post(`/v1/users/${c.userId}/enable`, owner), post(`/v1/users/${c.userId}/enable`, owner)]);
    expect([rc.status, rd.status].sort()).toEqual([409, 409]); // at 1 of 1 neither is allowed, and neither error is anything but the seat rule
    expect(rc.body.code).toBe("seat_limit_exceeded");
    expect(await statusOf(c.userId)).toBe("disabled");
  });

  it("does not apply to the platform's own company (it has no seats)", async () => {
    const P = await platformSetup(ctx);
    const actor = { userId: P.admin1.userId, roles: ["owner"] };
    await ctx.services.users.disable(P.tenantId, P.admin2.userId, actor);
    expect(await ctx.services.users.enable(P.tenantId, P.admin2.userId, actor)).toEqual({ status: "active" });
  });
});
