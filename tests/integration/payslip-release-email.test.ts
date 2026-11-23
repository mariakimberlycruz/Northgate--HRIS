import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PayslipReleaseNotifier } from "@northgate/platform-payroll";
import { createTestContext, type TestContext } from "./harness";
import { drain, FakeEmail, newNotifier } from "./notification-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Payslip release e-mails (D285): when a run is paid or posted and its pay date has come (the D94 release), each person paid by it is told
// once, in the app and by e-mail, that their payslip is ready. The e-mail links to My payslips, carries no file and no pay figure, and
// explains how the PDF password is made (D201) without giving anyone's actual password. Fake people and figures only.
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
  await P().lock(T(), W.approver, runId);
  await O().generatePayslips(T(), W.officer, runId);
});
afterAll(() => ctx.close());

describe("payslip release e-mails (D285)", () => {
  it("are not sent while the run is only locked, nor once paid before the pay date", async () => {
    const n = newNotifier(ctx, W.T);
    const R = new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox });
    expect(await R.sweep(T())).toBe(0);
    await P().markPaid(T(), W.approver, runId, { paymentReference: "TEST-REF" });
    expect(await R.sweep(T())).toBe(0);
    expect(await q(`SELECT 1 FROM payslip_release_notice WHERE run_id = $1`, [runId])).toHaveLength(0);
  });

  it("tell each person once, on the pay date, with a link to My payslips, the password rule, and no file, figure or actual password", async () => {
    ctx.clock.advance(DAY);
    const n = newNotifier(ctx, W.T);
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
      expect(m.text).toContain("EMP-000123-0714"); // the example, not the person's own
      expect(m.text).toContain("My payslips");
      if (p.md) expect(m.text).not.toContain(`${p.employee_no}-${p.md}`);
      for (const amount of [p.net, p.gross]) {
        const shown = Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        expect(m.text).not.toContain(shown);
        expect(m.text).not.toContain(Number(amount).toFixed(2));
      }
      expect((m as { attachments?: unknown[] }).attachments ?? []).toHaveLength(0);
    }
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
});
