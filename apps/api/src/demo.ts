import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { createSecrets, createStorageFromSettings, kmsOptionsFromEnv, type StorageAdapter } from "@northgate/platform-adapters";
import type { Principal } from "@northgate/platform-identity";
import { loadConfig } from "@northgate/validation";
import { buildServices, type Services } from "./compose.js";

/**
 * THE DEMO COMPANY (decision D165). One fake company, "Acme Demo Corporation", with fake people, for a walkthrough on a developer or demo machine.
 *
 *   ROLE=demo node dist/demo.js seed      creates it and prints the sign-in details (once)
 *   ROLE=demo node dist/demo.js cleanup   removes it, every row and every stored file, as if it had never been made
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

/** The business day that starts the pay period the walkthrough runs: the first half of last month, so punches are all in the past. */
export function demoPeriod(now: Date): { start: string; end: string; pay: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const first = new Date(Date.UTC(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1, 1));
  const start = iso(first);
  return { start, end: addDays(start, 14), pay: addDays(start, 19) };
}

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
  for (const [prefix, role, name] of [["root2", "platform_super_admin", "Demo Platform Admin Two"], ["specialist", "payroll_specialist", "Demo Payroll Specialist"]] as const) {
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
  let managerId: string | undefined;
  const ordered = [...PEOPLE.filter((p) => p.manager), ...PEOPLE.filter((p) => !p.manager)];
  let n = 0;
  for (const p of ordered) {
    n++;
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
  await c({ code: "SSS_EE", name: "SSS employee", kind: "deduction", source: "rule", ruleKey: "ph.sss_employee", preTax: true, monthlyBasis: "split", remitAgency: "sss", remitPart: "employee", sortOrder: 10 });
  await c({ code: "SSS_ER", name: "SSS employer", kind: "employer_contribution", source: "rule", ruleKey: "ph.sss_employer", monthlyBasis: "split", remitAgency: "sss", remitPart: "employer", sortOrder: 10 });
  await c({ code: "SSS_EC", name: "SSS EC", kind: "employer_contribution", source: "rule", ruleKey: "ph.sss_ec", monthlyBasis: "split", remitAgency: "sss", remitPart: "ec", sortOrder: 11 });
  await c({ code: "PHIC_EE", name: "PhilHealth employee", kind: "deduction", source: "rule", ruleKey: "ph.philhealth_employee", preTax: true, monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employee", sortOrder: 11 });
  await c({ code: "PHIC_ER", name: "PhilHealth employer", kind: "employer_contribution", source: "rule", ruleKey: "ph.philhealth_employer", monthlyBasis: "last_period", remitAgency: "philhealth", remitPart: "employer", sortOrder: 12 });
  await c({ code: "WHT", name: "Withholding tax", kind: "tax", source: "rule", ruleKey: "ph.bir_withholding_semi_monthly", applyWhen: "not_year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 10 });
  await c({ code: "WHT_YE", name: "Year-end tax adjustment", kind: "tax", source: "rule", ruleKey: "ph.bir_year_end_adjustment", applyWhen: "year_end", remitAgency: "bir", remitPart: "tax", sortOrder: 11 });
  const group = (await P.createGroup(T, owner, { code: "SEMI", name: "Semi-monthly", frequency: "semi_monthly", hoursPerDay: "8" })).id;
  for (const p of PEOPLE) await P.addMember(T, owner, group, { employeeId: empId[emailOf(p)]!, effectiveFrom: p.hired });

  // ---- time and attendance: a day shift for everyone and a half month of punches ----
  const period = demoPeriod(now);
  const A = services.attendance;
  await A.setupWorkflows(T, hr);
  const shift = (await A.createShift(T, hr, { code: "DAY", name: "Day shift", kind: "fixed", start: "08:00", end: "17:00", breakMinutes: 60 })).id;
  for (const p of PEOPLE) await A.assignShift(T, hr, empId[emailOf(p)]!, { shiftId: shift, effectiveFrom: p.hired > "2026-01-01" ? p.hired : "2026-01-01" });
  const rows: Array<{ employeeNo: string; punchedAt: string; direction: "in" | "out" }> = [];
  const numbers = await services.db.withTenant(T, (tx) => tx.query(`SELECT id, employee_no FROM employee`));
  const noOf = new Map(numbers.map((r) => [r["id"] as string, r["employee_no"] as string]));
  PEOPLE.forEach((p, i) => {
    const no = noOf.get(empId[emailOf(p)]!)!;
    for (let d = period.start; d <= period.end; d = addDays(d, 1)) {
      if (weekday(d) === 0 || weekday(d) === 6 || d < p.hired) continue;
      const k = (Number(d.slice(8)) + i) % 11; // a few lates, an undertime and one absence each, spread across people
      if (k === 0 && i % 3 === 0) continue; // absent
      rows.push({ employeeNo: no, punchedAt: stamp(d, k === 1 ? "08:25" : "07:58"), direction: "in" });
      rows.push({ employeeNo: no, punchedAt: stamp(d, k === 2 ? "16:00" : k === 3 ? "19:00" : "17:02"), direction: "out" });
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
  const ana = PEOPLE.find((p) => p.first === "Ana")!;
  let start = addDays(today, 14);
  while (weekday(start) !== 1) start = addDays(start, 1);
  const end = addDays(start, 1);
  await L.request(T, await principal(T, emailOf(ana)), { leaveTypeId: vl, startDate: start, endDate: end, reason: "Family trip (demo data)" });

  // ---- privacy: an access request waiting for the data protection officer ----
  await services.privacy.requests.create(T, dpo, { employeeId: empId[emailOf(PEOPLE.find((p) => p.first === "Jun")!)]!, requestType: "access", channel: "email", details: "Asked for a copy of the data held about them (demo data)." });

  return { company: DEMO_SLUG, platform: DEMO_PLATFORM_SLUG, password, accounts: [...accounts, ...extra], employees: PEOPLE.length, payPeriod: period, pendingLeave: { employee: "Ana Reyes", start, end } };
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
  if (command !== "seed" && command !== "cleanup") throw new Error("Usage: demo seed | demo cleanup");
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
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: config.kmsProvider === "local" ? Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64") : Buffer.alloc(0),
    kmsProvider: config.kmsProvider,
    kmsOptions: kmsOptionsFromEnv(config.kmsProvider, process.env),
  });
  try {
    const s = await seedDemo(services, { manifest: loadPackManifest() });
    console.log(`\nDemo company created: ${s.company} (${s.employees} fake employees). Pay period to run: ${s.payPeriod.start} to ${s.payPeriod.end}, pay date ${s.payPeriod.pay}.`);
    console.log(`Every account below has the same password, shown only now:  ${s.password}\n`);
    console.log("Company code (the 'Company' box on the sign-in page): " + s.company + "   |   platform company code: " + s.platform);
    for (const a of s.accounts) console.log(`  ${a.role.padEnd(24)} ${a.name.padEnd(26)} ${a.email}`);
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
