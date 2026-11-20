import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";
import { drain, newNotifier } from "./notification-helpers";

// 201 file, Slice 4 (D269): reminders about missing documents, expiry alerts by type name, and a warning at regularization.
//   F201-30 each company's 201 settings: reminder days after hire, whether the employee is reminded, the regularization warning
//   F201-31 on a reminder day an incomplete file raises one notice to HR and one to the employee; never twice for the same day
//   F201-32 a complete file, a day that is not a reminder day, and a separated employee raise nothing; switching the employee's
//           reminder off leaves only HR's
//   F201-33 expiry alerts (the existing job) name the document type
//   F201-34 regularizing someone with an incomplete file returns a warning and still regularizes; with the warning off, no warning
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};

const manilaDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(ctx.clock.now().getTime() + offsetDays * 86_400_000));
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const upload = async (employeeId: string, code: string, over: Record<string, unknown> = {}) =>
  (await ctx.http("POST", `/v1/employees/${employeeId}/documents`, { token: tok["hr_admin"]!, body: { docType: code, title: code, contentType: "application/pdf", filename: `${code}.pdf`, contentBase64: pdf(code).toString("base64"), ...over } })).body.id as string;
const hire = async (daysAgo: number, over: Record<string, unknown> = {}) =>
  (await ctx.http("POST", "/v1/employees", { token: tok["owner"]!, body: employeeInput({ dateHired: manilaDate(-daysAgo), ...over }) })).body.id as string;
const outbox = async (topic: string, employeeId: string) =>
  (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id=$1 AND topic=$2 AND payload->>'employeeId'=$3`, [A.tenantId, topic, employeeId])).rows.map((r) => r.payload);
const completeFile = async (employeeId: string) => {
  const items = ((await ctx.http("GET", `/v1/employees/${employeeId}/file201`, { token: tok["hr_admin"]! })).body.items as Array<Record<string, any>>).filter((i) => i["required"]);
  for (const i of items) await ctx.http("POST", `/v1/documents/${await upload(employeeId, i["code"])}/verify`, { token: tok["hr_admin"]!, body: {} });
};

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201g", { seatLimit: 50 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ["hr_admin", "employee", "employee2", "payroll_officer", "manager"]) {
    const u = await ctx.addUser(A, role === "employee2" ? "employee" : role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
});
afterAll(() => ctx.close());

describe("F201-30 settings", () => {
  it("has defaults, HR changes them, others are refused, bad values are refused", async () => {
    const get = await ctx.http("GET", "/v1/file201/settings", { token: tok["hr_admin"]! });
    expect(get.status).toBe(200);
    expect(get.body).toEqual({ reminderDays: [7, 30], remindEmployee: true, warnOnRegularization: true });
    for (const role of ["payroll_officer", "manager", "employee"]) {
      expect((await ctx.http("GET", "/v1/file201/settings", { token: tok[role]! })).status, role).toBe(403);
      expect((await ctx.http("PUT", "/v1/file201/settings", { token: tok[role]!, body: { reminderDays: [1] } })).status, role).toBe(403);
    }
    expect((await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { reminderDays: [0] } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { reminderDays: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { other: true } })).status).toBe(400);
    const put = await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { reminderDays: [30, 7, 14, 7] } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toEqual({ reminderDays: [7, 14, 30], remindEmployee: true, warnOnRegularization: true });
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action='file201.settings' ORDER BY created_at DESC LIMIT 1`, [A.tenantId])).rows[0];
    expect(audit.after).toMatchObject({ reminderDays: [7, 14, 30] });
  });
});

describe("F201-31/32 missing-document reminders", () => {
  it("on a reminder day, one notice to HR and one to the employee, once", async () => {
    const notifier = newNotifier(ctx, A);
    const emp = await hire(14, { userId: uid["employee"] });
    await upload(emp, "contract"); // uploaded but not verified: still counted as waiting, not complete
    await ctx.services.documents.sweepExpiry(A.tenantId);
    const hr = await outbox("file201.missing", emp);
    const self = await outbox("file201.missing_self", emp);
    expect(hr).toHaveLength(1);
    expect(self).toHaveLength(1);
    expect(hr[0]).toMatchObject({ employeeId: emp, daysSinceHire: 14, missing: 15, awaitingVerification: 1 });
    await ctx.services.documents.sweepExpiry(A.tenantId);
    expect(await outbox("file201.missing", emp)).toHaveLength(1);

    await drain(notifier.outbox);
    const hrNote = (await notifier.svc.list(A.tenantId, uid["hr_admin"]!, { limit: 200 })).notifications.find((n) => n.templateKey === "file201.missing" && n.data["employeeId"] === emp);
    expect(hrNote).toBeDefined();
    expect(hrNote!.title).toMatch(/201/);
    const mine = (await notifier.svc.list(A.tenantId, uid["employee"]!, { limit: 200 })).notifications.find((n) => n.templateKey === "file201.missing_self");
    expect(mine).toBeDefined();
    expect(mine!.body).toMatch(/15/);
    // the employee is not sent HR's notice
    expect((await notifier.svc.list(A.tenantId, uid["employee"]!, { limit: 200 })).notifications.some((n) => n.templateKey === "file201.missing")).toBe(false);
  });

  it("raises nothing for a complete file, a day that is not a reminder day, or a separated employee", async () => {
    const complete = await hire(7);
    await completeFile(complete);
    const offDay = await hire(8);
    const gone = await hire(30);
    const sepRes = await ctx.http("POST", `/v1/employees/${gone}/events`, { token: tok["owner"]!, body: { eventType: "separation", effectiveFrom: manilaDate(-1), reason: "Resigned" } });
    expect(sepRes.status, JSON.stringify(sepRes.body)).toBe(200);
    expect((await ctx.admin.query(`SELECT status FROM employee WHERE id=$1`, [gone])).rows[0].status).toBe("separated");
    await ctx.services.documents.sweepExpiry(A.tenantId);
    expect(await outbox("file201.missing", complete)).toHaveLength(0);
    expect(await outbox("file201.missing", offDay)).toHaveLength(0);
    expect(await outbox("file201.missing", gone)).toHaveLength(0);
  });

  it("with the employee's reminder off, only HR is told", async () => {
    await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { remindEmployee: false } });
    const emp = await hire(30, { userId: uid["employee2"] });
    await ctx.services.documents.sweepExpiry(A.tenantId);
    expect(await outbox("file201.missing", emp)).toHaveLength(1);
    expect(await outbox("file201.missing_self", emp)).toHaveLength(0);
    await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { remindEmployee: true } });
  });
});

describe("F201-33 expiry alerts name the type", () => {
  it("says 'NBI clearance', not the code", async () => {
    const notifier = newNotifier(ctx, A);
    const emp = await hire(100);
    const id = await upload(emp, "nbi_clearance", { expiresOn: manilaDate(5) });
    await ctx.services.documents.sweepExpiry(A.tenantId);
    await drain(notifier.outbox);
    const n = (await notifier.svc.list(A.tenantId, uid["hr_admin"]!, { limit: 200 })).notifications.find((x) => x.templateKey === "document.expiring" && x.data["documentId"] === id);
    expect(n).toBeDefined();
    expect(n!.title).toContain("NBI clearance");
  });
});

describe("F201-34 regularization warning", () => {
  it("warns, and still regularizes, when the file is incomplete", async () => {
    const emp = await hire(180, { employmentType: "probationary" });
    const res = await ctx.http("POST", `/v1/employees/${emp}/events`, { token: tok["owner"]!, body: { eventType: "regularization", effectiveFrom: manilaDate(0), reason: "Passed probation" } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.warnings).toEqual([expect.objectContaining({ code: "file201_incomplete", complete: 0, required: 16 })]);
    expect(res.body.warnings[0].message).toMatch(/201/);
  });

  it("says nothing when the file is complete, or when the warning is off, or for other events", async () => {
    const done = await hire(180, { employmentType: "probationary" });
    await completeFile(done);
    const r1 = await ctx.http("POST", `/v1/employees/${done}/events`, { token: tok["owner"]!, body: { eventType: "regularization", effectiveFrom: manilaDate(0), reason: "Passed" } });
    expect(r1.status).toBe(200);
    expect(r1.body.warnings ?? []).toEqual([]);
    await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { warnOnRegularization: false } });
    const off = await hire(180, { employmentType: "probationary" });
    const r2 = await ctx.http("POST", `/v1/employees/${off}/events`, { token: tok["owner"]!, body: { eventType: "regularization", effectiveFrom: manilaDate(0), reason: "Passed" } });
    expect(r2.status).toBe(200);
    expect(r2.body.warnings ?? []).toEqual([]);
    await ctx.http("PUT", "/v1/file201/settings", { token: tok["hr_admin"]!, body: { warnOnRegularization: true } });
    const other = await hire(180);
    const r3 = await ctx.http("POST", `/v1/employees/${other}/events`, { token: tok["owner"]!, body: { eventType: "correction", effectiveFrom: manilaDate(-180), reason: "Fix", employmentType: "regular" } });
    expect(r3.body.warnings ?? []).toEqual([]);
  });
});
