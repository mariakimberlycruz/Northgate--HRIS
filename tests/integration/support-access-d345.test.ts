import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { BANK, SALARY, employeeInput, staff, type Staff } from "./hr-helpers";
import { platformSetup, type PlatformSetup } from "./rules-helpers";

// D345: break-glass support access (BRS 4, 13.1). A vendor support engineer has no standing access to a company. They ask, quoting a ticket; the
// company's Owner approves (for less time or less access if they like) and can end it at any moment; while it is live the engineer has a
// read-only session in that one company, and every request they make is in the company's own audit log. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let OTHER: TestTenant;
let S: Staff;
let P: PlatformSetup;
let eng: { email: string; userId: string };
let eng2: { email: string; userId: string };
let empId: string;
const SSS = "33-1234567-8";
/** Nothing readable: refused, or answered with an empty list (a list is filtered to what the reader may see). */
const nothing = (r: { status: number; body: any }) => [403, 404].includes(r.status) || (r.status === 200 && Array.isArray(r.body.items) && r.body.items.length === 0);
const tok: Record<string, string> = {};
const MIN = 60_000;
const ask = (over: Record<string, unknown> = {}, who = "eng", tenant = T) =>
  ctx.http("POST", `/v1/platform/support/companies/${tenant.tenantId}/requests`, { token: tok[who]!, body: { ticketRef: "SUP-1042", reason: "Payroll group will not open for the HR admin", level: "records", minutes: 60, ...over } });
const ownerList = async () => (await ctx.http("GET", "/v1/support/requests", { token: tok["owner"]! })).body.requests as any[];
const approve = (id: string, body: unknown = {}, who = "owner") => ctx.http("POST", `/v1/support/requests/${id}/approve`, { token: tok[who]!, body });
const session = (id: string, who = "eng", tenant = T) => ctx.http("POST", `/v1/platform/support/requests/${id}/session`, { token: tok[who]!, body: { companyId: tenant.tenantId } });
const auditActions = async () => {
  const r = await ctx.http("GET", "/v1/audit-log?limit=200", { token: tok["owner"]! });
  return r.body.items as Array<{ action: string; actorUserId: string | null; after: any; reason: string | null }>;
};

/** A fresh engineer sign-in, because a revoked or disabled one must not be reused. */
async function addEngineer(prefix: string) {
  const email = `${prefix}@${P.slug}.test`;
  const inv = await ctx.services.users.inviteDirect(P.tenantId, { email, displayName: `Eng ${prefix}`, roleKeys: ["platform_support"] });
  await ctx.services.auth.activate({ tenantSlug: P.slug, token: inv.inviteToken, password: PASSWORD });
  const userId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 AND lower(email)=lower($2)`, [P.tenantId, email])).rows[0].id as string;
  return { email, userId };
}
const login = async (who: string, slug: string, email: string) => (tok[who] = (await ctx.signIn({ slug }, { email, password: PASSWORD })).accessToken);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("sup-a");
  OTHER = await ctx.newTenant("sup-b");
  S = await staff(ctx, T);
  P = await platformSetup(ctx);
  // one person with a salary, a bank account and a government ID, so the tests can see what a support session does and does not get
  const owner = S.owner.principal;
  empId = (await ctx.services.employees.create(T.tenantId, owner, employeeInput({ sssNo: SSS, compensation: { effectiveFrom: "2024-02-01", payBasis: "monthly", basicRate: SALARY, dailyRateFactor: 261, isMinimumWageEarner: false, bankAccount: BANK, reason: "Initial compensation" } }))).id as string;
  eng = await addEngineer("eng1");
  eng2 = await addEngineer("eng2");
  tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
  tok["otherOwner"] = (await ctx.signIn(OTHER, OTHER.owner)).accessToken;
  tok["hr"] = (await ctx.signIn(T, S.hr.user)).accessToken;
  await login("eng", P.slug, eng.email);
  await login("eng2", P.slug, eng2.email);
  await login("admin", P.slug, P.admin1.email);
  await login("specialist", P.slug, P.specialist.email);
});
afterAll(() => ctx.close());

describe("no standing access", () => {
  it("an engineer can read nothing of a company until a grant is live", async () => {
    for (const path of ["/v1/employees", "/v1/users", "/v1/payroll/groups", "/v1/audit-log", `/v1/employees/${empId}`]) {
      const r = await ctx.http("GET", path, { token: tok["eng"]! });
      expect(nothing(r), `${path} ${r.status}`).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain(empId);
    }
  });

  it("only an engineer can ask: not the vendor's admin, the payroll specialist, or any company role", async () => {
    for (const who of ["admin", "specialist", "owner", "hr"]) {
      const r = await ask({}, who);
      expect(r.status, who).toBe(403);
    }
    expect((await ctx.http("POST", `/v1/platform/support/companies/${T.tenantId}/requests`, { body: {} })).status).toBe(401);
  });

  it("only the company's Owner can approve, decline or end; engineers and the vendor's admin cannot, and neither can HR", async () => {
    const r = await ask({ ticketRef: "SUP-0001" }, "eng2");
    expect(r.status).toBe(201);
    for (const who of ["eng", "eng2", "admin", "hr", "otherOwner"]) {
      for (const act of ["approve", "deny", "revoke"]) {
        const x = await ctx.http("POST", `/v1/support/requests/${r.body.id}/${act}`, { token: tok[who]!, body: {} });
        expect([403, 404], `${who} ${act} ${x.status}`).toContain(x.status);
      }
    }
    expect((await ctx.http("GET", "/v1/support/requests", { token: tok["hr"]! })).status).toBe(403);
    expect((await ctx.http("GET", "/v1/support/requests", { token: tok["eng"]! })).status).toBe(403);
    // the request is still waiting, untouched, and withdrawn here so the next tests start clean
    expect((await ownerList()).find((g) => g.id === r.body.id).status).toBe("requested");
    expect((await ctx.http("POST", `/v1/platform/support/requests/${r.body.id}/end`, { token: tok["eng2"]!, body: { companyId: T.tenantId } })).body.status).toBe("cancelled");
  });
});

describe("asking for access", () => {
  it("needs a ticket, a reason, a level and a limited time", async () => {
    for (const bad of [{ ticketRef: "x" }, { ticketRef: "has spaces here" }, { reason: "short" }, { level: "payroll" }, { level: "everything" }, { minutes: 5 }, { minutes: 481 }, { minutes: 30.5 }, { minutes: "60" }]) {
      const r = await ask(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await ctx.http("POST", `/v1/platform/support/companies/${T.tenantId}/requests`, { token: tok["eng"]!, body: "nope" })).status).toBe(400);
    expect((await ownerList()).length).toBe(1); // only the request withdrawn above
  });

  it("is filed once, tells the Owner, and is in the company's own audit log with the ticket and the reason", async () => {
    const r = await ask();
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: "requested", ticketRef: "SUP-1042", level: "records", durationMinutes: 60, requestedBy: eng.userId, live: false });
    const mine = (await ownerList()).find((g) => g.id === r.body.id);
    expect(mine).toMatchObject({ status: "requested", requesterName: "Eng eng1", reason: "Payroll group will not open for the HR admin" });
    const entry = (await auditActions()).find((a) => a.action === "support.access.requested")!;
    expect(entry).toMatchObject({ actorUserId: eng.userId, reason: "Payroll group will not open for the HR admin", after: { ticketRef: "SUP-1042", level: "records", minutes: 60 } });
    const [m] = (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id = $1 AND topic = 'support.access_requested' AND payload->>'ticketRef' = 'SUP-1042'`, [T.tenantId])).rows;
    expect(m.payload).toMatchObject({ grantId: r.body.id, level: "records", minutes: 60 });
    // a second open request from the same engineer is refused
    const again = await ask({ ticketRef: "SUP-1043" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("support_request_open");
    // no session while it waits
    const early = await session(r.body.id);
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).not.toContain("eyJ");
  });

  it("tells the Owners by notice", async () => {
    const { OutboxService } = await import("@northgate/platform-jobs");
    const outbox = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "support.", tenantId: T.tenantId });
    ctx.services.notifications.register(outbox);
    await outbox.dispatchBatch(50);
    const to = (await ctx.admin.query(`SELECT user_id, title FROM notification WHERE tenant_id = $1 AND template_key = 'support.access_requested'`, [T.tenantId])).rows;
    expect(to.length).toBeGreaterThan(0);
    const ownerId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id=$1 AND lower(email)=lower($2)`, [T.tenantId, T.owner.email])).rows[0].id;
    expect(to.map((r) => r.user_id)).toContain(ownerId);
    expect(to.map((r) => r.title as string).some((t) => t.includes("SUP-1042"))).toBe(true); // a notice for each request filed, in no set order
  });

  it("is not visible to another company, or to another engineer", async () => {
    expect((await ctx.http("GET", "/v1/support/requests", { token: tok["otherOwner"]! })).body.requests).toEqual([]);
    // each engineer sees only their own requests: eng2 has the one it withdrew earlier, and nothing of eng's
    expect((await ctx.http("GET", `/v1/platform/support/companies/${T.tenantId}/requests`, { token: tok["eng2"]! })).body.requests.map((x: any) => x.ticketRef)).toEqual(["SUP-0001"]);
    expect((await ctx.http("GET", `/v1/platform/support/companies/${T.tenantId}/requests`, { token: tok["eng"]! })).body.requests.length).toBe(1);
    // a platform tenant, or a made-up company, is not a company to ask
    expect((await ask({}, "eng", { tenantId: P.tenantId } as TestTenant)).status).toBe(404);
    expect((await ask({}, "eng", { tenantId: "00000000-0000-4000-8000-000000000000" } as TestTenant)).status).toBe(404);
  });
});

describe("approval", () => {
  let id: string;
  it("gives less than was asked, never more", async () => {
    id = (await ownerList()).find((g) => g.status === "requested")!.id;
    expect((await approve(id, { minutes: 90 })).status).toBe(400);
    expect((await approve(id, { minutes: 5 })).status).toBe(400);
    expect((await approve(id, { level: "payroll" })).status).toBe(400);
    expect((await approve(id, { note: "x".repeat(501) })).status).toBe(400);
    expect((await approve("not-a-uuid")).status).toBe(404);
    const ok = await approve(id, { level: "config", minutes: 30, note: "Only the settings, please" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "approved", grantedLevel: "config", grantedMinutes: 30, level: "records", durationMinutes: 60, live: true, decisionNote: "Only the settings, please" });
    expect(new Date(ok.body.expiresAt).getTime() - new Date(ok.body.startsAt).getTime()).toBe(30 * MIN);
    // approved once: a second approval does not move the time
    expect((await approve(id)).status).toBe(409);
    const a = (await auditActions()).find((x) => x.action === "support.access.approved")!;
    expect(a.after).toMatchObject({ ticketRef: "SUP-1042", level: "config", minutes: 30 });
  });

  it("cannot be raised after the fact, even by someone with the database (the trigger)", async () => {
    await expect(ctx.admin.query(`UPDATE support_access_grant SET status = 'revoked', expires_at = expires_at + interval '1 day' WHERE id = $1`, [id])).rejects.toThrow(/cannot be extended/);
    await expect(ctx.admin.query(`UPDATE support_access_grant SET status = 'revoked', granted_level = 'records' WHERE id = $1`, [id])).rejects.toThrow(/cannot be changed/);
    await expect(ctx.admin.query(`UPDATE support_access_grant SET expires_at = expires_at + interval '1 day' WHERE id = $1`, [id])).rejects.toThrow(/cannot become/);
    await expect(ctx.admin.query(`UPDATE support_access_grant SET ticket_ref = 'OTHER-1' WHERE id = $1`, [id])).rejects.toThrow(/cannot be rewritten/);
    await expect(ctx.admin.query(`UPDATE support_access_grant SET status = 'requested' WHERE id = $1`, [id])).rejects.toThrow(/cannot become/);
    await expect(ctx.admin.query(`DELETE FROM support_access_grant WHERE id = $1`, [id])).rejects.toThrow(/append-only/);
  });
});

describe("the support session", () => {
  let id: string;
  let sess: string;
  it("is made by the engineer who asked, and only that one", async () => {
    id = (await ownerList()).find((g) => g.status === "approved")!.id;
    expect((await session(id, "eng2")).status).toBe(404);
    expect((await session(id, "admin")).status).toBe(403);
    expect((await session(id, "owner")).status).toBe(403);
    expect((await session(id, "eng", OTHER)).status).toBe(404); // the other company has no such request
    const r = await session(id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tenantId: T.tenantId, level: "config", grantId: id });
    expect(r.body.expiresIn).toBeLessThanOrEqual(30 * 60);
    sess = r.body.accessToken;
    expect((await auditActions()).some((a) => a.action === "support.access.session_started" && a.actorUserId === eng.userId)).toBe(true);
  });

  it("reads what the level allows, in that one company, and nothing else", async () => {
    expect((await ctx.http("GET", "/v1/users", { token: sess })).status).toBe(200);
    expect((await ctx.http("GET", "/v1/roles", { token: sess })).status).toBe(200);
    // config level: no people records, no leave, no pay
    for (const p of ["/v1/employees", `/v1/employees/${empId}`, "/v1/payroll/groups", "/v1/payroll/components", "/v1/audit-log", "/v1/support/requests", "/v1/privacy/requests", "/v1/integration/clients"]) {
      const r = await ctx.http("GET", p, { token: sess });
      expect(nothing(r), `${p} ${r.status}`).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain(empId);
    }
  });

  it("opens only what a support session is meant to read, whatever its permissions say (the audit log is read by anyone who may read users)", async () => {
    for (const p of ["/v1/audit-log", "/v1/access-log", "/v1/audit-log/verification", "/v1/org/export", "/v1/rules/sources", "/v1/rules/signoff", "/v1/users/" + S.hr.user.userId + "/../../audit-log"]) {
      const r = await ctx.http("GET", p, { token: sess });
      expect([403, 404], `${p} ${r.status}`).toContain(r.status);
      expect(JSON.stringify(r.body), p).not.toContain("support.access.requested");
    }
    expect((await ctx.http("GET", "/v1/audit-log", { token: sess })).body.code).toBe("support_scope");
    expect((await ctx.http("GET", "/v1/Audit-Log/", { token: sess })).status).toBe(403);
    // the refused attempts are in the company's log too
    expect((await auditActions()).some((a) => a.action === "support.access.request" && a.after.path === "/v1/audit-log")).toBe(true);
  });

  it("says who is looking, for which ticket and until when, to the screen showing it", async () => {
    const r = await ctx.http("GET", "/v1/support/session", { token: sess });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tenantId: T.tenantId, grantId: id, ticketRef: "SUP-1042", level: "config", requesterName: "Eng eng1" });
    expect(new Date(r.body.expiresAt).getTime() - new Date(r.body.startsAt).getTime()).toBe(30 * MIN);
    expect((await ctx.http("GET", "/v1/support/session", { token: tok["owner"]! })).status).toBe(404);
  });

  it("cannot change anything, whatever it holds", async () => {
    for (const [m, p] of [["POST", "/v1/employees"], ["PUT", `/v1/users/${S.hr.user.userId}/roles`], ["PUT", "/v1/hr/policy"], ["POST", `/v1/users/${S.hr.user.userId}/reset-password`], ["POST", `/v1/users/${S.hr.user.userId}/disable`]] as const) {
      const r = await ctx.http(m, p, { token: sess, body: {} });
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(r.body.code, `${m} ${p}`).toBe("support_read_only");
    }
    const hr = await ctx.http("GET", `/v1/users/${S.hr.user.userId}`, { token: tok["owner"]! });
    expect(hr.body.status).toBe("active");
  });

  it("cannot approve its own access, ask for more, or open a session for another company", async () => {
    expect((await approve(id, {}, "eng")).status).toBe(403);
    const r = await ctx.http("POST", `/v1/support/requests/${id}/approve`, { token: sess, body: {} });
    expect(r.status).toBe(403);
    expect((await ctx.http("POST", `/v1/platform/support/companies/${T.tenantId}/requests`, { token: sess, body: {} })).status).toBe(403);
    expect((await ctx.http("GET", "/v1/platform/companies", { token: sess })).status).toBe(403);
  });

  it("writes every request to the company's audit log: who, which grant, what was asked for", async () => {
    const uses = (await auditActions()).filter((a) => a.action === "support.access.request" && a.actorUserId === eng.userId);
    const paths = uses.map((u) => u.after.path);
    // refused requests are in the log too: the company sees what was TRIED, not only what worked
    expect(paths).toEqual(expect.arrayContaining(["/v1/users", "/v1/roles", "/v1/employees", "/v1/payroll/groups"]));
    expect(uses.filter((u) => u.after.method !== "GET")).toEqual([]);
    for (const u of uses) expect(u.after).toEqual({ method: "GET", path: expect.stringMatching(/^\/v1\//) });
    // the engineer's own entries carry the person, so the company sees WHO looked
    expect(uses.every((u) => u.actorUserId === eng.userId)).toBe(true);
    // nothing a person typed is kept: the address without its query
    await ctx.http("GET", "/v1/users?q=secret-name-search", { token: sess });
    const last = (await auditActions()).filter((a) => a.action === "support.access.request" && String(a.after.path) === "/v1/users");
    expect(JSON.stringify(last)).not.toContain("secret-name-search");
  });

  it("the Owner can end it at once, and the very next request is refused", async () => {
    expect((await ctx.http("GET", "/v1/users", { token: sess })).status).toBe(200);
    const r = await ctx.http("POST", `/v1/support/requests/${id}/revoke`, { token: tok["owner"]!, body: { note: "Done, thanks" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "revoked", live: false });
    const after = await ctx.http("GET", "/v1/users", { token: sess });
    expect(after.status).toBe(401);
    expect((await session(id)).status).toBe(409);
    expect((await auditActions()).some((a) => a.action === "support.access.revoked" && a.after.endedBy === "owner")).toBe(true);
    // ended is ended: it cannot be approved again, and revoking again says so
    expect((await approve(id)).status).toBe(409);
    expect((await ctx.http("POST", `/v1/support/requests/${id}/revoke`, { token: tok["owner"]!, body: {} })).status).toBe(409);
  });
});

describe("records level, time, and the engineer's own sign-in", () => {
  const open = async (who: string, minutes = 60, level = "records", ticket = "SUP-2000") => {
    const r = await ask({ ticketRef: ticket, level, minutes }, who);
    expect(r.status).toBe(201);
    const a = await approve(r.body.id, {});
    expect(a.status).toBe(200);
    const s = await session(r.body.id, who);
    expect(s.status).toBe(200);
    return { id: r.body.id as string, token: s.body.accessToken as string };
  };

  it("at records level reads people, leave and attendance, never pay, and never salary or bank fields", async () => {
    const g = await open("eng");
    const list = await ctx.http("GET", "/v1/employees", { token: g.token });
    expect(list.status).toBe(200);
    expect(list.body.items.map((e: any) => e.id)).toContain(empId);
    const one = await ctx.http("GET", `/v1/employees/${empId}`, { token: g.token });
    expect(one.status).toBe(200);
    for (const body of [JSON.stringify(list.body), JSON.stringify(one.body)]) {
      expect(body).not.toContain(SALARY);
      expect(body).not.toContain(BANK);
      expect(body).not.toContain(SSS);
      expect(body).not.toContain(SSS.replace(/-/g, ""));
    }
    for (const p of ["/v1/payroll/groups", "/v1/payroll/components", `/v1/employees/${empId}/compensation`, `/v1/employees/${empId}/reveal`, "/v1/privacy/requests"]) {
      const r = await ctx.http("GET", p, { token: g.token });
      expect(nothing(r), `${p} ${r.status}`).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain(SALARY);
    }
    expect((await ctx.http("POST", `/v1/employees/${empId}/reveal`, { token: g.token, body: { field: "sssNo", reason: "looking" } })).status).toBe(403);
    await ctx.http("POST", `/v1/platform/support/requests/${g.id}/end`, { token: tok["eng"]!, body: { companyId: T.tenantId } });
  });

  it("the engineer can end their own access when the work is done, and a request waiting can be withdrawn", async () => {
    const g = await open("eng", 45, "config", "SUP-2001");
    const r = await ctx.http("POST", `/v1/platform/support/requests/${g.id}/end`, { token: tok["eng"]!, body: { companyId: T.tenantId } });
    expect(r.body.status).toBe("revoked");
    expect((await ctx.http("GET", "/v1/users", { token: g.token })).status).toBe(401);
    const w = await ask({ ticketRef: "SUP-2002" });
    const c = await ctx.http("POST", `/v1/platform/support/requests/${w.body.id}/end`, { token: tok["eng"]!, body: { companyId: T.tenantId } });
    expect(c.body.status).toBe("cancelled");
    expect((await ctx.http("POST", `/v1/platform/support/requests/${w.body.id}/end`, { token: tok["eng2"]!, body: { companyId: T.tenantId } })).status).toBe(404);
    expect((await ctx.http("POST", `/v1/platform/support/requests/${w.body.id}/end`, { token: tok["eng"]!, body: {} })).status).toBe(400);
  });

  it("the Owner can decline, and the engineer can ask again", async () => {
    const r = await ask({ ticketRef: "SUP-2003" });
    const d = await ctx.http("POST", `/v1/support/requests/${r.body.id}/deny`, { token: tok["owner"]!, body: { note: "Not now" } });
    expect(d.body).toMatchObject({ status: "denied", decisionNote: "Not now", live: false });
    expect((await session(r.body.id)).status).toBe(409);
    expect((await ctx.http("POST", `/v1/support/requests/${r.body.id}/revoke`, { token: tok["owner"]!, body: {} })).status).toBe(409);
    expect((await ask({ ticketRef: "SUP-2004" })).status).toBe(201);
    const open = (await ownerList()).find((g) => g.ticketRef === "SUP-2004");
    await ctx.http("POST", `/v1/support/requests/${open.id}/deny`, { token: tok["owner"]!, body: {} });
  });

  it("ends by itself when the time is up, and an unanswered request lapses after a day", async () => {
    const g = await open("eng", 30, "config", "SUP-2005");
    expect((await ctx.http("GET", "/v1/users", { token: g.token })).status).toBe(200);
    ctx.clock.advance(31 * MIN);
    expect((await ctx.http("GET", "/v1/users", { token: g.token })).status).toBe(401);
    // the engineer's and the Owner's own tokens last only fifteen minutes, so they sign in again as a person would
    await login("eng", P.slug, eng.email);
    tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
    expect((await ownerList()).find((x) => x.id === g.id)!.status).toBe("expired");
    expect((await session(g.id)).status).toBe(409);
    const w = await ask({ ticketRef: "SUP-2006" });
    expect(w.status).toBe(201);
    ctx.clock.advance(25 * 60 * MIN);
    await login("eng", P.slug, eng.email);
    tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
    expect((await approve(w.body.id)).status).toBe(409);
    expect((await ownerList()).find((x) => x.id === w.body.id)!.status).toBe("expired");
  });

  it("stops the moment the engineer's own sign-in is disabled", async () => {
    // the clock jumped a day above, so every earlier sign-in has run out
    await login("eng2", P.slug, eng2.email);
    tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
    const g = await open("eng2", 60, "config", "SUP-3000");
    expect((await ctx.http("GET", "/v1/users", { token: g.token })).status).toBe(200);
    await ctx.services.users.setStatus(P.tenantId, eng2.userId, "disabled");
    expect((await ctx.http("GET", "/v1/users", { token: g.token })).status).toBe(401);
  });
});

describe("the vendor's admin names the support engineers", () => {
  it("lists them, invites one by e-mail, and refuses anyone else", async () => {
    for (const [who, slug, email] of [["admin", P.slug, P.admin1.email], ["specialist", P.slug, P.specialist.email], ["eng", P.slug, eng.email]] as const) await login(who, slug, email);
    tok["owner"] = (await ctx.signIn(T, T.owner)).accessToken;
    tok["hr"] = (await ctx.signIn(T, S.hr.user)).accessToken;
    const list = await ctx.http("GET", "/v1/platform/support-engineers", { token: tok["admin"]! });
    expect(list.status).toBe(200);
    expect(list.body.engineers.map((e: any) => e.email)).toEqual(expect.arrayContaining([eng.email, eng2.email]));
    const email = `new-eng@${P.slug}.test`;
    const r = await ctx.http("POST", "/v1/platform/support-engineers", { token: tok["admin"]!, body: { email, displayName: "New Engineer" } });
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.body)).not.toMatch(/token|activate/i); // the link is e-mailed, never returned
    const roles = (await ctx.admin.query(`SELECT r.key FROM user_role ur JOIN role r ON r.id = ur.role_id JOIN app_user u ON u.id = ur.user_id WHERE u.tenant_id=$1 AND lower(u.email)=lower($2)`, [P.tenantId, email])).rows.map((x) => x.key);
    expect(roles).toEqual(["platform_support"]);
    expect((await ctx.http("POST", "/v1/platform/support-engineers", { token: tok["admin"]!, body: { email: "nope", displayName: "x" } })).status).toBe(400);
    for (const who of ["eng", "specialist", "owner", "hr"]) {
      expect((await ctx.http("GET", "/v1/platform/support-engineers", { token: tok[who]! })).status, who).toBe(403);
      expect((await ctx.http("POST", "/v1/platform/support-engineers", { token: tok[who]!, body: { email: `x@${P.slug}.test`, displayName: "x" } })).status, who).toBe(403);
    }
  });

  it("the engineer's role holds no permission in any company, and MFA is required of it", async () => {
    const p = await ctx.services.access.loadPrincipal(P.tenantId, eng.userId);
    expect(p.roles).toEqual(["platform_support"]);
    expect(p.grants).toEqual([{ permission: "support.request", scope: "platform" }]);
    const { MFA_REQUIRED_ROLES } = await import("@northgate/platform-identity");
    expect(MFA_REQUIRED_ROLES.has("platform_support")).toBe(true);
  });
});
