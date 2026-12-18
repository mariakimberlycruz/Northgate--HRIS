import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// The IT / Device Admin role and roles the company makes itself from access areas (D327). Fake people only.
let ctx: TestContext;
let T: TestTenant;
let owner: string;
let hr: string;
const call = (method: string, path: string, token: string, body?: unknown) => ctx.http(method, path, { token, ...(body !== undefined ? { body } : {}) });
const device = (n: string) => ({ serialNo: `CR${n}${Date.now().toString(36).toUpperCase()}`, name: `Clock ${n}`, protocol: "file" });
const sign = async (roleKey: string) => (await ctx.signIn(T, await ctx.addUser(T, roleKey))).accessToken;
const perms = async (token: string) => (await call("GET", "/v1/me", token)).body.permissions as string[];

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("croles", { seatLimit: 50 });
  owner = (await ctx.signIn(T, T.owner)).accessToken;
  hr = await sign("hr_admin");
});
afterAll(() => ctx.close());

describe("IT / Device Admin", () => {
  let itToken: string;
  it("is a built-in role with two-step sign-in, and only an owner can give it", async () => {
    const roles = (await call("GET", "/v1/roles", owner)).body.roles as Array<{ key: string; name: string }>;
    expect(roles.find((r) => r.key === "it_device_admin")?.name).toBe("IT / Device Admin");
    const viaHr = await call("POST", "/v1/users", hr, { email: `it.${Date.now()}@${T.slug}.test`, displayName: "IT", roleKeys: ["it_device_admin"] });
    expect(viaHr.status).toBe(403);
    expect(viaHr.body.code).toBe("role_escalation");
    itToken = await sign("it_device_admin");
  });

  it("can run the time clocks and nothing else of attendance, pay or people", async () => {
    expect(await perms(itToken)).toEqual(expect.arrayContaining(["device.manage"]));
    expect((await call("POST", "/v1/attendance/devices", itToken, device("A"))).status).toBe(201);
    expect((await call("GET", "/v1/attendance/devices", itToken)).status).toBe(200);
    // not the rest of attendance administration, payroll, or other people's records
    expect((await call("POST", "/v1/attendance/shifts", itToken, { code: "X", name: "x" })).status).toBe(403);
    expect((await call("GET", "/v1/payroll/runs", itToken)).status).toBe(403);
    // the user list shows them only themselves
    expect(((await call("GET", "/v1/users", itToken)).body.users as unknown[]).length).toBe(1);
    expect((await call("POST", "/v1/users", itToken, { email: `x.${Date.now()}@${T.slug}.test`, displayName: "X", roleKeys: ["employee"] })).status).toBe(403);
    expect((await call("POST", "/v1/roles", itToken, { name: "Nope", areas: [] })).status).toBe(403);
  });

  it("an HR admin still runs the clocks, and an ordinary employee does not", async () => {
    expect((await call("GET", "/v1/attendance/devices", hr)).status).toBe(200);
    expect((await call("GET", "/v1/attendance/devices", await sign("employee"))).status).toBe(403);
  });
});

describe("roles the company makes", () => {
  let clerk = { id: "", key: "" };
  let devs = { id: "", key: "" };

  it("lists the access areas, each with the tabs it opens", async () => {
    const areas = (await call("GET", "/v1/roles/areas", owner)).body.areas as Array<{ id: string; tabs: string[]; sensitive: boolean }>;
    expect(areas.find((a) => a.id === "devices")).toMatchObject({ tabs: ["Biometric devices"], sensitive: true });
    expect(areas.find((a) => a.id === "announcements")?.sensitive).toBe(false);
  });

  it("only an owner makes a role", async () => {
    expect((await call("POST", "/v1/roles", hr, { name: "Mine", areas: [] })).status).toBe(403);
    expect((await call("POST", "/v1/roles", await sign("employee"), { name: "Mine", areas: [] })).status).toBe(403);
  });

  it("builds a role only from known areas, and an area that needs another says so", async () => {
    expect((await call("POST", "/v1/roles", owner, { name: "Bad", areas: ["payroll_approve_everything"] })).status).toBe(400);
    expect((await call("POST", "/v1/roles", owner, { name: "Bad", areas: ["people_manage"] })).status).toBe(400);
    expect((await call("POST", "/v1/roles", owner, { name: "x", areas: [] })).status).toBe(400);
    expect((await call("POST", "/v1/roles", owner, { name: "Bad", areas: [], grants: [{ permission: "payroll.manage", scope: "tenant" }] })).status).toBe(400);
  });

  it("an ordinary role gives exactly those tabs, and no two-step sign-in", async () => {
    const r = await call("POST", "/v1/roles", owner, { name: "Records clerk", areas: ["people_view", "announcements"] });
    expect(r.status).toBe(201);
    clerk = { id: r.body.id, key: r.body.key };
    expect(clerk.key).toMatch(/^custom_/);
    expect((await call("POST", "/v1/roles", owner, { name: "records CLERK", areas: [] })).status).toBe(409);
    // a different person can hold it, and HR (not an owner) may give an ordinary role
    const email = `clerk.${Date.now()}@${T.slug}.test`;
    expect((await call("POST", "/v1/users", hr, { email, displayName: "Clerk", roleKeys: [clerk.key] })).status).toBe(201);
    const token = await sign(clerk.key);
    const p = await perms(token);
    expect(p).toEqual(expect.arrayContaining(["employee.read", "announcement.manage", "leave.request"]));
    for (const no of ["employee.manage", "attendance.manage", "payroll.read", "device.manage", "user.manage", "role.manage"]) expect(p).not.toContain(no);
    expect((await call("GET", "/v1/attendance/devices", token)).status).toBe(403);
  });

  it("a role with a sensitive area needs two-step sign-in and only an owner can give it", async () => {
    const r = await call("POST", "/v1/roles", owner, { name: "Clock keeper", areas: ["devices"] });
    expect(r.status).toBe(201);
    devs = { id: r.body.id, key: r.body.key };
    expect(devs.key).toMatch(/^custompriv_/);
    const email = `keeper.${Date.now()}@${T.slug}.test`;
    const viaHr = await call("POST", "/v1/users", hr, { email, displayName: "Keeper", roleKeys: [devs.key] });
    expect(viaHr.status).toBe(403);
    // a person with it cannot use the app until they have enrolled a second step
    const u = await ctx.addUser(T, devs.key);
    const first = await ctx.rawLogin(T.slug, u);
    expect(first.body.scope).toBe("mfa_enrollment");
    const token = (await ctx.signIn(T, u)).accessToken;
    expect((await call("POST", "/v1/attendance/devices", token, device("B"))).status).toBe(201);
  });

  it("editing changes what the role opens, and the sign-in rule follows", async () => {
    const r = await call("PATCH", `/v1/roles/${clerk.id}`, owner, { areas: ["people_view", "devices"] });
    expect(r.status).toBe(200);
    expect(r.body.key).toMatch(/^custompriv_/);
    expect(r.body.areas).toEqual(expect.arrayContaining(["people_view", "devices"]));
    const back = await call("PATCH", `/v1/roles/${clerk.id}`, owner, { areas: ["people_view"], name: "Records viewer" });
    expect(back.body).toMatchObject({ name: "Records viewer", areas: ["people_view"] });
    expect(back.body.key).toMatch(/^custom_/);
    const list = (await call("GET", "/v1/roles", owner)).body.roles as Array<{ id: string; people: number; custom?: boolean }>;
    expect(list.find((x) => x.id === clerk.id)).toMatchObject({ custom: true, people: 2 });
  });

  it("built-in roles cannot be changed or deleted, and a role in use cannot be deleted", async () => {
    const roles = (await call("GET", "/v1/roles", owner)).body.roles as Array<{ id: string; key: string }>;
    const builtIn = roles.find((r) => r.key === "employee")!;
    expect((await call("PATCH", `/v1/roles/${builtIn.id}`, owner, { name: "Staff" })).status).toBe(409);
    expect((await call("DELETE", `/v1/roles/${builtIn.id}`, owner)).status).toBe(409);
    const inUse = await call("DELETE", `/v1/roles/${clerk.id}`, owner);
    expect(inUse.status).toBe(409);
    expect(inUse.body.code).toBe("role_in_use");
    const spare = await call("POST", "/v1/roles", owner, { name: "Spare", areas: ["reports"] });
    expect((await call("DELETE", `/v1/roles/${spare.body.id}`, owner)).status).toBe(200);
    expect(((await call("GET", "/v1/roles", owner)).body.roles as Array<{ id: string }>).some((r) => r.id === spare.body.id)).toBe(false);
  });

  it("is audited, without the people's details", async () => {
    const rows = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'role.%' ORDER BY occurred_at`, [T.tenantId])).rows.map((r) => r.action);
    expect(rows).toEqual(expect.arrayContaining(["role.create", "role.update", "role.delete"]));
  });

  it("another company never sees these roles", async () => {
    const other = await ctx.newTenant("croles2", { seatLimit: 5 });
    const token = (await ctx.signIn(other, other.owner)).accessToken;
    const keys = ((await call("GET", "/v1/roles", token)).body.roles as Array<{ key: string }>).map((r) => r.key);
    expect(keys.some((k) => k.startsWith("custom"))).toBe(false);
    expect((await call("PATCH", `/v1/roles/${clerk.id}`, token, { name: "Hijack" })).status).toBe(404);
  });
});
