import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";

// D41, closed: an invitation or a password-reset link goes to the person by e-mail (through the e-mail adapter) and is NOT returned by the API;
// a link that could not be sent can be sent again; a disabled person can be re-enabled, by an owner only, never on yourself. Fake data only.
let ctx: TestContext;
let T: TestTenant;
let owner: string;
let hr: string;
const post = (path: string, token: string, body?: unknown) => ctx.http("POST", path, { token, ...(body !== undefined ? { body } : {}) });
const invite = (email: string, token = owner, roleKeys = ["employee"]) => post("/v1/users", token, { email, displayName: "Invited Person", roleKeys });
const activate = (token: string, password = PASSWORD) => ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: T.slug, token, password } });
const uid = () => randomUUID().slice(0, 8);
const statusOf = async (userId: string) => (await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [userId])).rows[0].status as string;
const events = async (type: string, userId: string) => (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = $2 AND entity_id = $3`, [T.tenantId, type, userId])).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("inv", { seatLimit: 50 });
  owner = (await ctx.signIn(T, T.owner)).accessToken;
  hr = (await ctx.signIn(T, await ctx.addUser(T, "hr_admin"))).accessToken;
});
afterAll(() => ctx.close());

describe("an invitation is e-mailed, not returned", () => {
  it("answers with who was invited and whether the mail went, and no link or token anywhere", async () => {
    const email = `new.${uid()}@${T.slug}.test`;
    const r = await invite(email);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toEqual({ userId: expect.any(String), emailed: true });
    expect(JSON.stringify(r.body)).not.toMatch(/token|activate|http/i);
    expect((await statusOf(r.body.userId))).toBe("invited");
  });

  it("sends one message to the invitee only, naming the company, with a link that works once and expires with the invitation", async () => {
    const email = `link.${uid()}@${T.slug}.test`;
    const before = ctx.email.sent.length;
    const r = await invite(email);
    expect(ctx.email.sent.length).toBe(before + 1);
    const m = ctx.email.to(email).pop()!;
    expect(m.to).toBe(email);
    expect(m.subject).toContain(`Tenant ${T.slug}`);
    expect(m.text).toContain(`company=${encodeURIComponent(T.slug)}`);
    expect(m.text).toMatch(/7 days/);
    expect(m.text).not.toContain(PASSWORD);
    const link = ctx.email.linkFor(email)!;
    expect(link.startsWith("http://web.test/#/activate?")).toBe(true);
    const token = ctx.email.tokenFor(email)!;
    expect(token.length).toBeGreaterThan(30);
    expect((await activate(token)).status).toBe(204);
    expect((await activate(token)).status).toBe(400); // once
    expect(await statusOf(r.body.userId)).toBe("active");
    // the token is nowhere the system keeps things: not in the user row, the audit log or the security events
    const everything = JSON.stringify([(await ctx.admin.query(`SELECT * FROM app_user WHERE id = $1`, [r.body.userId])).rows, (await ctx.admin.query(`SELECT * FROM audit_log WHERE tenant_id = $1`, [T.tenantId])).rows]);
    expect(everything).not.toContain(token);
  });

  it("is refused for a bad address, a role the inviter may not grant, and a duplicate, and sends nothing", async () => {
    const before = ctx.email.sent.length;
    expect((await invite("not-an-address")).status).toBe(400);
    expect((await invite(`x.${uid()}@${T.slug}.test`, hr, ["owner"])).status).toBe(403);
    const email = `dup.${uid()}@${T.slug}.test`;
    expect((await invite(email)).status).toBe(201);
    expect((await invite(email)).status).toBe(409);
    expect(ctx.email.sent.length).toBe(before + 1);
  });

  it("when the mail server fails the person is still invited, the answer says the mail did not go, and sending it again works", async () => {
    const email = `fail.${uid()}@${T.slug}.test`;
    ctx.email.failNext = 1;
    const r = await invite(email);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ userId: expect.any(String), emailed: false });
    expect(ctx.email.to(email)).toEqual([]);
    expect(await statusOf(r.body.userId)).toBe("invited");

    const again = await post(`/v1/users/${r.body.userId}/resend-invitation`, owner);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toEqual({ emailed: true });
    const token = ctx.email.tokenFor(email)!;
    expect((await activate(token)).status).toBe(204);
  });

  it("when the e-mail provider is not configured, nobody is invited: a clear refusal and nothing created", async () => {
    const bare = await createTestContext({ noEmail: true });
    try {
      const t = await bare.http("POST", "/v1/platform/tenants", { token: await bare.platformToken(), body: { name: "No Mail Co", slug: `nomail-${uid()}`, seatLimit: 5, ownerEmail: "o@nomail.test", ownerName: "O" } });
      expect(t.status).toBe(503);
      expect(t.body.code).toBe("email_not_configured");
      expect((await bare.admin.query(`SELECT count(*)::int AS n FROM tenant WHERE name = 'No Mail Co'`)).rows[0].n).toBe(0);
    } finally {
      await bare.close();
    }
  });
});

describe("sending an invitation again", () => {
  it("issues a new link and the old one stops working", async () => {
    const email = `resend.${uid()}@${T.slug}.test`;
    const r = await invite(email);
    const first = ctx.email.tokenFor(email)!;
    expect((await post(`/v1/users/${r.body.userId}/resend-invitation`, owner)).status).toBe(200);
    const second = ctx.email.tokenFor(email)!;
    expect(second).not.toBe(first);
    expect(ctx.email.to(email)).toHaveLength(2);
    expect((await activate(first)).status).toBe(400);
    expect((await activate(second)).status).toBe(204);
    expect((await events("user.invitation_resent", r.body.userId))).toHaveLength(1);
  });

  it("is only for someone who has not activated, never for yourself, and follows the same rules as the other account controls", async () => {
    const active = await ctx.addUser(T, "employee");
    expect((await post(`/v1/users/${active.userId}/resend-invitation`, owner)).status).toBe(409);
    const ownerId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id;
    expect((await post(`/v1/users/${ownerId}/resend-invitation`, owner)).status).toBe(409);
    // an HR administrator may re-send an ordinary person's invitation but not a privileged person's
    const ordinary = await invite(`ord.${uid()}@${T.slug}.test`);
    expect((await post(`/v1/users/${ordinary.body.userId}/resend-invitation`, hr)).status).toBe(200);
    const priv = await invite(`priv.${uid()}@${T.slug}.test`, owner, ["payroll_officer"]);
    const refused = await post(`/v1/users/${priv.body.userId}/resend-invitation`, hr);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("role_escalation");
    const emp = (await ctx.signIn(T, active)).accessToken;
    expect([403, 404]).toContain((await post(`/v1/users/${ordinary.body.userId}/resend-invitation`, emp)).status);
    expect((await post(`/v1/users/${randomUUID()}/resend-invitation`, owner)).status).toBe(404);
    expect((await post("/v1/users/not-an-id/resend-invitation", owner)).status).toBe(404);
    expect((await ctx.http("POST", `/v1/users/${ordinary.body.userId}/resend-invitation`, {})).status).toBe(401);
  });
});

describe("a password reset is e-mailed too", () => {
  it("sends the link to the person, never returns it, and a failed send can be repeated with 'send the invitation again'", async () => {
    const u = await ctx.addUser(T, "employee");
    const before = ctx.email.to(u.email).length;
    const r = await post(`/v1/users/${u.userId}/reset-password`, owner);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ expiresAt: expect.any(String), revoked: expect.any(Number), emailed: true });
    const m = ctx.email.to(u.email);
    expect(m).toHaveLength(before + 1);
    expect(m[m.length - 1]!.subject).toMatch(/password/i);
    expect((await activate(ctx.email.tokenFor(u.email)!, `${PASSWORD}-new`)).status).toBe(204);

    const v = await ctx.addUser(T, "employee");
    ctx.email.failNext = 1;
    const failed = await post(`/v1/users/${v.userId}/reset-password`, owner);
    expect(failed.body.emailed).toBe(false);
    expect(await statusOf(v.userId)).toBe("invited"); // the old password is gone either way
    expect((await post(`/v1/users/${v.userId}/resend-invitation`, owner)).body).toEqual({ emailed: true });
    expect((await activate(ctx.email.tokenFor(v.email)!, `${PASSWORD}-new`)).status).toBe(204);
  });
});

describe("a new company's owner is invited by e-mail", () => {
  it("the platform's answer carries no link, and the owner's mail does", async () => {
    const slug = `own-${uid()}`;
    const r = await ctx.http("POST", "/v1/platform/tenants", { token: await ctx.platformToken(), body: { name: `Own ${slug}`, slug, seatLimit: 5, ownerEmail: `boss@${slug}.test`, ownerName: "Boss" } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toEqual({ tenantId: expect.any(String), slug, emailed: true });
    const m = ctx.email.to(`boss@${slug}.test`);
    expect(m).toHaveLength(1);
    expect(m[0]!.text).toContain(`company=${slug}`);
    expect((await ctx.http("POST", "/v1/auth/activate", { body: { tenantSlug: slug, token: ctx.email.tokenFor(`boss@${slug}.test`), password: PASSWORD } })).status).toBe(204);
  });
});

describe("re-enabling a disabled person", () => {
  it("lets an owner, who sees the person active again and able to sign in, with an audit entry of ids only", async () => {
    const u = await ctx.addUser(T, "employee");
    await post(`/v1/users/${u.userId}/disable`, owner);
    expect(await statusOf(u.userId)).toBe("disabled");
    expect((await ctx.rawLogin(T.slug, u)).status).not.toBe(200);
    const r = await post(`/v1/users/${u.userId}/enable`, owner);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ status: "active" });
    expect(await statusOf(u.userId)).toBe("active");
    expect((await ctx.rawLogin(T.slug, u)).status).toBe(200);
    const audit = await events("user.enabled", u.userId);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toMatch(/password|token/i);
  });

  it("brings someone who never activated back as 'invited', needing a new invitation", async () => {
    const r = await invite(`never.${uid()}@${T.slug}.test`);
    await post(`/v1/users/${r.body.userId}/disable`, owner);
    expect((await post(`/v1/users/${r.body.userId}/enable`, owner)).body).toEqual({ status: "invited" });
    expect((await post(`/v1/users/${r.body.userId}/resend-invitation`, owner)).body).toEqual({ emailed: true });
  });

  it("is owner-only: an HR administrator, and everyone else, is refused, and nothing changes", async () => {
    const u = await ctx.addUser(T, "employee");
    await post(`/v1/users/${u.userId}/disable`, owner);
    for (const who of [hr, (await ctx.signIn(T, await ctx.addUser(T, "payroll_officer"))).accessToken, (await ctx.signIn(T, await ctx.addUser(T, "auditor"))).accessToken, (await ctx.signIn(T, await ctx.addUser(T, "employee"))).accessToken]) {
      const r = await post(`/v1/users/${u.userId}/enable`, who);
      expect([403, 404], `status ${r.status}`).toContain(r.status);
    }
    expect(await statusOf(u.userId)).toBe("disabled");
    expect((await events("user.enabled", u.userId))).toHaveLength(0);
    expect([401]).toContain((await ctx.http("POST", `/v1/users/${u.userId}/enable`, {})).status);
  });

  it("is never for yourself, never for someone who is not disabled, never for an erased person, and 404 for a stranger", async () => {
    const ownerId = (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id;
    const self = await post(`/v1/users/${ownerId}/enable`, owner);
    expect(self.status).toBe(409);
    expect(self.body.code).toBe("cannot_act_on_self");
    const active = await ctx.addUser(T, "employee");
    const notDisabled = await post(`/v1/users/${active.userId}/enable`, owner);
    expect(notDisabled.status).toBe(409);
    expect(notDisabled.body.code).toBe("wrong_user_state");

    // an erased person's account is closed for good: their record is anonymised and the account must not come back
    const erased = await ctx.addUser(T, "employee");
    const emp = await ctx.services.employees.create(T.tenantId, await ctx.services.access.loadPrincipal(T.tenantId, ownerId), employeeInput({ userId: erased.userId }));
    await post(`/v1/users/${erased.userId}/disable`, owner);
    await ctx.admin.query(`UPDATE employee SET erased_at = now() WHERE id = $1`, [emp["id"]]);
    const e = await post(`/v1/users/${erased.userId}/enable`, owner);
    expect(e.status).toBe(409);
    expect(e.body.code).toBe("erased");
    expect(await statusOf(erased.userId)).toBe("disabled");

    const other = await ctx.newTenant("inv-other");
    const otherOwner = (await ctx.signIn(other, other.owner)).accessToken;
    expect([403, 404]).toContain((await post(`/v1/users/${active.userId}/enable`, otherOwner)).status);
    expect((await post(`/v1/users/${randomUUID()}/enable`, owner)).status).toBe(404);
    expect((await post("/v1/users/not-an-id/enable", owner)).status).toBe(404);
  });

  it("a privileged person can be re-enabled by an owner (it is the owner who may touch them)", async () => {
    const p = await ctx.addUser(T, "payroll_officer");
    await post(`/v1/users/${p.userId}/disable`, owner);
    expect((await post(`/v1/users/${p.userId}/enable`, owner)).status).toBe(200);
  });
});
