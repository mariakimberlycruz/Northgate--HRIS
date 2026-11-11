import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowService } from "@northgate/platform-workflow";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";
import { drain, FakeEmail, MINUTE, newNotifier } from "./notification-helpers";
import { leaveDefinition, newWorkflow, publishDefinition, submit } from "./workflow-helpers";

// AC-13: approve leave while the email provider is down for 10 minutes -> the notification is delivered after the
// provider recovers, and the business change is unaffected.
let ctx: TestContext;
let T: TestTenant;
let wf: WorkflowService;
let hr: TestUser;

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("n13");
  wf = newWorkflow(ctx);
  hr = await ctx.addUser(T, "hr_admin");
  await publishDefinition(ctx, wf, T, leaveDefinition({ steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" } }] }));
});
afterAll(() => ctx.close());

async function newRequest(): Promise<{ requester: TestUser; instanceId: string }> {
  const requester = await ctx.addUser(T, "employee");
  const inst = await submit(ctx, wf, T, { requester: requester.userId, payload: { days: 6 } });
  return { requester, instanceId: inst.id };
}
const deliveryOf = async (userId: string) =>
  (await ctx.admin.query(`SELECT * FROM notification_delivery WHERE tenant_id=$1 AND user_id=$2 ORDER BY id`, [T.tenantId, userId])).rows;

describe("AC-13 delivery through the outbox", () => {
  it("tells the approver there is something to decide, and the requester when it is decided", async () => {
    const n = newNotifier(ctx, T);
    const { requester, instanceId } = await newRequest();
    await drain(n.outbox);

    const forHr = n.email.to(hr.email);
    expect(forHr.length).toBeGreaterThanOrEqual(1);
    expect(forHr.at(-1)!.subject).toMatch(/Approval needed/i);
    expect(forHr.at(-1)!.text).toContain("employee user"); // the requester's display name

    const inbox = await n.svc.list(T.tenantId, hr.userId, {});
    expect(inbox.notifications.some((x) => x.data["instanceId"] === instanceId && x.templateKey === "workflow.task_assigned")).toBe(true);

    await wf.approve(T.tenantId, hr.userId, instanceId, "ok");
    await drain(n.outbox);
    const mail = n.email.to(requester.email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toMatch(/approved/i);
    expect(mail[0]!.html).toBeTruthy();
    const mine = await n.svc.list(T.tenantId, requester.userId, {});
    expect(mine.notifications.map((x) => x.templateKey)).toEqual(["workflow.approved"]);
    expect(mine.unread).toBe(1);
  });

  it("provider down for 10 minutes: the approval is unaffected, the in-app notice is immediate, the email arrives after recovery", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const { requester, instanceId } = await newRequest();
    await drain(n.outbox);

    email.failing = true;
    await wf.approve(T.tenantId, hr.userId, instanceId, "approved during the outage"); // never touches the provider
    expect((await wf.view(T.tenantId, instanceId)).status).toBe("approved");
    await drain(n.outbox);
    expect((await n.svc.list(T.tenantId, requester.userId, {})).notifications).toHaveLength(1); // in-app is not affected by the outage
    expect(email.to(requester.email)).toHaveLength(0);

    for (let minute = 1; minute <= 10; minute++) {
      ctx.clock.advance(MINUTE);
      await drain(n.outbox);
      expect(email.to(requester.email), `minute ${minute}`).toHaveLength(0);
    }
    const during = (await deliveryOf(requester.userId))[0];
    expect(during.status).toBe("pending");
    expect(during.attempts).toBeGreaterThanOrEqual(4);
    expect(during.last_error).toMatch(/refused/);

    email.failing = false; // the provider is back
    for (let minute = 1; minute <= 10 && email.to(requester.email).length === 0; minute++) {
      ctx.clock.advance(MINUTE);
      await drain(n.outbox);
    }
    expect(email.to(requester.email)).toHaveLength(1);
    expect(email.to(requester.email)[0]!.subject).toMatch(/approved/i);
    const after = (await deliveryOf(requester.userId))[0];
    expect(after.status).toBe("sent");
    expect(after.sent_at).not.toBeNull();
    expect((await wf.view(T.tenantId, instanceId)).status).toBe("approved");

    // and it is not sent again
    ctx.clock.advance(60 * MINUTE);
    await drain(n.outbox);
    expect(email.to(requester.email)).toHaveLength(1);
  });

  it("a provider that stays down dead-letters after 8 attempts, marks the delivery failed, and can be replayed", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const { requester, instanceId } = await newRequest();
    await drain(n.outbox);
    email.failing = true;
    await wf.approve(T.tenantId, hr.userId, instanceId);
    for (let minute = 0; minute <= 70; minute++) {
      if (minute > 0) ctx.clock.advance(MINUTE);
      await drain(n.outbox);
    }
    const failed = (await deliveryOf(requester.userId))[0];
    expect(failed.status).toBe("failed");
    const row = (await ctx.admin.query(`SELECT status, attempts FROM outbox WHERE tenant_id=$1 AND topic='notification.deliver' AND payload->>'deliveryId'=$2`, [T.tenantId, failed.id])).rows[0];
    expect(row).toMatchObject({ status: "dead", attempts: 8 });
    expect((await n.outbox.stats()).dead).toBeGreaterThanOrEqual(1);

    email.failing = false;
    expect(await n.outbox.replayDead({ topic: "notification.deliver" })).toBeGreaterThanOrEqual(1);
    await drain(n.outbox);
    expect(email.to(requester.email)).toHaveLength(1);
    expect((await deliveryOf(requester.userId))[0].status).toBe("sent");
  });

  it("is idempotent: re-delivering the same event or the same delivery never creates a second notice or email", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const requester = await ctx.addUser(T, "employee");
    const message = {
      id: randomUUID(), tenantId: T.tenantId, topic: "workflow.rejected", attempts: 1,
      payload: { instanceId: randomUUID(), entityType: "leave_request", entityId: randomUUID(), requesterUserId: requester.userId, reason: "Not this month" },
    };
    await n.svc.routeEvent(message);
    await n.svc.routeEvent(message); // at-least-once delivery from the outbox
    expect((await n.svc.list(T.tenantId, requester.userId, {})).notifications).toHaveLength(1);
    expect(await deliveryOf(requester.userId)).toHaveLength(1);

    await drain(n.outbox);
    expect(email.to(requester.email)).toHaveLength(1);
    expect(email.to(requester.email)[0]!.text).toContain("Reason: Not this month");
    const delivery = (await deliveryOf(requester.userId))[0];
    const deliverMessage = { id: randomUUID(), tenantId: T.tenantId, topic: "notification.deliver", payload: { deliveryId: delivery.id }, attempts: 1 };
    await n.svc.deliver(deliverMessage); // a worker that crashed after sending, retried
    expect(email.to(requester.email)).toHaveLength(1);
  });

  it("a topic it does not know is an error, never silently dropped", async () => {
    const n = newNotifier(ctx, T);
    await expect(n.svc.routeEvent({ id: randomUUID(), tenantId: T.tenantId, topic: "something.else", payload: {}, attempts: 1 })).rejects.toThrow(/no notification/i);
  });

  it("does not email people who left, and says so", async () => {
    const n = newNotifier(ctx, T);
    const email = n.email as FakeEmail;
    const requester = await ctx.addUser(T, "employee");
    await n.svc.routeEvent({ id: randomUUID(), tenantId: T.tenantId, topic: "workflow.approved", attempts: 1,
      payload: { instanceId: randomUUID(), entityType: "leave_request", entityId: randomUUID(), requesterUserId: requester.userId } });
    await ctx.admin.query(`UPDATE app_user SET status='disabled' WHERE id=$1`, [requester.userId]);
    await drain(n.outbox);
    expect(email.to(requester.email)).toHaveLength(0);
    expect((await deliveryOf(requester.userId))[0]).toMatchObject({ status: "skipped", last_error: "user_inactive" });
  });

  it("with no email provider configured, people still get in-app notices and nothing is queued for email", async () => {
    const n = newNotifier(ctx, T, null);
    const { requester, instanceId } = await newRequest();
    await wf.approve(T.tenantId, hr.userId, instanceId);
    await drain(n.outbox);
    expect((await n.svc.list(T.tenantId, requester.userId, {})).notifications).toHaveLength(1);
    expect(await deliveryOf(requester.userId)).toHaveLength(0);
  });

  it("notifications are private to their tenant", async () => {
    const other = await ctx.newTenant("n13b");
    const seen = await ctx.services.db.withTenant(other.tenantId, (tx) => tx.query(`SELECT 1 FROM notification UNION ALL SELECT 1 FROM notification_delivery`));
    expect(seen).toHaveLength(0);
  });
});
