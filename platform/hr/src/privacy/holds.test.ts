import { describe, expect, it } from "vitest";
import { addPeriod, evaluateHolds, type HoldFacts, type HoldPeriods } from "./holds.js";

// The legal-retention check behind an erasure request. The periods are inputs (a company's retention policy), never constants here.
const periods: HoldPeriods = {
  employee: { value: 5, unit: "years" },
  payroll: { value: 10, unit: "years" },
  attendance: { value: 5, unit: "years" },
  audit: { value: 7, unit: "years" },
};
const facts = (over: Partial<HoldFacts> = {}): HoldFacts => ({ status: "separated", separatedOn: "2010-06-30", lastPayrollPeriodEnd: null, lastAttendanceDate: null, hasAuditHistory: true, ...over });
const kinds = (r: ReturnType<typeof evaluateHolds>) => r.holds.map((h) => h.kind);

describe("dates", () => {
  it("adds days, months and years to a calendar date, ending a month on its last day when needed", () => {
    expect(addPeriod("2020-01-31", { value: 1, unit: "months" })).toBe("2020-02-29");
    expect(addPeriod("2024-02-29", { value: 1, unit: "years" })).toBe("2025-02-28");
    expect(addPeriod("2026-01-01", { value: 90, unit: "days" })).toBe("2026-04-01");
    expect(addPeriod("2026-11-12", { value: 5, unit: "years" })).toBe("2031-11-12");
  });
});

describe("holds", () => {
  it("someone separated long ago with no payroll or attendance in their periods has only the audit history, which does not block", () => {
    const r = evaluateHolds(facts(), periods, "2026-11-12");
    expect(kinds(r)).toEqual(["audit_log"]);
    expect(r.blocking).toBe(false);
    expect(r.holds[0]!.blocking).toBe(false);
  });

  it("someone still employed (or never separated) is held for as long as the employment lasts", () => {
    for (const status of ["active", "on_leave", "pre_hire"]) {
      const r = evaluateHolds(facts({ status, separatedOn: null }), periods, "2026-11-12");
      expect(kinds(r), status).toContain("employee_record");
      expect(r.blocking).toBe(true);
      expect(r.holds.find((h) => h.kind === "employee_record")).toMatchObject({ blocking: true, until: null });
    }
  });

  it("separation plus the employee-record period must have passed: the day before is held, the day after is not", () => {
    expect(evaluateHolds(facts({ separatedOn: "2021-11-13" }), periods, "2026-11-12").holds.find((h) => h.kind === "employee_record")).toMatchObject({ until: "2026-11-13", blocking: true });
    expect(kinds(evaluateHolds(facts({ separatedOn: "2021-11-11" }), periods, "2026-11-12"))).not.toContain("employee_record");
  });

  it("payroll within its period blocks until the period after the last locked payroll ends", () => {
    const r = evaluateHolds(facts({ lastPayrollPeriodEnd: "2019-12-31" }), periods, "2026-11-12");
    expect(r.blocking).toBe(true);
    expect(r.holds.find((h) => h.kind === "payroll")).toMatchObject({ until: "2029-12-31", blocking: true });
    expect(kinds(evaluateHolds(facts({ lastPayrollPeriodEnd: "2015-12-31" }), periods, "2026-11-12"))).not.toContain("payroll");
  });

  it("time and attendance within their period block too", () => {
    const r = evaluateHolds(facts({ lastAttendanceDate: "2024-03-01" }), periods, "2026-11-12");
    expect(r.holds.find((h) => h.kind === "time_attendance")).toMatchObject({ until: "2029-03-01", blocking: true });
  });

  it("the audit log is always named as kept (it holds ids and field names, no values), and each hold says why in words", () => {
    const r = evaluateHolds(facts({ status: "active", separatedOn: null, lastPayrollPeriodEnd: "2026-10-31", lastAttendanceDate: "2026-11-10" }), periods, "2026-11-12");
    expect(kinds(r)).toEqual(["employee_record", "payroll", "time_attendance", "audit_log"]);
    for (const h of r.holds) expect(h.reason.length).toBeGreaterThan(20);
    expect(evaluateHolds(facts({ hasAuditHistory: false }), periods, "2026-11-12").holds).toEqual([]);
  });

  it("a company that has not set an employee-record period (none) holds the record, because nothing says it may go", () => {
    const r = evaluateHolds(facts(), { ...periods, employee: null }, "2026-11-12");
    expect(r.holds.find((h) => h.kind === "employee_record")).toMatchObject({ blocking: true });
  });
});
