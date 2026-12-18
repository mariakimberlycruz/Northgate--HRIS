import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { employeeInput, PHILHEALTH, SSS, staff, TIN, type Staff } from "./hr-helpers";

// Core HR: creating employees, validation, duplicates, positions, managers, separation, seat limit (AC-05 on real data).
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let hr: Principal;
let POS: string;
let DEPT: string;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("hr1", { seatLimit: 50 });
  S = await staff(ctx, T);
  hr = S.hr.principal;
  POS = (await ctx.services.org.create(T.tenantId, S.owner.principal, "position", { code: "DEV", title: "Developer" })).id as string;
  DEPT = (await ctx.services.org.create(T.tenantId, S.owner.principal, "department", { code: "ENG", name: "Engineering" })).id as string;
});
afterAll(() => ctx.close());

const create = (over: Record<string, unknown> = {}, who: Principal = hr) => ctx.services.employees.create(T.tenantId, who, employeeInput(over));
/** A fresh 10-digit SSS number, formatted two ways: the same ID written differently must still be recognised as the same ID. */
let sssCounter = 3_300_000_000;
const freshSss = (): { digits: string; formatted: string } => {
  const digits = String(++sssCounter);
  return { digits, formatted: `${digits.slice(0, 2)}-${digits.slice(2, 9)}-${digits.slice(9)}` };
};

describe("creating employees", () => {
  it("creates the employee with a generated number, a hire row, and no plaintext IDs in the profile", async () => {
    const e = await create({ sssNo: SSS, tin: TIN, positionId: POS, departmentId: DEPT, mobile: "+63 917 123 4567" });
    expect(e.employeeNo).toMatch(/^EMP-\d{6}$/);
    expect(e).toMatchObject({ status: "active", dateHired: "2024-02-01", firstName: "Ana" });
    expect(e.govIds).toEqual({ sssNo: "********", philhealthNo: null, pagibigNo: null, tin: "********" });
    expect(JSON.stringify(e)).not.toContain("3312345678");
    expect(e.employment).toMatchObject({ eventType: "hire", effectiveFrom: "2024-02-01", effectiveTo: null, positionId: POS, departmentId: DEPT, employmentType: "regular" });
    const second = await create();
    expect(Number(second.employeeNo.slice(4))).toBe(Number(e.employeeNo.slice(4)) + 1);
  });

  it("gives a default company to a tenant that has none, and uses it", async () => {
    const e = await create();
    const co = (await ctx.admin.query(`SELECT id, code FROM company WHERE tenant_id=$1`, [T.tenantId])).rows;
    expect(co).toHaveLength(1);
    expect(e.companyId).toBe(co[0].id);
  });

  it("a hire date in the future makes a pre-hire employee who does not use a seat", async () => {
    const before = (await ctx.services.seats.status(T.tenantId)).used;
    const e = await create({ dateHired: "2099-01-01" });
    expect(e.status).toBe("pre_hire");
    expect((await ctx.services.seats.status(T.tenantId)).used).toBe(before);
  });

  it("validates input and names every problem", async () => {
    await expect(create({ firstName: "", sex: "Z", emailWork: "nope" })).rejects.toMatchObject({ status: 400, code: "validation_error" });
    await expect(create({ sssNo: "12" })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/sssNo/) });
    await expect(create({ birthDate: "2020-01-01" })).rejects.toMatchObject({ status: 400 });
    await expect(create({ salary: "30000" })).rejects.toMatchObject({ status: 400 }); // salary goes through compensation only
  });

  it("refuses a duplicate employee number or work email, in any letter case", async () => {
    const a = await create({ employeeNo: "NG-000900", emailWork: "dupe.one@example.test" });
    await expect(create({ employeeNo: "NG-000900" })).rejects.toMatchObject({ status: 409, code: "duplicate_employee_no" });
    await expect(create({ emailWork: "DUPE.ONE@example.test" })).rejects.toMatchObject({ status: 409, code: "duplicate_email" });
    expect(a.employeeNo).toBe("NG-000900");
  });

  it("detects a likely duplicate person by name and birth date, or by government ID however it is formatted, unless told otherwise", async () => {
    const sss = freshSss();
    const a = await create({ firstName: "Maria", lastName: "Santos", birthDate: "1985-07-07", sssNo: sss.formatted, philhealthNo: PHILHEALTH });
    await expect(create({ firstName: "maria", lastName: "SANTOS", birthDate: "1985-07-07" })).rejects.toMatchObject({ status: 409, code: "possible_duplicate" });
    const byId = await create({ firstName: "Someone", lastName: "Else", birthDate: "1970-01-01", sssNo: sss.digits }).catch((e) => e);
    expect(byId).toMatchObject({ status: 409, code: "possible_duplicate" });
    expect(JSON.stringify(byId.matches ?? byId.message)).toContain(a.employeeNo);
    expect(JSON.stringify(byId)).not.toContain(sss.digits);
    const forced = await create({ firstName: "Maria", lastName: "Santos", birthDate: "1985-07-07", allowDuplicate: true });
    expect(forced.id).not.toBe(a.id);
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='employee.create'`, [T.tenantId, forced.id])).rows[0];
    expect(audit.after).toMatchObject({ allowDuplicate: true });
  });

  it("only people who manage employees can create them; compensation needs its own permission", async () => {
    for (const who of [S.payroll.principal, S.employeeRole.principal, S.auditor.principal, S.approver.principal]) {
      await expect(create({}, who)).rejects.toMatchObject({ status: 403 });
    }
    await expect(create({ compensation: { effectiveFrom: "2024-02-01", payBasis: "monthly", basicRate: "30000", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "x" } })).rejects.toMatchObject({ status: 403 });
    const withComp = await ctx.services.employees.create(T.tenantId, S.owner.principal, employeeInput({ compensation: { effectiveFrom: "2024-02-01", payBasis: "monthly", basicRate: "30000", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "Hire" } }));
    expect((await ctx.services.employees.compensationHistory(T.tenantId, S.owner.principal, withComp.id))).toHaveLength(1);
  });

  it("links an employee to a user account, once", async () => {
    const user = await ctx.addUser(T, "employee");
    const e = await create({ userId: user.userId });
    expect(e.userId).toBe(user.userId);
    await expect(create({ userId: user.userId })).rejects.toMatchObject({ status: 409, code: "user_already_linked" });
    await expect(create({ userId: "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b" })).rejects.toMatchObject({ status: 400, code: "unknown_reference" });
  });

  it("creation and its audit row commit together; no sensitive values reach the audit log", async () => {
    const sss = freshSss();
    const e = await create({ sssNo: sss.formatted });
    const audit = (await ctx.admin.query(`SELECT action, before, after FROM audit_log WHERE tenant_id=$1 AND entity_id=$2`, [T.tenantId, e.id])).rows;
    expect(audit.map((a) => a.action)).toContain("employee.create");
    expect(JSON.stringify(audit)).not.toContain(sss.digits);
    expect(JSON.stringify(audit)).not.toContain(sss.formatted);
    expect(JSON.stringify(audit)).toContain("sssNo"); // the field NAME is recorded, never its value
  });
});

describe("positions and managers", () => {
  it("a position with a headcount of one refuses a second person, and a separation frees it", async () => {
    const p = (await ctx.services.org.create(T.tenantId, S.owner.principal, "position", { code: "CEO", title: "Chief", headcount: 1 })).id as string;
    const first = await create({ positionId: p });
    await expect(create({ positionId: p })).rejects.toMatchObject({ status: 409, code: "position_full" });
    await ctx.services.employees.recordEvent(T.tenantId, hr, first.id, { eventType: "separation", effectiveFrom: "2025-01-01", reason: "Resigned" });
    await expect(create({ positionId: p })).resolves.toBeTruthy();
  });

  it("refuses a manager who is the employee themselves, or who would make a loop", async () => {
    const a = await create();
    const b = await create({ managerEmployeeId: a.id });
    await expect(ctx.services.employees.recordEvent(T.tenantId, hr, a.id, { eventType: "transfer", effectiveFrom: "2025-01-01", managerEmployeeId: a.id, reason: "r" })).rejects.toMatchObject({ status: 400, code: "manager_cycle" });
    await expect(ctx.services.employees.recordEvent(T.tenantId, hr, a.id, { eventType: "transfer", effectiveFrom: "2025-01-01", managerEmployeeId: b.id, reason: "r" })).rejects.toMatchObject({ status: 400, code: "manager_cycle" });
  });

  it("org items are unique by code, and tenant-level setup needs org.manage", async () => {
    await expect(ctx.services.org.create(T.tenantId, S.owner.principal, "department", { code: "ENG", name: "Again" })).rejects.toMatchObject({ status: 409 });
    await expect(ctx.services.org.create(T.tenantId, S.employeeRole.principal, "department", { code: "X1", name: "x" })).rejects.toMatchObject({ status: 403 });
    // adding a company changes how people are filed, so it happens in a tenant of its own
    const solo = await ctx.newTenant("hr1co");
    const s3 = await staff(ctx, solo);
    await expect(ctx.services.org.create(solo.tenantId, s3.hr.principal, "company", { code: "SECOND", name: "Second Co" })).rejects.toMatchObject({ status: 403 }); // only a tenant-wide admin adds a company
    await expect(ctx.services.org.create(solo.tenantId, s3.owner.principal, "company", { code: "SECOND", name: "Second Co" })).resolves.toBeTruthy();
  });
});

describe("updating", () => {
  it("changes personal details, audits the names of what changed, and never the values of sensitive ones", async () => {
    const e = await create({ sssNo: freshSss().formatted });
    const u = await ctx.services.employees.update(T.tenantId, hr, e.id, { mobile: "+63 918 000 0000", civilStatus: "married", tin: TIN });
    expect(u).toMatchObject({ mobile: "+63 918 000 0000", civilStatus: "married" });
    expect(u.govIds.tin).toBe("********");
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 AND action='employee.update'`, [T.tenantId, e.id])).rows[0];
    expect(audit.after.changed.sort()).toEqual(["civilStatus", "mobile", "tin"]);
    expect(JSON.stringify(audit)).not.toMatch(/123456789|918 000/);
  });

  it("cannot change the employee number, status or hire date through a plain update, and rejects unknown fields", async () => {
    const e = await create();
    for (const patch of [{ employeeNo: "X" }, { status: "separated" }, { dateHired: "2020-01-01" }, { salary: "1" }]) {
      await expect(ctx.services.employees.update(T.tenantId, hr, e.id, patch as never)).rejects.toMatchObject({ status: 400 });
    }
  });

  it("an employee cannot edit their own record here (profile changes go through approval, Block 13)", async () => {
    const user = await ctx.addUser(T, "employee");
    const e = await create({ userId: user.userId });
    const me = await ctx.services.access.loadPrincipal(T.tenantId, user.userId);
    await expect(ctx.services.employees.update(T.tenantId, me, e.id, { mobile: "+63 900 000 0000" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("separation", () => {
  it("disables the linked account and ends its sessions, frees the seat, and stops later changes", async () => {
    const user = await ctx.addUser(T, "employee");
    const signed = await ctx.signIn(T, user);
    const e = await create({ userId: user.userId });
    const used = (await ctx.services.seats.status(T.tenantId)).used;
    await ctx.services.employees.recordEvent(T.tenantId, hr, e.id, { eventType: "separation", effectiveFrom: "2025-01-01", reason: "Resigned" });

    expect((await ctx.services.employees.get(T.tenantId, hr, e.id)).status).toBe("separated");
    expect((await ctx.services.seats.status(T.tenantId)).used).toBe(used - 1);
    expect((await ctx.http("GET", "/v1/sessions", { token: signed.accessToken })).status).toBe(401); // the session is gone
    expect((await ctx.rawLogin(T.slug, { email: user.email, password: PASSWORD })).status).toBe(401); // and so is the account
    await expect(ctx.services.employees.recordEvent(T.tenantId, hr, e.id, { eventType: "transfer", effectiveFrom: "2025-06-01", departmentId: DEPT, reason: "r" })).rejects.toMatchObject({ code: "after_end" });
  });

  it("a future separation takes effect only when its date arrives (daily sweep)", async () => {
    const e = await create();
    await ctx.services.employees.recordEvent(T.tenantId, hr, e.id, { eventType: "separation", effectiveFrom: "2099-06-30", reason: "Contract end" });
    expect((await ctx.services.employees.get(T.tenantId, hr, e.id)).status).toBe("active");
    await ctx.services.employees.sweepSeparations(T.tenantId);
    expect((await ctx.services.employees.get(T.tenantId, hr, e.id)).status).toBe("active");
    ctx.clock.advance(80 * 365 * 86_400_000); // 80 years later
    try {
      await ctx.services.employees.sweepSeparations(T.tenantId);
      expect((await ctx.services.employees.get(T.tenantId, hr, e.id)).status).toBe("separated");
    } finally {
      ctx.clock.advance(-80 * 365 * 86_400_000);
    }
  });
});

describe("fixing a separation entered wrong", () => {
  const E = () => ctx.services.employees;
  const history = async (id: string) => (await E().employmentHistory(T.tenantId, hr, id)) as Array<Record<string, unknown>>;
  const separate = (id: string, effectiveFrom: string, reason: string) => E().recordEvent(T.tenantId, hr, id, { eventType: "separation", effectiveFrom, reason });

  it("changes the date and reason, keeps the person separated and the account off, and audits it", async () => {
    const user = await ctx.addUser(T, "employee");
    const e = await create({ userId: user.userId });
    await separate(e.id, "2025-01-01", "self reason");
    const r = await E().correctSeparation(T.tenantId, hr, e.id, { effectiveFrom: "2025-01-15", reason: "Resigned, last day 14 Jan" });
    expect(r).toMatchObject({ effectiveFrom: "2025-01-15", status: "separated" });
    const h = await history(e.id);
    expect(h.map((x) => x["eventType"])).toEqual(["hire", "separation"]);
    expect(h[0]).toMatchObject({ effectiveTo: "2025-01-14" });
    expect(h[1]).toMatchObject({ effectiveFrom: "2025-01-15", reason: "Resigned, last day 14 Jan" });
    expect((await E().get(T.tenantId, hr, e.id)).separatedOn).toBe("2025-01-15");
    expect((await ctx.rawLogin(T.slug, { email: user.email, password: PASSWORD })).status).toBe(401);
    const audit = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'employment.separation_corrected'`, [T.tenantId, e.id])).rows;
    expect(audit.length).toBe(1);
  });

  it("refuses a date before the hire, or a missing reason, and leaves the separation as it was", async () => {
    const e = await create();
    await separate(e.id, "2025-03-01", "Resigned");
    await expect(E().correctSeparation(T.tenantId, hr, e.id, { effectiveFrom: "2020-01-01", reason: "x" })).rejects.toMatchObject({ code: "before_hire" });
    await expect(E().correctSeparation(T.tenantId, hr, e.id, { effectiveFrom: "2025-03-05", reason: "" })).rejects.toMatchObject({ status: 400 });
    expect((await E().get(T.tenantId, hr, e.id)).separatedOn).toBe("2025-03-01");
    expect((await history(e.id)).at(-1)).toMatchObject({ eventType: "separation", effectiveFrom: "2025-03-01", reason: "Resigned" });
  });

  it("cancelling reinstates the person: active, the account back on, the seat taken, the old entry open again", async () => {
    const user = await ctx.addUser(T, "employee");
    const e = await create({ userId: user.userId });
    await separate(e.id, "2025-02-01", "Wrong person");
    const used = (await ctx.services.seats.status(T.tenantId)).used;
    const r = await E().cancelSeparation(T.tenantId, hr, e.id, { reason: "Entered on the wrong employee" });
    expect(r).toMatchObject({ status: "active" });
    expect((await ctx.services.seats.status(T.tenantId)).used).toBe(used + 1);
    expect((await ctx.rawLogin(T.slug, { email: user.email, password: PASSWORD })).status).toBe(200);
    const h = await history(e.id);
    expect(h.map((x) => x["eventType"])).toEqual(["hire"]);
    expect(h[0]).toMatchObject({ effectiveTo: null });
    expect((await E().get(T.tenantId, hr, e.id)).separatedOn ?? null).toBeNull();
    // and the person can be separated again properly
    await separate(e.id, "2025-04-01", "Resigned");
    expect((await E().get(T.tenantId, hr, e.id)).status).toBe("separated");
  });

  it("does not switch an account back on that someone else disabled for another reason", async () => {
    const user = await ctx.addUser(T, "employee");
    const e = await create({ userId: user.userId });
    await separate(e.id, "2025-02-01", "Resigned");
    // an owner brings the account back and then switches it off again by hand (a security hold), after the separation
    const owner = { userId: S.owner.principal.userId, roles: ["owner"] };
    await ctx.services.users.enable(T.tenantId, user.userId, owner);
    await ctx.services.users.disable(T.tenantId, user.userId, owner);
    await E().cancelSeparation(T.tenantId, hr, e.id, { reason: "Mistake" });
    expect((await E().get(T.tenantId, hr, e.id)).status).toBe("active");
    const [u] = (await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [user.userId])).rows;
    expect(u.status).toBe("disabled"); // the hold was not this separation's doing, so it stays
  });

  it("cancelling needs a free seat and a reason, and a future separation can be cancelled or moved too", async () => {
    const small = await ctx.newTenant("hrsepfix", { seatLimit: 2 });
    const s2 = await staff(ctx, small);
    const mk = () => ctx.services.employees.create(small.tenantId, s2.hr.principal, employeeInput());
    const a = await mk();
    await mk();
    await ctx.services.employees.recordEvent(small.tenantId, s2.hr.principal, a.id, { eventType: "separation", effectiveFrom: "2025-01-01", reason: "Resigned" });
    await mk(); // takes the freed seat
    await expect(ctx.services.employees.cancelSeparation(small.tenantId, s2.hr.principal, a.id, { reason: "Mistake" })).rejects.toMatchObject({ code: "seat_limit_exceeded" });
    await expect(ctx.services.employees.cancelSeparation(small.tenantId, s2.hr.principal, a.id, {})).rejects.toMatchObject({ status: 400 });
    expect((await ctx.services.employees.get(small.tenantId, s2.hr.principal, a.id)).status).toBe("separated");

    const f = await create();
    await separate(f.id, "2099-06-30", "Contract end");
    await E().correctSeparation(T.tenantId, hr, f.id, { effectiveFrom: "2099-07-31", reason: "Contract extended a month" });
    expect((await history(f.id)).at(-1)).toMatchObject({ effectiveFrom: "2099-07-31" });
    await E().cancelSeparation(T.tenantId, hr, f.id, { reason: "Contract renewed" });
    expect((await history(f.id)).map((x) => x["eventType"])).toEqual(["hire"]);
    expect((await E().get(T.tenantId, hr, f.id)).status).toBe("active");
  });

  it("is refused for a person without the right to manage employees, and for another tenant's employee", async () => {
    const e = await create();
    await separate(e.id, "2025-05-01", "Resigned");
    for (const who of [S.employeeRole.principal, S.auditor.principal, S.payroll.principal]) {
      await expect(E().cancelSeparation(T.tenantId, who, e.id, { reason: "x" })).rejects.toMatchObject({ status: expect.any(Number) });
      await expect(E().correctSeparation(T.tenantId, who, e.id, { effectiveFrom: "2025-05-02", reason: "x" })).rejects.toMatchObject({ status: expect.any(Number) });
    }
    const other = await ctx.newTenant("hrsepother", { seatLimit: 5 });
    const s3 = await staff(ctx, other);
    await expect(E().cancelSeparation(other.tenantId, s3.hr.principal, e.id, { reason: "x" })).rejects.toMatchObject({ status: 404 });
    expect((await E().get(T.tenantId, hr, e.id)).status).toBe("separated");
  });
});

describe("AC-05 on real employees: the seat limit", () => {
  it("blocks the employee that would exceed the limit with a clear message, and leaves existing staff alone", async () => {
    const small = await ctx.newTenant("hr1seat", { seatLimit: 3 });
    const s2 = await staff(ctx, small);
    const mk = (over: Record<string, unknown> = {}) => ctx.services.employees.create(small.tenantId, s2.hr.principal, employeeInput(over));
    const first = await mk();
    await mk();
    await mk();
    await expect(mk()).rejects.toMatchObject({ status: 409, code: "seat_limit_exceeded", message: expect.stringMatching(/seat limit of 3/) });
    expect((await ctx.services.seats.status(small.tenantId)).used).toBe(3);
    // existing staff are untouched and can still be changed, paid (no block on existing work) and separated
    await expect(ctx.services.employees.update(small.tenantId, s2.hr.principal, first.id, { mobile: "+63 900 111 2222" })).resolves.toBeTruthy();
    await ctx.services.employees.recordEvent(small.tenantId, s2.hr.principal, first.id, { eventType: "separation", effectiveFrom: "2025-01-01", reason: "Resigned" });
    await expect(mk()).resolves.toBeTruthy(); // the freed seat is reusable
  });

  it("is race-safe: five simultaneous hires into three free seats produce exactly three employees", async () => {
    const small = await ctx.newTenant("hr1race", { seatLimit: 3 });
    const s2 = await staff(ctx, small);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => ctx.services.employees.create(small.tenantId, s2.hr.principal, employeeInput())),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results.filter((x): x is PromiseRejectedResult => x.status === "rejected")) expect(r.reason).toMatchObject({ code: "seat_limit_exceeded" });
    expect((await ctx.services.seats.status(small.tenantId)).used).toBe(3);
  });

  it("on-leave staff keep their seat; pre-hires and separated staff do not", async () => {
    const small = await ctx.newTenant("hr1seat2", { seatLimit: 10 });
    const s2 = await staff(ctx, small);
    const e = await ctx.services.employees.create(small.tenantId, s2.hr.principal, employeeInput());
    await ctx.services.employees.create(small.tenantId, s2.hr.principal, employeeInput({ dateHired: "2099-01-01" }));
    expect((await ctx.services.seats.status(small.tenantId)).used).toBe(1);
    await ctx.admin.query(`UPDATE employee SET status='on_leave' WHERE id=$1`, [e.id]);
    expect((await ctx.services.seats.status(small.tenantId)).used).toBe(1);
    await ctx.admin.query(`UPDATE employee SET status='separated' WHERE id=$1`, [e.id]);
    expect((await ctx.services.seats.status(small.tenantId)).used).toBe(0);
  });
});

describe("role matrix sync", () => {
  it("restores default grants a tenant is missing (tenants created before a block added them), and never removes anything", async () => {
    const old = await ctx.newTenant("hr1sync");
    const removed = await ctx.admin.query(
      `DELETE FROM role_permission WHERE tenant_id=$1 AND permission IN ('employee.read','workflow.manage') RETURNING id`, [old.tenantId]);
    const removedFields = await ctx.admin.query(`DELETE FROM role_field_rule WHERE tenant_id=$1 RETURNING id`, [old.tenantId]);
    expect(removed.rowCount).toBeGreaterThan(0);
    expect(removedFields.rowCount).toBeGreaterThan(0);
    // a custom grant must survive
    const role = (await ctx.admin.query(`SELECT id FROM role WHERE tenant_id=$1 AND key='employee'`, [old.tenantId])).rows[0].id;
    await ctx.admin.query(`INSERT INTO role_permission (id, tenant_id, role_id, permission, scope) VALUES (gen_random_uuid(), $1, $2, 'user.manage', 'own')`, [old.tenantId, role]);
    const added = await ctx.services.roles.syncDefaults(old.tenantId);
    expect(added).toBe(removed.rowCount! + removedFields.rowCount!);
    const have = async (sql: string) => Number((await ctx.admin.query(sql, [old.tenantId])).rows[0].count);
    expect(await have(`SELECT count(*) FROM role_permission WHERE tenant_id=$1 AND permission='employee.read'`)).toBeGreaterThan(0);
    expect(await have(`SELECT count(*) FROM role_field_rule WHERE tenant_id=$1`)).toBe(removedFields.rowCount);
    expect(await have(`SELECT count(*) FROM role_permission WHERE tenant_id=$1 AND permission='user.manage' AND scope='own'`)).toBe(1);
    expect(await ctx.services.roles.syncDefaults(old.tenantId)).toBe(0); // idempotent
  });
});
