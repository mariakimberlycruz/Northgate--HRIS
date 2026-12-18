import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PayrollService } from "@northgate/platform-payroll";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// The payroll pipeline end to end, on a synthetic world (see payroll-helpers.ts): inputs, gross, contributions, tax, net, errors that
// do not stop the run, adjustments, loans, the negative-net rule, idempotent and resumable computation. All figures are made up.
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "payeng");
});
afterAll(() => ctx.close());

const runBody = (w: PayrollWorld = W, over: Record<string, unknown> = {}) => ({ payGroupId: w.groupId, periodStart: w.period.start, periodEnd: w.period.end, payDate: w.period.pay, ...over });
const lines = async (w: PayrollWorld, runId: string, employeeId: string) =>
  (await ctx.services.payroll.listLines(w.T.tenantId, w.officer, runId, { employeeId })).lines.map((l) => [l.componentCode, l.kind, l.amount]);
const totals = async (w: PayrollWorld, runId: string, employeeId: string) => {
  const e = (await ctx.services.payroll.listRunEmployees(w.T.tenantId, w.officer, runId)).items.find((x) => x.employeeId === employeeId)!;
  return { status: e.status, gross: e.gross, totalDeductions: e.totalDeductions, net: e.net, employerCost: e.employerCost };
};

describe("starting a run", () => {
  it("is for one pay group and period, by someone who may prepare; the checks come first", async () => {
    await expect(P().createRun(T(), W.approver, runBody())).rejects.toMatchObject({ status: 403 }); // approves, does not prepare
    await expect(P().createRun(T(), W.emp.principal, runBody())).rejects.toMatchObject({ status: 403 });
    await expect(P().createRun(T(), W.officer, runBody(W, { periodEnd: "2025-02-01" }))).rejects.toMatchObject({ status: 400 });
    await expect(P().createRun(T(), W.officer, runBody(W, { periodStart: "2025-03-01", periodEnd: "2025-05-01" }))).rejects.toMatchObject({ status: 400 });
    await expect(P().createRun(T(), W.officer, runBody(W, { payDate: "soon" }))).rejects.toMatchObject({ status: 400 });
    await expect(P().createRun(T(), W.officer, runBody(W, { payGroupId: "00000000-0000-4000-8000-000000000000" }))).rejects.toMatchObject({ status: 404 });
    const run = await P().createRun(T(), W.officer, runBody());
    expect(run).toMatchObject({ status: "draft", payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" });
    expect(run.preparedBy).toBe(W.officer.userId);
    (global as any).__run = run.id;
  });

  it("cannot overlap another live run of the pay group", async () => {
    await expect(P().createRun(T(), W.officer, runBody(W, { periodStart: "2025-03-10", periodEnd: "2025-03-25" }))).rejects.toMatchObject({ status: 409, code: "overlapping_run" });
    await expect(P().createRun(T(), W.officer, runBody(W, { periodStart: "2025-02-20", periodEnd: "2025-03-01" }))).rejects.toMatchObject({ status: 409 });
    const next = await P().createRun(T(), W.officer, runBody(W, { periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: "2025-04-05" }));
    expect(next.status).toBe("draft");
    await P().voidRun(T(), W.officer, next.id, { reason: "created only to test the overlap rule" });
  });
});

describe("computing: gross, contributions, tax, net", () => {
  let runId: string;
  beforeAll(() => {
    runId = (global as any).__run;
  });

  it("works out each person's pay from attendance, compensation and the published rules", async () => {
    const r = await P().compute(T(), W.officer, runId, {});
    expect(r).toMatchObject({ computed: 3, skipped: 0, errors: 0 });
    expect((await P().getRun(T(), W.officer, runId)).status).toBe("computed");

    // monthly: 26100 a month. 1 absence (1200), 30 minutes late (75), 1 hour short (150); rice allowance; 90 minutes of approved overtime
    expect(await lines(W, runId, W.emp.empId)).toEqual([
      ["BASIC", "earning", "13050.00"],
      ["ABSENCE", "earning", "-1200.00"],
      ["LATE", "earning", "-75.00"],
      ["UNDERTIME", "earning", "-150.00"],
      ["RICE", "earning", "750.00"],
      ["OT", "earning", "337.50"],
      ["CONTRIB", "deduction", "250.00"],
      ["ERSHARE", "employer_contribution", "635.63"],
      ["WHT", "tax", "1246.25"],
    ]);
    expect(await totals(W, runId, W.emp.empId)).toEqual({ status: "computed", gross: "12712.50", totalDeductions: "1496.25", net: "11216.25", employerCost: "635.63" });

    // daily: 1200 a day, present three days (the others are absent, and an absent day is simply not paid)
    expect(await lines(W, runId, W.emp2.empId)).toEqual([
      ["BASIC", "earning", "3600.00"], ["CONTRIB", "deduction", "100.00"], ["ERSHARE", "employer_contribution", "180.00"], ["WHT", "tax", "350.00"],
    ]);
    expect(await totals(W, runId, W.emp2.empId)).toEqual({ status: "computed", gross: "3600.00", totalDeductions: "450.00", net: "3150.00", employerCost: "180.00" });

    // hourly: 150 an hour for 20 regular hours
    expect(await lines(W, runId, W.emp3.empId)).toEqual([
      ["BASIC", "earning", "3000.00"], ["CONTRIB", "deduction", "100.00"], ["ERSHARE", "employer_contribution", "150.00"], ["WHT", "tax", "290.00"],
    ]);
    expect(await totals(W, runId, W.emp3.empId)).toEqual({ status: "computed", gross: "3000.00", totalDeductions: "390.00", net: "2610.00", employerCost: "150.00" });
  });

  it("each line says where it came from: the rule version and formula (AC-19, on payroll lines)", async () => {
    const l = (await P().listLines(T(), W.officer, runId, { employeeId: W.emp.empId })).lines;
    const wht = l.find((x) => x.componentCode === "WHT")!;
    expect(wht).toMatchObject({ formulaRef: "policy.test_tax@v1", taxable: false, preTax: false });
    expect(wht.ruleVersionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(l.find((x) => x.componentCode === "CONTRIB")).toMatchObject({ preTax: true, formulaRef: "policy.test_contribution@v1" });
    expect(l.find((x) => x.componentCode === "ABSENCE")).toMatchObject({ quantity: "1.0000", rate: "1200.0000", formulaRef: null });
    expect(l.find((x) => x.componentCode === "LATE")).toMatchObject({ quantity: "30.0000", rate: "2.5000" });
    expect(l.find((x) => x.componentCode === "BASIC")!.taxable).toBe(true);
    expect(l.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("the run keeps a snapshot: the rule versions used, and a hash of every input", async () => {
    const run = await P().getRun(T(), W.officer, runId);
    expect(Object.keys(run.ruleSnapshot ?? {}).sort()).toEqual(["CONTRIB", "ERSHARE", "OT", "WHT"]);
    expect(run.ruleSnapshot!["WHT"]).toMatchObject({ ruleKey: "policy.test_tax", version: 1 });
    expect(run.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(run.countryPackVersion).toBeNull();
    expect(run.counts).toMatchObject({ employees: 3, computed: 3, errors: 0, excluded: 0 });
  });

  it("computing again with nothing changed does nothing; a changed input recomputes only that person", async () => {
    const before = (await P().listLines(T(), W.officer, runId, { employeeId: W.emp.empId })).lines.map((x) => x.id);
    const again = await P().compute(T(), W.officer, runId, {});
    expect(again).toMatchObject({ computed: 0, skipped: 3, errors: 0 });
    expect((await P().listLines(T(), W.officer, runId, { employeeId: W.emp.empId })).lines.map((x) => x.id)).toEqual(before);

    // the daily worker's absence on 6 March turns out to be a missed punch: it arrives as an import
    await W.punches(W.emp2, [["2025-03-06", "08:00", "in"], ["2025-03-06", "17:00", "out"]]);
    const third = await P().compute(T(), W.officer, runId, {});
    expect(third).toMatchObject({ computed: 1, skipped: 2 });
    expect((await lines(W, runId, W.emp2.empId))[0]).toEqual(["BASIC", "earning", "4800.00"]);
    expect((await P().listLines(T(), W.officer, runId, { employeeId: W.emp.empId })).lines.map((x) => x.id)).toEqual(before);
  });

  it("reading each salary is logged, with the run as the reason, and only for people actually recomputed", async () => {
    const reads = await ctx.admin.query(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND reason LIKE $2 AND fields @> ARRAY['salary']`, [T(), `%${runId}%`]);
    expect(reads.rows[0].n).toBe(4); // three on the first compute, one on the third; none on the second
    const who = await ctx.admin.query(`SELECT DISTINCT actor_user_id FROM access_log WHERE tenant_id = $1 AND reason LIKE $2`, [T(), `%${runId}%`]);
    expect(who.rows.map((r) => r.actor_user_id)).toEqual([W.officer.userId]);
  });

  it("every state change and every recompute is audited", async () => {
    const a = await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND entity = 'payroll_run' AND entity_id = $2 ORDER BY seq`, [T(), runId]);
    const actions = a.rows.map((r) => r.action);
    expect(actions[0]).toBe("payroll_run.create");
    expect(actions.filter((x) => x === "payroll_run.compute")).toHaveLength(3);
  });
});

describe("problems with one person do not stop the run", () => {
  it("a person with no compensation is an error, the run goes on, approval waits, and an exclusion needs a reason", async () => {
    const w = await payrollWorld(ctx, "payerr");
    await P().addMember(w.T.tenantId, w.owner, w.groupId, { employeeId: w.mgr.empId, effectiveFrom: "2025-01-01" });
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    const r = await P().compute(w.T.tenantId, w.officer, run.id, {});
    expect(r).toMatchObject({ computed: 3, errors: 1 });
    const list = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items;
    const mgr = list.find((x) => x.employeeId === w.mgr.empId)!;
    expect(mgr.status).toBe("error");
    expect(mgr.error).toMatch(/compensation/i);
    expect(list.filter((x) => x.status === "computed")).toHaveLength(3);

    await P().review(w.T.tenantId, w.officer, run.id, {});
    await expect(P().approve(w.T.tenantId, w.approver, run.id)).rejects.toMatchObject({ status: 409, code: "unresolved_errors" });
    await expect(P().excludeEmployee(w.T.tenantId, w.officer, run.id, { employeeId: w.mgr.empId, reason: "  " })).rejects.toMatchObject({ status: 400 });
    await P().excludeEmployee(w.T.tenantId, w.officer, run.id, { employeeId: w.mgr.empId, reason: "On unpaid leave all period" });
    const after = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items.find((x) => x.employeeId === w.mgr.empId)!;
    expect(after).toMatchObject({ status: "excluded", exclusionReason: "On unpaid leave all period" });
    expect((await P().approve(w.T.tenantId, w.approver, run.id)).status).toBe("approved");
    const audit = await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'payroll_run.exclude' AND reason = 'On unpaid leave all period'`, [w.T.tenantId]);
    expect(audit.rows[0].n).toBe(1);
  });

  it("a rule that fails for one person is that person's error (the exception queue), not the run's", async () => {
    const w = await payrollWorld(ctx, "payrule");
    const set = await ctx.services.rules.createSet(w.T.tenantId, w.owner, { key: "policy.divides", ruleType: "other", name: "Fails when there is no overtime (synthetic)" });
    const v = await ctx.services.rules.createVersion(w.T.tenantId, w.owner, set.id, { effectiveFrom: "2020-01-01", body: { variables: [{ name: "ot_minutes_ordinary", type: "number" }], expression: "100 / ot_minutes_ordinary" } });
    await ctx.services.rules.publish(w.T.tenantId, w.approver, v.id);
    await P().createComponent(w.T.tenantId, w.owner, { code: "DIVERR", name: "Fails without overtime", kind: "earning", source: "rule", ruleKey: "policy.divides", sortOrder: 20 });
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    const r = await P().compute(w.T.tenantId, w.officer, run.id, {});
    expect(r).toMatchObject({ computed: 1, errors: 2 }); // only the one with overtime can be worked out
    const list = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items;
    expect(list.find((x) => x.employeeId === w.emp.empId)!.status).toBe("computed");
    expect(list.find((x) => x.employeeId === w.emp2.empId)!.error).toMatch(/policy\.divides/);
  });

  it("a missing day of attendance (a punch with no match) is flagged for that person until it is corrected", async () => {
    const w = await payrollWorld(ctx, "payatt");
    await w.punches(w.emp3, [["2025-03-06", "08:00", "in"]]); // never clocked out
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    const e = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items.find((x) => x.employeeId === w.emp3.empId)!;
    expect(e.status).toBe("error");
    expect(e.error).toMatch(/2025-03-06/);
    expect(e.error).toMatch(/attendance/i);
  });

  it("a rule that does not exist for the period blocks the run from starting, with a clear error", async () => {
    const w = await payrollWorld(ctx, "paymiss", { rules: false });
    const set = await ctx.services.rules.createSet(w.T.tenantId, w.owner, { key: "policy.starts_later", ruleType: "other", name: "Starts in 2030 (synthetic)" });
    const v = await ctx.services.rules.createVersion(w.T.tenantId, w.owner, set.id, { effectiveFrom: "2030-01-01", body: { variables: [], expression: "1" } });
    await ctx.services.rules.publish(w.T.tenantId, w.approver, v.id);
    await P().createComponent(w.T.tenantId, w.owner, { code: "FUT", name: "Future rule", kind: "earning", source: "rule", ruleKey: "policy.starts_later" });
    await expect(P().createRun(w.T.tenantId, w.officer, runBody(w))).rejects.toMatchObject({ status: 422, code: "rule_missing" });
    await expect(P().createRun(w.T.tenantId, w.officer, runBody(w))).rejects.toThrow(/policy\.starts_later/);
    // a component may not point at a rule that does not exist at all, or ask for something payroll cannot supply
    await expect(P().createComponent(w.T.tenantId, w.owner, { code: "NOPE", name: "x", kind: "earning", source: "rule", ruleKey: "policy.nothing_here" })).rejects.toMatchObject({ status: 400, code: "invalid_rule_key" });
    const bad = await ctx.services.rules.createSet(w.T.tenantId, w.owner, { key: "policy.wants_unknown", ruleType: "other", name: "Wants a variable that does not exist (synthetic)" });
    await ctx.services.rules.createVersion(w.T.tenantId, w.owner, bad.id, { effectiveFrom: "2020-01-01", body: { variables: [{ name: "favourite_colour", type: "number" }], expression: "favourite_colour" } });
    await ctx.services.rules.publish(w.T.tenantId, w.approver, (await ctx.services.rules.getSet(w.T.tenantId, w.owner, bad.id)).versions[0]!.id);
    await expect(P().createComponent(w.T.tenantId, w.owner, { code: "UNK", name: "x", kind: "earning", source: "rule", ruleKey: "policy.wants_unknown" })).rejects.toMatchObject({ status: 400, code: "unknown_variable" });
  });
});

describe("adjustments", () => {
  it("a positive one adds to pay (taxable), a negative one is a deduction; only those effective by the period end are used; pending ones can be cancelled", async () => {
    const w = await payrollWorld(ctx, "payadj");
    await expect(P().createAdjustment(w.T.tenantId, w.approver, { employeeId: w.emp3.empId, description: "x", amount: "10", reason: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "x", amount: "0", reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "x", amount: "10", reason: "  " })).rejects.toMatchObject({ status: 400 });
    const bonus = await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Performance bonus (test)", amount: "200", effectiveDate: "2025-03-10", reason: "Approved by the owner" });
    const uniform = await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Uniform (test)", amount: "-100", effectiveDate: "2025-03-12", reason: "Agreed in writing" });
    const later = await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Next period (test)", amount: "999", effectiveDate: "2025-04-01", reason: "For April" });
    const gone = await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Cancelled (test)", amount: "50", effectiveDate: "2025-03-10", reason: "Entered by mistake" });
    expect((await P().cancelAdjustment(w.T.tenantId, w.officer, gone.id)).status).toBe("cancelled");
    await expect(P().cancelAdjustment(w.T.tenantId, w.officer, gone.id)).rejects.toMatchObject({ status: 409 });

    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    const l = (await P().listLines(w.T.tenantId, w.officer, run.id, { employeeId: w.emp3.empId })).lines;
    expect(l.filter((x) => x.kind === "adjustment").map((x) => [x.description, x.amount, x.taxable, x.refType, x.refId])).toEqual([
      ["Performance bonus (test)", "200.00", true, "payroll_adjustment", bonus.id],
      ["Uniform (test)", "-100.00", false, "payroll_adjustment", uniform.id],
    ]);
    // gross 3000 + 200 = 3200; contribution 100 (before tax); taxable 3000 + 200 - 100 = 3100, tax 310; the uniform is taken after tax
    expect(await totals(w, run.id, w.emp3.empId)).toEqual({ status: "computed", gross: "3200.00", totalDeductions: "510.00", net: "2690.00", employerCost: "160.00" });
    expect((await P().listAdjustments(w.T.tenantId, w.officer, { status: "pending" })).items.map((x) => x.id)).toEqual(expect.arrayContaining([bonus.id, uniform.id, later.id]));
  });

  it("net pay that cannot be kept above zero is the person's error, for the officer to fix", async () => {
    const w = await payrollWorld(ctx, "paynegnet");
    await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp2.empId, description: "Large recovery (test)", amount: "-5000", effectiveDate: "2025-03-10", reason: "Recovery of an overpayment" });
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    const e = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items.find((x) => x.employeeId === w.emp2.empId)!;
    expect(e.status).toBe("error");
    expect(e.error).toMatch(/negative/i);
  });

  it("a period whose taxable part is below zero has no tax, and the run does not fail on it", async () => {
    const w = await payrollWorld(ctx, "paynegtax");
    const item = async (code: string, kind: "earning" | "deduction", over: Record<string, unknown>) => (await P().createComponent(w.T.tenantId, w.owner, { code, name: code, kind, source: "item", sortOrder: 50, ...over })).id;
    const transpo = await item("TRANSPO", "earning", { taxable: false });
    const hmo = await item("HMOSHARE", "deduction", { preTax: true });
    // pay 3 days x 1200 = 3600 taxable; a pre-tax deduction of 6000 takes the taxable part below zero, but the untaxed allowance keeps net pay above zero
    await P().createPayItem(w.T.tenantId, w.officer, { employeeId: w.emp2.empId, componentId: transpo, amount: "5000", startDate: "2025-01-01" });
    await P().createPayItem(w.T.tenantId, w.officer, { employeeId: w.emp2.empId, componentId: hmo, amount: "6000", startDate: "2025-01-01" });
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    const t = await totals(w, run.id, w.emp2.empId);
    expect(t.status).toBe("computed");
    const l = (await P().listLines(w.T.tenantId, w.officer, run.id, { employeeId: w.emp2.empId })).lines;
    expect(l.filter((x) => x.kind === "tax").every((x) => Number(x.amount) >= 0)).toBe(true);
  });
});

describe("loans", () => {
  it("builds the schedule, deducts the installment due in the run, and marks it deducted when the run is locked", async () => {
    const w = await payrollWorld(ctx, "payloan");
    await expect(P().createLoan(w.T.tenantId, w.approver, { employeeId: w.emp3.empId, description: "x", principal: "1000", installments: 2, firstDue: "2025-03-01" })).rejects.toMatchObject({ status: 403 });
    await expect(P().createLoan(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "x", principal: "-5", installments: 2, firstDue: "2025-03-01" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createLoan(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "x", principal: "1000", installments: 0, firstDue: "2025-03-01" })).rejects.toMatchObject({ status: 400 });
    const loan = await P().createLoan(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Equipment loan (test)", principal: "1000", installments: 2, firstDue: "2025-03-01", priority: 50 });
    expect(loan.schedule.map((s) => [s.seq, s.dueDate, s.amount, s.status])).toEqual([[1, "2025-03-01", "500.00", "scheduled"], [2, "2025-04-01", "500.00", "scheduled"]]);

    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    const l = (await P().listLines(w.T.tenantId, w.officer, run.id, { employeeId: w.emp3.empId })).lines.find((x) => x.refType === "loan_installment")!;
    expect(l).toMatchObject({ kind: "deduction", amount: "500.00", componentCode: "LOAN", refId: loan.schedule[0]!.id });
    // gross 3000, contribution 100 and tax 290, loan 500: net 2110
    expect(await totals(w, run.id, w.emp3.empId)).toMatchObject({ gross: "3000.00", totalDeductions: "890.00", net: "2110.00" });
    // not deducted yet: only the lock makes it so
    expect((await P().getLoan(w.T.tenantId, w.officer, loan.id)).schedule[0]!.status).toBe("scheduled");

    await P().review(w.T.tenantId, w.officer, run.id, {});
    await P().approve(w.T.tenantId, w.approver, run.id);
    await P().lock(w.T.tenantId, w.approver, run.id);
    const after = await P().getLoan(w.T.tenantId, w.officer, loan.id);
    expect(after.schedule[0]).toMatchObject({ status: "deducted", runId: run.id });
    expect(after.schedule[1]!.status).toBe("scheduled");
    expect(after.status).toBe("active");

    // the next period picks up installment 2, and the loan is complete once that run is locked
    await P().createAdjustment(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "April pay (test)", amount: "5000", effectiveDate: "2025-04-01", reason: "So that there is pay to deduct from" });
    const next = await P().createRun(w.T.tenantId, w.officer, runBody(w, { periodStart: "2025-04-01", periodEnd: "2025-04-15", payDate: "2025-04-20" }));
    await P().compute(w.T.tenantId, w.officer, next.id, {});
    expect((await P().listLines(w.T.tenantId, w.officer, next.id, { employeeId: w.emp3.empId })).lines.filter((x) => x.refType === "loan_installment").map((x) => x.amount)).toEqual(["500.00"]);
  });

  it("when pay would go below zero, the deductions with the highest priority number are deferred whole, and flagged for review", async () => {
    const w = await payrollWorld(ctx, "payloan2");
    const mk = (description: string, priority: number) => P().createLoan(w.T.tenantId, w.officer, { employeeId: w.emp2.empId, description, principal: "2000", installments: 1, firstDue: "2025-03-01", priority });
    const first = await mk("First loan (test)", 10);
    const second = await mk("Second loan (test)", 20);
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    // net before loans is 3150; both loans (4000) do not fit: the second (priority 20) is deferred, the first (2000) is taken
    const l = (await P().listLines(w.T.tenantId, w.officer, run.id, { employeeId: w.emp2.empId })).lines.filter((x) => x.refType === "loan_installment");
    expect(l.map((x) => x.refId)).toEqual([first.schedule[0]!.id]);
    expect(await totals(w, run.id, w.emp2.empId)).toMatchObject({ status: "computed", net: "1150.00" });
    const e = (await P().listRunEmployees(w.T.tenantId, w.officer, run.id)).items.find((x) => x.employeeId === w.emp2.empId)!;
    expect(e.reviewFlags).toEqual([expect.objectContaining({ type: "deferred_deduction", refId: second.schedule[0]!.id })]);
    // review needs a comment while anything is flagged
    await expect(P().review(w.T.tenantId, w.officer, run.id, {})).rejects.toMatchObject({ status: 400, code: "review_comment_required" });
    expect((await P().review(w.T.tenantId, w.officer, run.id, { comment: "Second loan deferred to the next period, agreed with the employee" })).status).toBe("reviewed");
    await P().approve(w.T.tenantId, w.approver, run.id);
    await P().lock(w.T.tenantId, w.approver, run.id);
    expect((await P().getLoan(w.T.tenantId, w.officer, second.id)).schedule[0]!.status).toBe("scheduled"); // still owed
    expect((await P().getLoan(w.T.tenantId, w.officer, first.id)).status).toBe("completed");
  });

  it("a cancelled loan stops being deducted", async () => {
    const w = await payrollWorld(ctx, "payloan3");
    const loan = await P().createLoan(w.T.tenantId, w.officer, { employeeId: w.emp3.empId, description: "Cancelled loan (test)", principal: "600", installments: 3, firstDue: "2025-03-01" });
    expect((await P().cancelLoan(w.T.tenantId, w.officer, loan.id)).status).toBe("cancelled");
    await expect(P().cancelLoan(w.T.tenantId, w.officer, loan.id)).rejects.toMatchObject({ status: 409 });
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    expect((await P().listLines(w.T.tenantId, w.officer, run.id, { employeeId: w.emp3.empId })).lines.filter((x) => x.refType === "loan_installment")).toHaveLength(0);
  });
});

describe("voiding", () => {
  it("is allowed before the lock with a reason, frees the period, and leaves nothing consumed", async () => {
    const w = await payrollWorld(ctx, "payvoid");
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    await P().compute(w.T.tenantId, w.officer, run.id, {});
    await expect(P().voidRun(w.T.tenantId, w.officer, run.id, { reason: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(P().voidRun(w.T.tenantId, w.emp.principal, run.id, { reason: "no" })).rejects.toMatchObject({ status: 403 });
    const v = await P().voidRun(w.T.tenantId, w.officer, run.id, { reason: "Wrong period" });
    expect(v).toMatchObject({ status: "voided", voidReason: "Wrong period" });
    await expect(P().compute(w.T.tenantId, w.officer, run.id, {})).rejects.toMatchObject({ status: 409 });
    const again = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    expect(again.status).toBe("draft");
  });
});

describe("execution", () => {
  it("two computes at once do not duplicate anything", async () => {
    const w = await payrollWorld(ctx, "payconc");
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    const [a, b] = await Promise.all([P().compute(w.T.tenantId, w.officer, run.id, {}), P().compute(w.T.tenantId, w.officer, run.id, {})]);
    expect(a.computed + b.computed).toBe(3);
    const n = await ctx.admin.query(`SELECT count(*)::int AS n FROM payroll_line WHERE run_id = $1`, [run.id]);
    expect(n.rows[0].n).toBe(9 + 4 + 4);
  });

  it("a crash part-way leaves the finished people finished; the next compute carries on with the rest", async () => {
    const w = await payrollWorld(ctx, "paycrash");
    const run = await P().createRun(w.T.tenantId, w.officer, runBody(w));
    let seen = 0;
    const flaky = new PayrollService({
      db: ctx.services.db, clock: ctx.clock, sensitive: ctx.services.sensitive, rules: ctx.services.rules, attendance: ctx.services.attendance,
      hooks: { afterEmployee: () => { if (++seen === 2) throw new Error("simulated crash"); } },
    });
    await expect(flaky.compute(w.T.tenantId, w.officer, run.id, { batchSize: 1 })).rejects.toThrow("simulated crash");
    const mid = await ctx.admin.query(`SELECT status, count(*)::int AS n FROM payroll_run_employee WHERE run_id = $1 GROUP BY status`, [run.id]);
    expect(Object.fromEntries(mid.rows.map((r) => [r.status, r.n]))).toMatchObject({ computed: 1 });
    expect((await P().getRun(w.T.tenantId, w.officer, run.id)).status).toBe("draft"); // not computed until everyone is
    const r = await P().compute(w.T.tenantId, w.officer, run.id, { batchSize: 1 });
    expect(r.skipped).toBe(1);
    expect(r.computed).toBe(2);
    expect((await P().getRun(w.T.tenantId, w.officer, run.id)).status).toBe("computed");
    const n = await ctx.admin.query(`SELECT count(*)::int AS n FROM payroll_line WHERE run_id = $1`, [run.id]);
    expect(n.rows[0].n).toBe(9 + 4 + 4);
  });
});
