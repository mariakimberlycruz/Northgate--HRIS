import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";
import { drain, FakeEmail, newNotifier } from "./notification-helpers";

// Announcements reach people by e-mail as well as on Home (decision D198): everyone (or only managers), when it goes live, once each,
// through the same notice-and-delivery path as approvals (preferences, quiet hours, digest, retries). All data is made up.
let ctx: TestContext;
let W: LeaveWorld;
const T = () => W.T.tenantId;
const P = () => ctx.services.portal;
// notices go to the work e-mail on the employee record when there is one (D188), as for approvals
const work = async (who: { empId: string }) => (await ctx.admin.query(`SELECT email_work FROM employee WHERE id = $1`, [who.empId])).rows[0].email_work as string;
const hours = (h: number) => new Date(ctx.clock.now().getTime() + h * 3_600_000).toISOString();

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "annmail");
});
afterAll(() => ctx.close());

describe("an announcement is e-mailed to the people it is for", () => {
  it("for everyone: each person gets one e-mail and one notice with the title, the message and who posted it; the poster gets none", async () => {
    const pos = (await ctx.services.org.create(T(), W.S.owner.principal, "position", { code: "HRM", title: "HR Manager" })).id as string;
    const liza = await W.person("hr_admin", { firstName: "Liza", lastName: "Ramos (test)", positionId: pos });
    const n = newNotifier(ctx, W.T);
    const email = n.email as FakeEmail;
    const a = await P().createAnnouncement(T(), liza.principal, { title: "Payroll cut-off on Friday (test)", body: "Please file your requests by Friday." });
    await drain(n.outbox);

    for (const who of [W.emp, W.emp2, W.mgr]) {
      const mail = email.to(await work(who));
      expect(mail, who.email).toHaveLength(1);
      expect(mail[0]!.subject).toBe("Announcement: Payroll cut-off on Friday (test)");
      expect(mail[0]!.text).toContain("Please file your requests by Friday.");
      expect(mail[0]!.text).toContain("Liza Ramos (test), HR Manager");
      const inbox = await n.svc.list(T(), who.userId, {});
      expect(inbox.notifications.filter((x) => x.templateKey === "announcement.published" && x.data["announcementId"] === a.id)).toHaveLength(1);
    }
    expect(email.to(await work(liza))).toHaveLength(0);

    // the outbox is at-least-once: routing the same event again sends nothing more
    await ctx.admin.query(`UPDATE outbox SET status = 'pending', locked_until = NULL, next_attempt_at = $2 WHERE tenant_id = $1 AND topic = 'announcement.published'`, [T(), new Date(ctx.clock.now().getTime() - 60_000)]);
    await drain(n.outbox);
    expect(email.to(await work(W.emp))).toHaveLength(1);
  });

  it("for managers only: only people who manage someone are e-mailed", async () => {
    const n = newNotifier(ctx, W.T);
    const email = n.email as FakeEmail;
    await P().createAnnouncement(T(), W.hr, { title: "Clear your approvals (test)", body: "Payroll closes Friday.", audience: "managers" });
    await drain(n.outbox);
    expect(email.to(await work(W.mgr))).toHaveLength(1);
    expect(email.to(await work(W.emp))).toHaveLength(0);
    expect(email.to(await work(W.emp2))).toHaveLength(0);
  });

  it("a scheduled one is e-mailed when it goes live, and one deleted before then is never sent", async () => {
    const n = newNotifier(ctx, W.T);
    const email = n.email as FakeEmail;
    await P().createAnnouncement(T(), W.hr, { title: "Tomorrow's notice (test)", body: "Later.", publishAt: hours(24) });
    const gone = await P().createAnnouncement(T(), W.hr, { title: "Withdrawn notice (test)", body: "Never.", publishAt: hours(24) });
    await drain(n.outbox);
    expect(email.to(await work(W.emp)).filter((m) => m.subject.includes("Tomorrow"))).toHaveLength(0);
    await P().deleteAnnouncement(T(), W.hr, gone.id);
    ctx.clock.advance(25 * 3_600_000);
    await drain(n.outbox);
    expect(email.to(await work(W.emp)).filter((m) => m.subject.includes("Tomorrow"))).toHaveLength(1);
    expect(email.to(await work(W.emp)).filter((m) => m.subject.includes("Withdrawn"))).toHaveLength(0);
  });

  it("respects a person who turned off HR e-mails: the notice still appears in the app", async () => {
    const n = newNotifier(ctx, W.T);
    const email = n.email as FakeEmail;
    await n.svc.setPreference(T(), W.emp2.userId, { category: "hr", channel: "email", enabled: false });
    await P().createAnnouncement(T(), W.hr, { title: "Quiet one (test)", body: "In the app only for emp2." });
    await drain(n.outbox);
    expect(email.to(await work(W.emp2)).filter((m) => m.subject.includes("Quiet one"))).toHaveLength(0);
    expect((await n.svc.list(T(), W.emp2.userId, {})).notifications.some((x) => x.title.includes("Quiet one"))).toBe(true);
  });
});
