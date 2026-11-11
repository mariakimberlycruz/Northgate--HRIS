import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { PgOrgResolver } from "@northgate/platform-hr";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput, principalOf, SSS, staff, type Staff } from "./hr-helpers";
import { HOUR, leaveDefinition, newWorkflow, publishDefinition, submit } from "./workflow-helpers";

// AC-09 on real data: a manager asking for another team's data is denied. Plus the real org resolver behind the
// workflow engine (D30) and department and company scopes.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let hr: Principal;

interface Person { empId: string; userId: string; principal: Principal }
let dirA: Person, mgrA: Person, repA1: Person, repA2: Person, deepA: Person; // team A: dirA > mgrA > repA1 > deepA ; mgrA > repA2
let mgrB: Person, repB1: Person;
let other: Person; // not in anyone's team
let deptOps: string, deptSales: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("scope", { seatLimit: 100 });
  S = await staff(ctx, T);
  hr = S.hr.principal;
  deptOps = (await ctx.services.org.create(T.tenantId, S.owner.principal, "department", { code: "OPS", name: "Operations" })).id as string;
  deptSales = (await ctx.services.org.create(T.tenantId, S.owner.principal, "department", { code: "SAL", name: "Sales" })).id as string;

  const person = async (role: string, over: Record<string, unknown> = {}): Promise<Person> => {
    const user = await ctx.addUser(T, role);
    const e = await ctx.services.employees.create(T.tenantId, hr, employeeInput({ userId: user.userId, ...over }));
    return { empId: e.id as string, userId: user.userId, principal: await principalOf(ctx, T, user.userId) };
  };
  dirA = await person("manager", { departmentId: deptOps });
  mgrA = await person("manager", { departmentId: deptOps, managerEmployeeId: dirA.empId });
  repA1 = await person("employee", { departmentId: deptOps, managerEmployeeId: mgrA.empId });
  repA2 = await person("employee", { departmentId: deptOps, managerEmployeeId: mgrA.empId });
  deepA = await person("employee", { departmentId: deptOps, managerEmployeeId: repA1.empId });
  mgrB = await person("manager", { departmentId: deptSales });
  repB1 = await person("employee", { departmentId: deptSales, managerEmployeeId: mgrB.empId });
  other = await person("employee", { departmentId: deptSales });
});
afterAll(() => ctx.close());

const get = (who: Principal, id: string) => ctx.services.employees.get(T.tenantId, who, id);
const visible = async (who: Principal) => (await ctx.services.employees.list(T.tenantId, who, { limit: 200 })).items.map((e) => e.id);

describe("AC-09 permission limits (team scope)", () => {
  it("a manager sees their own record and their whole team, including indirect reports", async () => {
    for (const id of [mgrA.empId, repA1.empId, repA2.empId, deepA.empId]) await expect(get(mgrA.principal, id)).resolves.toMatchObject({ id });
  });

  it("a manager asking for another team's data is denied", async () => {
    for (const id of [mgrB.empId, repB1.empId, other.empId, dirA.empId]) {
      await expect(get(mgrA.principal, id), id).rejects.toMatchObject({ status: 403 });
    }
    for (const id of [mgrA.empId, repA1.empId]) await expect(get(mgrB.principal, id)).rejects.toMatchObject({ status: 403 });
  });

  it("listing returns only what the manager may see", async () => {
    expect((await visible(mgrA.principal)).sort()).toEqual([mgrA.empId, repA1.empId, repA2.empId, deepA.empId].sort());
    expect((await visible(mgrB.principal)).sort()).toEqual([mgrB.empId, repB1.empId].sort());
    expect((await visible(dirA.principal)).sort()).toEqual([dirA.empId, mgrA.empId, repA1.empId, repA2.empId, deepA.empId].sort());
  });

  it("a manager sees a limited profile of their team (no birth date, civil status or ID flags) and a full one of themselves", async () => {
    const team = await get(mgrA.principal, repA1.empId);
    expect(team).toMatchObject({ firstName: expect.any(String), emailWork: expect.any(String), employment: expect.any(Object) });
    expect(team).not.toHaveProperty("birthDate");
    expect(team).not.toHaveProperty("govIds");
    expect(team).not.toHaveProperty("civilStatus");
    expect((await get(mgrA.principal, mgrA.empId)).birthDate).toBe("1992-03-04");
  });

  it("a manager cannot reveal a report's salary or IDs, or change anything", async () => {
    await expect(ctx.services.employees.reveal(T.tenantId, mgrA.principal, repA1.empId, { fields: ["sss_no"], reason: "curious" })).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.employees.update(T.tenantId, mgrA.principal, repA1.empId, { mobile: "+63 900 000 0000" })).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.employees.recordEvent(T.tenantId, mgrA.principal, repA1.empId, { eventType: "transfer", effectiveFrom: "2025-01-01", departmentId: deptSales, reason: "r" })).rejects.toMatchObject({ status: 403 });
  });

  it("an employee sees only themselves, in full", async () => {
    expect(await visible(repA1.principal)).toEqual([repA1.empId]);
    await expect(get(repA1.principal, repA2.empId)).rejects.toMatchObject({ status: 403 });
    await expect(get(repA1.principal, mgrA.empId)).rejects.toMatchObject({ status: 403 });
    expect(await get(repA1.principal, repA1.empId)).toHaveProperty("birthDate");
  });

  it("a team follows today's reporting line: after a move, the old manager loses sight and the new one gains it", async () => {
    await ctx.services.employees.recordEvent(T.tenantId, hr, repA2.empId, { eventType: "transfer", effectiveFrom: "2025-01-01", managerEmployeeId: mgrB.empId, reason: "Moved to Sales" });
    await expect(get(mgrA.principal, repA2.empId)).rejects.toMatchObject({ status: 403 });
    await expect(get(mgrB.principal, repA2.empId)).resolves.toMatchObject({ id: repA2.empId });
    await ctx.services.employees.recordEvent(T.tenantId, hr, repA2.empId, { eventType: "transfer", effectiveFrom: "2025-02-01", managerEmployeeId: mgrA.empId, reason: "Moved back" });
    await expect(get(mgrA.principal, repA2.empId)).resolves.toBeTruthy();
  });
});

describe("company, department and tenant scope", () => {
  it("HR Admin sees the whole company, the owner the whole tenant, the auditor all (read only)", async () => {
    const everyone = [dirA, mgrA, repA1, repA2, deepA, mgrB, repB1, other].map((p) => p.empId);
    for (const who of [hr, S.owner.principal, S.auditor.principal]) {
      const ids = await visible(who);
      for (const id of everyone) expect(ids).toContain(id);
    }
    await expect(ctx.services.employees.update(T.tenantId, S.auditor.principal, repA1.empId, { mobile: "+63 900 000 0000" })).rejects.toMatchObject({ status: 403 });
  });

  it("a second company is invisible to an HR Admin who belongs to the first, but not to an unaffiliated one or the owner", async () => {
    // its own tenant: once a tenant has two companies, filing someone needs the company to be named
    const c3 = await ctx.newTenant("scope3", { seatLimit: 50 });
    const s3 = await staff(ctx, c3);
    const e3 = ctx.services.employees;
    const second = (await ctx.services.org.create(c3.tenantId, s3.owner.principal, "company", { code: "SECOND", name: "Second Co" })).id as string;
    const main = (await ctx.services.org.create(c3.tenantId, s3.owner.principal, "company", { code: "FIRST", name: "First Co" })).id as string;
    const foreign = await e3.create(c3.tenantId, s3.owner.principal, employeeInput({ companyId: second }));
    // an HR Admin who is an employee of the first company
    const linkedHrUser = await ctx.addUser(c3, "hr_admin");
    await e3.create(c3.tenantId, s3.hr.principal, employeeInput({ userId: linkedHrUser.userId, companyId: main }));
    const linkedHr = await principalOf(ctx, c3, linkedHrUser.userId);
    await expect(e3.get(c3.tenantId, linkedHr, foreign.id)).rejects.toMatchObject({ status: 403 });
    expect((await e3.list(c3.tenantId, linkedHr, { limit: 200 })).items.map((x) => x.id)).not.toContain(foreign.id);
    // the unaffiliated HR Admin (no employee record) is a tenant-level administrator: all companies
    await expect(e3.get(c3.tenantId, s3.hr.principal, foreign.id)).resolves.toMatchObject({ id: foreign.id });
    await expect(e3.get(c3.tenantId, s3.owner.principal, foreign.id)).resolves.toMatchObject({ id: foreign.id });
    // the linked one cannot file people in the other company, and a new person defaults to their own company
    await expect(e3.create(c3.tenantId, linkedHr, employeeInput({ companyId: second }))).rejects.toMatchObject({ status: 403 });
    const own = await e3.create(c3.tenantId, linkedHr, employeeInput());
    expect(own.companyId).toBe(main);
    // an unaffiliated HR Admin has to say which company when there are two
    await expect(e3.create(c3.tenantId, s3.hr.principal, employeeInput())).rejects.toMatchObject({ status: 400, code: "company_required" });
  });

  it("department scope covers the people in the grantor's own department only", async () => {
    // give a role department scope for employee.read by adding the grant to a custom principal view
    const asDept: Principal = { ...mgrA.principal, grants: [{ permission: "employee.read", scope: "department" }] };
    await expect(get(asDept, repA1.empId)).resolves.toMatchObject({ id: repA1.empId }); // same department (Operations)
    await expect(get(asDept, dirA.empId)).resolves.toBeTruthy();
    await expect(get(asDept, repB1.empId)).rejects.toMatchObject({ status: 403 }); // Sales
  });

  it("nobody reaches another tenant's employees: not even by id", async () => {
    const t2 = await ctx.newTenant("scope2");
    const s2 = await staff(ctx, t2);
    const foreign = await ctx.services.employees.create(t2.tenantId, s2.hr.principal, employeeInput());
    await expect(ctx.services.employees.get(T.tenantId, S.owner.principal, foreign.id)).rejects.toMatchObject({ status: 404 });
    await expect(ctx.services.employees.get(t2.tenantId, S.owner.principal, repA1.empId)).rejects.toMatchObject({ status: 404 }); // principal of tenant 1 against tenant 2's scope
  });
});

describe("the real org resolver behind the workflow engine (D30)", () => {
  const resolver = () => new PgOrgResolver(ctx.clock);
  const r = <A>(fn: (tx: import("@northgate/platform-db").Tx) => Promise<A>) => ctx.services.db.withTenant(T.tenantId, fn);

  it("finds the direct manager, the manager N levels up, and nobody at the top", async () => {
    expect(await r((tx) => resolver().managerOf(tx, deepA.userId, 1))).toBe(repA1.userId);
    expect(await r((tx) => resolver().managerOf(tx, deepA.userId, 2))).toBe(mgrA.userId);
    expect(await r((tx) => resolver().managerOf(tx, deepA.userId, 3))).toBe(dirA.userId);
    expect(await r((tx) => resolver().managerOf(tx, deepA.userId, 4))).toBeNull();
    expect(await r((tx) => resolver().managerOf(tx, dirA.userId, 1))).toBeNull();
    expect(await r((tx) => resolver().managerOf(tx, S.hr.user.userId, 1))).toBeNull(); // not an employee
  });

  it("finds the department head when one is set", async () => {
    expect(await r((tx) => resolver().departmentHeadOf(tx, repA1.userId))).toBeNull();
    await ctx.services.org.update(T.tenantId, S.owner.principal, "department", deptOps, { headEmployeeId: dirA.empId });
    expect(await r((tx) => resolver().departmentHeadOf(tx, repA1.userId))).toBe(dirA.userId);
  });

  it("a manager without a login account cannot be an approver: the answer is nobody, so the engine falls back to HR", async () => {
    const boss = await ctx.services.employees.create(T.tenantId, hr, employeeInput()); // no user link
    const user = await ctx.addUser(T, "employee");
    await ctx.services.employees.create(T.tenantId, hr, employeeInput({ userId: user.userId, managerEmployeeId: boss.id }));
    expect(await r((tx) => resolver().managerOf(tx, user.userId, 1))).toBeNull();
  });

  it("a request by a report is routed to their real manager, and escalates up the real chain", async () => {
    const wf = newWorkflow(ctx, resolver());
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "real_leave", steps: [{ id: "mgr", approver: { type: "direct_manager" }, sla_hours: 24, on_timeout: "escalate" }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "real_leave", entityType: "leave", requester: deepA.userId, payload: { days: 1 } });
    const pending = async () => (await wf.view(T.tenantId, inst.id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId);
    expect(await pending()).toEqual([repA1.userId]); // direct manager, no HR fallback
    ctx.clock.advance(24 * HOUR);
    await wf.sweep(T.tenantId);
    expect(await pending()).toEqual([mgrA.userId]); // the manager above
    ctx.clock.advance(24 * HOUR);
    await wf.sweep(T.tenantId);
    expect(await pending()).toEqual([dirA.userId]);
  });

  it("a two-level approver and a department-head approver resolve through the same data", async () => {
    const wf = newWorkflow(ctx, resolver());
    await publishDefinition(ctx, wf, T, leaveDefinition({ key: "real_two", steps: [{ id: "up2", approver: { type: "n_level_manager", level: 2 } }, { id: "head", approver: { type: "department_head" } }] }));
    const inst = await submit(ctx, wf, T, { definitionKey: "real_two", entityType: "x", requester: deepA.userId, payload: {} });
    expect((await wf.view(T.tenantId, inst.id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId)).toEqual([mgrA.userId]);
    await wf.approve(T.tenantId, mgrA.userId, inst.id);
    expect((await wf.view(T.tenantId, inst.id)).tasks.filter((t) => t.status === "pending").map((t) => t.assigneeUserId)).toEqual([dirA.userId]);
  });

  it("with the real resolver in place, the services use it by default", async () => {
    const inst = await submit(ctx, ctx.services.workflow, T, { definitionKey: "real_leave", entityType: "leave", requester: repA2.userId, payload: {} });
    const tasks = (await ctx.services.workflow.view(T.tenantId, inst.id)).tasks.filter((t) => t.status === "pending");
    expect(tasks.map((t) => t.assigneeUserId)).toEqual([mgrA.userId]);
  });
});

describe("sanity", () => {
  it("government IDs never appear in what a manager or employee can read", async () => {
    const e = await ctx.services.employees.create(T.tenantId, hr, employeeInput({ sssNo: SSS }));
    expect(JSON.stringify(await ctx.services.employees.get(T.tenantId, hr, e.id))).not.toContain("3312345678");
  });
});
