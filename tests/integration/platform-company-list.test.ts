import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { staff, type Staff } from "./hr-helpers";
import { platformSetup, type PlatformSetup } from "./rules-helpers";

// The read-only company list for the statutory verification role (the payroll specialist) and platform administrators: id and name only,
// customer companies only, every read logged in the platform's own audit log. Everyone else is refused. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let P: PlatformSetup;
const tok: Record<string, string> = {};
const get = (who: string) => ctx.http("GET", "/v1/platform/companies", { token: tok[who]! });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("cl-a");
  S = await staff(ctx, T);
  P = await platformSetup(ctx);
  const login = async (who: string, slug: string, email: string) => (tok[who] = (await ctx.signIn({ slug }, { email, password: PASSWORD })).accessToken);
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  for (const [who, u] of [["payroll", S.payroll], ["approver", S.approver], ["hr", S.hr], ["auditor", S.auditor], ["employee", S.employeeRole]] as const) await login(who, T.slug, u.user.email);
  await login("admin1", P.slug, P.admin1.email);
  await login("specialist", P.slug, P.specialist.email);
});
afterAll(() => ctx.close());

describe("the company list for the statutory verification role", () => {
  it("gives the specialist and platform administrators the id and name of each customer company, and nothing else", async () => {
    for (const who of ["specialist", "admin1"]) {
      const r = await get(who);
      expect(r.status, who).toBe(200);
      const mine = r.body.companies.find((c: any) => c.id === T.tenantId);
      expect(mine, who).toEqual({ id: T.tenantId, name: expect.any(String) });
      for (const c of r.body.companies) expect(Object.keys(c).sort()).toEqual(["id", "name"]);
      expect(r.body.companies.some((c: any) => c.id === P.tenantId), "the platform tenant itself is not a company").toBe(false);
      expect(Object.keys(r.body)).toEqual(["companies"]);
    }
  });

  it("leaks nothing else: only the two keys, and no e-mail or user data anywhere in the answer", async () => {
    const r = await get("specialist");
    expect(r.status).toBe(200);
    // by key, not by words: a company's NAME may contain any word (another test's company is called "Tenant <random>")
    expect(r.body.companies.length).toBeGreaterThan(0);
    for (const c of r.body.companies) expect(Object.keys(c).sort()).toEqual(["id", "name"]);
    const text = JSON.stringify(r.body);
    // every e-mail address of the two companies this test made, read from the database: the test does not depend on what OTHER test files named their
    // companies (they share the database and run at the same time, and a company name may contain any character, "@" included)
    const emails = (await ctx.admin.query(`SELECT email FROM app_user WHERE tenant_id = ANY($1)`, [[T.tenantId, P.tenantId]])).rows.map((x) => x.email as string);
    expect(emails.length).toBeGreaterThan(5);
    for (const secret of [T.owner.email, S.payroll.user.email, S.hr.user.email, S.employeeRole.user.email, ...emails]) expect(text, secret).not.toContain(secret);
  });

  it("is refused to every company role and to anyone not signed in, with nothing returned", async () => {
    for (const who of ["owner", "payroll", "approver", "hr", "auditor", "employee"]) {
      const r = await get(who);
      expect([403, 404], `${who} status ${r.status}`).toContain(r.status);
      expect(JSON.stringify(r.body), who).not.toContain(T.tenantId);
    }
    expect((await ctx.http("GET", "/v1/platform/companies")).status).toBe(401);
  });

  it("logs every read in the platform's audit log, naming who read it and how many companies, never the names", async () => {
    const q = () => ctx.admin.query(`SELECT actor_user_id, after FROM audit_log WHERE tenant_id = $1 AND action = 'platform.company_list_read' ORDER BY seq`, [P.tenantId]);
    const before = (await q()).rows.length;
    const r = await get("specialist");
    expect(r.status).toBe(200);
    const rows = (await q()).rows;
    expect(rows.length).toBe(before + 1);
    const last = rows[rows.length - 1];
    expect(last.actor_user_id).toBe(P.specialist.userId);
    expect(last.after).toEqual({ companies: r.body.companies.length });
    // a refused read is not logged as a read
    await get("owner");
    expect((await q()).rows.length).toBe(before + 1);
  });
});
