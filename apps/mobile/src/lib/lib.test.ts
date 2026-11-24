// Unit tests for the pure parts of the mobile app. Run with `npm test` in apps/mobile (node's own test runner, no device needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, fromCentavos, isIsoDate, monthRange, pctChange, peso, pesoCompact, qs, statusLabel, sumMoney, toCentavos } from "./format.ts";
import { approver, can, isStaff, resolve, staffCan, type Me } from "./access.ts";
import { exceptionsOf, flagsOf, headcountSeries, pipelineIndex, runCode, summarise, teamDay, type Day } from "./ops.ts";
import { instanceOf, noticeLink } from "./notice.ts";

const me = (roles: string[], permissions: string[], isManager = false): Me => ({ userId: "u", email: null, displayName: null, roles, permissions, employee: null, isManager });
const day = (o: Partial<Day>): Day => ({ employeeId: "e", workDate: "2026-11-17", status: "present", dayType: "regular", restDay: false, scheduledMinutes: 480, workedMinutes: 480, lateMinutes: 0, undertimeMinutes: 0, otMinutesAvailable: 0, otMinutesApproved: 0, ndMinutes: 0, locked: false, ...o });

test("money is summed exactly in centavos", () => {
  assert.equal(sumMoney(["0.10", "0.20", "1000.005", "-0.30"]), "1000.00");
  assert.equal(toCentavos("-12.5"), -1250n);
  assert.equal(fromCentavos(5n), "0.05");
  assert.equal(peso("1234567.8"), "1,234,567.80");
  assert.equal(pesoCompact("514300.25"), "₱514.3k");
  assert.equal(pesoCompact("1250000"), "₱1.25M");
  assert.equal(pctChange("102.30", "100.00"), "+2.3%");
  assert.equal(pctChange("97.70", "100.00"), "-2.3%");
  assert.equal(pctChange("1", "0"), null);
});

test("dates and query strings", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(isIsoDate("2026-02-30"), false);
  assert.equal(isIsoDate("2026-11-17"), true);
  assert.deepEqual(monthRange("2024-02"), { from: "2024-02-01", to: "2024-02-29" });
  assert.equal(qs({ a: "x y", b: "", c: undefined, d: 0 }), "?a=x%20y&d=0");
  assert.equal(statusLabel("in_progress"), "In progress");
});

test("gates match the web app", () => {
  const employee = me(["employee"], ["leave.request", "employee.read", "payslip.read"]);
  const hr = me(["hr_admin"], ["employee.read", "leave.manage"]);
  assert.equal(isStaff(employee), false);
  assert.equal(staffCan("employee.read")(employee), false, "an employee's own-record read does not open the People screens");
  assert.equal(staffCan("employee.read")(hr), true);
  assert.equal(can("leave.request")(employee), true);
  assert.equal(approver(me(["manager"], [], true)), true);
  assert.equal(approver(employee), false);
});

test("a literal route wins over a parameter", () => {
  const defs = [{ pattern: "/people/:id" }, { pattern: "/people/new" }, { pattern: "/payroll/runs/:id/people/:eid" }];
  assert.equal(resolve(defs, "/people/new")!.def.pattern, "/people/new");
  assert.deepEqual(resolve(defs, "/people/abc")!.params, { id: "abc" });
  assert.deepEqual(resolve(defs, "/payroll/runs/r1/people/e%201")!.params, { id: "r1", eid: "e 1" });
  assert.equal(resolve(defs, "/nope"), null);
});

test("attendance flags, summary and exceptions", () => {
  const days = [day({ lateMinutes: 47 }), day({ status: "absent", workedMinutes: 0 }), day({ status: "leave", workedMinutes: 0 }), day({ status: "incomplete" }), day({ otMinutesAvailable: 180 }), day({})];
  assert.deepEqual(flagsOf(days[0]!), ["Late 47 min"]);
  assert.deepEqual(summarise(days), { present: 4, late: 1, onLeave: 1, absent: 1, incomplete: 1, flagged: 4 });
  const ex = exceptionsOf(days);
  assert.deepEqual(ex.map((e) => e.kind), ["ABSENT", "MISSING PUNCH", "LATE", "OVERTIME"]);
  assert.equal(ex[3]!.detail, "3h 00m not yet approved");
});

test("headcount by month from hire and separation dates", () => {
  const s = headcountSeries([{ dateHired: "2026-01-10" }, { dateHired: "2026-06-01", separatedOn: "2026-09-01" }, { dateHired: "2025-01-01" }, { dateHired: "2026-12-01", status: "pre_hire" }], "2026-11-17", 12);
  assert.equal(s.length, 12);
  assert.equal(s[0]!.month, "2025-12");
  assert.equal(s[0]!.label, "D");
  assert.deepEqual(s.map((x) => x.count), [1, 2, 2, 2, 2, 2, 3, 3, 3, 2, 2, 2]);
});

test("pipeline and run code", () => {
  assert.equal(pipelineIndex("computed"), 1);
  assert.equal(pipelineIndex("paid"), 4);
  assert.equal(pipelineIndex("voided"), -1);
  assert.equal(runCode("2026-11-01", "semi_monthly"), "PR-2026-21");
  assert.equal(runCode("2026-11-16", "semi_monthly"), "PR-2026-22");
  assert.equal(runCode("2026-11-01", "monthly"), "PR-2026-11");
});

test("a team member's day for the manager", () => {
  const p = (id: string, direction: string, t: string) => ({ id, direction, punchedAt: new Date(`2026-11-16T${t}:00+08:00`).toISOString() });
  assert.equal(teamDay([], true).state, "none");
  assert.equal(teamDay([p("1", "in", "08:05")], true).state, "in");
  assert.equal(teamDay([p("1", "in", "08:05")], false).state, "missing-out");
  const full = teamDay([p("4", "out", "17:10"), p("1", "in", "08:00"), p("2", "out", "12:00"), p("3", "in", "13:00")], true);
  assert.equal(full.state, "out");
  assert.deepEqual(full.punches.map((x) => x.id), ["1", "2", "3", "4"]);
  assert.equal(full.workedMin, 9 * 60 + 10);
  assert.equal(teamDay([p("1", "in", "08:00"), p("2", "out", "12:00"), p("3", "in", "13:00")], true).state, "in");
});

test("late arrivals per month and their days", async () => {
  const { addMonth, lateByMonth, lateRows } = await import("./ops.ts");
  const days = [{ workDate: "2026-11-03", lateMinutes: 12 }, { workDate: "2026-11-10", lateMinutes: 0 }, { workDate: "2026-11-17", lateMinutes: 25 }, { workDate: "2026-10-30", lateMinutes: 5 }];
  const at = (d: string, t: string) => new Date(`${d}T${t}:00+08:00`).toISOString();
  assert.deepEqual(lateRows(days, [{ direction: "in", punchedAt: at("2026-11-17", "08:25") }, { direction: "in", punchedAt: at("2026-11-17", "13:00") }], "2026-11"), [
    { date: "2026-11-17", minutes: 25, timeIn: at("2026-11-17", "08:25") },
    { date: "2026-11-03", minutes: 12, timeIn: null },
  ]);
  assert.deepEqual(lateByMonth(days, ["2026-10", "2026-11"]), [{ month: "2026-10", count: 1, minutes: 5 }, { month: "2026-11", count: 2, minutes: 37 }]);
  assert.equal(addMonth("2026-12", 1), "2027-01");
});

test("a notification opens what it is about, inside the app only (D301)", () => {
  const inst = "01a1ed31-b59d-741e-94c9-605c79cdbe43";
  assert.equal(noticeLink({ data: { details: { action: { path: `/approvals?instance=${inst}`, label: "Review" } } } }), `/approvals?instance=${inst}`);
  assert.equal(noticeLink({ data: { details: { action: { path: "/time", label: "View my time" } } } }), "/time");
  for (const path of ["https://evil.test/", "//evil.test/x", "javascript:alert(1)", "/\\evil.test"]) assert.equal(noticeLink({ data: { details: { action: { path, label: "x" } } } }), null);
  assert.equal(noticeLink({ templateKey: "workflow.task_assigned", data: { instanceId: inst, entityType: "leave_request" } }), `/approvals?instance=${inst}`);
  assert.equal(noticeLink({ templateKey: "workflow.approved", data: { entityType: "leave_request" } }), "/leave");
  assert.equal(noticeLink({ templateKey: "workflow.rejected", data: { entityType: "overtime_request" } }), "/time");
  assert.equal(noticeLink({ templateKey: "announcement.published", data: {} }), "/");
  assert.equal(noticeLink({}), null);
  assert.equal(instanceOf(`/approvals?instance=${inst}`), inst);
  assert.equal(instanceOf("/time"), null);
});
