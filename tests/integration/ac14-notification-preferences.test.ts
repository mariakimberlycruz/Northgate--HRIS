import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowService } from "@northgate/platform-workflow";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";
import { drain, FakeEmail, newNotifier, setTime } from "./notification-helpers";
import { leaveDefinition, newWorkflow, publishDefinition, submit } from "./workflow-helpers";

// Times are in 2030 on purpose: the fake clock only ever moves forward from "now" (TOTP replay protection rejects older steps).
// AC-14: quiet hours set -> a non-urgent notification is deferred. Also preferences, urgent bypass and daily digests.
let ctx: TestContext;
let T: TestTenant;
let wf: WorkflowService;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("n14");
  wf = newWorkflow(ctx);
  await publishDefinition(ctx, wf, T, leaveDefinition({ steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }] }));
});
afterAll(() => ctx.close());

/** A fresh approver per test, so settings and mail never leak between tests. */
async function approver(): Promise<TestUser> {
  return ctx.addUser(T, "hr_admin");
}
/** A request whose only approver is `hr`: every other approver is disabled for the moment it is filed. */
async function fileRequestFor(hr: TestUser): Promise<string> {
  const others = (await ctx.admin.query(`SELECT u.id FROM app_user u JOIN user_role ur ON ur.user_id=u.id JOIN role r ON r.id=ur.role_id
     WHERE u.tenant_id=$1 AND r.key='hr_admin' AND u.id<>$2 AND u.status='active'`, [T.tenantId, hr.userId])).rows.map((r) => r.id);
  await ctx.admin.query(`UPDATE app_user SET status='disabled' WHERE id = ANY($1::uuid[])`, [others]);
  try {
    const requester = await ctx.addUser(T, "employee");
    return (await submit(ctx, wf, T, { requester: requester.userId, payload: { days: 6 } })).id;
  } finally {
    await ctx.admin.query(`UPDATE app_user SET status='active' WHERE id = ANY($1::uuid[])`, [others]);
  }
}
const urgentEvent = (userId: string) => ({
  id: randomUUID(), tenantId: T.tenantId, topic: "workflow.escalated", attempts: 1,
  payload: { instanceId: randomUUID(), entityType: "leave_request", entityId: randomUUID(), requesterUserId: userId, stepKey: "hr", to: [userId], from: [] },
});
const deliveries = async (userId: string) =>
  (await ctx.admin.query(`SELECT * FROM notification_delivery WHERE tenant_id=$1 AND user_id=$2 ORDER BY id`, [T.tenantId, userId])).rows;

describe("AC-14 quiet hours", () => {
  it("defers a non-urgent email to the end of the user's quiet hours, but shows the in-app notice at once", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    await n.svc.updateSettings(T.tenantId, hr.userId, { quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Manila" });

    setTime(ctx, "2030-11-10T15:30:00Z"); // 23:30 in Manila
    await fileRequestFor(hr);
    await drain(n.outbox);

    expect((await n.svc.list(T.tenantId, hr.userId, {})).notifications).toHaveLength(1); // in-app is immediate
    expect(email.to(hr.email)).toHaveLength(0); // the email is held back
    const d = (await deliveries(hr.userId))[0];
    expect(d.status).toBe("pending");
    expect(new Date(d.deliver_after)).toEqual(new Date("2030-11-10T23:00:00Z")); // 07:00 in Manila

    setTime(ctx, "2030-11-10T22:59:00Z");
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(0); // one minute early

    setTime(ctx, "2030-11-10T23:00:00Z");
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
    expect((await deliveries(hr.userId))[0].status).toBe("sent");
  });

  it("sends an urgent notification straight away, through quiet hours", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    await n.svc.updateSettings(T.tenantId, hr.userId, { quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Manila" });
    setTime(ctx, "2030-11-11T15:30:00Z");
    await n.svc.routeEvent(urgentEvent(hr.userId));
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
    expect(email.to(hr.email)[0]!.subject).toMatch(/Escalated/i);
  });

  it("does not delay anything outside quiet hours, or for people who set none", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const withHours = await approver();
    await n.svc.updateSettings(T.tenantId, withHours.userId, { quietStart: "22:00", quietEnd: "07:00", timezone: "Asia/Manila" });
    setTime(ctx, "2030-11-12T03:00:00Z"); // 11:00 in Manila
    await fileRequestFor(withHours);
    await drain(n.outbox);
    expect(email.to(withHours.email)).toHaveLength(1);

    const without = await approver();
    setTime(ctx, "2030-11-12T15:30:00Z"); // 23:30 in Manila, but this person has no quiet hours
    await fileRequestFor(without);
    await drain(n.outbox);
    expect(email.to(without.email)).toHaveLength(1);
  });

  it("uses the person's own time zone", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    await n.svc.updateSettings(T.tenantId, hr.userId, { quietStart: "22:00", quietEnd: "07:00", timezone: "America/New_York" });
    setTime(ctx, "2030-11-13T04:30:00Z"); // 23:30 in New York, 12:30 in Manila
    await fileRequestFor(hr);
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(0);
    setTime(ctx, "2030-11-13T12:00:00Z"); // 07:00 in New York
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
  });
});

describe("AC-14 preferences", () => {
  it("a person can switch email off for a category and keep the in-app notices, then switch it back on", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    setTime(ctx, "2030-11-14T03:00:00Z");
    await n.svc.setPreference(T.tenantId, hr.userId, { category: "workflow", channel: "email", enabled: false });
    await fileRequestFor(hr);
    await drain(n.outbox);
    expect((await n.svc.list(T.tenantId, hr.userId, {})).notifications).toHaveLength(1);
    expect(await deliveries(hr.userId)).toHaveLength(0);
    expect(email.to(hr.email)).toHaveLength(0);

    await n.svc.setPreference(T.tenantId, hr.userId, { category: "workflow", channel: "email", enabled: true });
    await fileRequestFor(hr);
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
    expect((await n.svc.getSettings(T.tenantId, hr.userId)).preferences).toEqual([{ category: "workflow", channel: "email", enabled: true }]);
  });

  it("only the email channel exists for now; SMS and push are refused clearly, and so is an unknown category", async () => {
    const n = newNotifier(ctx, T);
    const hr = await approver();
    for (const channel of ["sms", "push"]) {
      await expect(n.svc.setPreference(T.tenantId, hr.userId, { category: "workflow", channel, enabled: true })).rejects.toMatchObject({ status: 400, code: "channel_unavailable" });
    }
    await expect(n.svc.setPreference(T.tenantId, hr.userId, { category: "marketing", channel: "email", enabled: true })).rejects.toMatchObject({ status: 400 });
  });

  it("validates quiet hours, time zone and digest settings", async () => {
    const n = newNotifier(ctx, T);
    const hr = await approver();
    const bad = [
      { quietStart: "25:00", quietEnd: "07:00" },
      { quietStart: "22:00" }, // one end only
      { quietStart: "22:00", quietEnd: "22:00" },
      { timezone: "Mars/Base" },
      { digest: "hourly" },
    ];
    for (const b of bad) await expect(n.svc.updateSettings(T.tenantId, hr.userId, b as never), JSON.stringify(b)).rejects.toMatchObject({ status: 400 });
    await n.svc.updateSettings(T.tenantId, hr.userId, { quietStart: "22:00", quietEnd: "07:00" });
    await n.svc.updateSettings(T.tenantId, hr.userId, { quietStart: null, quietEnd: null }); // clearing is allowed
    expect(await n.svc.getSettings(T.tenantId, hr.userId)).toMatchObject({ quietStart: null, quietEnd: null, timezone: "Asia/Manila", digest: "off" });
  });
});

describe("AC-14 daily digest", () => {
  it("batches non-urgent notifications into one email at 08:00 the next morning, and lets urgent ones through", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    await n.svc.updateSettings(T.tenantId, hr.userId, { digest: "daily", timezone: "Asia/Manila" });

    setTime(ctx, "2030-11-15T03:00:00Z"); // 11:00 in Manila
    for (let i = 0; i < 3; i++) await fileRequestFor(hr);
    await drain(n.outbox);
    expect((await n.svc.list(T.tenantId, hr.userId, {})).notifications).toHaveLength(3); // in-app is never batched
    expect(email.to(hr.email)).toHaveLength(0);
    expect((await deliveries(hr.userId)).every((d) => d.status === "digest_pending")).toBe(true);

    await n.svc.routeEvent(urgentEvent(hr.userId)); // urgent: not batched
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
    expect(email.to(hr.email)[0]!.subject).toMatch(/Escalated/i);

    setTime(ctx, "2030-11-15T23:59:00Z"); // 07:59 next morning in Manila
    await n.svc.sweepDigests(T.tenantId);
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);

    setTime(ctx, "2030-11-16T00:00:00Z"); // 08:00
    const swept = await n.svc.sweepDigests(T.tenantId);
    expect(swept).toBeGreaterThanOrEqual(1);
    await drain(n.outbox);
    const mails = email.to(hr.email);
    expect(mails).toHaveLength(2);
    const digest = mails[1]!;
    expect(digest.subject).toMatch(/digest/i);
    expect(digest.subject).toContain("3");
    expect((digest.text.match(/Approval needed/g) ?? []).length).toBe(3);

    await n.svc.sweepDigests(T.tenantId); // nothing left to batch
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(2);
    expect((await deliveries(hr.userId)).filter((d) => d.status === "digested")).toHaveLength(3);
  });

  it("a notice that arrives after 08:00 waits for the next morning's digest", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const hr = await approver();
    await n.svc.updateSettings(T.tenantId, hr.userId, { digest: "daily" });
    setTime(ctx, "2030-11-17T00:30:00Z"); // 08:30 in Manila
    await fileRequestFor(hr);
    await drain(n.outbox);
    setTime(ctx, "2030-11-17T08:00:00Z"); // 16:00 the same day: not yet
    await n.svc.sweepDigests(T.tenantId);
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(0);
    setTime(ctx, "2030-11-18T00:00:00Z");
    await n.svc.sweepDigests(T.tenantId);
    await drain(n.outbox);
    expect(email.to(hr.email)).toHaveLength(1);
  });
});
