import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { createSecrets, createStorageFromSettings, kmsOptionsFromEnv, type StorageAdapter } from "@northgate/platform-adapters";
import type { Principal } from "@northgate/platform-identity";
import { loadConfig } from "@northgate/validation";
import { OutboxService } from "@northgate/platform-jobs";
import { sampleTemplateDocx } from "@northgate/platform-documents";
import { buildServices, type Services } from "./compose.js";

/**
 * THE DEMO COMPANY (decision D165). One fake company, "Acme Demo Corporation", with fake people, for a walkthrough on a developer or demo machine.
 *
 *   ROLE=demo node dist/demo.js seed      creates it and prints the sign-in details (once)
 *   ROLE=demo node dist/demo.js cleanup   removes it, every row and every stored file, as if it had never been made
 *   ROLE=demo node dist/demo.js hr-desk   adds only the HR manager's desk (seedHrDesk) to a demo company seeded before it existed
 *
 * Everything in it is made up: names, numbers, salaries, bank accounts, government numbers. No statutory figure is typed in here; the statutory
 * rules come from the Country Pack manifest, as data, marked "unverified" (BRS A8): the figures it produces are for demonstration only.
 * Both commands refuse to run unless DEMO_ALLOWED=1 is set, so they cannot be started by accident, and the seed will not run twice (clean up first).
 */
export const DEMO_SLUG = "acme-demo";
export const DEMO_PLATFORM_SLUG = "acme-demo-platform";
const DOMAIN = "acme-demo.test";

export interface DemoAccount {
  role: string;
  name: string;
  email: string;
}
export interface DemoSummary {
  company: string;
  platform: string;
  password: string;
  accounts: DemoAccount[];
  employees: number;
  payPeriod: { start: string; end: string; pay: string };
  pendingLeave: { employee: string; start: string; end: string };
  /** The month of time, leave and approval scenarios (see seedMonth), and the finished pay run that gives everyone a payslip. */
  month: { from: string; to: string; scenarios: string[] };
  samplePayRuns: { runs: Array<{ start: string; end: string; pay: string }>; payslips: number };
  /** The made-up government numbers given to each person, printed once with the sign-ins. They belong to nobody. */
  people: Array<{ name: string; employeeNo: string; email: string; department: string; position: string; type: string; sssNo: string; philhealthNo: string; pagibigNo: string; tin: string }>;
}

interface Person {
  first: string;
  last: string;
  sex: "M" | "F";
  dept: string;
  position: string;
  type: "regular" | "probationary" | "contractual";
  hired: string;
  birth: string;
  basis: "monthly" | "daily" | "hourly";
  rate: string;
  role?: string;
  manager?: boolean;
  allowance?: string;
  shift?: "DAY" | "MID";
}

const DEPTS = [
  ["HR", "Human Resources"],
  ["FIN", "Finance and Payroll"],
  ["OPS", "Operations"],
  ["SAL", "Sales"],
] as const;

// Fake people. Role means a sign-in account with that role; the rest have none (they can be given one from the Users screen).
const PEOPLE: Person[] = [
  { first: "Liza", last: "Ramos", sex: "F", dept: "HR", position: "HR Manager", type: "regular", hired: "2022-03-01", birth: "1988-07-14", basis: "monthly", rate: "48000", role: "hr_admin" },
  { first: "Paolo", last: "Cruz", sex: "M", dept: "FIN", position: "Payroll Officer", type: "regular", hired: "2022-06-15", birth: "1990-02-09", basis: "monthly", rate: "42000", role: "payroll_officer" },
  { first: "Grace", last: "Villanueva", sex: "F", dept: "FIN", position: "Finance Manager", type: "regular", hired: "2021-01-04", birth: "1985-11-23", basis: "monthly", rate: "65000", role: "payroll_approver" },
  { first: "Ben", last: "Aquino", sex: "M", dept: "OPS", position: "Operations Manager", type: "regular", hired: "2021-08-02", birth: "1986-05-30", basis: "monthly", rate: "62000", role: "manager", manager: true },
  { first: "Rina", last: "Bautista", sex: "F", dept: "HR", position: "Data Protection Officer", type: "regular", hired: "2023-02-01", birth: "1991-09-17", basis: "monthly", rate: "46000", role: "data_protection_officer" },
  { first: "Ana", last: "Reyes", sex: "F", dept: "OPS", position: "Operations Associate", type: "regular", hired: "2023-05-08", birth: "1995-03-04", basis: "monthly", rate: "28000", role: "employee", allowance: "1500" },
  { first: "Jun", last: "Dela Cruz", sex: "M", dept: "OPS", position: "Operations Associate", type: "regular", hired: "2023-09-11", birth: "1993-12-01", basis: "monthly", rate: "26100", role: "employee", allowance: "1500" },
  { first: "Mia", last: "Flores", sex: "F", dept: "SAL", position: "Sales Associate", type: "probationary", hired: "2026-06-01", birth: "1999-08-21", basis: "monthly", rate: "24000", role: "employee" },
  { first: "Carlo", last: "Navarro", sex: "M", dept: "SAL", position: "Account Executive", type: "regular", hired: "2022-10-17", birth: "1992-04-12", basis: "monthly", rate: "35000", allowance: "2000" },
  { first: "Tessa", last: "Lim", sex: "F", dept: "SAL", position: "Account Executive", type: "regular", hired: "2024-01-15", birth: "1994-06-27", basis: "monthly", rate: "33000", allowance: "2000" },
  { first: "Ramon", last: "Garcia", sex: "M", dept: "OPS", position: "Warehouse Clerk", type: "regular", hired: "2024-04-01", birth: "1989-01-19", basis: "daily", rate: "700" },
  { first: "Dolores", last: "Pascual", sex: "F", dept: "OPS", position: "Packer", type: "contractual", hired: "2025-02-03", birth: "1997-10-05", basis: "daily", rate: "680" },
  { first: "Nico", last: "Tan", sex: "M", dept: "FIN", position: "Accounting Assistant", type: "regular", hired: "2024-09-02", birth: "1996-02-28", basis: "hourly", rate: "140" },
  { first: "Joy", last: "Mercado", sex: "F", dept: "HR", position: "HR Assistant", type: "regular", hired: "2025-05-05", birth: "1998-12-12", basis: "monthly", rate: "25000" },
  // the IT person who sets up the time clocks (D327): signs in, sees only Biometric devices besides their own work
  { first: "Marco", last: "Dizon", sex: "M", dept: "OPS", position: "IT Support", type: "regular", hired: "2024-02-05", birth: "1992-08-08", basis: "monthly", rate: "38000", role: "it_device_admin" },
];

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number): string => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
const weekday = (s: string): number => new Date(`${s}T00:00:00Z`).getUTCDay();
const stamp = (date: string, time: string): string => `${date}T${time}:00+08:00`;
const digits = (n: number, len: number): string => String(n).padStart(len, "0");

/** Fake government numbers: the right number of digits and nothing else. They belong to nobody. */
const fakeIds = (n: number) => ({
  sssNo: `00-${digits(1000 + n, 7)}-${n % 10}`,
  philhealthNo: `00-${digits(2000 + n, 9)}-${n % 10}`,
  pagibigNo: `0000-${digits(3000 + n, 4)}-${digits(n, 4)}`,
  tin: `000-000-${digits(n, 3)}`,
});

export function loadPackManifest(): unknown {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env["COUNTRY_PACK_DIR"] ? join(process.env["COUNTRY_PACK_DIR"], "ph", "v1", "manifest.json") : "",
    join(here, "..", "..", "..", "platform", "country-packs", "ph", "v1", "manifest.json"),
    "/srv/country-packs/ph/v1/manifest.json",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`The Country Pack manifest was not found (looked in ${candidates.join(", ")}). Set COUNTRY_PACK_DIR.`);
  return JSON.parse(readFileSync(found, "utf8"));
}

export function newDemoPassword(): string {
  return `Demo-${randomBytes(9).toString("base64url")}-1a`;
}

/** The half month the walkthrough runs: the latest one that has ended (1-15 or 16-end of month, Manila), so its punches are all in the past. */
export function demoPeriod(now: Date): { start: string; end: string; pay: string } {
  const today = manilaToday(now);
  const [start, end] = Number(today.slice(8)) > 15 ? [`${today.slice(0, 8)}01`, `${today.slice(0, 8)}15`] : halfBefore(`${today.slice(0, 8)}01`);
  return { start, end, pay: addDays(end, 5) };
}
/** The half month that ends the day before `start` (which is the 1st or the 16th). */
const halfBefore = (start: string): [string, string] => {
  const end = addDays(start, -1);
  return [Number(end.slice(8)) === 15 ? `${end.slice(0, 8)}01` : `${end.slice(0, 8)}16`, end];
};

export async function seedDemo(services: Services, o: { manifest: unknown; password?: string }): Promise<DemoSummary> {
  const password = o.password ?? newDemoPassword();
  const now = services.clock.now();
  const today = iso(now);
  const exists = await services.tenants.resolveBySlug(DEMO_SLUG);
  if (exists) throw new Error(`The demo company already exists. Remove it first: ROLE=demo node dist/demo.js cleanup`);
  if (await services.tenants.resolveBySlug(DEMO_PLATFORM_SLUG)) throw new Error("The demo platform company already exists. Remove it first (cleanup).");

  const loginOf = async (tenantId: string, email: string): Promise<string> => {
    const rows = await services.db.withTenant(tenantId, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email]));
    if (rows.length === 0) throw new Error(`no such user ${email}`);
    return rows[0]!["id"] as string;
  };
  const principal = async (tenantId: string, email: string): Promise<Principal> => services.access.loadPrincipal(tenantId, await loginOf(tenantId, email));
  const activate = async (slug: string, token: string) => services.auth.activate({ tenantSlug: slug, token, password });

  // ---- the platform (only to publish the Country Pack: two people are needed, and a third to verify it) ----
  const plat = await services.provisioning.bootstrapPlatform({ slug: DEMO_PLATFORM_SLUG, adminEmail: `root1@${DOMAIN}`, adminName: "Demo Platform Admin One", demo: true });
  await activate(DEMO_PLATFORM_SLUG, plat.inviteToken);
  const extra: DemoAccount[] = [{ role: "platform_super_admin", name: "Demo Platform Admin One", email: `root1@${DOMAIN}` }];
  for (const [prefix, role, name] of [["root2", "platform_super_admin", "Demo Platform Admin Two"], ["specialist", "payroll_specialist", "Demo Payroll Specialist"], ["support", "platform_support", "Demo Support Engineer"]] as const) {
    const inv = await services.users.inviteDirect(plat.tenantId, { email: `${prefix}@${DOMAIN}`, displayName: name, roleKeys: [role] });
    await activate(DEMO_PLATFORM_SLUG, inv.inviteToken);
    extra.push({ role, name, email: `${prefix}@${DOMAIN}` });
  }
  const root1 = await principal(plat.tenantId, `root1@${DOMAIN}`);
  const root2 = await principal(plat.tenantId, `root2@${DOMAIN}`);

  // ---- the company and its sign-ins ----
  const company = await services.provisioning.provisionTenant({ name: "Acme Demo Corporation", slug: DEMO_SLUG, seatLimit: 50, ownerEmail: `owner@${DOMAIN}`, ownerName: "Olivia Santos", demo: true });
  const T = company.tenantId;
  await activate(DEMO_SLUG, company.inviteToken);
  const owner = await principal(T, `owner@${DOMAIN}`);
  const accounts: DemoAccount[] = [{ role: "owner", name: "Olivia Santos", email: `owner@${DOMAIN}` }];
  const emailOf = (p: Person) => `${p.first}.${p.last}`.toLowerCase().replace(/\s+/g, "") + `@${DOMAIN}`;
  for (const p of PEOPLE.filter((x) => x.role)) {
    const inv = await services.users.inviteDirect(T, { email: emailOf(p), displayName: `${p.first} ${p.last}`, roleKeys: [p.role!] });
    await activate(DEMO_SLUG, inv.inviteToken);
    accounts.push({ role: p.role!, name: `${p.first} ${p.last}`, email: emailOf(p) });
  }
  const hr = await principal(T, emailOf(PEOPLE[0]!));
  const officer = await principal(T, emailOf(PEOPLE[1]!));
  const dpo = await principal(T, emailOf(PEOPLE[4]!));

  // ---- the organisation and the people ----
  const dept: Record<string, string> = {};
  for (const [code, name] of DEPTS) dept[code] = (await services.org.create(T, hr, "department", { code, name }))["id"] as string;
  const position: Record<string, string> = {};
  for (const title of [...new Set(PEOPLE.map((p) => p.position))]) {
    const code = title.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 15);
    position[title] = (await services.org.create(T, hr, "position", { code, title }))["id"] as string;
  }
  const empId: Record<string, string> = {};
  const idsOf: Record<string, ReturnType<typeof fakeIds>> = {};
  let managerId: string | undefined;
  const ordered = [...PEOPLE.filter((p) => p.manager), ...PEOPLE.filter((p) => !p.manager)];
  let n = 0;
  for (const p of ordered) {
    n++;
    idsOf[emailOf(p)] = fakeIds(n);
    const userId = p.role ? await loginOf(T, emailOf(p)) : undefined;
    const e = await services.employees.create(T, hr, {
      firstName: p.first,
      lastName: p.last,
      birthDate: p.birth,
      sex: p.sex,
      emailWork: emailOf(p),
      dateHired: p.hired,
      employmentType: p.type,
      departmentId: dept[p.dept],
      positionId: position[p.position],
      ...fakeIds(n),
      ...(userId ? { userId } : {}),
      ...(managerId && p.dept === "OPS" ? { managerEmployeeId: managerId } : {}),
    });
    empId[emailOf(p)] = e["id"] as string;
    if (p.manager) managerId = e["id"] as string;
  }
  for (const p of PEOPLE) {
    await services.employees.setCompensation(T, officer, empId[emailOf(p)]!, {
      effectiveFrom: p.hired,
      payBasis: p.basis,
      basicRate: p.rate,
      dailyRateFactor: 261,
      isMinimumWageEarner: false,
      reason: "Hire (demo data)",
      bankAccount: `9${digits(Object.keys(empId).indexOf(emailOf(p)) + 1, 12)}`,
      ...(p.allowance ? { allowances: [{ component: "RICE", amount: p.allowance }] } : {}),
    });
  }

  // ---- the Country Pack, installed by one platform admin and published by the other (rules stay "unverified") ----
  await services.countryPacks.install(T, root1, o.manifest);
  await services.countryPacks.publish(T, root2, "ph", "v1");

  // ---- payroll setup: one semi-monthly group and the components that run the pack's rules ----
  const P = services.payroll;
  const c = (x: Record<string, unknown>) => P.createComponent(T, owner, x);
  await c({ code: "RICE", name: "Rice allowance", kind: "earning", source: "allowance", taxable: true, sortOrder: 5 });
  // approved overtime and night hours, paid by the pack's own rules (unverified data, not figures typed in here)
  await c({ code: "OT", name: "Overtime pay", kind: "earning", source: "rule", ruleKey: "ph.overtime_pay", taxable: true, sortOrder: 6 });
  await c({ code: "ND", name: "Night differential", kind: "earning", source: "rule", ruleKey: "ph.night_differential", taxable: true, sortOrder: 7 });
  await c({ code: "SSS_EE", name: "SSS employee", kind: "deduction", source: "rule", ruleKey: "ph.sss_employee", preTax: true, monthlyBasis: "split", remitAgency: "sss", remitPart: "employee", sortOrder: 10 });
  await c({ code: "SSS_ER", name: "SSS employer", kind: "employer_contribution", source: "rule", ruleKey: "ph.sss_employer", monthlyBasis: "split", remitAgency: "sss", remitPart: "employer", sortOrder: 10 });
  await c({ code: "SSS_EC", name: "SSS EC", kind: "employer_contribution", source: "rule", ruleKey: "ph.sss_ec", monthlyBasis: "split", remitAgency: "sss", remitPart: "ec", sortOrder: 11 });
  await c({ code: "PHIC_EE", name: "PhilHealth employee", kind: "deduction", source: "rule", ruleKey: "ph.philhealth_employee", preTax: true, monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employee", sortOrder: 11 });
  await c({ code: "PHIC_ER", name: "PhilHealth employer", kind: "employer_contribution", source: "rule", ruleKey: "ph.philhealth_employer", monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employer", sortOrder: 12 });
  await c({ code: "WHT", name: "Withholding tax", kind: "tax", source: "rule", ruleKey: "ph.bir_withholding_semi_monthly", applyWhen: "not_year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 10 });
  await c({ code: "WHT_YE", name: "Year-end tax adjustment", kind: "tax", source: "rule", ruleKey: "ph.bir_year_end_adjustment", applyWhen: "year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 11 });
  const group = (await P.createGroup(T, owner, { code: "SEMI", name: "Semi-monthly", frequency: "semi_monthly", hoursPerDay: "8" })).id;
  for (const p of PEOPLE) await P.addMember(T, owner, group, { employeeId: empId[emailOf(p)]!, effectiveFrom: p.hired });

  // ---- time and attendance: a day shift for everyone, and punches from the sample pay period up to yesterday ----
  const period = demoPeriod(now);
  const samples = samplePeriods(period.start, SAMPLE_RUNS);
  const todayPh = manilaToday(now);
  const month = { from: addDays(todayPh, -SCENARIO_DAYS), to: addDays(todayPh, -1) };
  const scripted = new Set<string>(SCRIPTED.map((x) => x.first));
  const A = services.attendance;
  await A.setupWorkflows(T, hr);
  const shift = (await A.createShift(T, hr, { code: "DAY", name: "Day shift", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of PEOPLE) await A.assignShift(T, hr, empId[emailOf(p)]!, { shiftId: shift, effectiveFrom: p.hired > "2026-01-01" ? p.hired : "2026-01-01" });
  const rows: Array<{ employeeNo: string; punchedAt: string; direction: "in" | "out" }> = [];
  const numbers = await services.db.withTenant(T, (tx) => tx.query(`SELECT id, employee_no FROM employee`));
  const noOf = new Map(numbers.map((r) => [r["id"] as string, r["employee_no"] as string]));
  PEOPLE.forEach((p, i) => {
    const no = noOf.get(empId[emailOf(p)]!)!;
    for (let d = samples[0]!.start; d <= month.to; d = addDays(d, 1)) {
      if (weekday(d) === 0 || weekday(d) === 6 || d < p.hired) continue;
      if (scripted.has(p.first) && d >= month.from) continue; // their last three months are written scenario by scenario below
      const r = routineDay(d, i);
      if (!r) continue; // absent
      rows.push({ employeeNo: no, punchedAt: stamp(d, r[0]), direction: "in" });
      rows.push({ employeeNo: no, punchedAt: stamp(d, r[1]), direction: "out" });
    }
  });
  const imported = await A.importPunches(T, hr, { rows });
  if (imported.errors.length > 0) throw new Error(`demo punches failed: ${JSON.stringify(imported.errors.slice(0, 3))}`);

  // ---- leave: two types with company-chosen (not statutory) amounts, and one request waiting for the manager ----
  const L = services.leave;
  await L.setupWorkflow(T, hr);
  const vl = (await L.createType(T, hr, { code: "VL", name: "Vacation leave", dayCount: "working", allowHalfDay: true })).id;
  const sl = (await L.createType(T, hr, { code: "SL", name: "Sick leave", dayCount: "working", allowHalfDay: true })).id;
  await L.createPolicy(T, hr, { leaveTypeId: vl, name: "Vacation (demo policy)", schedule: "front_loaded", daysPerPeriod: "10", accrueFrom: "2026-01-01", carryOverMaxDays: "5" });
  await L.createPolicy(T, hr, { leaveTypeId: sl, name: "Sick (demo policy)", schedule: "front_loaded", daysPerPeriod: "7", accrueFrom: "2026-01-01" });
  await L.runDaily(T, today);

  // ---- the calendar (D228): made-up sample holidays, never an official proclamation (HR enters the real ones). Dated past the leave
  // requests and the pay period seeded here so no demo figure moves; the one this month is a special working day, which leave and pay
  // treat as an ordinary day. A few people have birthday greetings switched on, so birthdays show too. ----
  const weekdayFrom = (d: string) => {
    while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
    return d;
  };
  const sample = "Demo data: made up, not an official proclamation";
  // tomorrow, so the calendar shows one straight away (a special working day: leave and pay treat it as an ordinary day)
  await L.addHoliday(T, hr, { date: addDays(todayPh, 1), name: "Sample: company founding day", dayType: "special_working", source: sample });
  await L.addHoliday(T, hr, { date: weekdayFrom(addDays(todayPh, 40)), name: "Sample: regular holiday", dayType: "regular_holiday", source: sample });
  await L.addHoliday(T, hr, { date: weekdayFrom(addDays(todayPh, 55)), name: "Sample: special non-working day", dayType: "special_nonworking", source: sample });
  const celebrants = PEOPLE.filter((p) => ["Grace", "Jun", "Joy", "Ramon", "Ana"].includes(p.first)).map((p) => empId[emailOf(p)]!);
  await services.db.withTenant(T, (tx) => tx.query(`UPDATE employee SET celebrate_birthday = true, celebrate_birthday_at = $2 WHERE id = ANY($1::uuid[])`, [celebrants, now]));
  // Jun's birthday is moved to the day the demo is seeded, so a birthday shows today (a leap year of birth, so 29 February works too)
  const jun = PEOPLE.find((p) => p.first === "Jun")!;
  await services.db.withTenant(T, (tx) => tx.query(`UPDATE employee SET birth_date = $2::date WHERE id = $1`, [empId[emailOf(jun)], `1992-${todayPh.slice(5)}`]));

  const ana = PEOPLE.find((p) => p.first === "Ana")!;
  let start = addDays(todayPh, 14);
  while (weekday(start) !== 1) start = addDays(start, 1);
  const end = addDays(start, 1);
  await L.request(T, await principal(T, emailOf(ana)), { leaveTypeId: vl, startDate: start, endDate: end, reason: "Family trip (demo data)" });

  // ---- three months of every time, leave and approval scenario for Ana and Jun, and offset as a leave type (D174) ----
  const scenarios = await seedMonth(services, {
    T, hr, month, today: todayPh, now, noOf, empId, emailOf, principal,
    leaveTypes: { vl, sl }, payEnd: period.end,
  });

  // ---- the HR manager's desk: a team, requests waiting for her, and a full day of attendance today ----
  scenarios.push(...(await seedHrDesk(services, T, now)));

  // ---- certificates the company offers, with documents to attach and its own Word format (D284, D286) ----
  scenarios.push(...(await seedCertificates(services, T)));

  // ---- payroll test data: company pay items, recurring items and loans, so the sample runs show more than salary and contributions ----
  const extras = await seedPayrollExtras(services, { T, officer, owner, samples, period, idOf: (first) => empId[emailOf(PEOPLE.find((p) => p.first === first)!)]! });

  // ---- three months of finished pay runs before the walkthrough's, oldest first, so everyone has six payslips ----
  const approverP = await principal(T, emailOf(PEOPLE[2]!));
  let payslips = 0;
  let lastSampleRun = "";
  for (const [i, sample] of samples.entries()) {
    const run = await P.createRun(T, officer, { payGroupId: group, periodStart: sample.start, periodEnd: sample.end, payDate: sample.pay });
    const r = await P.compute(T, officer, run.id, {});
    if (r.errors > 0) throw new Error(`demo pay run ${sample.start} to ${sample.end} had ${r.errors} errors`);
    await P.review(T, officer, run.id, { comment: "Sample run (demo data)" });
    await P.approve(T, approverP, run.id);
    await P.lock(T, approverP, run.id);
    const slips = await services.payrollOutputs.generatePayslips(T, officer, run.id);
    payslips += slips.generated + slips.unchanged;
    await P.markPaid(T, approverP, run.id, { paymentReference: `DEMO-SAMPLE-PAYMENT-${i + 1}` });
    lastSampleRun = run.id;
  }
  // one-off adjustments waiting for the walkthrough's run (they are picked up when it is computed)
  await seedPendingAdjustments(services, { ...extras, lastSampleRun, period });

  // ---- privacy: an access request waiting for the data protection officer ----
  await services.privacy.requests.create(T, dpo, { employeeId: empId[emailOf(PEOPLE.find((p) => p.first === "Jun")!)]!, requestType: "access", channel: "email", details: "Asked for a copy of the data held about them (demo data)." });

  const people = ordered.map((p) => ({
    name: `${p.first} ${p.last}`, employeeNo: noOf.get(empId[emailOf(p)]!)!, email: emailOf(p), department: DEPTS.find(([c]) => c === p.dept)![1], position: p.position, type: p.type, ...idsOf[emailOf(p)]!,
  }));
  return {
    company: DEMO_SLUG, platform: DEMO_PLATFORM_SLUG, password, accounts: [...accounts, ...extra], employees: PEOPLE.length, payPeriod: period, pendingLeave: { employee: "Ana Reyes", start, end },
    month: { ...month, scenarios }, samplePayRuns: { runs: samples, payslips }, people,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Three months of scenarios (D175). Ana Reyes and Jun Dela Cruz (both report to Ben Aquino) get the last 90 days, in three 30-day blocks, so every
// screen has something to show: on time, late, undertime, overtime (approved, waiting, rejected, cancelled), an absence with and without
// leave, a missing time out fixed by a correction (approved and waiting), a missing time in, a half day, a rest-day shift, a late-night
// shift, vacation and sick leave, offset (a leave type, D174) used and waiting, and leave rejected and cancelled. Everything made up.
// ---------------------------------------------------------------------------------------------------------------------------------------

/** An ordinary day for the person at `i` in PEOPLE: a few lates, an undertime, some overtime and one absence each, spread across people. Null is absent. */
function routineDay(d: string, i: number): [string, string] | null {
  const k = (Number(d.slice(8)) + i) % 11;
  if (k === 0 && i % 3 === 0) return null;
  return [k === 1 ? "08:25" : "07:58", k === 2 ? "16:00" : k === 3 ? "19:00" : "17:02"];
}

const SCRIPTED = [{ first: "Ana" }, { first: "Jun" }] as const;
const manilaToday = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(now);

const SAMPLE_RUNS = 6; // three months of semi-monthly runs
const SCENARIO_DAYS = 90; // three blocks of 30 days

/** The `n` half months before the walkthrough's period, oldest first: the finished sample runs, each paid five days after it ends. */
export function samplePeriods(walkthroughStart: string, n: number): Array<{ start: string; end: string; pay: string }> {
  const out: Array<{ start: string; end: string; pay: string }> = [];
  let start = walkthroughStart;
  for (let i = 0; i < n; i++) {
    const [s, e] = halfBefore(start);
    out.unshift({ start: s, end: e, pay: addDays(e, 5) });
    start = s;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Payroll test data (made up, company-chosen amounts, never statutory figures): pay items the company defines (D181), recurring items,
// company loans in three states (being repaid, paid off within the sample runs, first installment due in the walkthrough's run), and
// one-off adjustments waiting for the walkthrough's run.
// ---------------------------------------------------------------------------------------------------------------------------------------

interface PayrollExtras {
  T: string;
  officer: Principal;
  idOf: (first: string) => string;
  components: { commission: string; bonus: string };
}

async function seedPayrollExtras(
  services: Services,
  c: { T: string; officer: Principal; owner: Principal; samples: Array<{ start: string; end: string }>; period: { end: string }; idOf: (first: string) => string },
): Promise<PayrollExtras> {
  const { T, officer, owner, samples, idOf } = c;
  const P = services.payroll;
  const item = async (x: Record<string, unknown>) => (await P.createComponent(T, owner, { source: "item", ...x })).id;
  const transpo = await item({ code: "TRANSPO", name: "Transportation allowance", kind: "earning", taxable: false, sortOrder: 8 });
  const uniform = await item({ code: "UNIFORM", name: "Uniform deduction", kind: "deduction", sortOrder: 20 });
  const commission = await item({ code: "COMM", name: "Sales commission", kind: "earning", taxable: true, sortOrder: 9 });
  const bonus = await item({ code: "PERFBONUS", name: "Performance bonus", kind: "earning", taxable: true, sortOrder: 9 });

  const from = samples[0]!.start;
  // a transport allowance every pay for the field staff, and a uniform deduction for the warehouse staff that ends within the sample runs
  for (const first of ["Ana", "Jun", "Ramon", "Dolores"]) {
    await P.createPayItem(T, officer, { employeeId: idOf(first), componentId: transpo, amount: "500", startDate: from, note: "demo data" });
  }
  for (const first of ["Ramon", "Dolores"]) {
    await P.createPayItem(T, officer, { employeeId: idOf(first), componentId: uniform, amount: "150", startDate: from, endDate: samples[3]!.end, note: "demo data" });
  }
  // company loans (monthly installments): one being repaid, one paid off during the sample runs, one whose first installment is in the walkthrough's run
  await P.createLoan(T, officer, { employeeId: idOf("Ramon"), description: "Company salary loan (demo data)", principal: "12000", installments: 12, firstDue: samples[1]!.end });
  await P.createLoan(T, officer, { employeeId: idOf("Dolores"), description: "Cash advance (demo data)", principal: "2000", installments: 2, firstDue: samples[1]!.end });
  await P.createLoan(T, officer, { employeeId: idOf("Carlo"), description: "Emergency loan (demo data)", principal: "20000", periodicRate: "0.005", installments: 10, firstDue: c.period.end });
  return { T, officer, idOf, components: { commission, bonus } };
}

async function seedPendingAdjustments(services: Services, c: PayrollExtras & { lastSampleRun: string; period: { start: string } }): Promise<void> {
  const { T, officer, idOf } = c;
  const P = services.payroll;
  const eff = c.period.start;
  await P.createAdjustment(T, officer, { employeeId: idOf("Tessa"), componentId: c.components.commission, amount: "4500", effectiveDate: eff, reason: "Commission on closed accounts (demo data)" });
  await P.createAdjustment(T, officer, { employeeId: idOf("Carlo"), componentId: c.components.commission, amount: "3200", effectiveDate: eff, reason: "Commission on closed accounts (demo data)" });
  await P.createAdjustment(T, officer, { employeeId: idOf("Ana"), componentId: c.components.bonus, amount: "2000", effectiveDate: eff, reason: "Quarterly performance bonus (demo data)" });
  await P.createAdjustment(T, officer, {
    employeeId: idOf("Nico"), description: "Overpaid hours in the last pay run", amount: "-420", taxable: true, effectiveDate: eff, correctsRunId: c.lastSampleRun, reason: "Three hours paid twice in the previous run (demo data)",
  });
}

interface MonthContext {
  T: string;
  hr: Principal;
  month: { from: string; to: string };
  today: string;
  now: Date;
  noOf: Map<string, string>;
  empId: Record<string, string>;
  emailOf: (p: Person) => string;
  principal: (tenantId: string, email: string) => Promise<Principal>;
  leaveTypes: { vl: string; sl: string };
  /** The walkthrough's pay period ends here: no punch may still be missing on or before it, or that run cannot be locked. */
  payEnd: string;
}

async function seedMonth(services: Services, c: MonthContext): Promise<string[]> {
  const { T, hr, month, today } = c;
  const A = services.attendance;
  const L = services.leave;
  const W = services.workflow;
  const person = (first: string) => PEOPLE.find((p) => p.first === first)!;
  const [ana, jun, ben] = [person("Ana"), person("Jun"), person("Ben")];
  const pAna = await c.principal(T, c.emailOf(ana));
  const pJun = await c.principal(T, c.emailOf(jun));
  const pBen = await c.principal(T, c.emailOf(ben));
  const idOf = (p: Person) => c.empId[c.emailOf(p)]!;
  const noOfP = (p: Person) => c.noOf.get(idOf(p))!;
  const done: string[] = [];

  // offset: a company leave type with a small starting credit; HR adds days earned for overtime at the start of each block
  const ofs = (await L.createType(T, hr, { code: "OFS", name: "Offset", dayCount: "working", allowHalfDay: true })).id;
  await L.createPolicy(T, hr, { leaveTypeId: ofs, name: "Offset (demo policy)", schedule: "front_loaded", daysPerPeriod: "1", accrueFrom: "2026-01-01" });
  await L.runDaily(T, today);

  const rows: Array<{ employeeNo: string; punchedAt: string; direction: "in" | "out" }> = [];
  const day = (p: Person, d: string, tin: string | null, tout: string | null) => {
    if (tin) rows.push({ employeeNo: noOfP(p), punchedAt: stamp(d, tin), direction: "in" });
    if (tout) rows.push({ employeeNo: noOfP(p), punchedAt: stamp(d, tout), direction: "out" });
  };
  // Ana: position in a block's working days -> what happened that day
  const anaPlan: Record<number, [string | null, string | null]> = {
    1: ["08:22", "17:04"], // late
    2: ["07:57", "19:30"], // overtime, approved
    4: ["07:59", "16:00"], // undertime
    5: [null, null], // sick, approved
    7: ["08:01", null], // missing time out, correction approved
    8: [null, null], // vacation, approved (2 days)
    9: [null, null],
    11: ["07:55", "20:00"], // overtime, rejected
    12: ["13:00", "17:02"], // half day, sick in the morning
    14: [null, null], // offset, approved
    15: ["08:40", "17:05"], // late
    16: ["07:58", "19:00"], // overtime: waiting in the latest block, approved before
    17: ["08:02", null], // missing time out: correction waiting in the latest block, approved before
    19: ["07:56", "18:30"], // overtime, cancelled
  };
  // Jun: regular days, a late night, an absence (sick leave in older blocks, none filed in the latest), a missing time in, a rest-day shift
  const junPlan: Record<number, [string | null, string | null]> = {
    3: ["08:15", "17:00"], // late
    6: [null, null], // absent
    10: [null, "17:03"], // missing time in, correction
    13: ["13:00", "23:30"], // late-night shift (night hours), overtime
    18: ["08:31", "17:02"], // late
  };

  // pendFix: in the latest block, the day whose missing punch is still waiting for a correction (after the walkthrough's period)
  interface Block { from: string; to: string; workdays: string[]; restDay: string | undefined; latest: boolean; pendFix: string | null }
  const blocks: Block[] = [];
  const count = SCENARIO_DAYS / 30;
  for (let b = 0; b < count; b++) {
    const from = addDays(month.from, b * 30);
    const to = b === count - 1 ? month.to : addDays(from, 29);
    const workdays: string[] = [];
    const saturdays: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (weekday(d) >= 1 && weekday(d) <= 5) workdays.push(d);
      if (weekday(d) === 6) saturdays.push(d);
    }
    const lastWd = workdays[workdays.length - 1];
    const pendFix = b === count - 1 && lastWd && lastWd > c.payEnd ? lastWd : null;
    blocks.push({ from, to, workdays, restDay: saturdays[saturdays.length - 1], latest: b === count - 1, pendFix });
  }
  for (const blk of blocks) {
    blk.workdays.forEach((d, i) => {
      if (d === blk.pendFix) {
        day(ana, d, "08:02", null); // missing time out, correction waiting
        day(jun, d, null, "17:03"); // missing time in, correction waiting
        return;
      }
      const moved = blk.pendFix !== null; // the waiting fixes moved to pendFix, so these two days are ordinary
      const a = moved && i === 17 ? undefined : anaPlan[i];
      if (a) day(ana, d, a[0], a[1]);
      else day(ana, d, i % 2 ? "07:58" : "08:04", i % 3 ? "17:03" : "17:10");
      const j = moved && i === 10 ? undefined : junPlan[i];
      if (j) day(jun, d, j[0], j[1]);
      else day(jun, d, "07:52", "17:01");
    });
    if (blk.restDay) day(jun, blk.restDay, "08:00", "14:00"); // worked on a rest day
  }
  // today: clocked in, not out yet (only if that time has already passed)
  if (weekday(today) >= 1 && weekday(today) <= 5) {
    for (const [p, t] of [[ana, "08:03"], [jun, "07:56"], [ben, "07:50"]] as const) {
      if (Date.parse(stamp(today, t)) < c.now.getTime()) day(p, today, t, null);
    }
  }
  const imported = await A.importPunches(T, hr, { rows });
  if (imported.errors.length > 0) throw new Error(`demo scenario punches failed: ${JSON.stringify(imported.errors.slice(0, 3))}`);

  // requests, filed by the employees themselves, decided by their manager
  const approve = (instanceId: string) => W.approve(T, pBen.userId, instanceId, "Approved (demo data)");
  const reject = (instanceId: string, why: string) => W.reject(T, pBen.userId, instanceId, why);
  const ot = (p: Principal, workDate: string, minutes: number, reason: string) => A.requestOvertime(T, p, { workDate, minutes, reason: `${reason} (demo data)` });
  const fix = (p: Principal, workDate: string, direction: "in" | "out", time: string, reason: string) => A.requestCorrection(T, p, { workDate, direction, correctedAt: stamp(workDate, time), reason: `${reason} (demo data)` });
  const leave = (p: Principal, leaveTypeId: string, startDate: string, endDate: string, reason: string, dayPart?: "am" | "pm") =>
    L.request(T, p, { leaveTypeId, startDate, endDate, reason: `${reason} (demo data)`, ...(dayPart ? { dayPart } : {}) });

  for (const blk of blocks) {
    const wd = (i: number) => blk.workdays[Math.min(i, blk.workdays.length - 1)]!;
    // waiting in the latest block; already decided (approved) in the older ones
    const keep = async (instanceId: string) => {
      if (!blk.latest) await approve(instanceId);
    };
    await L.adjust(T, hr, idOf(ana), { leaveTypeId: ofs, days: "1.50", reason: "Offset earned for approved overtime (demo data)", effectiveDate: blk.from });

    await approve((await ot(pAna, wd(2), 150, "Month-end inventory")).workflowInstanceId);
    await reject((await ot(pAna, wd(11), 180, "Stayed for a client call")).workflowInstanceId, "Not pre-approved; please file before the work (demo data)");
    await keep((await ot(pAna, wd(16), 120, "Finishing the delivery schedule")).workflowInstanceId);
    await A.cancelOvertime(T, pAna, (await ot(pAna, wd(19), 90, "Filed by mistake")).id);
    await approve((await fix(pAna, wd(7), "out", "17:05", "Forgot to clock out")).workflowInstanceId);
    const anaFix = await fix(pAna, blk.pendFix ?? wd(17), "out", "17:06", "The kiosk was offline");
    if (!blk.pendFix) await approve(anaFix.workflowInstanceId);
    await approve((await leave(pAna, c.leaveTypes.sl, wd(5), wd(5), "Fever")).workflowInstanceId!);
    await approve((await leave(pAna, c.leaveTypes.vl, wd(8), wd(9), "Out of town")).workflowInstanceId!);
    await approve((await leave(pAna, c.leaveTypes.sl, wd(12), wd(12), "Doctor's appointment", "am")).workflowInstanceId!);
    await approve((await leave(pAna, ofs, wd(14), wd(14), "Offset for the inventory overtime")).workflowInstanceId!);

    await keep((await ot(pJun, wd(13), 390, "Night inventory count")).workflowInstanceId);
    if (blk.restDay) await keep((await ot(pJun, blk.restDay, 360, "Saturday stock delivery")).workflowInstanceId);
    const junFix = await fix(pJun, blk.pendFix ?? wd(10), "in", "07:58", "Badge not read at the door");
    if (!blk.pendFix) await approve(junFix.workflowInstanceId);
    if (!blk.latest) await approve((await leave(pJun, c.leaveTypes.sl, wd(6), wd(6), "Flu")).workflowInstanceId!);
  }
  done.push("Ana, every 30 days: on time, late, undertime, sick leave, 2 days vacation, a half day, offset used, overtime approved / rejected / cancelled, a missing time out fixed");
  done.push("Jun, every 30 days: late, a late-night shift, a rest-day shift, a missing time in; sick leave in the older months, an absence with no leave in the latest");
  done.push("Latest 30 days still waiting for Ben Aquino (manager): Ana's overtime and correction, Jun's two overtime requests and correction");

  // future leave: offset and vacation waiting, one rejected and one cancelled (Ana's 2-day vacation waiting is made by the main seed)
  let next = addDays(today, 21);
  while (weekday(next) !== 1) next = addDays(next, 1);
  await leave(pAna, ofs, addDays(next, 3), addDays(next, 3), "Offset for the delivery overtime");
  await reject((await leave(pAna, c.leaveTypes.vl, addDays(next, 7), addDays(next, 7), "Long weekend")).workflowInstanceId!, "Stock count that day (demo data)");
  await L.cancel(T, pAna, (await leave(pAna, c.leaveTypes.vl, addDays(next, 8), addDays(next, 8), "Plans changed")).id, "Plans changed (demo data)");
  await leave(pJun, c.leaveTypes.vl, addDays(next, 1), addDays(next, 2), "Family event");
  done.push("Future leave: Ana's vacation and offset and Jun's vacation waiting, one vacation rejected, one cancelled");

  await applyOutcomes(services, T);
  for (const p of [ana, jun]) await A.recompute(T, hr, idOf(p), { from: month.from, to: today });
  return done;
}

/** Decisions take effect through the outbox; apply them now (the worker would do it a moment later anyway, and acts once). */
async function applyOutcomes(services: Services, T: string): Promise<void> {
  for (const topic of ["workflow.approved", "workflow.rejected", "workflow.cancelled"]) {
    const box = new OutboxService(services.db, services.clock, { topicPrefix: topic, tenantId: T });
    box.register(topic, (m) => services.leave.onWorkflowOutcome(m));
    box.register(topic, (m) => services.attendance.onWorkflowOutcome(m));
    for (let i = 0; i < 5; i++) await box.dispatchBatch(200);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The HR manager's desk (D196). Liza Ramos (hr_admin) leads the HR team, so her overview, inbox and team screens have work in them:
//   - Rina Bautista and Joy Mercado report to her;
//   - waiting for her: Jun's 6-day vacation (approved by Ben, then HR's step, which every leave over 5 days has), Rina's vacation and
//     Rina's overtime; already decided by her: Rina's sick leave today;
//   - today: everyone not scripted elsewhere clocked in (two late), Rina on sick leave, Nico not in yet.
// It only ADDS to the demo company, so it also runs on its own against a demo seeded before it existed (`demo hr-desk`). Made-up data.
// ---------------------------------------------------------------------------------------------------------------------------------------
const HR_DESK_TAG = "(demo data, HR desk)";

/**
 * Certificates the demo company offers besides the certificate of employment (D284, D286): ones drawn from its wording, one filled in from
 * its own Word format, ones HR uploads, with documents to attach; and two requests from Ana waiting for HR. Adds only the types that are not
 * there yet, so it can run on a demo seeded before certificates existed (`demo certificates`). Made-up wording and files only.
 */
export async function seedCertificates(services: Services, T: string): Promise<string[]> {
  const q = (sql: string, params: unknown[] = []) => services.db.withTenant(T, (tx) => tx.query(sql, params));
  const userOf = async (first: string, last: string) => {
    const [r] = await q(`SELECT user_id FROM employee WHERE first_name = $1 AND last_name = $2 AND deleted_at IS NULL AND user_id IS NOT NULL`, [first, last]);
    if (!r) throw new Error(`demo employee ${first} ${last} not found`);
    return services.access.loadPrincipal(T, r["user_id"] as string);
  };
  const lizaP = PEOPLE[0]!;
  const liza = await userOf(lizaP.first, lizaP.last);
  const have = new Set((await q(`SELECT lower(name) AS n FROM certificate_type WHERE deleted_at IS NULL`)).map((r) => r["n"] as string));
  const pdf = (what: string) => Buffer.from(`%PDF-1.4\n% ${what} (demo data, not a real document)\n%%EOF\n`).toString("base64");
  const body = (middle: string) => `This is to certify that {{employee_name}} ${middle}\n\nThis certification is issued upon the request of {{employee_name}} for {{purpose}}.`;
  const types: Array<Record<string, unknown> & { name: string }> = [
    { name: "Certificate of Employment and Compensation", description: "Employment details with the monthly salary stated, for loans and visas.", delivery: "generated", sortOrder: 10,
      layout: { title: "Certificate of Employment and Compensation", allowSalary: true, referencePrefix: "COEC", body: body("has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}.") } },
    { name: "Certificate of Employment (our Word format)", description: "Our own certificate in the company's Word format, filled in with your details.", delivery: "template", sortOrder: 20,
      layout: { referencePrefix: "COEW" }, template: { filename: "Acme COE format.docx", contentBase64: sampleTemplateDocx({ title: "Certificate of Employment" }).toString("base64") } },
    { name: "Certificate of Employment for Travel", description: "For a visa or travel abroad. Attach your passport; the approved leave and itinerary help.", delivery: "generated", sortOrder: 30,
      requirements: [{ label: "Passport (photo page)" }, { label: "Approved leave", required: false, hint: "A screenshot of the approved leave is fine" }, { label: "Flight itinerary", required: false }],
      layout: { title: "Certificate of Employment", allowSalary: true, referencePrefix: "COET", body: body("has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}.") } },
    { name: "Certificate of Clearance", description: "For people who have left: confirms they were cleared of accountabilities.", delivery: "generated", sortOrder: 40,
      requirements: [{ label: "Signed clearance form", hint: "With the signatures of each department" }, { label: "Exit interview form", required: false }],
      layout: { title: "Certificate of Clearance", referencePrefix: "CLR", body: body("formerly {{position}}{{department_phrase}} of {{company_name}} {{employment_period}}, has been cleared of all accountabilities with the company.") } },
    { name: "BIR Form 2316", description: "Certificate of compensation and tax withheld. HR attaches the signed form.", delivery: "uploaded", sortOrder: 50, layout: { referencePrefix: "2316" } },
    { name: "Certificate of Contributions", description: "SSS, PhilHealth or Pag-IBIG contributions; say which under \"What is it for?\". HR attaches the certificate or printout.", delivery: "uploaded", sortOrder: 60, layout: { referencePrefix: "CONT" } },
  ];
  const added: Record<string, { id: string; requirements: Array<{ key: string }> }> = {};
  for (const t of types) {
    if (have.has(t.name.toLowerCase())) continue;
    added[t.name] = await services.coe.createType(T, liza, t);
  }
  const out = Object.keys(added).length > 0 ? [`Certificates on offer: ${Object.keys(added).join(", ")}`] : [];
  // two requests from Ana waiting for HR, made only together with their types
  const ana = await userOf("Ana", "Reyes");
  const travel = added["Certificate of Employment for Travel"];
  if (travel) {
    await services.coe.request(T, ana, {
      certificateTypeId: travel.id, purpose: "a Japan tourist visa application",
      attachments: [{ requirementKey: travel.requirements[0]!.key, filename: "passport-photo-page.pdf", contentType: "application/pdf", contentBase64: pdf("passport photo page") }],
    });
    out.push("Ana asked for a Certificate of Employment for Travel, with her passport attached (waiting for HR)");
  }
  const word = added["Certificate of Employment (our Word format)"];
  if (word) {
    await services.coe.request(T, ana, { certificateTypeId: word.id, purpose: "a condominium lease" });
    out.push("Ana asked for a Certificate of Employment in the company's Word format (waiting for HR)");
  }
  return out;
}

export async function seedHrDesk(services: Services, T: string, now: Date): Promise<string[]> {
  const q = (sql: string, params: unknown[] = []) => services.db.withTenant(T, (tx) => tx.query(sql, params));
  if ((await q(`SELECT 1 FROM leave_request WHERE reason LIKE $1 LIMIT 1`, [`%${HR_DESK_TAG}%`])).length > 0) {
    throw new Error("The HR desk is already in the demo company.");
  }
  const today = manilaToday(now);
  // by name, not work e-mail: HR may have changed a demo person's work e-mail since the seed
  const nameOf = (p: Person) => `${p.first} ${p.last}`;
  const person = (first: string) => PEOPLE.find((p) => p.first === first)!;
  const emp = new Map<string, { id: string; no: string; hired: string; userId: string | null }>();
  for (const r of await q(`SELECT id, employee_no, to_char(date_hired,'YYYY-MM-DD') AS hired, user_id, first_name || ' ' || last_name AS name FROM employee WHERE deleted_at IS NULL`)) {
    emp.set(r["name"] as string, { id: r["id"] as string, no: r["employee_no"] as string, hired: r["hired"] as string, userId: (r["user_id"] as string | null) ?? null });
  }
  const of = (first: string) => {
    const e = emp.get(nameOf(person(first)));
    if (!e) throw new Error(`demo employee ${first} not found`);
    return e;
  };
  const principalOf = async (first: string): Promise<Principal> => services.access.loadPrincipal(T, of(first).userId!);
  const [liza, rina, jun, ben] = [await principalOf("Liza"), await principalOf("Rina"), await principalOf("Jun"), await principalOf("Ben")];
  const typeId = async (code: string) => (await q(`SELECT id FROM leave_type WHERE code = $1 AND deleted_at IS NULL`, [code]))[0]!["id"] as string;
  const [vl, sl] = [await typeId("VL"), await typeId("SL")];
  const L = services.leave;
  const A = services.attendance;
  const W = services.workflow;
  const weekdayOn = (d: string) => weekday(d) >= 1 && weekday(d) <= 5;
  const done: string[] = [];

  // the HR team reports to its manager (an employment correction from the hire date, as HR would record it)
  for (const first of ["Rina", "Joy"]) {
    const [cur] = await q(`SELECT manager_employee_id FROM employment WHERE employee_id = $1 AND effective_to IS NULL AND deleted_at IS NULL`, [of(first).id]);
    if (cur?.["manager_employee_id"] === of("Liza").id) continue; // already recorded (a rerun after a failure part way)
    await services.employees.recordEvent(T, liza, of(first).id, { eventType: "correction", effectiveFrom: of(first).hired, reason: `Reports to the HR Manager ${HR_DESK_TAG}`, managerEmployeeId: of("Liza").id });
  }
  done.push("Liza Ramos (HR Manager) leads the HR team: Rina Bautista and Joy Mercado report to her");

  // today: a full day of clock-ins (only times already passed), two late; Rina is on sick leave and Nico is not in yet
  const elsewhere = new Set(["Ana", "Jun", "Ben", "Rina", "Nico"]);
  const late: Record<string, string> = { Carlo: "08:21", Tessa: "08:34" };
  if (weekdayOn(today)) {
    const rows: Array<{ employeeNo: string; punchedAt: string; direction: "in" }> = [];
    PEOPLE.forEach((p, i) => {
      if (elsewhere.has(p.first) || today < p.hired) return;
      const t = late[p.first] ?? (i % 2 ? "07:54" : "07:59");
      if (Date.parse(stamp(today, t)) < now.getTime()) rows.push({ employeeNo: of(p.first).no, punchedAt: stamp(today, t), direction: "in" });
    });
    // a rerun after a failure part way does not punch twice
    const have = new Set((await q(`SELECT e.employee_no || '@' || l.punched_at::text AS k FROM time_log l JOIN employee e ON e.id = l.employee_id WHERE l.punched_at >= $1::timestamptz`, [stamp(today, "00:00")])).map((r) => r["k"] as string));
    const fresh: typeof rows = [];
    for (const r of rows) {
      const k = (await q(`SELECT $1::text || '@' || $2::timestamptz::text AS k`, [r.employeeNo, r.punchedAt]))[0]!["k"] as string;
      if (!have.has(k)) fresh.push(r);
    }
    const imported = await A.importPunches(T, liza, { rows: fresh });
    if (imported.errors.length > 0) throw new Error(`demo HR desk punches failed: ${JSON.stringify(imported.errors.slice(0, 3))}`);
    const sick = await L.request(T, rina, { leaveTypeId: sl, startDate: today, endDate: today, reason: `Migraine ${HR_DESK_TAG}` });
    await W.approve(T, liza.userId, sick.workflowInstanceId!, `Get well soon ${HR_DESK_TAG}`);
    done.push("Today: everyone else clocked in (Carlo and Tessa late), Rina on sick leave approved by Liza, Nico not in yet");
  }

  // waiting for Liza: a long vacation at HR's step, and her own team's vacation and overtime
  let far = addDays(today, 12); // clear of Jun's other waiting vacation (three weeks out)

  while (weekday(far) !== 1) far = addDays(far, 1);
  const longLeave = await L.request(T, jun, { leaveTypeId: vl, startDate: far, endDate: addDays(far, 7), reason: `Out of town for the holidays ${HR_DESK_TAG}` });
  await W.approve(T, ben.userId, longLeave.workflowInstanceId!, `Fine with the team ${HR_DESK_TAG}`);
  let soon = addDays(today, 18);
  while (weekday(soon) !== 4) soon = addDays(soon, 1);
  await L.request(T, rina, { leaveTypeId: vl, startDate: soon, endDate: addDays(soon, 1), reason: `Wedding of a cousin ${HR_DESK_TAG}` });
  // overtime filed before the work, for her next working day (no punches to contradict it, and outside every pay period seeded)
  let next = addDays(today, 1);
  while (!weekdayOn(next)) next = addDays(next, 1);
  await A.requestOvertime(T, rina, { workDate: next, minutes: 120, reason: `Finishing the data access request ${HR_DESK_TAG}` });
  done.push("Waiting for Liza (HR): Jun's 6-day vacation after Ben approved it (leave over 5 days needs HR), Rina's 2-day vacation, and Rina's overtime filed ahead for her next working day");

  // sample announcements posted by Liza, so Home shows who posted them (D197); made up, no statutory figures
  const P = services.portal;
  await P.createAnnouncement(T, liza, {
    title: "Payroll cut-off this Friday (demo data)",
    body: "Please file leave, overtime and punch fixes by Friday so they are included in this pay. Requests filed after the cut-off go to the next pay.",
  });
  await P.createAnnouncement(T, liza, {
    title: "Welcome to the team, Joy Mercado (demo data)",
    body: "Joy joins the HR team. She will help with onboarding and certificates of employment. Say hello when you see her!",
  });
  await P.createAnnouncement(T, liza, {
    title: "Managers: please clear your approvals (demo data)",
    body: "Payroll closes on Friday. Please approve or decline your team's leave, overtime and punch fixes in Approvals before then.",
    audience: "managers",
  });
  done.push("Announcements by Liza (HR Manager): payroll cut-off and a welcome for everyone, an approvals reminder for managers only");

  await applyOutcomes(services, T);
  for (const e of emp.values()) if (e.hired <= today) await A.recompute(T, liza, e.id, { from: today, to: today });
  return done;
}

/** Thrown when the cleanup will not run: nothing has been changed. Loud on purpose. */
export class DemoCleanupRefused extends Error {
  constructor(reason: string) {
    super(`Demo cleanup REFUSED, nothing was changed: ${reason}`);
    this.name = "DemoCleanupRefused";
  }
}

/** The addresses a database on this machine, or in this machine's own container network, answers from: loopback and the private ranges. */
export function isPrivateAddress(address: string): boolean {
  const a = address.trim().toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    if ([x, y, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return false;
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
  }
  if (a === "::1") return true;
  return /^f[cd][0-9a-f]{2}:[0-9a-f:]*$/.test(a); // fc00::/7, the private IPv6 range
}

/**
 * The cleanup runs only against a database on this machine: localhost, a loopback address, a *.localhost name, or a one-word host name such as the
 * compose service ("postgres"). Anything with a dot in its name (every real server) or any other address is refused. Called before connecting.
 */
export function assertLocalDatabase(connectionString: string): void {
  let host: string;
  try {
    host = new URL(connectionString).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    throw new DemoCleanupRefused("the database address could not be read, so it cannot be shown to be on this machine");
  }
  const loopback = host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  const oneWord = /^[a-z][a-z0-9-]*$/.test(host); // a compose service name; real servers have dots in their names
  if (!loopback && !oneWord) throw new DemoCleanupRefused(`the database host "${host || "(none)"}" is not on this machine (only localhost, a loopback address or a one-word compose host name is accepted)`);
}

/**
 * A fingerprint of the data of every company that is NOT on the list: for every table with a company id, the row count and an md5 over the whole of
 * every row. Taken inside the cleanup's transaction (which reads one snapshot, so another process writing meanwhile cannot change it) before the
 * deletes and after them: any difference means a statement touched a company it should not have, whether it deleted or changed rows.
 */
async function otherCompaniesFingerprint(client: pg.ClientBase, tables: string[], ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const t of tables) {
    const r = await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS sum FROM "${t}" x WHERE tenant_id <> ALL($1::uuid[])`, [ids]);
    out.set(t, `${r.rows[0].n}:${r.rows[0].sum}`);
  }
  return out;
}

const EXPECTED: Record<string, string> = { [DEMO_SLUG]: "customer", [DEMO_PLATFORM_SLUG]: "platform" };

interface TenantRow {
  id: string;
  slug: string;
  kind: string;
  is_demo: boolean;
}
/** Every check that says "these are the demo companies and nothing else". Throws DemoCleanupRefused. */
function assertDemoOnly(rows: TenantRow[], wanted: string[] | undefined): void {
  for (const r of rows) {
    if (!r.is_demo) throw new DemoCleanupRefused(`the company "${r.slug}" (${r.id}) is not marked as demo`);
    if (EXPECTED[r.slug] !== r.kind) throw new DemoCleanupRefused(`the company "${r.slug}" (${r.id}) has the wrong kind (${r.kind}) for a demo company`);
  }
  if (wanted) {
    const known = new Set(rows.map((r) => r.id));
    for (const id of wanted) if (!known.has(id)) throw new DemoCleanupRefused(`${JSON.stringify(id)} is not one of the two demo companies`);
  }
}

/**
 * Removes the demo companies: every row of theirs in every table that carries a company id, then the companies, then their stored files.
 * Runs as the database OWNER role (DATABASE_ADMIN_URL) because the guards that protect real data (immutable audit, locked payroll, purge rules) are
 * deliberately out of reach of the application roles. That makes this the most dangerous code in the project, so it refuses unless ALL hold (D166):
 *   - the database is on this machine (checked from the address in the connection string before connecting, and again from the address the server
 *     really answers from);
 *   - every company it would remove is one of exactly two, by company code AND kind, AND was created marked as demo (the mark cannot be added later);
 *   - any company id it is asked to remove (`companyIds`) is one of those two;
 *   - the same checks hold again inside the transaction, with the guards already switched off and the companies locked, and after the deletes
 *     (no company other than the demo's has gone, and not one row of any other company, in any table, has been deleted or changed: a fingerprint of
 *     all of their data, taken in one snapshot, is the same before and after).
 * A failed check throws DemoCleanupRefused, rolls the whole transaction back (the guard bypass is local to it and ends with it) and changes nothing,
 * stored files included: they are removed only after the commit.
 * `afterBypass` and `afterDelete` are test seams: they run inside the transaction so a test can make a check fail at that point.
 */
export async function cleanupDemo(o: {
  adminUrl: string;
  storage: StorageAdapter | null;
  companyIds?: string[];
  afterBypass?: (client: pg.ClientBase) => Promise<void>;
  afterDelete?: (client: pg.ClientBase) => Promise<void>;
}): Promise<{ companies: number; rows: number; files: number }> {
  assertLocalDatabase(o.adminUrl);
  const client = new pg.Client({ connectionString: o.adminUrl });
  await client.connect();
  try {
    const addr = (await client.query<{ a: string | null }>(`SELECT host(inet_server_addr()) AS a`)).rows[0]?.a ?? null;
    if (addr !== null && !isPrivateAddress(addr)) throw new DemoCleanupRefused(`the database answers from ${addr}, which is not a loopback or private address`);

    const found = await client.query<TenantRow>(`SELECT id, slug, kind, is_demo FROM tenant WHERE slug = ANY($1)`, [[DEMO_SLUG, DEMO_PLATFORM_SLUG]]);
    assertDemoOnly(found.rows, o.companyIds);
    const ids = o.companyIds ?? found.rows.map((r) => r.id);
    if (ids.length === 0) return { companies: 0, rows: 0, files: 0 };
    const tables = await client.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`,
    );
    let rows = 0;
    // one snapshot for the whole transaction: what other processes commit meanwhile is not seen, so the before-and-after comparison below is exact
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await client.query("SET LOCAL session_replication_role = replica");
      if (o.afterBypass) await o.afterBypass(client);
      // the same checks again, now that the guards are off, with the companies locked so nothing can change them under us
      const locked = await client.query<TenantRow>(`SELECT id, slug, kind, is_demo FROM tenant WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
      if (locked.rows.length !== ids.length) throw new DemoCleanupRefused("a company to be removed no longer exists as listed");
      assertDemoOnly(locked.rows, ids);
      const before = Number((await client.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n);
      const tableNames = tables.rows.map((t) => t.table_name);
      const othersBefore = await otherCompaniesFingerprint(client, tableNames, ids);
      for (const { table_name } of tables.rows) {
        const r = await client.query(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, [ids]);
        rows += r.rowCount ?? 0;
      }
      if (o.afterDelete) await o.afterDelete(client);
      const after = Number((await client.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n);
      if (before - after !== ids.length) throw new DemoCleanupRefused(`the deletes would have removed ${before - after} companies instead of ${ids.length}`);
      const othersAfter = await otherCompaniesFingerprint(client, tableNames, ids);
      const touched = tableNames.filter((t) => othersBefore.get(t) !== othersAfter.get(t));
      if (touched.length > 0) {
        throw new DemoCleanupRefused(`the statements changed rows of companies that are not on the list, in ${touched.join(", ")}`);
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
    let files = 0;
    if (o.storage) {
      for (const id of ids) {
        for (const prefix of [`tenants/${id}/`, `ledger/${id}/`]) {
          for (const key of await o.storage.list(prefix)) {
            await o.storage.delete(key);
            files++;
          }
        }
      }
    }
    return { companies: ids.length, rows, files };
  } finally {
    await client.end();
  }
}

/** The options of `demo cleanup`: `--company <id>` (repeatable) asks to remove only those companies, and is refused unless each is a demo company. */
export function parseCleanupArgs(args: string[]): { companyIds: string[] | undefined } {
  const ids: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--company") throw new Error(`Unknown option "${args[i]}". Usage: demo cleanup [--company <company id>]...`);
    const id = args[++i];
    if (!id || id.startsWith("--")) throw new Error("--company needs a company id");
    ids.push(id);
  }
  return { companyIds: ids.length > 0 ? ids : undefined };
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "seed" && command !== "cleanup" && command !== "hr-desk" && command !== "certificates" && command !== "it-user" && command !== "support-user" && command !== "biometric-sample" && command !== "lan-sample") throw new Error("Usage: demo seed | demo cleanup | demo hr-desk | demo certificates | demo it-user | demo support-user | demo biometric-sample < file | demo lan-sample <ipv4>");
  // the container image sets NODE_ENV=production for every role, so the opt-in is explicit: DEMO_ALLOWED=1, given on the command line by the walkthrough
  if (!process.env["DEMO_ALLOWED"]) {
    throw new Error("Refusing to run: the demo creates fake data and, on cleanup, removes rows the application roles cannot. Set DEMO_ALLOWED=1 only on a development or demo machine.");
  }
  const config = loadConfig();
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required");
  const secrets = createSecrets(config.secretsProvider);
  const storage = await createStorageFromSettings(
    { provider: config.storageProvider, bucket: config.storageBucket, endpoint: config.storageEndpoint, region: config.storageRegion, azureAccount: config.storageAzureAccount },
    (x) => secrets.get(x),
  );
  await storage.ensureReady();
  if (command === "cleanup") {
    if (!config.databaseAdminUrl) throw new Error("DATABASE_ADMIN_URL is required to clean up (the demo's guarded rows can only be removed by the owner role)");
    const r = await cleanupDemo({ adminUrl: config.databaseAdminUrl, storage, ...(parseCleanupArgs(process.argv.slice(3)).companyIds ? { companyIds: parseCleanupArgs(process.argv.slice(3)).companyIds! } : {}) });
    console.log(JSON.stringify({ level: "info", role: "demo", command, ...r }));
    return;
  }
  const services = buildServices({
    storage,
    appUrl: config.databaseUrl,
    platformUrl: config.databasePlatformUrl,
    // the month of scenarios applies approvals through the outbox, which needs the worker's connection (D175)
    ...(config.databaseWorkerUrl ? { workerUrl: config.databaseWorkerUrl } : {}),
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: config.kmsProvider === "local" ? Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64") : Buffer.alloc(0),
    kmsProvider: config.kmsProvider,
    kmsOptions: kmsOptionsFromEnv(config.kmsProvider, process.env),
  });
  try {
    if (command === "certificates") {
      // adds the certificate types (D284, D286) to a demo company seeded before they existed; only the ones not there yet
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      if (!tenant) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      const added = await seedCertificates(services, tenant.id);
      for (const x of added.length > 0 ? added : ["The certificate types are already there; nothing added."]) console.log(`  - ${x}`);
      return;
    }
    if (command === "lan-sample") {
      // registers the developer dummy LAN clock (scripts/dummy-clock.mjs) as a network device in the demo company, read every 2 minutes
      const host = process.argv[3] ?? "";
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      if (!tenant) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      const T = tenant.id;
      const uid = async (email: string) => (await services.db.withTenant(T, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email])))[0]!["id"] as string;
      const owner = await services.access.loadPrincipal(T, await uid(`owner@${DOMAIN}`));
      const ids: Array<[string, string]> = [["101", "Ana Reyes"], ["102", "Jun Dela Cruz"], ["103", "Mia Flores"], ["104", "Carlo Navarro"], ["105", "Tessa Lim"], ["106", "Ramon Garcia"]];
      for (const [pin, name] of ids) {
        const [e] = await services.db.withTenant(T, (tx) => tx.query(`SELECT id FROM employee WHERE deleted_at IS NULL AND first_name || ' ' || last_name = $1`, [name]));
        if (e) await services.biometric.assignPin(T, owner, { pin, employeeId: e["id"] as string });
      }
      const [have] = (await services.biometric.list(T, owner)).items.filter((d) => d.serialNo === "DUMMY-LAN-CLOCK");
      if (have) await services.biometric.update(T, owner, have.id, { host, port: 4370, pullEnabled: true, pullIntervalMinutes: 2 });
      else await services.biometric.create(T, owner, { serialNo: "DUMMY-LAN-CLOCK", name: "Ward 1 (dummy LAN clock)", location: "Developer test, not a real device", protocol: "pull", host, port: 4370, pullEnabled: true, pullIntervalMinutes: 2, directionMode: "status" });
      console.log(`  - Device "Ward 1 (dummy LAN clock)" at ${host}:4370, read every 2 minutes; clock IDs 101 to 106 are given to six people.`);
      return;
    }
    if (command === "biometric-sample") {
      // registers a USB-only clock ("Regular", a Nideka X639U) and gives six demo people their clock IDs, then shows what importing the file
      // piped in on stdin WOULD do (a dry run: nothing is stored). The import itself is for the person to do on the Biometric devices screen.
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      if (!tenant) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      const T = tenant.id;
      const uid = async (email: string) => (await services.db.withTenant(T, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email])))[0]!["id"] as string;
      const owner = await services.access.loadPrincipal(T, await uid(`owner@${DOMAIN}`));
      let [dev] = (await services.biometric.list(T, owner)).items.filter((d) => d.serialNo === "NIDEKA-REGULAR");
      if (!dev) dev = await services.biometric.create(T, owner, { serialNo: "NIDEKA-REGULAR", name: "Regular (Nideka X639U)", location: "Demo ward, USB export only", protocol: "file", directionMode: "alternate" });
      const ids: Array<[string, string]> = [["101", "Ana Reyes"], ["102", "Jun Dela Cruz"], ["103", "Mia Flores"], ["104", "Carlo Navarro"], ["105", "Tessa Lim"], ["106", "Ramon Garcia"]];
      for (const [pin, name] of ids) {
        const [e] = await services.db.withTenant(T, (tx) => tx.query(`SELECT id FROM employee WHERE deleted_at IS NULL AND first_name || ' ' || last_name = $1`, [name]));
        if (e) await services.biometric.assignPin(T, owner, { pin, employeeId: e["id"] as string });
      }
      let text = "";
      for await (const chunk of process.stdin) text += chunk;
      const r = await services.biometric.importFile(T, owner, dev!.id, { text, dryRun: true, options: { dateOrder: "ymd" } });
      console.log(`  - Device "${dev!.name}" is registered; clock IDs 101 to 106 are given to six people.`);
      console.log(`  - A dry run of the sample file: ${JSON.stringify(r.counts)} (first ${r.first}, last ${r.last}). Nothing was stored.`);
      return;
    }
    if (command === "it-user") {
      // adds the IT / Device Admin sign-in (marco.dizon@acme-demo.test) to a demo company seeded before it existed
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      if (!tenant) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      await services.roles.syncDefaults(tenant.id);
      // DEMO_PASSWORD lets the account share the one the Developer sign-in buttons use; otherwise a new one is made and shown
      const password = process.env["DEMO_PASSWORD"] || newDemoPassword();
      const email = `marco.dizon@${DOMAIN}`;
      const existing = await services.db.withTenant(tenant.id, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email]));
      let token: string;
      if (existing.length > 0) {
        const owner = await services.access.loadPrincipal(tenant.id, (await services.db.withTenant(tenant.id, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [`owner@${DOMAIN}`])))[0]!["id"] as string);
        token = (await services.users.resetPassword(tenant.id, existing[0]!["id"] as string, owner)).inviteToken;
      } else {
        token = (await services.users.inviteDirect(tenant.id, { email, displayName: "Marco Dizon", roleKeys: ["it_device_admin"] })).inviteToken;
      }
      await services.auth.activate({ tenantSlug: DEMO_SLUG, token, password });
      console.log(`  - Marco Dizon (IT / Device Admin) marco.dizon@${DOMAIN}, password ${process.env["DEMO_PASSWORD"] ? "(the shared demo password)" : password}`);
      return;
    }
    if (command === "support-user") {
      // D345: gives a demo seeded before support access existed the new role and Owner permission, and adds the demo support engineer
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      const platform = await services.tenants.resolveBySlug(DEMO_PLATFORM_SLUG);
      if (!tenant || !platform) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      await services.roles.syncDefaults(tenant.id);
      await services.roles.syncDefaults(platform.id);
      const password = process.env["DEMO_PASSWORD"] || newDemoPassword();
      const email = `support@${DOMAIN}`;
      const existing = await services.db.withTenant(platform.id, (tx) => tx.query(`SELECT id FROM app_user WHERE lower(email) = lower($1)`, [email]));
      if (existing.length > 0) {
        console.log(`  - ${email} already exists; nothing changed.`);
        return;
      }
      const token = (await services.users.inviteDirect(platform.id, { email, displayName: "Demo Support Engineer", roleKeys: ["platform_support"] })).inviteToken;
      await services.auth.activate({ tenantSlug: DEMO_PLATFORM_SLUG, token, password });
      console.log(`  - Demo Support Engineer ${email} (company ID ${DEMO_PLATFORM_SLUG}), password ${process.env["DEMO_PASSWORD"] ? "(the shared demo password)" : password}`);
      return;
    }
    if (command === "hr-desk") {
      // adds the HR manager's desk to a demo company seeded before it existed; nothing else is touched
      const tenant = await services.tenants.resolveBySlug(DEMO_SLUG);
      if (!tenant) throw new Error("There is no demo company. Seed it first: ROLE=demo node dist/demo.js seed");
      // a demo seeded before D194 gets the office roles' own self-service now rather than at the nightly role sync (additive, idempotent)
      await services.roles.syncDefaults(tenant.id);
      for (const x of await seedHrDesk(services, tenant.id, services.clock.now())) console.log(`  - ${x}`);
      return;
    }
    // DEMO_PASSWORD (made-up demo data only) lets the owner choose the shared password, e.g. for testers; otherwise a random one is made and shown
    const chosen = process.env["DEMO_PASSWORD"];
    const s = await seedDemo(services, { manifest: loadPackManifest(), ...(chosen ? { password: chosen } : {}) });
    console.log(`\nDemo company created: ${s.company} (${s.employees} fake employees). Pay period to run: ${s.payPeriod.start} to ${s.payPeriod.end}, pay date ${s.payPeriod.pay}.`);
    console.log(`Every account below has the same password, shown only now:  ${s.password}\n`);
    console.log("Company code (the 'Company' box on the sign-in page): " + s.company + "   |   platform company code: " + s.platform);
    for (const a of s.accounts) console.log(`  ${a.role.padEnd(24)} ${a.name.padEnd(26)} ${a.email}`);
    console.log("\nEmployees and their government numbers (all made up; they belong to nobody):");
    console.log(`  ${"No.".padEnd(10)} ${"Name".padEnd(20)} ${"Department".padEnd(20)} ${"Type".padEnd(13)} ${"SSS".padEnd(14)} ${"PhilHealth".padEnd(16)} ${"Pag-IBIG".padEnd(15)} TIN`);
    for (const e of s.people) console.log(`  ${e.employeeNo.padEnd(10)} ${e.name.padEnd(20)} ${e.department.padEnd(20)} ${e.type.padEnd(13)} ${e.sssNo.padEnd(14)} ${e.philhealthNo.padEnd(16)} ${e.pagibigNo.padEnd(15)} ${e.tin}`);
    console.log(`\nThree months of time, leave and approval scenarios, ${s.month.from} to ${s.month.to} and today:`);
    for (const x of s.month.scenarios) console.log(`  - ${x}`);
    console.log(`\nSample pay runs, already paid (${s.samplePayRuns.payslips} payslips; each person sees theirs under My payslips):`);
    for (const r of s.samplePayRuns.runs) console.log(`  ${r.start} to ${r.end}, pay date ${r.pay}`);
    console.log("\nEverything is made-up data, and the Country Pack's rules are UNVERIFIED: the payroll figures are for demonstration only.");
  } finally {
    await services.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
