import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv } from "@northgate/platform-payroll";
import { summarize } from "@northgate/platform-reporting";
import { pdfText } from "./pdf-text";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Reports and the dashboard (BRS C11, 12), on the synthetic payroll world. Expected figures are worked from the source tables in the
// test, not read back from the reports.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const R = () => ctx.services.reporting;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(ctx.clock.now());
const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
let ops: string;
let fin: string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "rep");
  // departments, and people in them; one of the finance people left 90 days ago
  ops = (await ctx.services.org.create(T(), W.owner, "department", { code: "OPS", name: "Operations" })).id as string;
  fin = (await ctx.services.org.create(T(), W.owner, "department", { code: "FIN", name: "Finance" })).id as string;
  await W.person("employee", { departmentId: ops });
  await W.person("employee", { departmentId: ops });
  const leaver = await W.person("employee", { departmentId: fin });
  await W.person("employee", { departmentId: fin });
  await ctx.admin.query(`UPDATE employee SET separated_on = $2::date, status = 'separated' WHERE id = $1`, [leaver.empId, shift(todayIso(), -90)]);
  // a locked run for 1 to 15 March 2025 (the dates are fixed, so the payroll reports ask for that range)
  const P = ctx.services.payroll;
  runId = (await P.createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
  await P.compute(T(), W.officer, runId, {});
  await P.review(T(), W.officer, runId, {});
  await P.approve(T(), W.approver, runId);
  await P.lock(T(), W.approver, runId);
  await ctx.admin.query(`UPDATE pay_component SET remit_agency = 'sss', remit_part = 'employee' WHERE code = 'CONTRIB' AND tenant_id = $1`, [T()]);
  await ctx.admin.query(`UPDATE pay_component SET remit_agency = 'sss', remit_part = 'employer' WHERE code = 'ERSHARE' AND tenant_id = $1`, [T()]);
});
afterAll(() => ctx.close());

describe("headcount and turnover", () => {
  it("headcount counts people employed on the date, by department, and the leaver is out", async () => {
    const r = await R().run(T(), W.hr, "headcount", {});
    const by = Object.fromEntries(r.rows.map((x) => [x["group"], x["headcount"]]));
    expect(by["Operations"]).toBe(2);
    expect(by["Finance"]).toBe(1);
    // the same report as of a date before the leaver left puts them back
    const before = await R().run(T(), W.hr, "headcount", { params: { asOf: shift(todayIso(), -120) } });
    expect(Object.fromEntries(before.rows.map((x) => [x["group"], x["headcount"]]))["Finance"]).toBe(2);
    const byStatus = await R().run(T(), W.hr, "headcount", { params: { groupBy: "status" } });
    expect(byStatus.rows.map((x) => x["group"])).not.toContain("separated");
    await expect(R().run(T(), W.hr, "headcount", { params: { groupBy: "shoe_size" } })).rejects.toMatchObject({ status: 400 });
    await expect(R().run(T(), W.hr, "headcount", { params: { asOf: "soon" } })).rejects.toMatchObject({ status: 400 });
  });

  it("turnover is separations over the average of the start and end headcount", async () => {
    const r = await R().run(T(), W.hr, "turnover", {});
    const fin = r.rows.find((x) => x["department"] === "Finance")!;
    // finance had 2 people a year ago and has 1 now: average 1.5, one separation
    expect(fin["separations"]).toBe(1);
    expect(fin["average_headcount"]).toBe("1.50");
    expect(fin["turnover_rate_percent"]).toBe("66.67");
    const ops = r.rows.find((x) => x["department"] === "Operations")!;
    expect(ops["separations"]).toBe(0);
    expect(ops["turnover_rate_percent"]).toBe("0.00");
    await expect(R().run(T(), W.hr, "turnover", { params: { from: "2025-06-01", to: "2025-05-01" } })).rejects.toMatchObject({ status: 400 });
  });
});

describe("attendance, leave, payroll and statutory reports", () => {
  it("attendance summary equals the computed days", async () => {
    const days = (await ctx.services.attendance.listDays(T(), W.hr, W.emp.empId, { from: "2025-03-01", to: "2025-03-15" })).days as Array<Record<string, any>>;
    const r = await R().run(T(), W.hr, "attendance_summary", { params: { from: "2025-03-01", to: "2025-03-15" } });
    const no = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId]))[0].employee_no as string;
    const row = r.rows.find((x) => x["employee_no"] === no)!;
    expect(row["days_present"]).toBe(days.filter((d) => d.status === "present").length);
    expect(row["days_absent"]).toBe(days.filter((d) => d.status === "absent").length);
    expect(row["late_minutes"]).toBe(days.reduce((n, d) => n + d.lateMinutes, 0));
    expect(row["days_present"]).toBeGreaterThan(0);
  });

  it("late beyond the limit lists only the people over the company's limit, worst first, and says which limit (D196)", async () => {
    // made-up late days in a month with no other attendance: emp late 3 times (10 + 20 + 45 = 75 min), emp2 once (5 min)
    const day = async (empId: string, date: string, late: number) =>
      ctx.admin.query(
        `INSERT INTO attendance_day (id, tenant_id, employee_id, work_date, scheduled_minutes, worked_minutes, late_minutes, day_type, status, settings_version, inputs_hash, computed_at)
         VALUES (gen_random_uuid(), $1, $2, $3::date, 480, $4, $5, 'ordinary', 'present', 0, 'test', now())`,
        [T(), empId, date, 480 - late, late],
      );
    await day(W.emp.empId, "2025-06-02", 10);
    await day(W.emp.empId, "2025-06-03", 0);
    await day(W.emp.empId, "2025-06-04", 20);
    await day(W.emp.empId, "2025-06-09", 45);
    await day(W.emp2.empId, "2025-06-05", 5);
    const no = async (id: string) => (await q(`SELECT employee_no FROM employee WHERE id = $1`, [id]))[0].employee_no as string;
    const [a, b] = [await no(W.emp.empId), await no(W.emp2.empId)];
    const run = (params: Record<string, string>) => R().run(T(), W.hr, "late_over_limit", { params: { from: "2025-06-01", to: "2025-06-30", ...params } });

    // no limit set: everyone late at least once, most minutes first
    const all = await run({});
    expect(all.rows.map((r) => r["employee_no"])).toEqual([a, b]);
    expect(all.rows[0]).toMatchObject({ times_late: 3, late_minutes: 75, longest_late_minutes: 45, average_late_minutes: "25.0", last_late_date: "2025-06-09" });
    // more than 2 times late: only emp, and the reason says so
    const times = await run({ maxTimes: "2" });
    expect(times.rows.map((r) => r["employee_no"])).toEqual([a]);
    expect(times.rows[0]!["over_limit"]).toBe("Times late 3 (limit 2)");
    // more than 60 minutes in all
    expect((await run({ maxMinutes: "60" })).rows.map((r) => r["employee_no"])).toEqual([a]);
    // either limit: emp2 is over 4 minutes; emp is over both
    const both = await run({ maxTimes: "2", maxMinutes: "4" });
    expect(both.rows.map((r) => r["employee_no"])).toEqual([a, b]);
    expect(both.rows[0]!["over_limit"]).toBe("Times late 3 (limit 2); late minutes 75 (limit 4)");
    expect(both.rows[1]!["over_limit"]).toBe("Late minutes 5 (limit 4)");
    // nobody over a high limit; a limit that is not a whole number is refused
    expect((await run({ maxTimes: "5", maxMinutes: "500" })).rows).toEqual([]);
    await expect(run({ maxTimes: "three" })).rejects.toMatchObject({ status: 400 });
    // an employee's own view is their own row only (row-level scope like every report): they do not hold report.read
    await expect(R().run(T(), W.emp.principal, "late_over_limit", { params: {} })).rejects.toMatchObject({ status: 403 });
  });

  it("leave summary gives the balance from the ledger", async () => {
    const type = await ctx.services.leave.createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" });
    await ctx.services.leave.adjust(T(), W.hr, W.emp.empId, { leaveTypeId: type.id, days: "10", reason: "Opening balance (test)", effectiveDate: "2025-01-02" });
    await ctx.services.leave.adjust(T(), W.hr, W.emp.empId, { leaveTypeId: type.id, days: "-3", reason: "Correction (test)", effectiveDate: "2025-02-03" });
    const r = await R().run(T(), W.hr, "leave_summary", { params: { asOf: "2025-03-01" } });
    const no = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId]))[0].employee_no as string;
    expect(r.rows.find((x) => x["employee_no"] === no && x["leave_type"] === "VL")).toMatchObject({ balance: "7.00" });
    // as of a date before the second entry
    const early = await R().run(T(), W.hr, "leave_summary", { params: { asOf: "2025-01-15" } });
    expect(early.rows.find((x) => x["employee_no"] === no && x["leave_type"] === "VL")).toMatchObject({ balance: "10.00" });
  });

  it("payroll cost by department totals the locked run, for those who may see payroll", async () => {
    const r = await R().run(T(), W.officer, "payroll_cost_by_department", { params: { from: "2025-03-01", to: "2025-03-31" } });
    const [t] = await q(`SELECT sum(gross)::float AS g, sum(net)::float AS n, sum(employer_cost)::float AS e FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed'`, [runId]);
    const sum = (k: string) => r.rows.reduce((n, x) => n + Number(x[k]), 0);
    expect(sum("gross")).toBeCloseTo(t.g, 2);
    expect(sum("net")).toBeCloseTo(t.n, 2);
    expect(sum("employer_cost")).toBeCloseTo(t.e, 2);
    // a range with no locked run is empty
    expect((await R().run(T(), W.officer, "payroll_cost_by_department", { params: { from: "2024-01-01", to: "2024-12-31" } })).rows).toEqual([]);
    await expect(R().run(T(), W.hr, "payroll_cost_by_department", {})).rejects.toMatchObject({ status: 403 });
  });

  it("the statutory summary totals what is marked for an agency, by month and part", async () => {
    const r = await R().run(T(), W.officer, "statutory_summary", { params: { from: "2025-03-01", to: "2025-03-31" } });
    const ee = Number((await q(`SELECT sum(amount)::float AS a FROM payroll_line WHERE run_id = $1 AND component_code = 'CONTRIB'`, [runId]))[0].a);
    const er = Number((await q(`SELECT sum(amount)::float AS a FROM payroll_line WHERE run_id = $1 AND component_code = 'ERSHARE'`, [runId]))[0].a);
    expect(r.rows.find((x) => x["agency"] === "sss" && x["part"] === "employee")).toMatchObject({ month: "2025-03", employees: 3 });
    expect(Number(r.rows.find((x) => x["part"] === "employee")!["amount"])).toBeCloseTo(ee, 2);
    expect(Number(r.rows.find((x) => x["part"] === "employer")!["amount"])).toBeCloseTo(er, 2);
  });
});

describe("exports", () => {
  it("a CSV export is stored encrypted, hashed, and only the person who made it can download it, every download logged", async () => {
    const ex = await R().exportReport(T(), W.hr, "headcount", { format: "csv" });
    expect(ex).toMatchObject({ reportKey: "headcount", format: "csv", rowCount: expect.any(Number) });
    const [row] = await q(`SELECT storage_key FROM report_export WHERE id = $1`, [ex.id]);
    expect(Buffer.from(await ctx.storage.get(row.storage_key)).toString("utf8")).not.toContain("Operations");
    const got = await R().downloadExport(T(), W.hr, ex.id);
    const rows = parseCsv(got.bytes.toString("utf8"));
    expect(rows[0]).toEqual(["Group", "Headcount"]);
    expect(rows.find((r) => r[0] === "Operations")).toEqual(["Operations", "2"]);
    await expect(R().downloadExport(T(), W.officer, ex.id)).rejects.toMatchObject({ status: 404 });
    expect((await R().listExports(T(), W.officer)).items).toEqual([]);
    expect((await R().listExports(T(), W.hr)).items.map((x) => x.id)).toContain(ex.id);
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'report_export' AND entity_id = $1`, [ex.id]))[0].n).toBe(1);
    await expect(R().exportReport(T(), W.hr, "headcount", { format: "xlsx" })).rejects.toMatchObject({ status: 400 });
  });

  it("a PDF export is a PDF, and a masked column stays masked in the file", async () => {
    const ex = await R().exportReport(T(), W.mgr.principal, "employee_roster", { format: "pdf" });
    const { bytes } = await R().downloadExport(T(), W.mgr.principal, ex.id);
    expect(bytes.toString("latin1").startsWith("%PDF-")).toBe(true);
    const text = pdfText(bytes);
    expect(text).toContain("Masked columns: basic_rate");
    expect(text).not.toMatch(/26100|26,100/);
    const csv = await R().exportReport(T(), W.mgr.principal, "employee_roster", { format: "csv" });
    expect((await R().downloadExport(T(), W.mgr.principal, csv.id)).bytes.toString("utf8")).not.toMatch(/26100/);
  });

  it("a PDF export opens with a cover page and number cards worked out exactly from the rows (D263)", async () => {
    const params = { from: "2025-03-01", to: "2025-03-31" };
    const ex = await R().exportReport(T(), W.officer, "payroll_cost_by_department", { format: "pdf", params });
    const text = pdfText((await R().downloadExport(T(), W.officer, ex.id)).bytes);
    const [t] = await q(`SELECT to_char(sum(gross), 'FM999,999,999,990.00') AS g, to_char(sum(net), 'FM999,999,999,990.00') AS n FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed'`, [runId]);
    // the cover: category, title, period, and the summary cards on the next page with the exact totals
    expect(text).toContain("Payroll cost by department");
    expect(text).toContain("March 1, 2025 to March 31, 2025");
    expect(text).toContain(`PHP ${t.g}`);
    expect(text).toContain(`PHP ${t.n}`);
    expect(text).toMatch(/Page 2 of \d/);
    expect(text).not.toContain("Page 1 of");
    // switched off in the settings: no cover, no cards
    await ctx.services.documentSettings.update(T(), W.owner, { report: { showCover: false, showSummary: false } });
    const plain = pdfText((await R().downloadExport(T(), W.officer, (await R().exportReport(T(), W.officer, "payroll_cost_by_department", { format: "pdf", params })).id)).bytes);
    expect(plain).toContain("Page 1 of");
    expect(plain).not.toContain(`PHP ${t.g}`);
    await ctx.services.documentSettings.update(T(), W.owner, { report: { showCover: true, showSummary: true } });
  });

  it("no number card is made from a masked column (D263)", async () => {
    const ex = await R().exportReport(T(), W.mgr.principal, "employee_roster", { format: "pdf" });
    const text = pdfText((await R().downloadExport(T(), W.mgr.principal, ex.id)).bytes);
    expect(text).toContain("PEOPLE");
    const cols = [{ key: "name", type: "text" as const }, { key: "basic_rate", type: "money" as const }, { key: "days", type: "number" as const }];
    const rows = [{ name: "A", basic_rate: null, days: "1.50" }, { name: "B", basic_rate: null, days: "2" }];
    const cards = [{ label: "Pay", sum: "basic_rate" }, { label: "People", rows: true as const }, { label: "Days", sum: "days" }, { label: "Share", percent: ["days", "basic_rate"] as [string, string] }];
    expect(summarize(cards, cols, rows, ["basic_rate"])).toEqual([{ label: "People", value: "2" }, { label: "Days", value: "3.50" }]);
    expect(summarize([{ label: "Total", sum: "basic_rate" }], cols, [{ basic_rate: "1000000.10" }, { basic_rate: "0.20" }], [])).toEqual([{ label: "Total", value: "PHP 1,000,000.30" }]);
  });
});

describe("saved and scheduled reports", () => {
  let saved: string;
  it("saves a report by name, shares it with those who may run it, and runs it with the caller's own scope", async () => {
    saved = (await R().saveReport(T(), W.hr, { name: "Headcount by status", reportKey: "headcount", params: { groupBy: "status" }, shared: true })).id;
    await expect(R().saveReport(T(), W.hr, { name: "headcount BY status", reportKey: "headcount" })).rejects.toMatchObject({ status: 409 });
    await expect(R().saveReport(T(), W.hr, { name: "x", reportKey: "payroll_cost_by_department" })).rejects.toMatchObject({ status: 403 });
    await expect(R().saveReport(T(), W.hr, { name: "x", reportKey: "nope" })).rejects.toMatchObject({ status: 404 });
    expect((await R().listSaved(T(), W.mgr.principal)).items.map((x) => x.id)).toContain(saved);
    expect((await R().listSaved(T(), W.mgr.principal)).items.find((x) => x.id === saved)).toMatchObject({ mine: false });
    const asMgr = await R().runSaved(T(), W.mgr.principal, saved);
    const asHr = await R().runSaved(T(), W.hr, saved);
    expect(asMgr.rows.reduce((n, x) => n + Number(x["headcount"]), 0)).toBeLessThan(asHr.rows.reduce((n, x) => n + Number(x["headcount"]), 0)); // the manager's scope is the team
    await expect(R().deleteSaved(T(), W.mgr.principal, saved)).rejects.toMatchObject({ status: 404 }); // not theirs
    const priv = (await R().saveReport(T(), W.hr, { name: "Private", reportKey: "headcount" })).id;
    expect((await R().listSaved(T(), W.mgr.principal)).items.map((x) => x.id)).not.toContain(priv);
    await expect(R().runSaved(T(), W.mgr.principal, priv)).rejects.toMatchObject({ status: 404 });
  });

  it("scheduling needs report.manage, runs when due as the person who scheduled it, and moves on; a failing schedule says why and keeps going", async () => {
    await expect(R().schedule(T(), W.mgr.principal, { savedReportId: saved, frequency: "daily" })).rejects.toMatchObject({ status: 403 });
    await expect(R().schedule(T(), W.officer, { savedReportId: saved, frequency: "daily" })).rejects.toMatchObject({ status: 404 }); // not theirs
    const ok = await R().schedule(T(), W.hr, { savedReportId: saved, frequency: "daily" });
    const bad = (await R().saveReport(T(), W.hr, { name: "Broken range", reportKey: "turnover", params: { from: "2025-05-01", to: "2025-04-01" } })).id;
    const broken = await R().schedule(T(), W.hr, { savedReportId: bad, frequency: "weekly" });
    expect(new Date(ok.nextRunAt).getTime()).toBeGreaterThan(ctx.clock.now().getTime());
    expect(await R().runDue(T())).toEqual({ ran: 0, failed: 0 }); // not due yet
    ctx.clock.advance(2 * 86_400_000);
    expect(await R().runDue(T())).toEqual({ ran: 1, failed: 1 });
    const exports = (await R().listExports(T(), W.hr)).items.filter((x) => x.scheduleId === ok.id);
    expect(exports).toHaveLength(1);
    const items = (await R().listSchedules(T(), W.hr)).items;
    const a = items.find((x) => x.id === ok.id)!;
    const b = items.find((x) => x.id === broken.id)!;
    expect(a).toMatchObject({ lastError: null });
    expect(new Date(a.nextRunAt as string).getTime()).toBeGreaterThan(ctx.clock.now().getTime());
    expect(b.lastError).toMatch(/to must not be before from/);
    expect(await R().runDue(T())).toEqual({ ran: 0, failed: 0 }); // nothing runs twice
    await R().setScheduleActive(T(), W.hr, ok.id, false);
    ctx.clock.advance(3 * 86_400_000);
    expect((await R().runDue(T())).ran).toBe(0);
    await expect(R().setScheduleActive(T(), W.mgr.principal, ok.id, true)).rejects.toMatchObject({ status: 404 });
    // deleting the saved report switches its schedules off
    await R().deleteSaved(T(), W.hr, saved);
    expect((await R().listSchedules(T(), W.hr)).items.find((x) => x.id === ok.id)).toBeUndefined();
  });
});

describe("the dashboard", () => {
  it("gives every metric with its definition, and each figure agrees with the report it summarizes", async () => {
    const d = (await R().dashboard(T(), W.owner, {})) as any;
    const keys = d.metrics.map((m: any) => m.key);
    expect(keys).toEqual(["headcount", "active_employees", "attrition_rate", "avg_tenure", "absenteeism_rate", "leave_utilization", "payroll_cost_by_department"]);
    for (const m of d.metrics) {
      expect(m.definition.length).toBeGreaterThan(30);
      expect(m.label).toBeTruthy();
    }
    const headcount = (await R().run(T(), W.owner, "headcount", {})).rows.reduce((n, x) => n + Number(x["headcount"]), 0);
    expect(d.metrics.find((m: any) => m.key === "headcount").value).toBe(headcount);
    expect(d.metrics.find((m: any) => m.key === "attrition_rate").value).toMatch(/^\d+\.\d{2}$/);
    expect(d.metrics.find((m: any) => m.key === "avg_tenure").value).toMatch(/^\d+\.\d{2}$/);
  });

  it("filters by department, and shows only what the person may see: a manager has no payroll cost, and asking for it is refused", async () => {
    const d = (await R().dashboard(T(), W.owner, { department: ops, metrics: ["headcount", "avg_tenure"] })) as any;
    expect(d.metrics.find((m: any) => m.key === "headcount").value).toBe(2);
    expect(d.filters.department).toBe(ops);
    const m = (await R().dashboard(T(), W.mgr.principal, {})) as any;
    expect(m.metrics.map((x: any) => x.key)).not.toContain("payroll_cost_by_department");
    expect(m.metrics.find((x: any) => x.key === "headcount").value).toBeLessThan((await R().dashboard(T(), W.owner, {}) as any).metrics.find((x: any) => x.key === "headcount").value);
    await expect(R().dashboard(T(), W.mgr.principal, { metrics: ["payroll_cost_by_department"] })).rejects.toMatchObject({ status: 403 });
    await expect(R().dashboard(T(), W.owner, { metrics: ["nope"] })).rejects.toMatchObject({ status: 400 });
    await expect(R().dashboard(T(), W.owner, { department: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(R().dashboard(T(), W.owner, { from: "2025-06-01", to: "2025-05-01" })).rejects.toMatchObject({ status: 400 });
    await expect(R().dashboard(T(), W.emp.principal, {})).rejects.toMatchObject({ status: 403 });
  });

  it("the payroll cost metric totals gross and lists departments", async () => {
    const d = (await R().dashboard(T(), W.officer, { metrics: ["payroll_cost_by_department"], from: "2025-03-01", to: "2025-03-31" })) as any;
    const [t] = await q(`SELECT sum(gross)::float AS g FROM payroll_run_employee WHERE run_id = $1 AND status = 'computed'`, [runId]);
    const metric = d.metrics[0];
    expect(Number(metric.value)).toBeCloseTo(t.g, 2);
    expect(metric.breakdown.length).toBeGreaterThan(0);
  });

  it("results are cached for five minutes per person and filter, then worked out again", async () => {
    const a = (await R().dashboard(T(), W.hr, { metrics: ["headcount"] })) as any;
    const b = (await R().dashboard(T(), W.hr, { metrics: ["headcount"] })) as any;
    expect([a.cached, b.cached]).toEqual([false, true]);
    expect((await R().dashboard(T(), W.hr, { metrics: ["headcount"], department: ops }) as any).cached).toBe(false); // another filter
    expect((await R().dashboard(T(), W.officer, { metrics: ["headcount"] }) as any).cached).toBe(false); // another person
    ctx.clock.advance(5 * 60_000 + 1000);
    expect(((await R().dashboard(T(), W.hr, { metrics: ["headcount"] })) as any).cached).toBe(false);
  });
});
