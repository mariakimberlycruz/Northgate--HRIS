import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { ledgerRows, leaveWorld, MON, sumLedger, type LeaveWorld } from "./leave-helpers";

// Leave beyond AC-17: how requests are counted, checked, routed and seen; how accrual schedules, eligibility and rule-driven
// entitlements behave. Synthetic numbers only.
let ctx: TestContext;
let W: LeaveWorld;
let vl: string; // working days, half days allowed
let ml: string; // calendar days, needs a document
let sl: string; // no half days
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "lreq");
  vl = (await L().createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working", allowHalfDay: true })).id;
  ml = (await L().createType(T(), W.hr, { code: "CAL", name: "Calendar-day leave", dayCount: "calendar", requiresDocument: true })).id;
  sl = (await L().createType(T(), W.hr, { code: "SL", name: "Sick", dayCount: "working" })).id;
  await L().createPolicy(T(), W.hr, { leaveTypeId: vl, name: "vl", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2030-01-01", carryOverMaxDays: "0" });
  await L().createPolicy(T(), W.hr, { leaveTypeId: ml, name: "cal", schedule: "front_loaded", daysPerPeriod: "30", accrueFrom: "2030-01-01" });
  await L().createPolicy(T(), W.hr, { leaveTypeId: sl, name: "sl", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2030-01-01" });
  await L().runDaily(T(), "2030-01-02");
});
afterAll(() => ctx.close());

const req = (who: { principal: any }, over: Record<string, unknown>) => L().request(T(), who.principal, { leaveTypeId: vl, startDate: MON, endDate: MON, ...over });

describe("counting days", () => {
  it("counts working days only: rest days and holidays do not count, unless the type counts calendar days", async () => {
    await L().addHoliday(T(), W.hr, { date: "2030-03-06", name: "Test holiday", dayType: "regular_holiday" });
    const a = await req(W.emp, { startDate: MON, endDate: "2030-03-06" }); // Mon Tue Wed(holiday)
    expect(a.days).toBe("2.00");
    await L().cancel(T(), W.emp.principal, a.id);
    const b = await req(W.emp, { startDate: "2030-03-08", endDate: "2030-03-11" }); // Fri Sat Sun Mon
    expect(b.days).toBe("2.00");
    await L().cancel(T(), W.emp.principal, b.id);
    const c = await req(W.emp, { leaveTypeId: ml, startDate: "2030-03-08", endDate: "2030-03-11", documentId: undefined }).catch((e) => e);
    expect(c).toMatchObject({ status: 422, code: "document_required" });
    await expect(req(W.emp, { startDate: "2030-03-09", endDate: "2030-03-10" })).rejects.toMatchObject({ status: 400, code: "no_working_days" });
  });

  it("a special working day counts as a working day; the rest days are the tenant's setting", async () => {
    await L().addHoliday(T(), W.hr, { date: "2030-04-02", name: "Special working", dayType: "special_working" });
    const r = await req(W.emp, { startDate: "2030-04-02", endDate: "2030-04-02" });
    expect(r.days).toBe("1.00");
    await L().cancel(T(), W.emp.principal, r.id);
    await L().setRestDays(T(), W.hr, [0]); // only Sunday
    const sat = await req(W.emp, { startDate: "2030-03-09", endDate: "2030-03-09" });
    expect(sat.days).toBe("1.00");
    await L().cancel(T(), W.emp.principal, sat.id);
    await L().setRestDays(T(), W.hr, [0, 6]);
    await expect(L().setRestDays(T(), W.hr, [7])).rejects.toMatchObject({ status: 400 });
  });

  it("working days follow the person's own schedule: a night shift's rest days, then a roster day, before the company's rest days", async () => {
    const t = await leaveWorld(ctx, "lnight");
    const A = () => ctx.services.attendance;
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "Vacation", dayCount: "working", allowHalfDay: true })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "20", accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-01-02");
    const r = (who: { principal: any }, startDate: string, endDate: string, over: Record<string, unknown> = {}) =>
      L().request(t.T.tenantId, who.principal, { leaveTypeId: type, startDate, endDate, ...over });

    // a night shift, 22:00 to 06:00 the next morning, resting Monday and Tuesday
    const night = (await A().createShift(t.T.tenantId, t.hr, { code: "NIGHT", name: "Night", kind: "fixed", start: "22:00", end: "06:00", breakMinutes: 60, restDays: [1, 2] })).id;
    await A().assignShift(t.T.tenantId, t.hr, t.emp.empId, { shiftId: night, effectiveFrom: "2030-01-01" });

    // Saturday and Sunday are working nights for them (the company's rest days do not apply)
    const weekend = await r(t.emp, "2030-03-09", "2030-03-10");
    expect(weekend.days).toBe("2.00");
    await L().cancel(t.T.tenantId, t.emp.principal, weekend.id);
    // their own rest days do not count
    await expect(r(t.emp, "2030-03-11", "2030-03-12")).rejects.toMatchObject({ status: 400, code: "no_working_days" });
    const week = await r(t.emp, "2030-03-09", "2030-03-15"); // Sat..Fri, resting Mon and Tue
    expect(week.days).toBe("5.00");
    await L().cancel(t.T.tenantId, t.emp.principal, week.id);
    // a half day on a working night
    const half = await r(t.emp, "2030-03-09", "2030-03-09", { dayPart: "am" });
    expect(half.days).toBe("0.50");
    await L().cancel(t.T.tenantId, t.emp.principal, half.id);

    // a roster day wins over the shift: Sunday rostered off, Monday rostered on
    await A().setRoster(t.T.tenantId, t.hr, t.emp.empId, { workDate: "2030-03-10", shiftId: null });
    await A().setRoster(t.T.tenantId, t.hr, t.emp.empId, { workDate: "2030-03-11", shiftId: night });
    const rostered = await r(t.emp, "2030-03-09", "2030-03-12"); // Sat on, Sun off (roster), Mon on (roster), Tue rest
    expect(rostered.days).toBe("2.00");
    await L().cancel(t.T.tenantId, t.emp.principal, rostered.id);

    // a holiday is still not a leave day, even on a working night
    await L().addHoliday(t.T.tenantId, t.hr, { date: "2030-03-09", name: "Test holiday", dayType: "regular_holiday" });
    await expect(r(t.emp, "2030-03-09", "2030-03-09")).rejects.toMatchObject({ code: "no_working_days" });

    // someone with no shift keeps the company's rest days
    await expect(r(t.emp2, "2030-03-16", "2030-03-17")).rejects.toMatchObject({ code: "no_working_days" });
  });

  it("half days: one day only, and only for types that allow it", async () => {
    const h = await req(W.emp, { startDate: "2030-05-06", endDate: "2030-05-06", dayPart: "am" });
    expect(h.days).toBe("0.50");
    await L().cancel(T(), W.emp.principal, h.id);
    await expect(req(W.emp, { startDate: "2030-05-06", endDate: "2030-05-07", dayPart: "pm" })).rejects.toMatchObject({ status: 400 });
    await expect(req(W.emp, { leaveTypeId: sl, startDate: "2030-05-06", endDate: "2030-05-06", dayPart: "am" })).rejects.toMatchObject({ status: 400 });
    await expect(req(W.emp, { dayPart: "noon" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("what a request must satisfy", () => {
  it("cannot overlap another pending or approved request, but a cancelled one does not block", async () => {
    const a = await req(W.emp, { startDate: "2030-06-03", endDate: "2030-06-05" });
    await expect(req(W.emp, { startDate: "2030-06-05", endDate: "2030-06-06" })).rejects.toMatchObject({ status: 409, code: "overlapping_leave" });
    await expect(req(W.emp, { startDate: "2030-06-03", endDate: "2030-06-03", dayPart: "am" })).rejects.toMatchObject({ status: 409 });
    await L().cancel(T(), W.emp.principal, a.id);
    const b = await req(W.emp, { startDate: "2030-06-05", endDate: "2030-06-06" });
    expect(b.status).toBe("pending");
    await L().cancel(T(), W.emp.principal, b.id);
    // someone else may take the same days
    const c = await req(W.emp2, { startDate: "2030-06-05", endDate: "2030-06-06" });
    await L().cancel(T(), W.emp2.principal, c.id);
  });

  it("is refused when the balance is not enough, counting what is already waiting for approval", async () => {
    const a = await req(W.emp, { startDate: "2030-07-01", endDate: "2030-07-05" }); // 5 of 10
    const b = await req(W.emp, { startDate: "2030-07-08", endDate: "2030-07-12" }); // another 5, pending
    await expect(req(W.emp, { startDate: "2030-07-15", endDate: "2030-07-15" })).rejects.toMatchObject({ status: 422, code: "insufficient_balance" });
    await L().cancel(T(), W.emp.principal, a.id);
    await L().cancel(T(), W.emp.principal, b.id);
  });

  it("may go negative only as far as the policy allows", async () => {
    const t = await leaveWorld(ctx, "lneg");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "1", accrueFrom: "2030-01-01", maxNegativeDays: "2" });
    await L().runDaily(t.T.tenantId, "2030-01-02");
    const ok = await L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: MON, endDate: "2030-03-06" }); // 3 days, balance 1 -> -2
    expect(ok.status).toBe("pending");
    await expect(L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: "2030-03-11", endDate: "2030-03-11" })).rejects.toMatchObject({ code: "insufficient_balance" });
  });

  it("needs an applicable policy and the documentation a type calls for", async () => {
    const other = await L().createType(T(), W.hr, { code: "NOPOL", name: "No policy", dayCount: "working" });
    await expect(req(W.emp, { leaveTypeId: other.id })).rejects.toMatchObject({ status: 422, code: "no_leave_policy" });
    await expect(req(W.emp, { startDate: "2030-08-05", endDate: "2030-08-05", leaveTypeId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ status: 404 });
    // with a document of the employee's own, the request is accepted
    const doc = await ctx.services.documents.upload(T(), W.hr, W.emp.empId, {
      docType: "medical", title: "Certificate", filename: "c.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
    });
    const r = await req(W.emp, { leaveTypeId: ml, startDate: "2030-08-05", endDate: "2030-08-07", documentId: doc.id });
    expect(r).toMatchObject({ status: "pending", days: "3.00" });
    await L().cancel(T(), W.emp.principal, r.id);
    // a document that is someone else's does not count
    const otherDoc = await ctx.services.documents.upload(T(), W.hr, W.emp2.empId, {
      docType: "medical", title: "Certificate", filename: "c.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
    });
    await expect(req(W.emp, { leaveTypeId: ml, startDate: "2030-08-05", endDate: "2030-08-05", documentId: otherDoc.id })).rejects.toMatchObject({ status: 422, code: "document_required" });
  });

  it("is refused for dates before the person was hired, and with bad dates", async () => {
    await expect(req(W.emp, { startDate: "2020-01-06", endDate: "2020-01-06" })).rejects.toMatchObject({ status: 400 });
    await expect(req(W.emp, { startDate: "2030-13-01", endDate: "2030-13-02" })).rejects.toMatchObject({ status: 400 });
    await expect(req(W.emp, { startDate: "2030-03-06", endDate: "2030-03-04" })).rejects.toMatchObject({ status: 400 });
    await expect(req(W.emp, { startDate: "2030-03-04", endDate: "2031-06-04" })).rejects.toMatchObject({ status: 400 });
  });

  it("needs the approval workflow to exist", async () => {
    const t = await leaveWorld(ctx, "lnowf", { workflow: false });
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-01-02");
    await expect(L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: MON, endDate: MON })).rejects.toMatchObject({ status: 409, code: "leave_workflow_missing" });
    expect(await L().setupWorkflow(t.T.tenantId, t.hr)).toMatchObject({ created: true });
    expect(await L().setupWorkflow(t.T.tenantId, t.hr)).toMatchObject({ created: false });
    await expect(L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: MON, endDate: MON })).resolves.toMatchObject({ status: "pending" });
    await expect(L().setupWorkflow(t.T.tenantId, t.S.employeeRole.principal)).rejects.toMatchObject({ status: 403 });
  });
});

describe("approval through the workflow engine", () => {
  it("a request of more than five days goes to the manager and then to HR; rejection posts nothing", async () => {
    const t = await leaveWorld(ctx, "lflow");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "20", accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-01-02");
    const r = await L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: MON, endDate: "2030-03-11" }); // Mon to Mon: 6 working days
    expect(r.days).toBe("6.00");
    await ctx.services.workflow.approve(t.T.tenantId, t.mgr.userId, r.workflowInstanceId);
    await t.dispatch();
    expect((await L().getRequest(t.T.tenantId, t.emp.principal, r.id)).status).toBe("pending"); // still waiting for HR
    expect((await ledgerRows(ctx, t.T, t.emp.empId, type)).filter((x) => x.entry_type === "use")).toHaveLength(0);
    await ctx.services.workflow.reject(t.T.tenantId, t.S.hr.user.userId, r.workflowInstanceId, "No cover that week");
    await t.dispatch();
    expect((await L().getRequest(t.T.tenantId, t.emp.principal, r.id)).status).toBe("rejected");
    expect((await ledgerRows(ctx, t.T, t.emp.empId, type)).filter((x) => x.entry_type === "use")).toHaveLength(0);
    expect(await sumLedger(ctx, t.T, t.emp.empId, type)).toBe("20.00");
    // the days are free again
    const again = await L().request(t.T.tenantId, t.emp.principal, { leaveTypeId: type, startDate: MON, endDate: MON });
    expect(again.status).toBe("pending");
  });

  it("a request still waiting can be cancelled by its owner, which cancels the approval too", async () => {
    const a = await req(W.emp, { startDate: "2030-09-02", endDate: "2030-09-02" });
    const out = await L().cancel(T(), W.emp.principal, a.id);
    expect(out.status).toBe("cancelled");
    await W.dispatch();
    expect((await L().getRequest(T(), W.emp.principal, a.id)).status).toBe("cancelled");
    expect((await ledgerRows(ctx, W.T, W.emp.empId, vl)).filter((x) => x.ref_id === a.id)).toHaveLength(0);
    const inst = await ctx.services.workflow.view(T(), a.workflowInstanceId);
    expect(inst.status).toBe("cancelled");
  });

  it("an owner cannot cancel someone else's request; the owner of the request cannot cancel once it has started, HR can", async () => {
    const a = await req(W.emp, { startDate: "2030-09-09", endDate: "2030-09-09" });
    await expect(L().cancel(T(), W.emp2.principal, a.id)).rejects.toMatchObject({ status: 403 });
    await L().cancel(T(), W.hr, a.id, "HR cancelled");
    // a request that started in the past needs a policy that already applied then
    const p = await leaveWorld(ctx, "lpast");
    const type = (await L().createType(p.T.tenantId, p.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(p.T.tenantId, p.hr, { leaveTypeId: type, name: "p", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2024-01-01" });
    await L().runDaily(p.T.tenantId, "2025-01-02");
    await L().runDaily(p.T.tenantId, "2025-03-01");
    const past = await L().request(p.T.tenantId, p.emp.principal, { leaveTypeId: type, startDate: "2025-03-03", endDate: "2025-03-03" }); // a Monday
    await expect(L().cancel(p.T.tenantId, p.emp.principal, past.id)).rejects.toMatchObject({ status: 403 });
    await expect(L().cancel(p.T.tenantId, p.emp2.principal, past.id)).rejects.toMatchObject({ status: 403 });
    expect((await L().cancel(p.T.tenantId, p.hr, past.id, "HR cancelled")).status).toBe("cancelled");
    // and before the policy began, there is no policy to give the leave
    await expect(L().request(p.T.tenantId, p.emp.principal, { leaveTypeId: type, startDate: "2023-03-06", endDate: "2023-03-06" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("who sees what", () => {
  it("an employee sees their own balance and requests only; a manager sees the team; HR sees everyone; others are refused", async () => {
    await L().balance(T(), W.emp.principal, W.emp.empId);
    await expect(L().balance(T(), W.emp.principal, W.emp2.empId)).rejects.toMatchObject({ status: 403 });
    await expect(L().balance(T(), W.emp.principal, "not-a-uuid")).rejects.toMatchObject({ status: 404 });
    await L().balance(T(), W.mgr.principal, W.emp2.empId);
    await expect(L().balance(T(), W.mgr.principal, (await W.person("employee")).empId)).rejects.toMatchObject({ status: 403 });
    await L().balance(T(), W.hr, W.emp2.empId);
    await L().balance(T(), W.S.auditor.principal, W.emp2.empId);
    await expect(L().ledger(T(), W.emp.principal, W.emp2.empId, {})).rejects.toMatchObject({ status: 403 });
    const mine = await L().listRequests(T(), W.emp.principal, {});
    expect(mine.items.every((r) => r.employeeId === W.emp.empId)).toBe(true);
    const team = await L().listRequests(T(), W.mgr.principal, {});
    expect(team.items.every((r) => [W.emp.empId, W.emp2.empId, W.mgr.empId].includes(r.employeeId))).toBe(true);
  });

  it("the team calendar shows approved and pending leave of the people the viewer may see", async () => {
    const a = await req(W.emp, { startDate: "2030-10-07", endDate: "2030-10-08" });
    const b = await req(W.emp2, { startDate: "2030-10-09", endDate: "2030-10-09" });
    const outsider = await W.person("employee"); // reports to nobody
    await L().runDaily(T(), "2030-10-01");
    const o = await L().request(T(), outsider.principal, { leaveTypeId: vl, startDate: "2030-10-07", endDate: "2030-10-07" });
    const seen = (await L().calendar(T(), W.mgr.principal, { from: "2030-10-01", to: "2030-10-31" })).entries.map((e) => e.requestId);
    expect(seen).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(seen).not.toContain(o.id);
    const own = (await L().calendar(T(), W.emp.principal, { from: "2030-10-01", to: "2030-10-31" })).entries.map((e) => e.requestId);
    expect(own).toEqual([a.id]);
    const all = (await L().calendar(T(), W.hr, { from: "2030-10-01", to: "2030-10-31" })).entries.map((e) => e.requestId);
    expect(all).toEqual(expect.arrayContaining([a.id, b.id, o.id]));
    await expect(L().calendar(T(), W.hr, { from: "2030-10-31", to: "2030-10-01" })).rejects.toMatchObject({ status: 400 });
    await expect(L().calendar(T(), W.hr, { from: "2030-01-01", to: "2032-01-01" })).rejects.toMatchObject({ status: 400 });
    for (const x of [a, b, o]) await L().cancel(T(), W.hr, x.id);
  });
});

describe("accrual schedules, eligibility and entitlements as data", () => {
  it("monthly accrual posts each month once, catching up on months that were missed", async () => {
    const t = await leaveWorld(ctx, "lmonth");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "m", schedule: "monthly", daysPerPeriod: "1.25", accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-03-15");
    let rows = (await ledgerRows(ctx, t.T, t.emp.empId, type)).filter((r) => r.entry_type === "accrual");
    expect(rows.map((r) => r.period_key)).toEqual(["2030-01", "2030-02", "2030-03"]);
    expect(rows.map((r) => r.eff)).toEqual(["2030-01-01", "2030-02-01", "2030-03-01"]);
    expect(await sumLedger(ctx, t.T, t.emp.empId, type)).toBe("3.75");
    await L().runDaily(t.T.tenantId, "2030-03-20");
    await L().runDaily(t.T.tenantId, "2030-04-01");
    rows = (await ledgerRows(ctx, t.T, t.emp.empId, type)).filter((r) => r.entry_type === "accrual");
    expect(rows).toHaveLength(4);
    expect(await sumLedger(ctx, t.T, t.emp.empId, type)).toBe("5.00");
  });

  it("anniversary accrual is granted on the hire anniversary", async () => {
    const t = await leaveWorld(ctx, "lanniv");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "AN", name: "A", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "a", schedule: "anniversary", daysPerPeriod: "15", minTenureMonths: 12, accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-01-31"); // hired 2024-02-01: the anniversary is not here yet
    expect(await ledgerRows(ctx, t.T, t.emp.empId, type)).toHaveLength(0);
    await L().runDaily(t.T.tenantId, "2030-03-01");
    const rows = await ledgerRows(ctx, t.T, t.emp.empId, type);
    expect(rows).toEqual([expect.objectContaining({ entry_type: "accrual", days: "15.00", eff: "2030-02-01", period_key: "a2030" })]);
  });

  it("a policy applies only to people it fits: tenure, employment type and sex", async () => {
    const t = await leaveWorld(ctx, "lelig");
    const recent = await t.person("employee", { dateHired: "2025-02-01", managerEmployeeId: t.mgr.empId });
    const man = await t.person("employee", { sex: "M", managerEmployeeId: t.mgr.empId });
    const probationer = await t.person("employee", { employmentType: "probationary", managerEmployeeId: t.mgr.empId });
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, {
      leaveTypeId: type, name: "regular women, one year in", schedule: "front_loaded", daysPerPeriod: "7", accrueFrom: "2025-01-01",
      minTenureMonths: 12, employmentTypes: ["regular"], sexes: ["F"],
    });
    await L().runDaily(t.T.tenantId, "2025-06-01");
    expect((await ledgerRows(ctx, t.T, t.emp.empId, type)).map((r) => r.days)).toEqual(["7.00"]);
    for (const p of [recent, man, probationer]) expect(await ledgerRows(ctx, t.T, p.empId, type)).toHaveLength(0);
    // the recent hire becomes eligible a year after being hired and is granted on that day
    await L().runDaily(t.T.tenantId, "2026-02-02");
    expect((await ledgerRows(ctx, t.T, recent.empId, type)).map((r) => [r.days, r.eff, r.period_key])).toEqual([["7.00", "2026-02-01", "y2026"]]);
    await expect(L().request(t.T.tenantId, man.principal, { leaveTypeId: type, startDate: MON, endDate: MON })).rejects.toMatchObject({ code: "no_leave_policy" });
  });

  it("when two policies fit, the one with the higher priority wins", async () => {
    const t = await leaveWorld(ctx, "lprio");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "everyone", schedule: "front_loaded", daysPerPeriod: "5", accrueFrom: "2030-01-01" });
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "regulars", priority: 10, employmentTypes: ["regular"], schedule: "front_loaded", daysPerPeriod: "8", accrueFrom: "2030-01-01" });
    await L().runDaily(t.T.tenantId, "2030-01-02");
    expect(await sumLedger(ctx, t.T, t.emp.empId, type)).toBe("8.00");
  });

  it("an entitlement can come from a published rule, and the ledger entry names the rule version used", async () => {
    const t = await leaveWorld(ctx, "lrule");
    const rules = ctx.services.rules;
    const set = await rules.createSet(t.T.tenantId, t.S.owner.principal, { key: "policy.vl_by_tenure", ruleType: "leave_accrual", name: "Vacation days by tenure (test)" });
    const body = {
      variables: [{ name: "tenure_years", type: "number" }],
      tables: { by_tenure: { type: "brackets", columns: ["days"], rows: [{ from: "0", to: "5", values: { days: "10" } }, { from: "5", values: { days: "15" } }] } },
      expression: "lookup('by_tenure', tenure_years)",
      examples: [{ inputs: { tenure_years: 1 }, expected: "10" }, { inputs: { tenure_years: 6 }, expected: "15" }],
    };
    const v = await rules.createVersion(t.T.tenantId, t.S.owner.principal, set.id, { effectiveFrom: "2020-01-01", body });
    await rules.publish(t.T.tenantId, t.S.approver.principal, v.id);
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "by tenure", schedule: "front_loaded", daysRuleKey: "policy.vl_by_tenure", accrueFrom: "2030-01-01" });
    await expect(L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "bad", schedule: "front_loaded", daysRuleKey: "policy.does_not_exist", accrueFrom: "2030-01-01" })).rejects.toMatchObject({ status: 400 });
    await expect(L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "both", schedule: "front_loaded", daysPerPeriod: "1", daysRuleKey: "policy.vl_by_tenure", accrueFrom: "2030-01-01" })).rejects.toMatchObject({ status: 400 });
    await L().runDaily(t.T.tenantId, "2030-01-02"); // hired 2024-02-01: five years on 2030-01-01
    const entry = (await L().ledger(t.T.tenantId, t.hr, t.emp.empId, { leaveTypeId: type })).entries.find((e) => e.entryType === "accrual")!;
    expect(entry).toMatchObject({ days: "15.00", ruleVersionId: v.id, formulaRef: "policy.vl_by_tenure@v1" });
  });

  it("a person who has separated stops accruing", async () => {
    const t = await leaveWorld(ctx, "lsep");
    const type = (await L().createType(t.T.tenantId, t.hr, { code: "VL", name: "V", dayCount: "working" })).id;
    await L().createPolicy(t.T.tenantId, t.hr, { leaveTypeId: type, name: "m", schedule: "monthly", daysPerPeriod: "1", accrueFrom: "2030-01-01" });
    const leaver = await t.person("employee", { managerEmployeeId: t.mgr.empId });
    await ctx.admin.query(`UPDATE employee SET status='separated', separated_on='2030-01-31' WHERE id=$1`, [leaver.empId]);
    await L().runDaily(t.T.tenantId, "2030-04-01");
    expect((await ledgerRows(ctx, t.T, leaver.empId, type)).length).toBeLessThanOrEqual(1); // at most January
    expect((await ledgerRows(ctx, t.T, t.emp.empId, type)).length).toBe(4);
  });
});

describe("tenant isolation and permissions of the setup", () => {
  it("only people with leave.manage change types, policies, holidays and balances", async () => {
    for (const p of [W.emp.principal, W.mgr.principal, W.S.auditor.principal]) {
      await expect(L().createType(T(), p, { code: "X1", name: "x", dayCount: "working" })).rejects.toMatchObject({ status: 403 });
      await expect(L().addHoliday(T(), p, { date: "2030-12-25", name: "x", dayType: "regular_holiday" })).rejects.toMatchObject({ status: 403 });
    }
    await expect(L().createType(T(), W.hr, { code: "bad code", name: "x", dayCount: "working" })).rejects.toMatchObject({ status: 400 });
    await expect(L().createType(T(), W.hr, { code: "VL", name: "dup", dayCount: "working" })).rejects.toMatchObject({ status: 409 });
  });

  it("another tenant cannot see this tenant's requests, ledger or types", async () => {
    const other = await leaveWorld(ctx, "lother");
    const a = await req(W.emp, { startDate: "2030-11-04", endDate: "2030-11-04" });
    await expect(L().getRequest(other.T.tenantId, other.hr, a.id)).rejects.toMatchObject({ status: 404 });
    await expect(L().balance(other.T.tenantId, other.hr, W.emp.empId)).rejects.toMatchObject({ status: 404 });
    expect((await L().listTypes(other.T.tenantId, other.hr)).items).toHaveLength(0);
    await L().cancel(T(), W.emp.principal, a.id);
  });
});
