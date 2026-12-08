import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PayslipBackfill, PayslipReleaseNotifier } from "@northgate/platform-payroll";
import { createTestContext, type TestContext } from "./harness";
import { drain, FakeEmail, newNotifier } from "./notification-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Missing payslips are made on their own (D320): a run locked before payslips were made at lock, or one whose making failed, has none, so
// its release e-mails (D285, D317) cannot go out. The backfill job makes them as the person who locked the run, and the outputs screen
// warns while some are missing. Fake people only.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const T = () => W.T.tenantId;
const P = () => ctx.services.payroll;
const O = () => ctx.services.payrollOutputs;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const manila = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
const backfill = () => new PayslipBackfill({ db: ctx.services.db, outputs: O(), loadPrincipal: (t, u) => ctx.services.access.loadPrincipal(t, u) });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "slipfill");
  // payslip making fails at lock, as if the run had been locked before D318 or storage had been down
  const original = O().generatePayslips.bind(O());
  (O() as { generatePayslips: unknown }).generatePayslips = async () => { throw new Error("storage down"); };
  try {
    runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: manila(ctx.clock.now()) })).id;
    expect((await P().compute(T(), W.officer, runId, {})).errors).toBe(0);
    await P().review(T(), W.officer, runId, {});
    await P().approve(T(), W.approver, runId);
    await P().lock(T(), W.approver, runId);
  } finally {
    (O() as { generatePayslips: unknown }).generatePayslips = original;
  }
});
afterAll(() => ctx.close());

describe("missing payslips (D320)", () => {
  it("the outputs list says how many people have a payslip, so the screen can warn", async () => {
    expect((await O().listOutputs(T(), W.officer, runId)).payslips).toEqual({ expected: 3, made: 0 });
  });

  it("a run that is not locked yet expects none, so there is no warning on a draft", async () => {
    const draft = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: manila(ctx.clock.now()) })).id;
    expect((await O().listOutputs(T(), W.officer, draft)).payslips).toEqual({ expected: 0, made: 0 });
  });

  it("the job makes them as the person who locked the run, and then does nothing more", async () => {
    const first = await backfill().sweep(T());
    expect(first).toEqual({ runs: 1, payslips: 3 });
    expect((await O().listOutputs(T(), W.officer, runId)).payslips).toEqual({ expected: 3, made: 3 });
    const files = await q(`SELECT generated_by FROM payroll_output WHERE run_id = $1 AND kind = 'payslip'`, [runId]);
    const lockedBy = (await q(`SELECT locked_by FROM payroll_run WHERE id = $1`, [runId]))[0].locked_by;
    expect(files.every((f) => f.generated_by === lockedBy)).toBe(true);
    expect(await backfill().sweep(T())).toEqual({ runs: 0, payslips: 0 }); // nothing missing, nothing touched
  });

  it("the release e-mails then go out for the run, with the protected payslip attached", async () => {
    await P().markPaid(T(), W.approver, runId, { paymentReference: "TEST-REF" });
    const n = newNotifier(ctx, W.T, new FakeEmail(), { payslipFile: (t, r, e, u) => O().payslipForEmail(t, r, e, u) });
    const email = n.email as FakeEmail;
    expect(await new PayslipReleaseNotifier({ db: ctx.services.db, clock: ctx.clock, outbox: n.outbox }).sweep(T())).toBe(3);
    await drain(n.outbox);
    const sent = email.sent.filter((m) => m.subject.startsWith("Your payslip for"));
    expect(sent).toHaveLength(3);
    for (const m of sent) {
      const files = ((m as { attachments?: Array<{ content: Uint8Array; cid?: string }> }).attachments ?? []).filter((a) => !a.cid);
      expect(files).toHaveLength(1);
      expect(Buffer.from(files[0]!.content).toString("latin1")).toContain("/Encrypt");
    }
  });
});
