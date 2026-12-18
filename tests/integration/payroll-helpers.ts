import type { Principal } from "@northgate/platform-identity";
import type { TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { principalOf } from "./hr-helpers";
import type { Person } from "./leave-helpers";

// A synthetic payroll world. Every rate, bracket and table here is made up for the tests and is NOT statutory:
// the engine takes all such figures from published rules, and the tests publish their own.

export interface PayrollWorld extends AttWorld {
  emp3: Person;
  owner: Principal;
  officer: Principal;
  approver: Principal;
  officer2: Principal;
  approver2: Principal;
  groupId: string;
  period: { start: string; end: string; pay: string };
  /** One principal holding both the officer's and the approver's grants (so separation of duties is what stops them). */
  both(officer: Principal, approver: Principal): Principal;
}

const rule = async (ctx: TestContext, W: AttWorld, key: string, ruleType: string, body: unknown): Promise<string> => {
  const set = await ctx.services.rules.createSet(W.T.tenantId, W.S.owner.principal, { key, ruleType, name: `${key} (synthetic test rule)` });
  const v = await ctx.services.rules.createVersion(W.T.tenantId, W.S.owner.principal, set.id, { effectiveFrom: "2020-01-01", body });
  await ctx.services.rules.publish(W.T.tenantId, W.S.approver.principal, v.id);
  return v.id;
};

export const RULES = {
  ot: "policy.pay_ot_ordinary",
  contrib: "policy.test_contribution",
  employer: "policy.test_employer_share",
  tax: "policy.test_tax",
} as const;

/** Publishes the four synthetic rules and creates the components that use them (and a monthly allowance). */
export async function publishPayRules(ctx: TestContext, W: AttWorld): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  ids["ot"] = await rule(ctx, W, RULES.ot, "overtime", {
    variables: [{ name: "hourly_rate", type: "number" }, { name: "ot_minutes_ordinary", type: "number" }],
    parameters: { mult: "1.5" },
    expression: "round(hourly_rate * param.mult * ot_minutes_ordinary / 60, 2)",
    examples: [{ inputs: { hourly_rate: 150, ot_minutes_ordinary: 90 }, expected: "337.5" }],
  });
  ids["contrib"] = await rule(ctx, W, RULES.contrib, "contribution_table", {
    variables: [{ name: "gross", type: "number" }],
    tables: { c: { type: "brackets", columns: ["amount"], rows: [{ from: "0", to: "10000", values: { amount: "100" } }, { from: "10000", values: { amount: "250" } }] } },
    expression: "lookup('c', gross)",
    examples: [{ inputs: { gross: 5000 }, expected: "100" }, { inputs: { gross: 12000 }, expected: "250" }],
  });
  ids["employer"] = await rule(ctx, W, RULES.employer, "contribution_table", {
    variables: [{ name: "gross", type: "number" }],
    parameters: { pct: "0.05" },
    expression: "round(gross * param.pct, 2)",
    examples: [{ inputs: { gross: 12712.5 }, expected: "635.63" }],
  });
  ids["tax"] = await rule(ctx, W, RULES.tax, "tax_table", {
    variables: [{ name: "taxable_income", type: "number" }],
    // a bracket table like the real withholding table: it starts at 0, so a negative amount has no bracket (the engine must never send one)
    tables: { t: { type: "brackets", columns: ["rate"], rows: [{ from: "0", values: { rate: "0.10" } }] } },
    expression: "round(taxable_income * lookup('t', taxable_income, 'rate'), 2)",
    examples: [{ inputs: { taxable_income: 12462.5 }, expected: "1246.25" }],
  });
  const P = ctx.services.payroll;
  const T = W.T.tenantId;
  const owner = W.S.owner.principal;
  await P.createComponent(T, owner, { code: "RICE", name: "Rice allowance", kind: "earning", source: "allowance", taxable: true, sortOrder: 5 });
  await P.createComponent(T, owner, { code: "OT", name: "Overtime pay", kind: "earning", source: "rule", ruleKey: RULES.ot, taxable: true, sortOrder: 10 });
  await P.createComponent(T, owner, { code: "CONTRIB", name: "Employee contribution", kind: "deduction", source: "rule", ruleKey: RULES.contrib, preTax: true, sortOrder: 10 });
  await P.createComponent(T, owner, { code: "ERSHARE", name: "Employer share", kind: "employer_contribution", source: "rule", ruleKey: RULES.employer, sortOrder: 10 });
  await P.createComponent(T, owner, { code: "WHT", name: "Withholding", kind: "tax", source: "rule", ruleKey: RULES.tax, sortOrder: 10 });
  return ids;
}

/**
 * Three people in one semi-monthly pay group, paid monthly, daily and hourly, with a week and a half of punches, for the
 * period 1 to 15 March 2025 (Mon 3 March is the first working day; 1, 2, 8, 9 and 15 March are rest days).
 */
export async function payrollWorld(ctx: TestContext, label = "pay", opts: { rules?: boolean; banks?: boolean } = {}): Promise<PayrollWorld> {
  const W = await attWorld(ctx, label);
  const T = W.T.tenantId;
  // the hourly person has government numbers on file (the others do not), so remittance and BIR data can be checked against a real read
  const emp3 = await W.person("employee", { managerEmployeeId: W.mgr.empId, sssNo: "33-1234567-8", philhealthNo: "12-345678901-2", pagibigNo: "1234-5678-9012", tin: "123-456-789" });
  const comp = (over: Record<string, unknown>) => ({ effectiveFrom: "2024-02-01", dailyRateFactor: 261, isMinimumWageEarner: false, reason: "Hire", ...over });
  const payroll = W.S.payroll.principal;
  await ctx.services.employees.setCompensation(T, payroll, W.emp.empId, comp({ payBasis: "monthly", basicRate: "26100", allowances: [{ component: "RICE", amount: "1500" }], ...(opts.banks ? { bankAccount: "1000200030001" } : {}) }));
  await ctx.services.employees.setCompensation(T, payroll, W.emp2.empId, comp({ payBasis: "daily", basicRate: "1200", ...(opts.banks ? { bankAccount: "4000500060002" } : {}) }));
  await ctx.services.employees.setCompensation(T, payroll, emp3.empId, comp({ payBasis: "hourly", basicRate: "150" }));

  const A = ctx.services.attendance;
  const shift = (await A.createShift(T, W.hr, { code: "DAY", name: "Day", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of [W.emp, W.emp2, emp3]) await A.assignShift(T, W.hr, p.empId, { shiftId: shift, effectiveFrom: "2025-01-01" });
  const normal = (d: string): Array<[string, string, "in" | "out"]> => [[d, "08:00", "in"], [d, "17:00", "out"]];
  await W.punches(W.emp, [
    ...normal("2025-03-03"), ["2025-03-04", "08:30", "in"], ["2025-03-04", "17:00", "out"], ...normal("2025-03-05"), ...normal("2025-03-07"),
    ["2025-03-10", "08:00", "in"], ["2025-03-10", "16:00", "out"], ["2025-03-11", "08:00", "in"], ["2025-03-11", "19:00", "out"],
    ...normal("2025-03-12"), ...normal("2025-03-13"), ...normal("2025-03-14"),
  ]);
  await W.punches(W.emp2, [...normal("2025-03-03"), ...normal("2025-03-04"), ...normal("2025-03-05")]);
  await W.punches(emp3, [...normal("2025-03-03"), ...normal("2025-03-04"), ["2025-03-05", "08:00", "in"], ["2025-03-05", "13:00", "out"]]);
  // 90 minutes of the overtime on 11 March were approved (the approval path itself is covered by the attendance tests)
  await ctx.admin.query(`INSERT INTO overtime_request (id, tenant_id, employee_id, work_date, minutes, status) VALUES (gen_random_uuid(), $1, $2, '2025-03-11', 90, 'approved')`, [T, W.emp.empId]);

  if (opts.rules !== false) await publishPayRules(ctx, W);

  const P = ctx.services.payroll;
  const groupId = (await P.createGroup(T, W.S.owner.principal, { code: "SEMI", name: "Semi-monthly", frequency: "semi_monthly", hoursPerDay: "8" })).id;
  for (const p of [W.emp, W.emp2, emp3]) await P.addMember(T, W.S.owner.principal, groupId, { employeeId: p.empId, effectiveFrom: "2025-01-01" });

  const mk = async (role: string) => principalOf(ctx, W.T, (await ctx.addUser(W.T, role)).userId);
  return {
    ...W,
    emp3,
    owner: W.S.owner.principal,
    officer: payroll,
    approver: W.S.approver.principal,
    officer2: await mk("payroll_officer"),
    approver2: await mk("payroll_approver"),
    groupId,
    period: { start: "2025-03-01", end: "2025-03-15", pay: "2025-03-20" },
    both: (o, a) => ({ ...o, roles: [...o.roles, ...a.roles], grants: [...o.grants, ...a.grants], fieldRules: [...o.fieldRules, ...a.fieldRules] }),
  };
}
