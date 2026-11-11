import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";

// AC-09: permission limits. A manager asking for data outside their team is denied.
// Org/team data arrives in Block 6; until then the team scope has no resolver and therefore fails closed.
let ctx: TestContext;
let T: TestTenant;
let emp1: TestUser;
let emp2: TestUser;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("perm");
  emp1 = await ctx.addUser(T, "employee");
  emp2 = await ctx.addUser(T, "employee");
});
afterAll(() => ctx.close());

describe("AC-09 permission limits", () => {
  it("an employee sees only their own user record", async () => {
    const s = await ctx.signIn(T, emp1);
    expect((await ctx.http("GET", `/v1/users/${emp1.userId}`, { token: s.accessToken })).status).toBe(200);
    expect((await ctx.http("GET", `/v1/users/${emp2.userId}`, { token: s.accessToken })).status).toBe(403);
    const list = await ctx.http("GET", "/v1/users", { token: s.accessToken });
    expect(list.status).toBe(200);
    expect(list.body.users.map((u: any) => u.id)).toEqual([emp1.userId]);
  });

  it("a manager is denied another team's data (team scope fails closed without org data)", async () => {
    const mgr = await ctx.addUser(T, "manager");
    const s = await ctx.signIn(T, mgr);
    expect((await ctx.http("GET", `/v1/users/${emp2.userId}`, { token: s.accessToken })).status).toBe(403);
    expect((await ctx.http("GET", `/v1/users/${mgr.userId}`, { token: s.accessToken })).status).toBe(200);
  });

  it("an employee cannot invite users, change roles, or read tenant config", async () => {
    const s = await ctx.signIn(T, emp1);
    expect((await ctx.http("POST", "/v1/users", { token: s.accessToken, body: { email: `x@${T.slug}.test`, displayName: "x", roleKeys: ["employee"] } })).status).toBe(403);
    expect((await ctx.http("PUT", `/v1/users/${emp1.userId}/roles`, { token: s.accessToken, body: { roleKeys: ["owner"] } })).status).toBe(403);
    expect((await ctx.http("GET", "/v1/tenant", { token: s.accessToken })).status).toBe(403);
  });

  it("an auditor can read but not change anything", async () => {
    const aud = await ctx.addUser(T, "auditor");
    const s = await ctx.signIn(T, aud);
    expect((await ctx.http("GET", "/v1/users", { token: s.accessToken })).status).toBe(200);
    expect((await ctx.http("GET", "/v1/roles", { token: s.accessToken })).status).toBe(200);
    expect((await ctx.http("POST", "/v1/users", { token: s.accessToken, body: { email: `y@${T.slug}.test`, displayName: "y", roleKeys: ["employee"] } })).status).toBe(403);
    expect((await ctx.http("PUT", `/v1/users/${emp1.userId}/roles`, { token: s.accessToken, body: { roleKeys: ["owner"] } })).status).toBe(403);
  });

  it("hr_admin manages users but cannot grant or hold the owner role by escalation", async () => {
    const hr = await ctx.addUser(T, "hr_admin");
    const s = await ctx.signIn(T, hr);
    expect((await ctx.http("GET", `/v1/users/${emp2.userId}`, { token: s.accessToken })).status).toBe(200);
    const escalate = await ctx.http("PUT", `/v1/users/${emp2.userId}/roles`, { token: s.accessToken, body: { roleKeys: ["owner"] } });
    expect(escalate.status).toBe(403);
    const ok = await ctx.http("PUT", `/v1/users/${emp2.userId}/roles`, { token: s.accessToken, body: { roleKeys: ["manager"] } });
    expect(ok.status).toBe(200);
    expect(ok.body.roles).toEqual(["manager"]);
  });

  it("nobody can assign a platform role inside a customer tenant", async () => {
    const owner = await ctx.signIn(T, T.owner);
    const res = await ctx.http("PUT", `/v1/users/${emp1.userId}/roles`, { token: owner.accessToken, body: { roleKeys: ["platform_super_admin"] } });
    expect([400, 403, 404]).toContain(res.status);
    const after = await ctx.http("GET", `/v1/users/${emp1.userId}`, { token: owner.accessToken });
    expect(after.body.roles).not.toContain("platform_super_admin");
  });

  it("the last tenant owner cannot be demoted, so a tenant is never left without an owner", async () => {
    const owner = await ctx.signIn(T, T.owner);
    const me = await ctx.http("GET", "/v1/users", { token: owner.accessToken });
    const ownerUser = me.body.users.find((u: any) => u.email === T.owner.email);
    const res = await ctx.http("PUT", `/v1/users/${ownerUser.id}/roles`, { token: owner.accessToken, body: { roleKeys: ["employee"] } });
    expect(res.status).toBe(409);
  });
});
