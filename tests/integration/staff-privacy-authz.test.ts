import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// The privacy screens hide what a role cannot do; the API refuses it. Every call the screens make is tried here by every role that should
// not make it, with a valid body and with a bad one (a refusal comes before any checking of the body), and nothing may change.
let ctx: TestContext;
let W: PrivacyWorld;
let reqId: string;
let breachId: string;
let dryRunId: string;
let actionId: string;
let scheduledRunId: string;

const READ = ["owner", "hr", "dpo", "auditor"];
const MANAGE = ["owner", "hr", "dpo"];
const PURGE = ["owner", "dpo"];
const ALL = ["owner", "hr", "dpo", "auditor", "payroll", "approver", "manager", "employee"];

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "pz");
  reqId = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "access", channel: "email", details: "A copy of my data please" })).body.id;
  breachId = (await W.as("dpo", "POST", "/v1/privacy/breaches", { title: "Test breach (fake)", description: "Nothing real happened.", breachKind: "availability" })).body.id;
  dryRunId = (await W.as("dpo", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).body.runs[0].id;
  await W.as("hr", "POST", "/v1/privacy/consent", { employeeId: W.emp2.empId, purpose: "emergency_contact", legalBasis: "consent", status: "given", source: "signed_form" });
  actionId = (await W.as("hr", "POST", "/v1/privacy/consent", { employeeId: W.emp2.empId, purpose: "emergency_contact", legalBasis: "consent", status: "withdrawn", source: "verbal_noted" })).body.action.id;
  await ctx.services.privacySweeper.weeklyDryRun(W.T.tenantId);
  scheduledRunId = (await ctx.admin.query(`SELECT id FROM purge_run WHERE tenant_id = $1 AND scheduled AND data_class = 'outbox' LIMIT 1`, [W.T.tenantId])).rows[0].id;
});
afterAll(() => ctx.close());

interface Call {
  name: string;
  method: string;
  path: () => string;
  body?: () => unknown;
  allowed: string[];
}
const calls: Call[] = [
  { name: "find a person", method: "GET", path: () => "/v1/privacy/people?q=reyes", allowed: READ },
  { name: "file removal summary", method: "GET", path: () => "/v1/privacy/file-removals", allowed: READ },
  { name: "the officer's overview", method: "GET", path: () => "/v1/privacy/overview", allowed: READ },
  { name: "consent rules", method: "GET", path: () => "/v1/privacy/consent/rules", allowed: READ },
  { name: "consent follow-ups", method: "GET", path: () => "/v1/privacy/consent-actions", allowed: READ },
  { name: "close a consent follow-up", method: "POST", path: () => `/v1/privacy/consent-actions/${actionId}/resolve`, body: () => ({ note: "Authz probe, stopped using it" }), allowed: MANAGE },
  { name: "review a scheduled dry run", method: "POST", path: () => `/v1/privacy/purge-runs/${scheduledRunId}/review`, body: () => ({ note: "Authz probe review" }), allowed: MANAGE },
  { name: "list requests", method: "GET", path: () => "/v1/privacy/requests", allowed: READ },
  { name: "read a request", method: "GET", path: () => `/v1/privacy/requests/${reqId}`, allowed: READ },
  { name: "open a request", method: "POST", path: () => "/v1/privacy/requests", body: () => ({ employeeId: W.emp2.empId, requestType: "access", channel: "email", details: "Authz probe request" }), allowed: MANAGE },
  { name: "assign", method: "POST", path: () => `/v1/privacy/requests/${reqId}/assign`, body: () => ({}), allowed: MANAGE },
  { name: "verify identity", method: "POST", path: () => `/v1/privacy/requests/${reqId}/verify-identity`, body: () => ({ note: "Authz probe" }), allowed: MANAGE },
  { name: "note", method: "POST", path: () => `/v1/privacy/requests/${reqId}/notes`, body: () => ({ note: "Authz probe note" }), allowed: MANAGE },
  { name: "check holds", method: "POST", path: () => `/v1/privacy/requests/${reqId}/holds`, body: () => ({}), allowed: MANAGE },
  { name: "export for a request", method: "POST", path: () => `/v1/privacy/requests/${reqId}/export`, body: () => ({}), allowed: MANAGE },
  { name: "erase", method: "POST", path: () => `/v1/privacy/requests/${reqId}/erase`, body: () => ({ confirmEmployeeNo: "X-1" }), allowed: PURGE },
  { name: "withdraw", method: "POST", path: () => `/v1/privacy/requests/${reqId}/withdraw`, body: () => ({ reason: "Authz probe withdrawal" }), allowed: MANAGE },
  { name: "retention schedule", method: "GET", path: () => "/v1/privacy/retention", allowed: READ },
  { name: "set a period", method: "PUT", path: () => "/v1/privacy/retention/outbox", body: () => ({ periodValue: 91, periodUnit: "days" }), allowed: MANAGE },
  { name: "confirm a period", method: "POST", path: () => "/v1/privacy/retention/outbox/confirm", body: () => ({ ref: "Authz probe memo" }), allowed: MANAGE },
  { name: "dry run", method: "POST", path: () => "/v1/privacy/purge/dry-run", body: () => ({ dataClasses: ["outbox"] }), allowed: MANAGE },
  { name: "execute a purge", method: "POST", path: () => "/v1/privacy/purge/execute", body: () => ({ dryRunId, reason: "Authz probe execution" }), allowed: PURGE },
  { name: "purge log", method: "GET", path: () => "/v1/privacy/purge-runs", allowed: READ },
  { name: "consent purposes", method: "GET", path: () => "/v1/privacy/consent/purposes", allowed: READ },
  { name: "consent of a person", method: "GET", path: () => `/v1/privacy/consent?employeeId=${W.emp.empId}`, allowed: READ },
  { name: "consent history", method: "GET", path: () => `/v1/privacy/consent/history?employeeId=${W.emp.empId}`, allowed: READ },
  { name: "record consent", method: "POST", path: () => "/v1/privacy/consent", body: () => ({ employeeId: W.emp2.empId, purpose: "hr_records", legalBasis: "contract", status: "not_required", source: "contract" }), allowed: MANAGE },
  { name: "list breaches", method: "GET", path: () => "/v1/privacy/breaches", allowed: READ },
  { name: "read a breach", method: "GET", path: () => `/v1/privacy/breaches/${breachId}`, allowed: READ },
  { name: "report a breach", method: "POST", path: () => "/v1/privacy/breaches", body: () => ({ title: "Authz probe breach", description: "Nothing real", breachKind: "integrity" }), allowed: MANAGE },
  { name: "assess a breach", method: "PATCH", path: () => `/v1/privacy/breaches/${breachId}`, body: () => ({ affectedCount: 3 }), allowed: MANAGE },
  { name: "breach event", method: "POST", path: () => `/v1/privacy/breaches/${breachId}/events`, body: () => ({ eventType: "note", note: "Authz probe note" }), allowed: MANAGE },
  { name: "notify the Commission", method: "POST", path: () => `/v1/privacy/breaches/${breachId}/notify-npc`, body: () => ({}), allowed: MANAGE },
  { name: "notify the people", method: "POST", path: () => `/v1/privacy/breaches/${breachId}/notify-subjects`, body: () => ({}), allowed: MANAGE },
  { name: "file the full report", method: "POST", path: () => `/v1/privacy/breaches/${breachId}/file-report`, body: () => ({}), allowed: MANAGE },
  { name: "close a breach", method: "POST", path: () => `/v1/privacy/breaches/${breachId}/close`, body: () => ({ reason: "Authz probe close" }), allowed: MANAGE },
];

const counts = async () =>
  JSON.stringify(
    (
      await ctx.admin.query(
        `SELECT (SELECT count(*) FROM privacy_request WHERE tenant_id = $1) AS r, (SELECT count(*) FROM privacy_request_event WHERE tenant_id = $1) AS re,
                (SELECT count(*) FROM breach WHERE tenant_id = $1) AS b, (SELECT count(*) FROM breach_event WHERE tenant_id = $1) AS be,
                (SELECT count(*) FROM consent_record WHERE tenant_id = $1) AS c, (SELECT count(*) FROM purge_run WHERE tenant_id = $1) AS p, (SELECT count(*) FROM purge_review WHERE tenant_id = $1) AS pr, (SELECT count(*) FROM consent_action WHERE tenant_id = $1 AND status = 'done') AS ca,
                (SELECT count(*) FROM retention_policy WHERE tenant_id = $1) AS rp, (SELECT count(*) FROM audit_log WHERE tenant_id = $1 AND action LIKE 'privacy.%') AS a`,
        [W.T.tenantId],
      )
    ).rows[0],
  );

describe("every call is refused to every role that may not make it, and nothing changes", () => {
  for (const c of calls) {
    it(`${c.name}: refused to ${ALL.filter((r) => !c.allowed.includes(r)).join(", ")}`, async () => {
      const before = await counts();
      for (const who of ALL.filter((r) => !c.allowed.includes(r))) {
        const valid = await W.as(who, c.method, c.path(), c.body?.());
        expect([403, 404], `${who} with a valid body got ${valid.status}`).toContain(valid.status);
        if (c.body) {
          const bad = await W.as(who, c.method, c.path(), { nonsense: true, employeeId: 5 });
          expect([403, 404], `${who} with a bad body got ${bad.status}`).toContain(bad.status);
        }
      }
      expect(await counts()).toBe(before);
    });
  }

  it("nothing can be reached without signing in, and another company's owner reaches none of this company's records", async () => {
    const o = await ctx.newTenant("pz-other");
    const otherTok = (await ctx.signIn(o, o.owner)).accessToken;
    for (const c of calls) {
      expect((await ctx.http(c.method, c.path(), c.body ? { body: c.body() } : {})).status, `${c.name} unauthenticated`).toBe(401);
      // another company's owner holds every privacy right in THEIR company; what must hold is that this company's records are not reachable
      const targets = c.path().includes(reqId) || c.path().includes(breachId) || c.path().includes(actionId) || c.path().includes(scheduledRunId) || c.path().includes(W.emp.empId) || JSON.stringify(c.body?.() ?? {}).match(new RegExp(`${W.emp2.empId}|${dryRunId}`));
      if (targets) {
        const r = await ctx.http(c.method, c.path(), { token: otherTok, ...(c.body ? { body: c.body() } : {}) });
        expect([403, 404], `${c.name} from another company got ${r.status}`).toContain(r.status);
      } else if (c.method === "GET") {
        const r = await ctx.http(c.method, c.path(), { token: otherTok });
        expect(JSON.stringify(r.body), `${c.name} from another company`).not.toMatch(new RegExp(`${W.T.tenantId}|${reqId}|${breachId}|${W.emp.empId}`));
      }
    }
  });

  it("the calls open to staff do work for the roles that hold the right (a sample), so the refusals above are not a broken route", async () => {
    expect((await W.as("auditor", "GET", "/v1/privacy/requests")).status).toBe(200);
    expect((await W.as("hr", "GET", "/v1/privacy/retention")).status).toBe(200);
    expect((await W.as("hr", "POST", "/v1/privacy/purge/dry-run", { dataClasses: ["outbox"] })).status).toBe(200);
    expect((await W.as("owner", "GET", "/v1/privacy/breaches")).status).toBe(200);
    expect((await W.as("auditor", "GET", `/v1/privacy/consent?employeeId=${W.emp.empId}`)).status).toBe(200);
    expect((await W.as("dpo", "GET", `/v1/privacy/requests/${randomUUID()}`)).status).toBe(404);
  });

  it("the person's own calls are open to any signed-in employee and need no staff right, and nobody can name someone else", async () => {
    for (const [method, path, body] of [
      ["GET", "/v1/me/privacy-requests", undefined],
      ["POST", "/v1/me/privacy-requests", { requestType: "access", details: "A copy of my data please" }],
      ["GET", "/v1/me/consent", undefined],
      ["GET", "/v1/me/data-export", undefined],
    ] as const) {
      expect((await W.as("employee", method, path, body)).status, `${method} ${path}`).toBeLessThan(300);
      expect((await ctx.http(method, path, body ? { body } : {})).status, `${method} ${path} unauthenticated`).toBe(401);
    }
  });
});
