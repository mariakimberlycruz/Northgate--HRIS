import { describe, expect, it } from "vitest";
import { buildLoanSchedule, deferToKeepNetPositive, employedFraction, periodDays, periodsPerMonth, round2, workPay } from "./calc.js";

// Payroll arithmetic. Money is decimal.js throughout, never a float; lines are rounded half-up to 2 decimals.
// Every figure is a synthetic example worked out by hand; nothing here is statutory.

describe("rounding", () => {
  it("rounds half up to two decimals", () => {
    expect(round2("635.625").toFixed(2)).toBe("635.63");
    expect(round2("0.005").toFixed(2)).toBe("0.01");
    expect(round2("2.675").toFixed(2)).toBe("2.68"); // a float gets this wrong
    expect(round2("-1.005").toFixed(2)).toBe("-1.01");
    expect(round2("1200").toFixed(2)).toBe("1200.00");
  });
});

describe("periods", () => {
  it("counts days inclusive and periods per month from the pay frequency", () => {
    expect(periodDays("2025-03-01", "2025-03-15")).toBe(15);
    expect(periodDays("2025-03-16", "2025-03-31")).toBe(16);
    expect(periodsPerMonth("monthly")).toBe(1);
    expect(periodsPerMonth("semi_monthly")).toBe(2);
  });
  it("the fraction of a period a person was employed", () => {
    expect(employedFraction("2025-03-01", "2025-03-15", "2024-02-01", null).toFixed(4)).toBe("1.0000");
    expect(employedFraction("2025-03-01", "2025-03-15", "2025-03-08", null).toFixed(4)).toBe("0.5333"); // 8 of 15 days
    expect(employedFraction("2025-03-01", "2025-03-15", "2024-02-01", "2025-03-11").toFixed(4)).toBe("0.6667"); // the 11th is the first day not employed: 10 of 15
    expect(employedFraction("2025-03-01", "2025-03-15", "2025-03-20", null).toFixed(4)).toBe("0.0000");
    expect(employedFraction("2025-03-01", "2025-03-15", "2024-02-01", "2025-02-20").toFixed(4)).toBe("0.0000");
  });
});

describe("pay for the period by pay basis", () => {
  const common = { factor: 261, hoursPerDay: "8", periodsPerMonth: 2, fraction: "1", daysPresent: 0, daysLeave: 0, regularMinutes: 0 };
  it("monthly: half the month, with the day, hour and minute rates", () => {
    const r = workPay({ ...common, payBasis: "monthly", rate: "26100" });
    expect(r.basic.toFixed(2)).toBe("13050.00");
    expect(r.dailyRate.toFixed(4)).toBe("1200.0000"); // 26100 x 12 / 261
    expect(r.hourlyRate.toFixed(4)).toBe("150.0000");
    expect(r.minuteRate.toFixed(4)).toBe("2.5000");
  });
  it("monthly: a part period is pro-rated by calendar days employed", () => {
    expect(workPay({ ...common, payBasis: "monthly", rate: "26100", fraction: "0.5333333333" }).basic.toFixed(2)).toBe("6960.00");
  });
  it("monthly paid once a month", () => {
    expect(workPay({ ...common, payBasis: "monthly", rate: "26100", periodsPerMonth: 1 }).basic.toFixed(2)).toBe("26100.00");
  });
  it("daily: the rate for each day present or on leave", () => {
    const r = workPay({ ...common, payBasis: "daily", rate: "1200", daysPresent: 3, daysLeave: 1 });
    expect(r.basic.toFixed(2)).toBe("4800.00");
    expect(r.dailyRate.toFixed(4)).toBe("1200.0000");
    expect(r.hourlyRate.toFixed(4)).toBe("150.0000");
  });
  it("hourly: the rate for the regular hours worked, and a paid day of leave", () => {
    const r = workPay({ ...common, payBasis: "hourly", rate: "150", regularMinutes: 1200, daysLeave: 1 });
    expect(r.basic.toFixed(2)).toBe("4200.00"); // 20 h + 8 h of leave = 28 h x 150
    expect(r.dailyRate.toFixed(4)).toBe("1200.0000");
  });
});

describe("loan schedules", () => {
  it("equal installments without interest, the last absorbing the rounding", () => {
    const s = buildLoanSchedule({ principal: "1000", installments: 3, periodicRate: "0", firstDue: "2025-03-01" });
    expect(s.map((x) => x.amount.toFixed(2))).toEqual(["333.33", "333.33", "333.34"]);
    expect(s.map((x) => x.dueDate)).toEqual(["2025-03-01", "2025-04-01", "2025-05-01"]);
    expect(s.reduce((n, x) => n.plus(x.principalPart), round2(0)).toFixed(2)).toBe("1000.00");
    expect(s.every((x) => x.interestPart.isZero())).toBe(true);
  });
  it("with interest: a level payment, interest on the balance, the principal parts adding to the principal exactly", () => {
    const s = buildLoanSchedule({ principal: "12000", installments: 12, periodicRate: "0.01", firstDue: "2025-01-31" });
    expect(s[0]!.amount.toFixed(2)).toBe("1066.19"); // 12000 x 0.01 / (1 - 1.01^-12)
    expect(s[0]!.interestPart.toFixed(2)).toBe("120.00");
    expect(s[0]!.principalPart.toFixed(2)).toBe("946.19");
    expect(s.reduce((n, x) => n.plus(x.principalPart), round2(0)).toFixed(2)).toBe("12000.00");
    expect(s.every((x) => x.amount.toFixed(2) === x.principalPart.plus(x.interestPart).toFixed(2))).toBe(true);
    expect(s[11]!.amount.toFixed(2)).toBe("1066.14"); // the last one settles what is left (worked independently in whole cents)
    // due dates stay on the month end when the first is a 31st
    expect(s.slice(0, 3).map((x) => x.dueDate)).toEqual(["2025-01-31", "2025-02-28", "2025-03-31"]);
  });
  it("a single installment is the whole principal", () => {
    const s = buildLoanSchedule({ principal: "500", installments: 1, periodicRate: "0.02", firstDue: "2025-03-15" });
    expect(s).toHaveLength(1);
    expect(s[0]!.principalPart.toFixed(2)).toBe("500.00");
    expect(s[0]!.interestPart.toFixed(2)).toBe("10.00");
  });
});

describe("keeping net pay above zero", () => {
  const d = (id: string, amount: string, priority: number, deferrable = true) => ({ id, amount: round2(amount), priority, deferrable });
  it("leaves everything alone when net is positive", () => {
    const r = deferToKeepNetPositive(round2("1000"), [d("a", "300", 10), d("b", "200", 20)]);
    expect(r.deferred).toEqual([]);
    expect(r.net.toFixed(2)).toBe("500.00");
    expect(r.negative).toBe(false);
  });
  it("defers the highest-numbered deductions first, whole, until net is not negative", () => {
    const r = deferToKeepNetPositive(round2("1000"), [d("loan-a", "600", 10), d("loan-b", "500", 20), d("loan-c", "400", 30)]);
    // 1000 - 1500 = -500: defer c (30) -> -100, defer b (20) -> 400
    expect(r.deferred.map((x) => x.id)).toEqual(["loan-c", "loan-b"]);
    expect(r.net.toFixed(2)).toBe("400.00");
    expect(r.negative).toBe(false);
  });
  it("a deduction that cannot be deferred stays, and net may still end negative", () => {
    const r = deferToKeepNetPositive(round2("100"), [d("tax", "300", 1, false), d("loan", "50", 20)]);
    expect(r.deferred.map((x) => x.id)).toEqual(["loan"]);
    expect(r.net.toFixed(2)).toBe("-200.00");
    expect(r.negative).toBe(true);
  });
  it("exactly zero is allowed", () => {
    const r = deferToKeepNetPositive(round2("500"), [d("a", "500", 10)]);
    expect(r.deferred).toEqual([]);
    expect(r.net.toFixed(2)).toBe("0.00");
  });
});
