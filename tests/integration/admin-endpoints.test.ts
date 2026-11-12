import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Block 13b-4: the read endpoints the administration screens need and did not have (audit log, access log, chain check), the company
// settings update, the rest days read-back, and the one-call rules status for the payroll banner. Each is tried by someone who should not
// be able to use it. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let other: TestTenant;
const tok: Record<string, string> = {};
let empId: string;
const as = (who: string, method: string, path: string, body?: unknown) => ctx.http(method, path, { token: tok[who]!, ...(body !== undefined ? { body } : {}) });
const refused = (r: { status: number }, what = "") => expect([403, 404], `${what} status ${r.status}`).toContain(r.status);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("admin-ep", { seatLimit: 30 });
  other = await ctx.newTenant("admin-ep2");
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  for (const role of ["auditor", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) tok[role] = (await ctx.signIn(T, await ctx.addUser(T, role))).accessToken;
  tok["otherOwner"] = (await ctx.signIn(other, other.owner)).accessToken;
  empId = (await as("owner", "POST", "/v1/employees", { firstName: "Audit", lastName: "Subject", birthDate: "1990-01-01", sex: "F", emailWork: "audit.subject@ep.test", dateHired: "2024-01-01", employmentType: "regular", sssNo: "33-1234567-8" })).body.id;
  await as("owner", "POST", `/v1/employees/${empId}/reveal`, { fields: ["sss_no"], reason: "Checking the number for the audit test" });
});
afterAll(() => ctx.close());

describe("the audit log", () => {
  it("an owner and an auditor can read it, with filters and paging; nobody else can", async () => {
    for (const who of ["owner", "auditor"]) {
      const r = await as(who, "GET", "/v1/audit-log?limit=5");
      expect(r.status, who).toBe(200);
      expect(r.body.total).toBeGreaterThan(5);
      expect(r.body.items).toHaveLength(5);
      expect(Object.keys(r.body.items[0]).sort()).toEqual(["action", "actorRole", "actorUserId", "after", "before", "entity", "entityId", "hash", "id", "ip", "occurredAt", "reason", "seq"].sort());
    }
    const page2 = await as("owner", "GET", "/v1/audit-log?limit=5&offset=5");
    const page1 = await as("owner", "GET", "/v1/audit-log?limit=5&offset=0");
    expect(page2.body.items.map((x: any) => x.id)).not.toEqual(page1.body.items.map((x: any) => x.id));
    for (const who of ["hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) refused(await as(who, "GET", "/v1/audit-log"), who);
  });

  it("filters by action prefix, entity and a date range, newest first", async () => {
    const r = await as("owner", "GET", `/v1/audit-log?entity=employee&entityId=${empId}`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items.every((x: any) => x.entity === "employee" && x.entityId === empId)).toBe(true);
    const a = await as("owner", "GET", "/v1/audit-log?action=employee.&limit=50");
    expect(a.body.items.length).toBeGreaterThan(0);
    expect(a.body.items.every((x: any) => x.action.startsWith("employee."))).toBe(true);
    const times = a.body.items.map((x: any) => Date.parse(x.occurredAt));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    const none = await as("owner", "GET", "/v1/audit-log?from=2001-01-01&to=2001-01-02");
    expect(none.body.total).toBe(0);
    for (const bad of ["?limit=0", "?limit=500", "?offset=-1", "?from=yesterday", "?entityId=not-an-id", "?actorUserId=x"]) expect((await as("owner", "GET", `/v1/audit-log${bad}`)).status, bad).toBe(400);
  });

  it("shows only this company's entries, and never a hidden value", async () => {
    const mine = JSON.stringify((await as("owner", "GET", "/v1/audit-log?limit=200")).body);
    const theirs = (await as("otherOwner", "GET", "/v1/audit-log?limit=200")).body;
    expect(JSON.stringify(theirs)).not.toContain(empId);
    expect(mine).not.toMatch(/3312345678|33-1234567-8/);
    expect(theirs.items.every((x: any) => x.entityId !== empId)).toBe(true);
  });
});

describe("the access log", () => {
  it("shows who read hidden details, which fields and why, to an owner and an auditor only", async () => {
    for (const who of ["owner", "auditor"]) {
      const r = await as(who, "GET", `/v1/access-log?entityId=${empId}`);
      expect(r.status, who).toBe(200);
      const hit = r.body.items.find((x: any) => x.reason === "Checking the number for the audit test");
      expect(hit, who).toBeTruthy();
      expect(hit.fields).toContain("sss_no");
      expect(Object.keys(hit).sort()).toEqual(["actorRole", "actorUserId", "entity", "entityId", "fields", "id", "ip", "occurredAt", "reason"].sort());
      expect(JSON.stringify(hit)).not.toMatch(/3312345678/);
    }
    for (const who of ["hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) refused(await as(who, "GET", "/v1/access-log"), who);
    expect(JSON.stringify((await as("otherOwner", "GET", "/v1/access-log")).body)).not.toContain(empId);
    expect((await as("owner", "GET", "/v1/access-log?limit=0")).status).toBe(400);
  });
});

describe("the chain check", () => {
  it("says every month of this company's log is intact, and who may ask", async () => {
    const r = await as("auditor", "GET", "/v1/audit-log/verification");
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.months.length).toBeGreaterThan(0);
    expect(r.body.months.every((m: any) => m.ok && m.entries > 0 && m.firstBadSeq === null)).toBe(true);
    for (const who of ["hr_admin", "payroll_officer", "manager", "employee"]) refused(await as(who, "GET", "/v1/audit-log/verification"), who);
  });

  it("finds a changed entry and names where, then is intact again once the change is put back", async () => {
    const row = (await ctx.admin.query(`SELECT id, after FROM audit_log WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1`, [T.tenantId])).rows[0];
    // the way only a superuser can edit the table: triggers off for THIS transaction only (never for the table, other tests are writing to it)
    const attack = async (after: unknown) => {
      const c = await ctx.admin.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(`UPDATE audit_log SET after = $2::jsonb WHERE id = $1`, [row.id, after === null ? null : JSON.stringify(after)]);
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    };
    await attack({ tampered: true });
    try {
      const bad = await as("owner", "GET", "/v1/audit-log/verification");
      expect(bad.body.ok).toBe(false);
      const month = bad.body.months.find((m: any) => !m.ok);
      expect(month.firstBadSeq).toBeGreaterThan(0);
      expect(month.problem).toMatch(/changed|hash/i);
    } finally {
      await attack(row.after);
    }
    expect((await as("owner", "GET", "/v1/audit-log/verification")).body.ok).toBe(true);
  });
});

describe("company settings", () => {
  it("an owner can change the name and the minimum password length, with an audit entry; nobody else can", async () => {
    const r = await as("owner", "PATCH", "/v1/tenant", { name: "Renamed Company", passwordMinLength: 14 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "Renamed Company", passwordMinLength: 14 });
    expect((await as("owner", "GET", "/v1/tenant")).body.passwordMinLength).toBe(14);
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.settings_changed'`, [T.tenantId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toMatchObject({ name: "Renamed Company", passwordMinLength: 14 });
    for (const who of ["auditor", "hr_admin", "payroll_officer", "payroll_approver", "manager", "employee"]) refused(await as(who, "PATCH", "/v1/tenant", { name: "Hijacked" }), who);
    expect((await as("owner", "GET", "/v1/tenant")).body.name).toBe("Renamed Company");
    // another company's owner cannot reach this one, and cannot smuggle an id or a seat limit into their own
    expect((await as("otherOwner", "PATCH", "/v1/tenant", { id: T.tenantId, name: "x" })).status).toBe(400);
    expect((await as("otherOwner", "PATCH", "/v1/tenant", { seatLimit: 9999 })).status).toBe(400);
    expect((await ctx.admin.query(`SELECT seat_limit FROM tenant WHERE id = $1`, [other.tenantId])).rows[0].seat_limit).toBe(10);
  });

  it("refuses a password length that is too short or too long, and an empty change", async () => {
    for (const body of [{ passwordMinLength: 7 }, { passwordMinLength: 129 }, { passwordMinLength: "twelve" }, { name: "" }, {}]) expect((await as("owner", "PATCH", "/v1/tenant", body)).status, JSON.stringify(body)).toBe(400);
  });
});

describe("rest days", () => {
  it("can be read back: the default until set, then what was saved", async () => {
    const before = await as("hr_admin", "GET", "/v1/leave/rest-days");
    expect(before.status).toBe(200);
    expect(before.body).toEqual({ restDays: [0, 6], isDefault: true });
    expect((await as("hr_admin", "PUT", "/v1/leave/rest-days", { restDays: [0] })).status).toBe(200);
    expect((await as("employee", "GET", "/v1/leave/rest-days")).body).toEqual({ restDays: [0], isDefault: false });
    refused(await as("employee", "PUT", "/v1/leave/rest-days", { restDays: [1] }), "employee set");
  });
});

describe("the payroll rules status", () => {
  let W: PayrollWorld;
  it("lists the rules in use that nobody has verified, in one call, for payroll roles only", async () => {
    W = await payrollWorld(ctx, "admin-ep-pay");
    const officer = (await ctx.signIn(W.T, W.S.payroll.user)).accessToken;
    const r = await ctx.http("GET", "/v1/payroll/rules-status", { token: officer });
    expect(r.status).toBe(200);
    expect(r.body.unverified.sort()).toEqual(["policy.pay_ot_ordinary", "policy.test_contribution", "policy.test_employer_share", "policy.test_tax"]);
    expect(r.body.inUse).toBeGreaterThanOrEqual(4);
    const emp = (await ctx.signIn(W.T, { email: W.emp.email, password: PASSWORD })).accessToken;
    refused(await ctx.http("GET", "/v1/payroll/rules-status", { token: emp }));
    const hr = (await ctx.signIn(W.T, W.S.hr.user)).accessToken;
    refused(await ctx.http("GET", "/v1/payroll/rules-status", { token: hr }));
  });
});
