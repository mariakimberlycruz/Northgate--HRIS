import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// The list of what an API key may be allowed to do, for the screen that creates keys. Owner only, like the rest of the integration layer.
let ctx: TestContext;
let T: TestTenant;
let owner: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("scopes");
  owner = (await ctx.signIn(T, T.owner)).accessToken;
});
afterAll(() => ctx.close());

describe("the scopes an API key can have", () => {
  it("lists each scope with a plain label and what it lets the key do, and every scope listed is one a key can be created with", async () => {
    const r = await ctx.http("GET", "/v1/integration/scopes", { token: owner });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.scopes.map((s: any) => s.key).sort()).toEqual(["attendance:read", "attendance:write", "employees:read", "employees:write", "leave:read"]);
    for (const s of r.body.scopes) {
      expect(s).toMatchObject({ key: expect.any(String), label: expect.any(String), allows: expect.any(Array) });
      expect(s.label.length).toBeGreaterThan(4);
      const made = await ctx.http("POST", "/v1/integration/clients", { token: owner, body: { name: `scope ${s.key}`, scopes: [s.key] } });
      expect(made.status, s.key).toBe(201);
    }
    expect(JSON.stringify(r.body)).not.toMatch(/salary|bank|sss|tin\b/i); // a key never reaches hidden values, and the list says nothing about them
  });

  it("is for an owner only", async () => {
    for (const role of ["hr_admin", "payroll_officer", "payroll_approver", "auditor", "manager", "employee"]) {
      const tok = (await ctx.signIn(T, await ctx.addUser(T, role))).accessToken;
      expect([403, 404], role).toContain((await ctx.http("GET", "/v1/integration/scopes", { token: tok })).status);
    }
    expect((await ctx.http("GET", "/v1/integration/scopes")).status).toBe(401);
  });
});
