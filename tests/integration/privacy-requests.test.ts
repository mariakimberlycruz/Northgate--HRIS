import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { privacyWorld, SENSITIVE_VALUES, type PrivacyWorld } from "./privacy-helpers";

// Data subject requests (BRS 7.5): access, correction and erasure, each with a status, a due date, a handler and a timeline; erasure is
// refused while a legal retention hold applies, and when nothing holds it is done as an irreversible anonymisation, logged as a purge.
let ctx: TestContext;
let W: PrivacyWorld;
let other: TestTenant;
const signInOther = async () => (await ctx.signIn(other, other.owner)).accessToken;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "dsr");
  other = await ctx.newTenant("dsr-other");
});
afterAll(() => ctx.close());

const open = async (over: Record<string, unknown> = {}, who = "hr") =>
  W.as(who, "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "access", channel: "email", details: "Asked for a copy of the data held about them.", ...over });

describe("opening and handling a request", () => {
  it("records the person, the type, a due date, and a first timeline entry; the handler is not yet set", async () => {
    const r = await open();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: "received", requestType: "access", employeeId: W.emp.empId, handlerUserId: null, overdue: false });
    const today = ctx.clock.now().toISOString().slice(0, 10);
    expect(r.body.receivedOn).toBe(today);
    expect(Date.parse(r.body.dueOn) - Date.parse(r.body.receivedOn)).toBe(30 * 86400_000);
    const one = await W.as("hr", "GET", `/v1/privacy/requests/${r.body.id}`);
    expect(one.body.events.map((e: any) => e.eventType)).toEqual(["received"]);
    expect(one.body.events[0].actorUserId).toBeTruthy();
  });

  it("validates what it is given", async () => {
    for (const bad of [{ requestType: "delete_everything" }, { channel: "carrier_pigeon" }, { details: "" }, { employeeId: "nope" }, { dueOn: "2000-01-01" }, { receivedOn: "yesterday" }]) {
      expect((await open(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await open({ employeeId: randomUUID() })).status).toBe(404);
  });

  it("assigns a handler, verifies identity, takes notes; each is on the timeline in order and moves it to in progress", async () => {
    const id = (await open({ requestType: "correction" })).body.id;
    const dpoId = (await W.as("dpo", "GET", "/v1/me")).body.userId as string;
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/assign`, { handlerUserId: dpoId })).status).toBe(200);
    expect((await W.as("dpo", "POST", `/v1/privacy/requests/${id}/verify-identity`, { note: "Checked through their signed-in session and HR's file" })).status).toBe(200);
    expect((await W.as("dpo", "POST", `/v1/privacy/requests/${id}/notes`, { note: "Asked which field is wrong" })).status).toBe(200);
    const one = (await W.as("dpo", "GET", `/v1/privacy/requests/${id}`)).body;
    expect(one.events.map((e: any) => e.eventType)).toEqual(["received", "assigned", "identity_verified", "note"]);
    expect(one).toMatchObject({ status: "in_progress", handlerUserId: dpoId });
    expect(one.identityVerifiedAt).toBeTruthy();
    // a handler must be someone in this company
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/assign`, { handlerUserId: randomUUID() })).status).toBe(404);
  });

  it("lists with filters and shows overdue ones once the due date has passed", async () => {
    const r = await open({ dueOn: ctx.clock.now().toISOString().slice(0, 10) });
    expect(r.status).toBe(201);
    ctx.clock.advance(2 * 86400_000);
    const late = await W.as("hr", "GET", "/v1/privacy/requests?overdue=true");
    expect(late.body.items.some((x: any) => x.id === r.body.id && x.overdue === true)).toBe(true);
    expect(late.body.items.every((x: any) => x.overdue)).toBe(true);
    const typed = await W.as("hr", "GET", "/v1/privacy/requests?type=correction&limit=50");
    expect(typed.body.items.every((x: any) => x.requestType === "correction")).toBe(true);
    expect((await W.as("hr", "GET", "/v1/privacy/requests?status=nonsense")).status).toBe(400);
  });

  it("a decision needs a reason, ends the request, and cannot be made twice; a request of another company is invisible", async () => {
    const id = (await open({ requestType: "correction" })).body.id;
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "refused" })).status).toBe(400);
    const done = await W.as("hr", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "fulfilled", reason: "Birth date corrected in the HR record on the person's proof" });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", decision: "fulfilled" });
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "refused", reason: "second thoughts" })).status).toBe(409);
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/notes`, { note: "late note" })).status).toBe(409);
    const otherTok = await signInOther();
    const foreign = await ctx.http("GET", `/v1/privacy/requests/${id}`, { token: otherTok });
    expect([403, 404]).toContain(foreign.status);
    expect((await ctx.http("GET", "/v1/privacy/requests", { token: otherTok })).body.items.every((x: any) => x.id !== id)).toBe(true);
  });

  it("an access request cannot be marked fulfilled before an export has been produced for it", async () => {
    const id = (await open()).body.id;
    const early = await W.as("hr", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "fulfilled", reason: "Sent the copy" });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("export_first");
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/export`, {})).status).toBe(200);
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "fulfilled", reason: "Copy given to the person" })).status).toBe(200);
  });

  it("can be withdrawn with a reason", async () => {
    const id = (await open()).body.id;
    expect((await W.as("hr", "POST", `/v1/privacy/requests/${id}/withdraw`, {})).status).toBe(400);
    const w = await W.as("hr", "POST", `/v1/privacy/requests/${id}/withdraw`, { reason: "The person withdrew it by e-mail" });
    expect(w.body.status).toBe("withdrawn");
  });
});

describe("finding the person a request is about", () => {
  it("finds people by number or name, including those who have left, and returns only who they are", async () => {
    const left = await W.person({ lastName: "Zamora-Left" }, false);
    await W.separateLongAgo(left.empId);
    const byName = await W.as("dpo", "GET", "/v1/privacy/people?q=zamora-left");
    expect(byName.status, JSON.stringify(byName.body)).toBe(200);
    expect(byName.body.items).toEqual([{ id: left.empId, employeeNo: left.employeeNo, name: expect.stringContaining("Zamora-Left"), status: "separated" }]);
    const byNo = await W.as("dpo", "GET", `/v1/privacy/people?q=${left.employeeNo.toLowerCase()}`);
    expect(byNo.body.items.map((x: any) => x.id)).toContain(left.empId);
    expect((await W.as("dpo", "GET", "/v1/privacy/people?q=a")).status).toBe(400);
    expect((await W.as("dpo", "GET", "/v1/privacy/people")).status).toBe(400);
    expect(JSON.stringify(byName.body)).not.toMatch(/@|birth|sss|salary/i);
  });
});

describe("the person's own side", () => {
  it("an employee can open a request for themselves and see only their own", async () => {
    const r = await W.as("employee", "POST", "/v1/me/privacy-requests", { requestType: "correction", details: "My mobile number is out of date" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ employeeId: W.emp.empId, channel: "self_service", status: "received" });
    await W.as("employee2", "POST", "/v1/me/privacy-requests", { requestType: "access", details: "A copy please" });
    const mine = await W.as("employee", "GET", "/v1/me/privacy-requests");
    expect(mine.body.items.length).toBeGreaterThan(0);
    expect(mine.body.items.every((x: any) => x.employeeId === W.emp.empId)).toBe(true);
    expect(Object.keys(mine.body.items[0]).sort()).toEqual(["channel", "decision", "decisionReason", "dueOn", "employeeId", "id", "overdue", "receivedOn", "requestType", "status"].sort());
    // staff see it in the register, marked as self-service
    expect((await W.as("hr", "GET", "/v1/privacy/requests?limit=100")).body.items.some((x: any) => x.id === r.body.id && x.channel === "self_service")).toBe(true);
    expect((await W.as("employee", "POST", "/v1/me/privacy-requests", { employeeId: W.emp2.empId, requestType: "access", details: "x y z" })).status).toBe(400);
  });

  it("a signed-in user who is not an employee has nothing of their own to ask about", async () => {
    expect((await W.as("owner", "POST", "/v1/me/privacy-requests", { requestType: "access", details: "A copy please" })).status).toBe(404);
  });
});

describe("holds and erasure", () => {
  it("an active employee's erasure request is refused, naming each legal hold, and nothing is changed", async () => {
    const id = (await open({ requestType: "erasure", details: "Please delete everything you hold about me." })).body.id;
    const before = (await ctx.admin.query(`SELECT first_name, email_work FROM employee WHERE id = $1`, [W.emp.empId])).rows[0];
    const holds = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/holds`, {});
    expect(holds.status, JSON.stringify(holds.body)).toBe(200);
    expect(holds.body.blocking).toBe(true);
    expect(holds.body.holds.map((h: any) => h.kind)).toEqual(expect.arrayContaining(["employee_record", "audit_log"]));
    for (const h of holds.body.holds) expect(h).toMatchObject({ kind: expect.any(String), reason: expect.any(String) });
    const erase = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: W.emp.employeeNo });
    expect(erase.status).toBe(409);
    expect(erase.body.code).toBe("retention_hold");
    expect((await ctx.admin.query(`SELECT first_name, email_work FROM employee WHERE id = $1`, [W.emp.empId])).rows[0]).toEqual(before);
    // the holds are written to the request, and the answer "kept because the law requires it" is a decision the handler can record
    const one = (await W.as("dpo", "GET", `/v1/privacy/requests/${id}`)).body;
    expect(one.holds.blocking).toBe(true);
    expect(one.events.map((e: any) => e.eventType)).toContain("holds_checked");
    const dec = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "refused", reason: "Employment and payroll records must be kept by law; blocked from other use" });
    expect(dec.body).toMatchObject({ status: "refused", decision: "refused" });
  });

  it("erasure cannot be marked fulfilled through the decision route, and the wrong confirmation is refused", async () => {
    const p = await W.person({}, true);
    await W.separateLongAgo(p.empId);
    const id = (await open({ employeeId: p.empId, requestType: "erasure", details: "Please erase my data" })).body.id;
    const viaDecision = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/decision`, { decision: "fulfilled", reason: "Done" });
    expect(viaDecision.status).toBe(409);
    expect(viaDecision.body.code).toBe("use_erase");
    expect((await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: "WRONG-1" })).status).toBe(400);
    // erasure needs the identity to have been verified first
    const unverified = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo });
    expect(unverified.status).toBe(409);
    expect(unverified.body.code).toBe("identity_not_verified");
  });

  it("when nothing holds, erasure anonymises the person for good, blanks the pay and bank values, signs them out, and is logged as a purge", async () => {
    const p = await W.person({ sssNo: "34-7654321-0", tin: "987-654-321", mobile: "09171234567" }, true);
    await W.separateLongAgo(p.empId);
    const personalName = (await ctx.admin.query(`SELECT first_name, last_name, email_work FROM employee WHERE id = $1`, [p.empId])).rows[0];
    const tokenBefore = (await ctx.signIn(W.T, { email: p.email, password: PASSWORD })).accessToken;
    expect((await ctx.http("GET", "/v1/me", { token: tokenBefore })).status).toBe(200);

    const id = (await open({ employeeId: p.empId, requestType: "erasure", details: "Please erase my data" })).body.id;
    await W.as("dpo", "POST", `/v1/privacy/requests/${id}/verify-identity`, { note: "Verified with the signed copy of the ID the person gave in person" });
    const holds = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/holds`, {});
    expect(holds.body.blocking).toBe(false);
    expect(holds.body.holds.map((h: any) => h.kind)).toEqual(["audit_log"]); // history of changes stays, with field names and no values
    // only the roles with the purge right may do it
    for (const who of ["hr", "auditor", "payroll", "manager", "employee"]) {
      const r = await W.as(who, "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo });
      expect([403, 404], who).toContain(r.status);
    }
    expect((await ctx.admin.query(`SELECT erased_at FROM employee WHERE id = $1`, [p.empId])).rows[0].erased_at).toBeNull();

    const done = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", decision: "fulfilled" });

    const e = (await ctx.admin.query(`SELECT * FROM employee WHERE id = $1`, [p.empId])).rows[0];
    expect(e.erased_at).toBeTruthy();
    expect(JSON.stringify([e.first_name, e.middle_name, e.last_name, e.email_work, e.mobile, e.employee_no])).not.toContain(personalName.last_name);
    expect(e.first_name).not.toBe(personalName.first_name);
    expect(e.email_work).toMatch(/^erased-.*@erased\.invalid$/);
    expect(e.mobile).toBeNull();
    for (const col of ["sss_no_enc", "philhealth_no_enc", "pagibig_no_enc", "tin_enc", "sss_fp", "philhealth_fp", "pagibig_fp", "tin_fp"]) expect(e[col], col).toBeNull();
    const comp = (await ctx.admin.query(`SELECT basic_rate_enc, bank_account_enc, allowances FROM employee_compensation WHERE employee_id = $1`, [p.empId])).rows;
    expect(comp.length).toBeGreaterThan(0);
    for (const c of comp) expect(c).toEqual({ basic_rate_enc: null, bank_account_enc: null, allowances: null });
    const user = (await ctx.admin.query(`SELECT email, display_name, status FROM app_user WHERE id = $1`, [p.userId])).rows[0];
    expect(user.status).toBe("disabled");
    expect(user.email).toMatch(/^erased-.*@erased\.invalid$/);
    expect((await ctx.http("POST", "/v1/auth/login", { body: { tenantSlug: W.T.slug, email: p.email, password: PASSWORD } })).status).not.toBe(200);
    expect((await ctx.http("GET", "/v1/me", { token: tokenBefore })).status).toBe(401);

    // the purge log says what class, how many, when, why, who; and holds no name, number or value
    const runs = (await W.as("dpo", "GET", "/v1/privacy/purge-runs?limit=50")).body.items.filter((r: any) => r.requestId === id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ dataClass: "employee_anonymisation", mode: "execute", purgedCount: 1, requestedBy: expect.any(String) });
    expect(runs[0].reason).toMatch(/erasure/i);
    expect(runs[0].runAt).toBeTruthy();
    const everything = JSON.stringify([runs, (await W.as("dpo", "GET", `/v1/privacy/requests/${id}`)).body, (await ctx.admin.query(`SELECT * FROM audit_log WHERE tenant_id = $1 AND entity_id = $2`, [W.T.tenantId, p.empId])).rows]);
    for (const secret of [...SENSITIVE_VALUES, "34-7654321-0", "987-654-321", "09171234567", personalName.last_name, personalName.email_work]) expect(everything, secret).not.toContain(secret);
    // asked again, it is already done
    expect((await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo })).status).toBe(409);
    // an audit entry says it happened (who, which request)
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'privacy.erasure' AND entity_id = $2`, [W.T.tenantId, p.empId])).rows).toHaveLength(1);
  });
});
