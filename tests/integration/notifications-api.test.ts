import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowService } from "@northgate/platform-workflow";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";
import { drain, FakeEmail, newNotifier } from "./notification-helpers";
import { leaveDefinition, newWorkflow, publishDefinition, submit } from "./workflow-helpers";

// Notification centre, preferences, branding and template overrides over HTTP.
let ctx: TestContext;
let T: TestTenant;
let wf: WorkflowService;
let hr: TestUser;
let employee: TestUser;
let other: TestUser;
let tok: { owner: string; hr: string; employee: string; other: string };
let notifier: ReturnType<typeof newNotifier>;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("napi");
  wf = newWorkflow(ctx);
  hr = await ctx.addUser(T, "hr_admin");
  employee = await ctx.addUser(T, "employee");
  other = await ctx.addUser(T, "employee");
  tok = {
    owner: (await ctx.signIn(T, T.owner)).accessToken,
    hr: (await ctx.signIn(T, hr)).accessToken,
    employee: (await ctx.signIn(T, employee)).accessToken,
    other: (await ctx.signIn(T, other)).accessToken,
  };
  await publishDefinition(ctx, wf, T, leaveDefinition({ steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }] }));
  notifier = newNotifier(ctx, T);
});
afterAll(() => ctx.close());

const email = () => notifier.email as FakeEmail;
async function fileRequest(): Promise<string> {
  const inst = await submit(ctx, wf, T, { requester: employee.userId, payload: { days: 6 } });
  await drain(notifier.outbox);
  return inst.id;
}

describe("notification centre", () => {
  it("lists my notifications, newest first, with an unread count; nobody else's", async () => {
    await fileRequest();
    const res = await ctx.http("GET", "/v1/notifications", { token: tok.hr });
    expect(res.status).toBe(200);
    expect(res.body.unread).toBeGreaterThanOrEqual(1);
    const n = res.body.notifications[0];
    expect(n).toMatchObject({ category: "workflow", urgent: false, readAt: null });
    expect(n.title).toMatch(/Approval needed/);
    expect(n.data.instanceId).toBeDefined();
    expect((await ctx.http("GET", "/v1/notifications", { token: tok.other })).body.notifications).toEqual([]);
  });

  it("marks one read (idempotently), and only my own", async () => {
    await fileRequest();
    const list = (await ctx.http("GET", "/v1/notifications?unread=true", { token: tok.hr })).body;
    const before = list.unread;
    const id = list.notifications[0].id;
    expect((await ctx.http("POST", `/v1/notifications/${id}/read`, { token: tok.other })).status).toBe(404); // someone else's
    const read = await ctx.http("POST", `/v1/notifications/${id}/read`, { token: tok.hr });
    expect(read.status).toBe(200);
    expect(read.body.readAt).toBeTruthy();
    expect((await ctx.http("POST", `/v1/notifications/${id}/read`, { token: tok.hr })).status).toBe(200);
    const after = (await ctx.http("GET", "/v1/notifications?unread=true", { token: tok.hr })).body;
    expect(after.unread).toBe(before - 1);
    expect(after.notifications.map((x: any) => x.id)).not.toContain(id);
    expect((await ctx.http("POST", `/v1/notifications/${randomUUID()}/read`, { token: tok.hr })).status).toBe(404);
    expect((await ctx.http("POST", "/v1/notifications/not-a-uuid/read", { token: tok.hr })).status).toBe(404);
  });

  it("marks everything read", async () => {
    await fileRequest();
    const res = await ctx.http("POST", "/v1/notifications/read-all", { token: tok.hr, body: {} });
    expect(res.status).toBe(200);
    expect(res.body.updated).toBeGreaterThanOrEqual(1);
    expect((await ctx.http("GET", "/v1/notifications", { token: tok.hr })).body.unread).toBe(0);
  });

  it("honours a limit and refuses a silly one", async () => {
    await fileRequest();
    await fileRequest();
    expect((await ctx.http("GET", "/v1/notifications?limit=1", { token: tok.hr })).body.notifications).toHaveLength(1);
    expect((await ctx.http("GET", "/v1/notifications?limit=0", { token: tok.hr })).status).toBe(400);
    expect((await ctx.http("GET", "/v1/notifications?limit=1000", { token: tok.hr })).status).toBe(400);
  });

  it("requires a signed-in user", async () => {
    expect((await ctx.http("GET", "/v1/notifications")).status).toBe(401);
    expect((await ctx.http("POST", "/v1/notifications/read-all", { body: {} })).status).toBe(401);
  });
});

describe("my notification settings over HTTP", () => {
  it("reads defaults, saves quiet hours and digest, saves a channel preference, rejects bad input", async () => {
    const def = await ctx.http("GET", "/v1/notifications/settings", { token: tok.employee });
    expect(def.body).toMatchObject({ quietStart: null, quietEnd: null, timezone: "Asia/Manila", digest: "off", preferences: [] });
    const put = await ctx.http("PUT", "/v1/notifications/settings", { token: tok.employee, body: { quietStart: "21:30", quietEnd: "06:30", timezone: "Asia/Manila", digest: "daily" } });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ quietStart: "21:30", quietEnd: "06:30", digest: "daily" });
    expect((await ctx.http("PUT", "/v1/notifications/settings", { token: tok.employee, body: { quietStart: "99:99", quietEnd: "06:30" } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/notifications/preferences", { token: tok.employee, body: { category: "workflow", channel: "email", enabled: false } })).status).toBe(200);
    expect((await ctx.http("GET", "/v1/notifications/settings", { token: tok.employee })).body.preferences).toEqual([{ category: "workflow", channel: "email", enabled: false }]);
    expect((await ctx.http("PUT", "/v1/notifications/preferences", { token: tok.employee, body: { category: "workflow", channel: "sms", enabled: true } })).status).toBe(400);
    // someone else's settings are untouched
    expect((await ctx.http("GET", "/v1/notifications/settings", { token: tok.other })).body).toMatchObject({ quietStart: null, digest: "off" });
    await ctx.http("PUT", "/v1/notifications/settings", { token: tok.employee, body: { quietStart: null, quietEnd: null, digest: "off" } });
    await ctx.http("PUT", "/v1/notifications/preferences", { token: tok.employee, body: { category: "workflow", channel: "email", enabled: true } });
  });
});

describe("branding", () => {
  it("only people who manage the tenant can read or change it; it brands the email and cannot inject markup", async () => {
    expect((await ctx.http("GET", "/v1/notifications/branding", { token: tok.employee })).status).toBe(403);
    expect((await ctx.http("PUT", "/v1/notifications/branding", { token: tok.employee, body: { displayName: "x" } })).status).toBe(403);
    const def = await ctx.http("GET", "/v1/notifications/branding", { token: tok.owner });
    expect(def.status).toBe(200);
    expect(def.body.displayName).toContain(T.slug); // defaults to the tenant name

    expect((await ctx.http("PUT", "/v1/notifications/branding", { token: tok.owner, body: { primaryColor: "red" } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/notifications/branding", { token: tok.owner, body: { primaryColor: "#000;background:url(x)" } })).status).toBe(400);
    const put = await ctx.http("PUT", "/v1/notifications/branding", {
      token: tok.owner,
      body: { displayName: "Acme <b>HR</b>", primaryColor: "#AA0000", footerText: "Acme Corp, Makati" },
    });
    expect(put.status).toBe(200);

    const sentBefore = email().sent.length;
    await fileRequest();
    const mail = email().sent.slice(sentBefore).find((m) => m.to.toLowerCase() === hr.email.toLowerCase())!;
    expect(mail.html).toContain("#AA0000");
    expect(mail.html).toContain("Acme &lt;b&gt;HR&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>HR</b>");
    expect(mail.html).toContain("Acme Corp, Makati");
    expect(mail.fromName).toBe("Acme <b>HR</b>"); // the adapter, not the template, is responsible for header safety
  });
});

describe("template overrides", () => {
  it("lists the built-in templates; only tenant managers may change them", async () => {
    expect((await ctx.http("GET", "/v1/notifications/templates", { token: tok.employee })).status).toBe(403);
    const res = await ctx.http("GET", "/v1/notifications/templates", { token: tok.owner });
    expect(res.status).toBe(200);
    expect(res.body.templates.map((t: any) => t.key)).toContain("workflow.task_assigned");
    expect(res.body.templates.every((t: any) => t.overridden === false)).toBe(true);
    expect(res.body.templates[0].variables).toContain("requesterName");
    expect((await ctx.http("PUT", "/v1/notifications/templates", { token: tok.employee, body: { key: "workflow.approved", subject: "x", body: "y" } })).status).toBe(403);
  });

  it("an override is used for new notifications, an invalid one is refused, and it can be reset", async () => {
    expect((await ctx.http("PUT", "/v1/notifications/templates", { token: tok.owner, body: { key: "workflow.task_assigned", subject: "Hi {{secret}}", body: "x" } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/notifications/templates", { token: tok.owner, body: { key: "nope", subject: "s", body: "b" } })).status).toBe(404);

    const ok = await ctx.http("PUT", "/v1/notifications/templates", {
      token: tok.owner,
      body: { key: "workflow.task_assigned", subject: "ACTION: {{requesterName}} needs you", body: "Please look at the {{entityType}}." },
    });
    expect(ok.status).toBe(200);
    expect((await ctx.http("GET", "/v1/notifications/templates", { token: tok.owner })).body.templates.find((t: any) => t.key === "workflow.task_assigned")).toMatchObject({ overridden: true, subject: "ACTION: {{requesterName}} needs you" });

    const sentBefore = email().sent.length;
    await fileRequest();
    const mail = email().sent.slice(sentBefore).find((m) => m.to.toLowerCase() === hr.email.toLowerCase())!;
    expect(mail.subject).toBe("ACTION: employee user needs you");
    expect(mail.text).toContain("Please look at the leave request.");

    const reset = await ctx.http("DELETE", "/v1/notifications/templates?key=workflow.task_assigned", { token: tok.owner });
    expect(reset.status).toBe(204);
    const sent2 = email().sent.length;
    await fileRequest();
    const mail2 = email().sent.slice(sent2).find((m) => m.to.toLowerCase() === hr.email.toLowerCase())!;
    expect(mail2.subject).toMatch(/Approval needed/);
  });

  it("a template cannot be used to put line breaks into the subject", async () => {
    const res = await ctx.http("PUT", "/v1/notifications/templates", { token: tok.owner, body: { key: "workflow.task_assigned", subject: "Line one\r\nBcc: evil@example.test", body: "b" } });
    expect(res.status).toBe(400);
  });

  it("a person's name with line breaks in it cannot break out of the subject either", async () => {
    await ctx.admin.query(`UPDATE app_user SET display_name = $2 WHERE id=$1`, [employee.userId, "Eve\r\nBcc: evil@example.test"]);
    try {
      const sentBefore = email().sent.length;
      await fileRequest();
      const mail = email().sent.slice(sentBefore).find((m) => m.to.toLowerCase() === hr.email.toLowerCase())!;
      expect(mail.subject).not.toMatch(/[\r\n]/);
    } finally {
      await ctx.admin.query(`UPDATE app_user SET display_name = 'employee user' WHERE id=$1`, [employee.userId]);
    }
  });
});
