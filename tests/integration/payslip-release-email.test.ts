import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PayslipReleaseNotifier } from "@northgate/platform-payroll";
import { createTestContext, type TestContext } from "./harness";
import { drain, FakeEmail, newNotifier } from "./notification-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Payslip release e-mails (D285): when a run is paid or posted and its pay date has come (the D94 release), each person paid by it is told
// once, in the app and by e-mail, that their payslip is ready. The e-mail links to My payslips, carries no pay figure in its text, attaches the
// person's own password-protected payslip PDF (D317), and explains how the password is made (D201) without giving anyone's actual password. Fake people and figures only.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const T = () => W.T.tenantId;
const P = () => ctx.services.payroll;
const O = () => ctx.services.payrollOutputs;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const manila = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
const DAY = 24 * 3_600_000;
const work = async (empId: string) => (await q(`SELECT email_work FROM employee WHERE id = $1`, [empId]))[0].email_work as string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "slipmail");
  // the March 2025 attendance, paid tomorrow (Manila date), so the release can be crossed by moving the clock one day
  const tomorrow = manila(new Date(ctx.clock.now().getTime() + DAY));
  runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: tomorrow })).id;
  const r = await P().compute(T(), W.officer, runId, {});
  expect(r.errors).toBe(0);
  await P().review(T(), W.officer, runId, {});
  await P().approve(T(), W.approver, runId);
  await P().lock(T(), W.approver, runId); // D318: locking makes the payslips, nobody presses "Generate payslips"
});
afterAll(() => ctx.close());

describe("payslip release e-mails (D285)", () => {
  it("locking a run makes one payslip per person on its own, and a failure to make them never undoes the lock (D318)", async () => {
    expect(await q(`SELECT 1 FROM payroll_output WHERE run_id = $1 AND kind = 'payslip'`, [runId])).toHaveLength(3);
    expect((await q(`SELECT status FROM payroll_run WHERE id = $1`, [runId]))[0].status).toBe("locked");

    // a second company whose payslip making fails: the lock stands and the failure is on the audit trail
    const W2 = await payrollWorld(ctx, "slipfail");
    const original = ctx.services.payrollOutputs.generatePayslips.bind(ctx.services.payrollOutputs);
    (ctx.services.payrollOutputs as { generatePayslips: unknown }).generatePayslips = async () => { throw new Error("storage down"); };
    try {
      const id = (await P().createRun(W2.T.tenantId, W2.officer, { payGroupId: W2.groupId, periodStart: W2.period.start, periodEnd: W2.period.end, payDate: manila(ctx.clock.now()) })).id;
      expect((await P().compute(W2.T.tenantId, W2.officer, id, {})).errors).toBe(0);
      await P().review(W2.T.tenantId, W2.officer, id, {});
      await P().approve(W2.T.tenantId, W2.approver, id);
      expect((await P().lock(W2.T.tenantId, W2.approver, id)).status).toBe("locked");
      expect(await q(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_run.payslips_failed' AND entity_id = $2`, [W2.T.tenantId, id])).toHaveLength(1);
      expect(await q(`SELECT 1 FROM payroll_output WHERE run_id = $1 AND kind = 'payslip'`, [id])).toHaveLength(0);
    } finally {
      (ctx.services.payrollOutputs as { generatePayslips: unknown }).generatePayslips = original;
    }
  });

  it("are not sent while the run is only locked, nor once paid before the pay date", async () => {
    const n = newNotifier(ctx, W.T);
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(T())).toBe(0);
    await P().markPaid(T(), W.approver, runId, { paymentReference: "TEST-REF" });
    expect(await R.sweep(T())).toBe(0);
    expect(await q(`SELECT 1 FROM payslip_release_notice WHERE run_id = $1`, [runId])).toHaveLength(0);
  });

  it("tell each person once, on the pay date, with a link to My payslips, the password rule, the protected PDF attached, and no figure or actual password in the text", async () => {
    ctx.clock.advance(DAY);
    const n = newNotifier(ctx, W.T, new FakeEmail(), { payslipFile: (t, r, e, u) => O().payslipForEmail(t, r, e, u) });
    const email = n.email as FakeEmail;
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(T())).toBe(3);
    expect(await R.sweep(T())).toBe(0); // running again tells nobody twice
    await drain(n.outbox);

    const people = await q(
      `SELECT e.id, e.employee_no, to_char(e.birth_date, 'MMDD') AS md, re.net::text AS net, re.gross::text AS gross
         FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed'`,
      [runId],
    );
    expect(people).toHaveLength(3);
    for (const p of people) {
      const mail = email.to(await work(p.id));
      expect(mail, p.employee_no).toHaveLength(1);
      const m = mail[0]!;
      expect(m.subject).toBe("Your payslip for March 1 to 15, 2025 is ready");
      expect(m.text).toContain("employee number");
      expect(m.text).toMatch(/birth month and day/i);
      expect(m.text).toContain("HOW TO OPEN THE PDF"); // the password instruction is a headed step, not a footnote
      expect(m.text).toContain("(MMDD)");
      expect(m.text).toMatch(/capital letters, the dash, no spaces/);
      expect(m.text).toMatch(/password is not in this e-mail/i);
      expect(m.text).toContain("EMP-000123-0714"); // the example, not the person's own
      expect(m.text).toContain("My payslips");
      if (p.md) expect(m.text).not.toContain(`${p.employee_no}-${p.md}`);
      for (const amount of [p.net, p.gross]) {
        const shown = Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        expect(m.text).not.toContain(shown);
        expect(m.text).not.toContain(Number(amount).toFixed(2));
      }
      // D317: the person's own payslip is attached, as the password-protected copy (never the plain stored file)
      const files = ((m as { attachments?: Array<{ filename: string; content: Uint8Array; contentType: string; cid?: string }> }).attachments ?? []).filter((a) => !a.cid);
      expect(files, p.employee_no).toHaveLength(1);
      expect(files[0]!.filename).toBe("payslip-2025-03-01-to-2025-03-15.pdf");
      expect(files[0]!.contentType).toBe("application/pdf");
      const raw = Buffer.from(files[0]!.content).toString("latin1");
      expect(raw.startsWith("%PDF")).toBe(true);
      expect(raw).toContain("/Encrypt");
      expect(m.text).not.toContain(`${p.employee_no}-${p.md}`); // the e-mail never carries the actual password
    }
    // each attachment read is logged against the person who got it
    expect(await q(`SELECT 1 FROM access_log WHERE tenant_id = $1 AND entity = 'payroll_output' AND reason = 'payslip e-mailed to the employee on release'`, [T()])).toHaveLength(3);
    const notices = await q(`SELECT n.title, n.data FROM notification n WHERE n.tenant_id = $1 AND n.template_key = 'payslip.released'`, [T()]);
    expect(notices).toHaveLength(3);
    expect(notices.every((x) => x.data.runId === runId)).toBe(true);
    const rows = await q(`SELECT employee_id FROM payslip_release_notice WHERE run_id = $1`, [runId]);
    expect(rows).toHaveLength(3);
  });

  it("the record of who was told cannot be changed by the application", async () => {
    await expect(
      ctx.services.db.withTenant(T(), (tx) => tx.query(`UPDATE payslip_release_notice SET notified_at = now() WHERE run_id = $1`, [runId])),
    ).rejects.toThrow(/permission denied/);
    await expect(ctx.services.db.withTenant(T(), (tx) => tx.query(`DELETE FROM payslip_release_notice WHERE run_id = $1`, [runId]))).rejects.toThrow(/permission denied/);
  });

  it("are not sent for runs paid long ago (more than 7 days after the pay date), so turning the feature on does not mail old payslips", async () => {
    await ctx.admin.query(`DELETE FROM payslip_release_notice WHERE run_id = $1`, [runId]);
    ctx.clock.advance(8 * DAY);
    const n = newNotifier(ctx, W.T);
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(T())).toBe(0);
    ctx.clock.advance(-9 * DAY);
  });

  it("a voided run tells nobody", async () => {
    const n = newNotifier(ctx, W.T);
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    const other = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-04-01", periodEnd: "2025-04-15", payDate: manila(ctx.clock.now()) })).id;
    await P().voidRun(T(), W.officer, other, { reason: "Test" });
    expect(await R.sweep(T())).toBe(0);
  });
  it("a person with no sign-in account is e-mailed directly at the work e-mail with the protected payslip, once, and gets no in-app notice (D319)", async () => {
    const W3 = await payrollWorld(ctx, "slipnologin");
    const t3 = W3.T.tenantId;
    const id = (await P().createRun(t3, W3.officer, { payGroupId: W3.groupId, periodStart: W3.period.start, periodEnd: W3.period.end, payDate: manila(ctx.clock.now()) })).id;
    expect((await P().compute(t3, W3.officer, id, {})).errors).toBe(0);
    await P().review(t3, W3.officer, id, {});
    await P().approve(t3, W3.approver, id);
    await P().lock(t3, W3.approver, id);
    await P().markPaid(t3, W3.approver, id, { paymentReference: "TEST-REF" });
    const people = await q(`SELECT e.id, e.employee_no, e.email_work FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed' ORDER BY e.employee_no`, [id]);
    expect(people).toHaveLength(3);
    const loner = people[0]!;
    await ctx.admin.query(`UPDATE employee SET user_id = NULL WHERE id = $1`, [loner.id]);

    const n = newNotifier(ctx, W3.T, new FakeEmail(), { payslipFile: (t, r, e, u) => O().payslipForEmail(t, r, e, u) });
    const email = n.email as FakeEmail;
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(t3)).toBe(3);
    expect(await R.sweep(t3)).toBe(0);
    await drain(n.outbox);

    const mine = email.to(loner.email_work);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.subject).toBe("Your payslip for March 1 to 15, 2025 is ready");
    expect(mine[0]!.text).toContain("HOW TO OPEN THE PDF");
    expect(mine[0]!.text).toContain("EMP-000123-0714");
    expect(mine[0]!.text).not.toContain("My payslips"); // they cannot sign in
    const files = ((mine[0] as { attachments?: Array<{ filename: string; content: Uint8Array; cid?: string }> }).attachments ?? []).filter((a) => !a.cid);
    expect(files).toHaveLength(1);
    expect(Buffer.from(files[0]!.content).toString("latin1")).toContain("/Encrypt");
    for (const other of people.slice(1)) expect(email.to(other.email_work)).toHaveLength(1);
    // in-app notices only for the two who can sign in
    expect(await q(`SELECT 1 FROM notification WHERE tenant_id = $1 AND template_key = 'payslip.released'`, [t3])).toHaveLength(2);
    expect(await q(`SELECT 1 FROM payslip_release_notice WHERE run_id = $1 AND user_id IS NULL`, [id])).toHaveLength(1);
  });

  it("a run marked paid late is still announced, counted from the day it was marked paid, not from the old pay date (D319)", async () => {
    const W4 = await payrollWorld(ctx, "slipwaslate");
    const t4 = W4.T.tenantId;
    const id = (await P().createRun(t4, W4.officer, { payGroupId: W4.groupId, periodStart: W4.period.start, periodEnd: W4.period.end, payDate: manila(new Date(ctx.clock.now().getTime() - 10 * DAY)) })).id;
    expect((await P().compute(t4, W4.officer, id, {})).errors).toBe(0);
    await P().review(t4, W4.officer, id, {});
    await P().approve(t4, W4.approver, id);
    await P().lock(t4, W4.approver, id);
    await P().markPaid(t4, W4.approver, id, { paymentReference: "TEST-REF" }); // paid today, ten days after its pay date
    const n = newNotifier(ctx, W4.T);
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(t4)).toBe(3);
    // and still not for a run paid long ago: eight days on, nobody more is told
    await ctx.admin.query(`DELETE FROM payslip_release_notice WHERE run_id = $1`, [id]);
    ctx.clock.advance(8 * DAY);
    expect(await R.sweep(t4)).toBe(0);
    ctx.clock.advance(-8 * DAY);
  });
});
