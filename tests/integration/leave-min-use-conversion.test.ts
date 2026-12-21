import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxService } from "@northgate/platform-jobs";
import { createTestContext, type TestContext } from "./harness";
import { ledgerRows, leaveWorld, MON, type LeaveWorld, type Person } from "./leave-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// D340: leave a policy requires to be used (and forfeited if not), a reminder before the year ends, and unused days paid in cash in the run
// that closes the year. Every number is a made-up test value; nothing here is a statutory entitlement.
let ctx: TestContext;
let W: LeaveWorld;
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());

const type = async (w: LeaveWorld, code: string, over: Record<string, unknown> = {}) =>
  (await L().createType(w.T.tenantId, w.hr, { code, name: `${code} (test)`, dayCount: "working", ...over })).id;
const policy = async (w: LeaveWorld, leaveTypeId: string, over: Record<string, unknown> = {}) =>
  (await L().createPolicy(w.T.tenantId, w.hr, { leaveTypeId, name: "Test policy", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", ...over })).id;
/** Approved use posted straight to the ledger (the workflow path is covered by the leave tests). */
const use = (w: LeaveWorld, p: Person, typeId: string, days: string, date: string) =>
  ctx.admin.query(
    `INSERT INTO leave_ledger (id, tenant_id, employee_id, leave_type_id, entry_type, days, ref_type, ref_id, effective_date) VALUES (gen_random_uuid(),$1,$2,$3,'use',$4,'leave_request',gen_random_uuid(),$5::date)`,
    [w.T.tenantId, p.empId, typeId, `-${days}`, date],
  );
const bal = async (w: LeaveWorld, p: Person, typeId: string, asOf: string) => (await L().balance(w.T.tenantId, w.hr, p.empId, asOf)).balances.find((b) => b.leaveTypeId === typeId)!.balance;
const conversions = (w: LeaveWorld, p: Person, asOf: string) =>
  ctx.services.db.withTenant(w.T.tenantId, (tx) => L().yearEndConversions(tx, w.T.tenantId, p.empId, asOf, "00000000-0000-4000-8000-000000000000"));

describe("policy settings", () => {
  beforeAll(async () => {
    W = await leaveWorld(ctx, "mu-set");
  });

  it("are saved and listed, with working defaults", async () => {
    const vl = await type(W, "VLS");
    await policy(W, vl);
    const id = await policy(W, vl, { name: "Full", minUseDays: "5", minUseAction: "forfeit", convertMaxDays: "3", convertMode: "on_request" });
    const items = (await L().listPolicies(T(), W.hr)).items;
    expect(items.find((p) => p["name"] === "Test policy")).toMatchObject({ minUseDays: null, minUseAction: "remind", convertMaxDays: null, convertMode: "automatic" });
    expect(items.find((p) => p["id"] === id)).toMatchObject({ minUseDays: "5.00", minUseAction: "forfeit", convertMaxDays: "3.00", convertMode: "on_request" });
  });

  it("refuse forfeit without a required number, on request without a limit, and non-numbers", async () => {
    const vl = await type(W, "VLB");
    await expect(policy(W, vl, { minUseAction: "forfeit" })).rejects.toMatchObject({ status: 400 });
    await expect(policy(W, vl, { convertMode: "on_request" })).rejects.toMatchObject({ status: 400 });
    await expect(policy(W, vl, { minUseDays: "five" })).rejects.toMatchObject({ status: 400 });
    await expect(policy(W, vl, { minUseAction: "burn", minUseDays: "5" })).rejects.toMatchObject({ status: 400 });
  });

  it("are only for leave managers", async () => {
    await expect(L().createPolicy(T(), W.emp.principal, { leaveTypeId: await type(W, "VLX"), name: "x", schedule: "front_loaded", daysPerPeriod: "1", accrueFrom: "2030-01-01", minUseDays: "1" })).rejects.toMatchObject({ status: 403 });
    await expect(L().minUseStatus(T(), W.emp.principal, {})).rejects.toMatchObject({ status: 403 });
  });

  it("a unit change (days to hours) converts the new amounts too", async () => {
    const t = await type(W, "VLU");
    const id = await policy(W, t, { minUseDays: "4", convertMaxDays: "2", carryOverMaxDays: "1" });
    await L().changeUnit(T(), W.hr, t, { unit: "hours", hoursPerDay: "8", reason: "Counted in hours (test)" });
    expect((await L().listPolicies(T(), W.hr)).items.find((p) => p["id"] === id)).toMatchObject({ minUseDays: "32.00", convertMaxDays: "16.00", carryOverMaxDays: "8.00" });
  });
});

describe("use it or lose it at year end", () => {
  let vl: string;
  let sl: string;
  let pl: string;
  beforeAll(async () => {
    W = await leaveWorld(ctx, "mu-year");
    vl = await type(W, "VL", { allowHalfDay: true });
    sl = await type(W, "SL");
    pl = await type(W, "PL");
    await policy(W, vl, { carryOverMaxDays: "3", minUseDays: "5", minUseAction: "forfeit" }); // forfeit, then the cap
    await policy(W, sl, { minUseDays: "5" }); // reminder only
    await policy(W, pl, { daysPerPeriod: "6", minUseDays: "4", minUseAction: "forfeit" }); // forfeit with no carry cap at all
    await L().runDaily(T(), "2030-01-02");
    const req = await L().request(T(), W.emp.principal, { leaveTypeId: vl, startDate: MON, endDate: "2030-03-05" });
    await ctx.services.workflow.approve(T(), W.mgr.userId, req.workflowInstanceId);
    await W.dispatch();
    await use(W, W.emp, pl, "1", "2030-05-06");
  });

  it("the list shows what is granted, used and still to use, capped at the balance", async () => {
    const r = await L().minUseStatus(T(), W.hr, { year: 2030, asOf: "2030-11-01" });
    expect(r).toMatchObject({ year: 2030, deadline: "2030-12-31" });
    const mine = (code: string, p: Person) => r.items.find((i) => i.employeeId === p.empId && i.leaveType === `${code} (test)`)!;
    expect(mine("VL", W.emp)).toMatchObject({ granted: "10.00", used: "2.00", required: "5.00", balance: "8.00", shortfall: "3.00", action: "forfeit" });
    expect(mine("VL", W.emp2)).toMatchObject({ used: "0.00", shortfall: "5.00" });
    expect(mine("SL", W.emp)).toMatchObject({ shortfall: "5.00", action: "remind" });
    expect(mine("PL", W.emp)).toMatchObject({ granted: "6.00", used: "1.00", shortfall: "3.00" });
    expect((await L().minUseStatus(T(), W.hr, { year: 2030, asOf: "2030-11-01", onlyShort: true })).items.every((i) => Number(i.shortfall) > 0)).toBe(true);
  });

  it("on 1 January the unused required days are forfeited first, then the carry cap applies", async () => {
    const first = await L().runDaily(T(), "2031-01-02");
    expect(first.expired).toBeGreaterThan(0);
    const led = (await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((r) => r.entry_type === "expiry");
    expect(led).toEqual([expect.objectContaining({ days: "-3.00", period_key: "mu:2030", eff: "2031-01-01" }), expect.objectContaining({ days: "-2.00", period_key: "ye:2030", eff: "2031-01-01" })]);
    // 10 - 2 used = 8; 3 forfeited -> 5; the cap of 3 takes 2 more -> 3 carried; plus the 2031 grant of 10
    expect(await bal(W, W.emp, vl, "2031-01-02")).toBe("13.00");
    // a person who used nothing forfeits all 5 required days, and the cap takes 2 of the 5 left
    const e2 = (await ledgerRows(ctx, W.T, W.emp2.empId, vl)).filter((r) => r.entry_type === "expiry").map((r) => r.days);
    expect(e2).toEqual(["-5.00", "-2.00"]);
  });

  it("a second run adds nothing", async () => {
    expect((await L().runDaily(T(), "2031-01-02")).expired).toBe(0);
  });

  it("reminder-only expires nothing, however much is unused", async () => {
    expect((await ledgerRows(ctx, W.T, W.emp.empId, sl)).filter((r) => r.entry_type === "expiry")).toEqual([]);
    expect(await bal(W, W.emp, sl, "2031-01-02")).toBe("20.00");
  });

  it("forfeit works without any carry-over cap", async () => {
    // 6 granted, 1 used, 4 required: 3 still to use are forfeited, 2 stay
    const exp = (await ledgerRows(ctx, W.T, W.emp.empId, pl)).filter((r) => r.entry_type === "expiry");
    expect(exp).toEqual([expect.objectContaining({ days: "-3.00", period_key: "mu:2030" })]);
    expect(await bal(W, W.emp, pl, "2030-12-31")).toBe("5.00");
    expect(await bal(W, W.emp, pl, "2031-01-02")).toBe("8.00");
  });

  it("a person with fewer days than required forfeits only what they have", async () => {
    const t = await type(W, "TINY");
    await policy(W, t, { daysPerPeriod: "2", minUseDays: "5", minUseAction: "forfeit", accrueFrom: "2031-01-01" });
    await L().runDaily(T(), "2031-01-02");
    await L().runDaily(T(), "2032-01-02");
    const exp = (await ledgerRows(ctx, W.T, W.emp.empId, t)).filter((r) => r.entry_type === "expiry");
    expect(exp.map((r) => r.days)).toEqual(["-2.00"]);
    expect(await bal(W, W.emp, t, "2032-01-02")).toBe("2.00");
  });
});

describe("cash conversion at year end: the days a run should pay", () => {
  let auto: string;
  let guarded: string;
  let ask: string;
  beforeAll(async () => {
    W = await leaveWorld(ctx, "mu-conv", { workflow: false });
    auto = await type(W, "SLA");
    guarded = await type(W, "SLG");
    ask = await type(W, "SLR");
    await policy(W, auto, { convertMaxDays: "4" });
    await policy(W, guarded, { convertMaxDays: "8", minUseDays: "5" });
    await policy(W, ask, { convertMaxDays: "6", convertMode: "on_request" });
    await policy(W, await type(W, "NOCONV"));
    await L().runDaily(T(), "2030-01-02");
    await use(W, W.emp, guarded, "2", "2030-06-03");
  });

  it("automatic: the balance up to the policy's limit, in the type's unit; types without a limit are left out", async () => {
    const c = await conversions(W, W.emp2, "2030-12-31");
    expect(c.find((x) => x.leaveTypeId === auto)).toMatchObject({ days: "4.00", unit: "days" });
    expect(c.map((x) => x.name)).not.toContain("NOCONV (test)");
  });

  it("days still required to be used are never converted", async () => {
    // balance 8, 2 used, 5 required -> 3 still to use; the limit is 8; so 8 - 3 = 5 can be paid
    expect((await conversions(W, W.emp, "2030-12-31")).find((x) => x.leaveTypeId === guarded)).toMatchObject({ days: "5.00" });
    // nothing used: balance 10, all 5 required still to use, the limit 8 -> 8 - 5 = 3 payable
    expect((await conversions(W, W.emp2, "2030-12-31")).find((x) => x.leaveTypeId === guarded)).toMatchObject({ days: "3.00" });
  });

  it("on request: nothing without a request, then the smaller of the request and the limit", async () => {
    expect((await conversions(W, W.emp, "2030-12-31")).find((x) => x.leaveTypeId === ask)).toBeUndefined();
    await L().saveConversionElection(T(), W.emp.principal, { employeeId: W.emp.empId, leaveTypeId: ask, year: 2030, days: "4" });
    expect((await conversions(W, W.emp, "2030-12-31")).find((x) => x.leaveTypeId === ask)).toMatchObject({ days: "4.00" });
    await L().saveConversionElection(T(), W.hr, { employeeId: W.emp.empId, leaveTypeId: ask, year: 2030, days: "9" });
    expect((await conversions(W, W.emp, "2030-12-31")).find((x) => x.leaveTypeId === ask)).toMatchObject({ days: "6.00" });
    expect((await conversions(W, W.emp2, "2030-12-31")).find((x) => x.leaveTypeId === ask)).toBeUndefined();
    const rows = (await ctx.admin.query(`SELECT days::text FROM leave_conversion_election WHERE employee_id = $1 AND deleted_at IS NULL`, [W.emp.empId])).rows;
    expect(rows).toEqual([{ days: "9.00" }]); // saving again replaced it
  });

  it("who may ask: the person for themself, HR for anyone, nobody else; only for a type that pays on request", async () => {
    await expect(L().saveConversionElection(T(), W.emp.principal, { employeeId: W.emp2.empId, leaveTypeId: ask, year: 2030, days: "1" })).rejects.toMatchObject({ status: 403 });
    await expect(L().saveConversionElection(T(), W.emp.principal, { employeeId: W.emp.empId, leaveTypeId: auto, year: 2030, days: "1" })).rejects.toMatchObject({ status: 409, code: "no_conversion_policy" });
    await expect(L().saveConversionElection(T(), W.emp.principal, { employeeId: W.emp.empId, leaveTypeId: ask, year: 2030, days: "-1" })).rejects.toMatchObject({ status: 400 });
    await L().saveConversionElection(T(), W.hr, { employeeId: W.emp2.empId, leaveTypeId: ask, year: 2030, days: "2" });
    expect((await L().listConversionElections(T(), W.emp.principal, { employeeId: W.emp.empId })).items).toHaveLength(1);
    await expect(L().listConversionElections(T(), W.emp.principal, {})).rejects.toMatchObject({ status: 403 });
    await expect(L().listConversionElections(T(), W.emp.principal, { employeeId: W.emp2.empId })).rejects.toMatchObject({ status: 403 });
    expect((await L().listConversionElections(T(), W.hr, { year: 2030 })).items).toHaveLength(2);
  });

  it("0 withdraws a request", async () => {
    await L().saveConversionElection(T(), W.emp.principal, { employeeId: W.emp.empId, leaveTypeId: ask, year: 2030, days: "0" });
    expect((await conversions(W, W.emp, "2030-12-31")).find((x) => x.leaveTypeId === ask)).toBeUndefined();
    expect((await L().listConversionElections(T(), W.hr, { year: 2030 })).items).toHaveLength(1);
  });

  it("never more than the whole ledger balance (days already taken off later are respected)", async () => {
    await L().adjust(T(), W.hr, W.emp2.empId, { leaveTypeId: auto, days: "-9", reason: "Already expired (test)", effectiveDate: "2031-01-01" });
    expect((await conversions(W, W.emp2, "2030-12-31")).find((x) => x.leaveTypeId === auto)).toMatchObject({ days: "1.00" });
  });

  it("the year-end expiry waits for the run that closes the year (or 45 days), so it does not pre-empt the cash", async () => {
    const t = await type(W, "WAIT");
    await policy(W, t, { carryOverMaxDays: "2", convertMaxDays: "3", accrueFrom: "2040-01-01" });
    await L().runDaily(T(), "2040-01-02");
    await L().runDaily(T(), "2041-01-02"); // no run closed 2040: not yet
    expect((await ledgerRows(ctx, W.T, W.emp.empId, t)).filter((r) => r.entry_type === "expiry")).toEqual([]);
    await L().runDaily(T(), "2041-02-20"); // 45 days passed
    expect((await ledgerRows(ctx, W.T, W.emp.empId, t)).filter((r) => r.entry_type === "expiry").map((r) => r.days)).toEqual(["-8.00"]);
  });
});

describe("the report", () => {
  it("lists the people the reader may see, and is closed to anyone without report access", async () => {
    const wy = await leaveWorld(ctx, "mu-report", { workflow: false });
    await policy(wy, await type(wy, "VLY"), { minUseDays: "5" });
    await L().runDaily(wy.T.tenantId, "2030-01-02");
    const r = await ctx.services.reporting.run(wy.T.tenantId, wy.hr, "leave_min_use", { params: { year: 2030 } });
    expect(r.key).toBe("leave_min_use");
    expect(r.columns.map((c) => c.key)).toContain("shortfall");
    expect(r.rows.length).toBeGreaterThanOrEqual(3);
    expect(r.rows[0]).toMatchObject({ required: "5.00", action: "Reminder only", deadline: "2030-12-31" });
    await expect(ctx.services.reporting.run(wy.T.tenantId, wy.emp.principal, "leave_min_use", {})).rejects.toMatchObject({ status: 403 });
  });
});

describe("tenants stay apart", () => {
  it("another company sees none of these requests or lists", async () => {
    const A = await leaveWorld(ctx, "mu-iso-a", { workflow: false });
    const B = await leaveWorld(ctx, "mu-iso-b", { workflow: false });
    const t = await type(A, "ISO");
    await policy(A, t, { convertMaxDays: "3", convertMode: "on_request", minUseDays: "2" });
    await L().saveConversionElection(A.T.tenantId, A.hr, { employeeId: A.emp.empId, leaveTypeId: t, year: 2030, days: "1" });
    expect((await L().listConversionElections(B.T.tenantId, B.hr, {})).items).toEqual([]);
    expect((await L().minUseStatus(B.T.tenantId, B.hr, { year: 2030 })).items).toEqual([]);
    await expect(L().saveConversionElection(B.T.tenantId, B.hr, { employeeId: A.emp.empId, leaveTypeId: t, year: 2030, days: "1" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("paid in the run that closes the year", () => {
  let P: PayrollWorld;
  let typeId: string;
  let runId: string;
  const lines = async (id: string, employeeId: string) => (await ctx.services.payroll.listLines(P.T.tenantId, P.officer, id, { employeeId })).lines;
  beforeAll(async () => {
    P = await payrollWorld(ctx, "mu-pay");
    const t = P.T.tenantId;
    typeId = (await ctx.services.leave.createType(t, P.hr, { code: "SLC", name: "Sick leave (test)", dayCount: "working" })).id;
    await ctx.services.leave.createPolicy(t, P.hr, { leaveTypeId: typeId, name: "Sick", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2025-01-01", convertMaxDays: "3" });
    await ctx.services.leave.adjust(t, P.hr, P.emp.empId, { leaveTypeId: typeId, days: "5", reason: "Opening balance (test)", effectiveDate: "2025-01-01" });
  });

  it("an ordinary period of the year does not pay it", async () => {
    const id = (await ctx.services.payroll.createRun(P.T.tenantId, P.officer, { payGroupId: P.groupId, periodStart: P.period.start, periodEnd: P.period.end, payDate: P.period.pay })).id;
    await ctx.services.payroll.compute(P.T.tenantId, P.officer, id, {});
    expect((await lines(id, P.emp.empId)).map((l) => l.componentCode)).not.toContain("LEAVECONV");
  });

  it("the period that ends 31 December pays up to the limit at the daily rate, for the person who has the leave", async () => {
    runId = (await ctx.services.payroll.createRun(P.T.tenantId, P.officer, { payGroupId: P.groupId, periodStart: "2025-12-16", periodEnd: "2025-12-31", payDate: "2025-12-31" })).id;
    await ctx.services.payroll.compute(P.T.tenantId, P.officer, runId, {});
    const l = await lines(runId, P.emp.empId);
    // 3 days at the daily rate (26,100 x 12 / 261 = 1,200)
    expect(l.find((x) => x.componentCode === "LEAVECONV")).toMatchObject({ amount: "3600.00", quantity: "3.0000", taxable: true, refType: "leave_type", refId: typeId });
    expect((await lines(runId, P.emp2.empId)).map((x) => x.componentCode)).not.toContain("LEAVECONV");
    const me = (await ctx.services.payroll.listRunEmployees(P.T.tenantId, P.officer, runId)).items.find((x) => x.employeeId === P.emp.empId)!;
    expect(me.reviewFlags.map((f) => f["type"])).not.toContain("final_pay"); // it is not a separation
  });

  it("on lock, the days leave the ledger on 31 December pointing at the run, and the run still verifies", async () => {
    // the other two people of the synthetic world have no attendance in December; they are not what this test is about
    for (const who of [P.emp2, P.emp3]) await ctx.services.payroll.excludeEmployee(P.T.tenantId, P.officer, runId, { employeeId: who.empId, reason: "Not part of this test" });
    await ctx.services.payroll.review(P.T.tenantId, P.officer, runId, { comment: "Checked (test)" });
    await ctx.services.payroll.approve(P.T.tenantId, P.approver, runId);
    await ctx.services.payroll.lock(P.T.tenantId, P.approver, runId);
    const led = (await ctx.admin.query(`SELECT entry_type, days::text AS days, ref_type, ref_id, to_char(effective_date,'YYYY-MM-DD') AS eff, reason FROM leave_ledger WHERE employee_id = $1 AND leave_type_id = $2 ORDER BY created_at`, [P.emp.empId, typeId])).rows;
    expect(led.at(-1)).toMatchObject({ entry_type: "conversion", days: "-3.00", ref_type: "payroll_run", ref_id: runId, eff: "2025-12-31", reason: "Converted to cash at year end" });
    expect(await bal(P as unknown as LeaveWorld, P.emp, typeId, "2026-01-01")).toBe("2.00");
    const v = await ctx.services.payroll.verifyLocked(P.T.tenantId, P.officer, runId);
    expect(v.mismatches).toEqual([]);
  });
});

describe("the reminder before the year ends", () => {
  let vl: string;
  let w2: LeaveWorld;
  beforeAll(async () => {
    w2 = await leaveWorld(ctx, "mu-remind2", { workflow: false }); // made before the clock is moved: sign-in does not work across such a jump
    W = await leaveWorld(ctx, "mu-remind", { workflow: false });
    vl = await type(W, "VLR");
    const year = Number(new Date(ctx.clock.now()).toISOString().slice(0, 4));
    await policy(W, vl, { accrueFrom: `${year}-01-01`, minUseDays: "5" });
    await L().runDaily(T(), `${year}-01-02`);
  });

  it("goes out once to each person with days to use, when the company's window opens; 0 switches it off", async () => {
    const year = Number(new Date(ctx.clock.now()).toISOString().slice(0, 4));
    // put today in the middle of November of this year, whatever today really is
    const target = Date.parse(`${year}-11-15T04:00:00Z`);
    ctx.clock.advance(target - ctx.clock.now().getTime());
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { leaveMinUseReminderDays: 0 });
    expect(await L().sweepMinUse(T())).toBe(0);
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { leaveMinUseReminderDays: 30 });
    expect(await L().sweepMinUse(T())).toBe(0); // 46 days to go: outside a 30-day window
    await ctx.services.hrPolicy.updatePolicy(T(), W.hr, { leaveMinUseReminderDays: 60 });
    const people = (await L().minUseStatus(T(), W.hr, { onlyShort: true })).items.length;
    expect(people).toBeGreaterThanOrEqual(3);
    expect(await L().sweepMinUse(T())).toBe(people);
    expect(await L().sweepMinUse(T())).toBe(0);
    const rows = (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id = $1 AND topic = 'leave.min_use_reminder'`, [T()])).rows;
    expect(rows).toHaveLength(people);
    expect(rows[0].payload).toMatchObject({ leaveTypeId: vl, shortfall: "5.00", deadline: `${year}-12-31` });
  });

  it("is not raised for someone who has used what is required", async () => {
    const t = await type(w2, "VLQ");
    const year = Number(new Date(ctx.clock.now()).toISOString().slice(0, 4));
    await policy(w2, t, { accrueFrom: `${year}-01-01`, minUseDays: "5" });
    await L().runDaily(w2.T.tenantId, `${year}-01-02`);
    for (const p of [w2.emp, w2.emp2, w2.mgr]) await use(w2, p, t, "5", `${year}-03-03`);
    await use(w2, w2.emp, t, "1", `${year}-03-04`);
    const left = (await L().minUseStatus(w2.T.tenantId, w2.hr, { onlyShort: true })).items.map((i) => i.employeeId);
    expect(left).not.toContain(w2.emp.empId);
    const n = await L().sweepMinUse(w2.T.tenantId);
    expect(n).toBe(left.length);
  });

  it("reaches the person and HR as notices", async () => {
    const outbox = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "leave.", tenantId: T() });
    ctx.services.notifications.register(outbox);
    for (let i = 0; i < 3; i++) await outbox.dispatchBatch(200);
    const to = (await ctx.admin.query(`SELECT DISTINCT user_id FROM notification WHERE tenant_id = $1 AND template_key = 'leave.min_use_reminder'`, [T()])).rows.map((r) => r.user_id);
    expect(to).toContain(W.emp.userId);
    expect(to).toContain(W.S.hr.user.userId);
  });
});
