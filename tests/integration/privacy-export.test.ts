import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { BANK, SALARY, SSS, TIN } from "./hr-helpers";
import { privacyWorld, SENSITIVE_VALUES, type PrivacyWorld } from "./privacy-helpers";

// Export of a person's own data, in a readable form, logged. The person's own export carries their government numbers, bank account and
// salary, read through the logged reader as themselves; an export a staff member produces for a request shows only that they are on
// file. Nobody else's data is in either.
let ctx: TestContext;
let W: PrivacyWorld;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "exp");
  await W.as("hr", "POST", "/v1/privacy/consent", { employeeId: W.emp.empId, purpose: "payroll_processing", legalBasis: "contract", status: "not_required", source: "contract" });
});
afterAll(() => ctx.close());

const own = async (qs = "") => W.as("employee", "GET", `/v1/me/data-export${qs}`);

describe("an employee's own export", () => {
  it("is a readable file with each kind of data the product holds about them", async () => {
    const r = await own();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ format: "json", filename: expect.stringMatching(/^my-data-.*\.json$/) });
    const data = JSON.parse(r.body.content);
    expect(Object.keys(data.sections).sort()).toEqual(["account", "attendance", "compensation", "consent", "documents", "employment", "governmentIds", "leave", "notices", "payslips", "privacyRequests", "profile", "certificates", "kpi"].sort());
    expect(data.sections.profile).toMatchObject({ employeeNo: W.emp.employeeNo, firstName: expect.any(String), workEmail: W.emp.email.length ? expect.any(String) : expect.anything() });
    expect(data.sections.consent.length).toBe(1);
    expect(data.sections.employment.length).toBeGreaterThan(0);
    expect(data.generatedAt).toBeTruthy();
  });

  it("holds the person's own government numbers, bank account and salary, read through the logged reader with a reason", async () => {
    const before = Number((await ctx.admin.query(`SELECT count(*) AS n FROM access_log WHERE tenant_id = $1 AND entity_id = $2`, [W.T.tenantId, W.emp.empId])).rows[0].n);
    const data = JSON.parse((await own()).body.content);
    // numbers are stored without punctuation
    expect(data.sections.governmentIds).toMatchObject({ sss_no: SSS.replace(/-/g, ""), tin: TIN.replace(/-/g, "") });
    expect(data.sections.compensation.salary).toBe(SALARY);
    expect(data.sections.compensation.bank_account).toBe(BANK);
    const rows = (await ctx.admin.query(`SELECT actor_user_id, fields, reason FROM access_log WHERE tenant_id = $1 AND entity_id = $2 ORDER BY occurred_at DESC`, [W.T.tenantId, W.emp.empId])).rows;
    expect(rows.length).toBeGreaterThan(before);
    const mine = rows.find((x) => x.actor_user_id === W.emp.userId && /data subject export/i.test(x.reason));
    expect(mine, "an access log row for the export").toBeTruthy();
    expect(mine.fields).toEqual(expect.arrayContaining(["sss_no", "tin", "salary", "bank_account"]));
  });

  it("is written to the audit log with the sections and the format, and never a value", async () => {
    await own();
    const rows = (await ctx.admin.query(`SELECT actor_user_id, after FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.export' AND entity_id = $2`, [W.T.tenantId, W.emp.empId])).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].actor_user_id).toBe(W.emp.userId);
    expect(rows[0].after).toMatchObject({ format: "json", scope: "self", sections: expect.arrayContaining(["profile", "governmentIds"]) });
    const text = JSON.stringify(rows);
    for (const v of SENSITIVE_VALUES) expect(text, v).not.toContain(v);
  });

  it("can be read as plain text, headed in words", async () => {
    const r = await own("?format=text");
    expect(r.body).toMatchObject({ format: "text", filename: expect.stringMatching(/^my-data-.*\.txt$/) });
    expect(r.body.content).toMatch(/Your personal data/);
    expect(r.body.content).toMatch(/Employee number:\s+\S+/);
    expect(r.body.content).toMatch(/Government numbers/i);
    expect((await own("?format=pdf")).status).toBe(400);
  });

  it("holds nothing about anyone else", async () => {
    const text = (await own()).body.content as string;
    expect(text).not.toContain(W.emp2.email);
    expect(text).not.toContain(W.emp2.empId);
    expect(text).not.toContain(W.emp2.employeeNo);
  });

  it("belongs to the person asking: a user with no employee record has none, and an unrelated request id is refused", async () => {
    expect((await W.as("owner", "GET", "/v1/me/data-export")).status).toBe(404);
    const theirs = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp2.empId, requestType: "access", channel: "email", details: "A copy of the data held" })).body.id;
    expect((await own(`?requestId=${theirs}`)).status).toBe(404);
  });

  it("when it answers the person's own access request, that request's timeline says so", async () => {
    const id = (await W.as("employee", "POST", "/v1/me/privacy-requests", { requestType: "access", details: "A copy of my data please" })).body.id;
    expect((await own(`?requestId=${id}`)).status).toBe(200);
    const events = (await W.as("hr", "GET", `/v1/privacy/requests/${id}`)).body.events.map((e: any) => e.eventType);
    expect(events).toContain("export_produced");
  });
});

describe("an export produced by staff for a request", () => {
  it("shows that numbers, bank account and salary are on file but never their values, and says it is masked", async () => {
    const id = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "access", channel: "in_person", details: "Asked in person for a copy" })).body.id;
    const r = await W.as("hr", "POST", `/v1/privacy/requests/${id}/export`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const v of SENSITIVE_VALUES) expect(r.body.content, v).not.toContain(v);
    const data = JSON.parse(r.body.content);
    expect(data.masked).toBe(true);
    expect(data.sections.governmentIds).toMatchObject({ sss_no: "on file", tin: "on file", philhealth_no: "not on file" });
    expect(data.sections.compensation).toMatchObject({ salary: "on file", bank_account: "on file" });
    expect(r.body.note).toMatch(/own export|self-service|signed in/i);
    const logged = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.export' AND entity_id = $2 AND after->>'scope' = 'request'`, [W.T.tenantId, W.emp.empId])).rows;
    expect(logged.length).toBeGreaterThan(0);
    expect(logged[0].after).toMatchObject({ requestId: id, masked: true });
    const events = (await W.as("hr", "GET", `/v1/privacy/requests/${id}`)).body.events.map((e: any) => e.eventType);
    expect(events).toContain("export_produced");
    // staff never read a hidden value for it: nothing was added to the access log
    const reads = (await ctx.admin.query(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND reason LIKE $2`, [W.T.tenantId, `%${id}%`])).rows[0].n;
    expect(reads).toBe(0);
  });

  it("is only for an access request, and only for staff who may handle requests", async () => {
    const corr = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "correction", channel: "email", details: "Fix my birth date please" })).body.id;
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${corr}/export`, {})).status).toBe(409);
    const acc = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "access", channel: "email", details: "A copy of the data held" })).body.id;
    for (const who of ["auditor", "payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "POST", `/v1/privacy/requests/${acc}/export`, {})).status);
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${acc}/export`, { format: "text" })).body.content).toMatch(/personal data/i);
  });
});
