import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxService } from "@northgate/platform-jobs";
import { NotificationService } from "@northgate/platform-notifications";
import { createTestContext, type TestContext } from "./harness";
import { MON, leaveWorld, type LeaveWorld } from "./leave-helpers";
import { drain, FakeEmail } from "./notification-helpers";

// D194: approval e-mails carry the request (who, what, when, how long, their reason), the decision (who, when, their comment), the
// company letterhead with its logo, and one button that opens the request in Northgate (never an approve-by-link). Made-up people.
let ctx: TestContext;
let W: LeaveWorld;
let mail: FakeEmail;
let outbox: OutboxService;
let instanceId: string;
const T = () => W.T.tenantId;
const LOGO = readFileSync(fileURLToPath(new URL("../../apps/web/public/icon-192.png", import.meta.url))).toString("base64");

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "apmail");
  const L = ctx.services.leave;
  const vl = (await L.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  await L.createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01" });
  await L.runDaily(T(), "2030-01-02");
  await ctx.services.documentSettings.update(T(), W.hr, { legalName: "Mail Letterhead Corp", primaryColor: "#0F7B6C" });
  await ctx.services.documentSettings.setLogo(T(), W.hr, { contentBase64: LOGO });

  mail = new FakeEmail();
  outbox = new OutboxService(ctx.services.db, ctx.clock, { tenantId: T() });
  const n = new NotificationService(ctx.services.db, ctx.clock, outbox, mail, { appBaseUrl: "https://hris.example.test/" });
  n.register(outbox);
  ctx.services.leave.register(outbox);

  const r = await L.request(T(), W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: MON, reason: "Family <trip> (test)" });
  instanceId = r.workflowInstanceId as string;
  await drain(outbox);
});
afterAll(() => ctx.close());

const lastTo = async (userId: string) => {
  const rows = (await ctx.admin.query(`SELECT COALESCE(e.email_work, u.email) AS e FROM app_user u LEFT JOIN employee e ON e.user_id = u.id WHERE u.id = $1`, [userId])).rows;
  return mail.to(rows[0].e).at(-1)!;
};

describe("approval e-mails (D194)", () => {
  it("the approver gets the request's details and a button that opens it in Northgate, on the company letterhead", async () => {
    const m = await lastTo(W.mgr.userId);
    expect(m.subject).toMatch(/Approval needed/);
    for (const s of ["needs your approval", "Request details", "Vacation leave", "1 day", "Family <trip> (test)", "Review and approve", `https://hris.example.test/#/approvals?instance=${instanceId}`]) expect(m.text).toContain(s);
    expect(m.html).toContain("Family &lt;trip&gt; (test)"); // escaped in HTML
    expect(m.html).not.toContain("<trip>");
    expect(m.html).toContain(`href="https://hris.example.test/#/approvals?instance=${instanceId}"`);
    expect(m.html).toContain("#0F7B6C");
    expect(m.html).toContain(`src="cid:logo"`);
    expect(m.attachments?.[0]).toMatchObject({ cid: "logo", contentType: "image/png" });
    expect(m.html).not.toMatch(/approve\?token|\/approve"/); // no approve-by-link
  });

  it("the employee gets the decision: who decided, when, and the comment, with a button to their leave", async () => {
    await ctx.services.workflow.approve(T(), W.mgr.userId, instanceId, "Enjoy the trip (test)");
    await drain(outbox);
    const m = await lastTo(W.emp.userId);
    expect(m.subject).toMatch(/approved/i);
    for (const s of ["has been approved", "Decision", "Approved by", "Enjoy the trip (test)", "View my leave", "https://hris.example.test/#/leave"]) expect(m.text).toContain(s);
  });
});
