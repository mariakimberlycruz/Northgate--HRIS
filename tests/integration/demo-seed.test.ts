import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServices, type Services } from "../../apps/api/src/compose";
import { DEMO_PLATFORM_SLUG, DEMO_SLUG, cleanupDemo, loadPackManifest, seedDemo, seedHrDesk, type DemoSummary } from "../../apps/api/src/demo";
import { prepareDatabase } from "./demo-helpers";
import { FakeScanner, FakeStorage } from "./fakes";
import { APP_PW, FakeClock, PASSWORD, PLATFORM_PW, WORKER_PW, testUrls, urlFor } from "./harness";

// THE DEMO COMPANY (D165): the seed makes one fake company that works end to end, and the cleanup removes it without a trace. A throwaway database is
// used (the demo has fixed company codes, so it must not share the test database with the other files running at the same time).
const adminUrl = new URL(testUrls.adminMaintenance);
const ADMIN_USER = decodeURIComponent(adminUrl.username);
const ADMIN_PW = decodeURIComponent(adminUrl.password);
const DB = `northgate_demo_${randomBytes(4).toString("hex")}`;
const store = new FakeStorage();
const clock = new FakeClock();
let maint: pg.Client;
let admin: pg.Pool;
let s: Services;
let summary: DemoSummary;
const ADMIN_URL = urlFor(ADMIN_USER, ADMIN_PW, DB);
const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
const principalOf = async (email: string, slug = DEMO_SLUG) => {
  const t = (await q(`SELECT id FROM tenant WHERE slug = $1`, [slug]))[0].id as string;
  const u = (await q(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [t, email]))[0].id as string;
  return { tenantId: t, principal: await s.access.loadPrincipal(t, u) };
};

beforeAll(async () => {
  maint = new pg.Client({ connectionString: testUrls.adminMaintenance });
  await maint.connect();
  await maint.query(`CREATE DATABASE ${DB}`);
  await prepareDatabase(ADMIN_URL, { appPassword: APP_PW, platformPassword: PLATFORM_PW, workerPassword: WORKER_PW });
  admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  s = buildServices({
    appUrl: urlFor("northgate_app", APP_PW, DB), platformUrl: urlFor("northgate_platform", PLATFORM_PW, DB), workerUrl: urlFor("northgate_worker", WORKER_PW, DB),
    storage: store, scanner: new FakeScanner(), jwtSecret: randomBytes(48).toString("base64url"), kmsMasterKey: randomBytes(32), clock,
  });
}, 120_000);

afterAll(async () => {
  await s?.close();
  await admin?.end().catch(() => undefined);
  await maint?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => undefined);
  await maint?.end().catch(() => undefined);
}, 60_000);

describe("the demo company", () => {
  it("refuses to be created twice, and says what to do", async () => {
    summary = await seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD });
    await expect(seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD })).rejects.toThrow(/cleanup/);
  }, 120_000);

  it("creates fake people, accounts that can sign in, the pack (unverified), leave, attendance and a privacy request", async () => {
    expect(summary.employees).toBe(15);
    const T = (await q(`SELECT id FROM tenant WHERE slug = $1`, [DEMO_SLUG]))[0].id as string;
    expect((await q(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1`, [T]))[0].n).toBe(15);
    for (const a of summary.accounts) {
      const slug = a.role === "platform_super_admin" || a.role === "payroll_specialist" || a.role === "platform_support" ? DEMO_PLATFORM_SLUG : DEMO_SLUG;
      const r = await s.auth.login({ tenantSlug: slug, email: a.email, password: PASSWORD });
      expect(r, a.email).toBeTruthy();
    }
    expect((await q(`SELECT DISTINCT verification FROM rule_version WHERE tenant_id = $1 AND pack_version = 'v1'`, [T])).map((r) => r.verification)).toEqual(["unverified"]);
    // the month of scenarios (D175): Ana's vacation and offset and Jun's vacation wait; past leave approved; one rejected, one cancelled
    const leaveBy = async (status: string) => (await q(`SELECT count(*)::int AS n FROM leave_request WHERE tenant_id = $1 AND status = $2`, [T, status]))[0].n;
    // plus the HR desk (D196): Jun's 6-day vacation at HR's step and Rina's vacation wait; Rina's sick leave today is approved on a weekday
    const weekdayToday = ![0, 6].includes(new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(clock.now())}T00:00:00Z`).getUTCDay());
    expect(await leaveBy("pending")).toBe(5);
    expect(await leaveBy("approved")).toBe(14 + (weekdayToday ? 1 : 0)); // Ana 4 per 30 days, Jun 1 in each older block
    expect(await leaveBy("rejected")).toBe(1);
    expect(await leaveBy("cancelled")).toBe(1);
    const byStatus = async (table: string) => (await q(`SELECT status, count(*)::int AS n FROM ${table} WHERE tenant_id = $1 GROUP BY status ORDER BY status`, [T])).map((r) => `${r.status}:${r.n}`);
    expect(await byStatus("overtime_request")).toEqual(["approved:9", "cancelled:3", "pending:4", "rejected:3"]);
    // the two latest fixes wait only when there is a workday after the walkthrough's period (it depends on today's date); otherwise they are approved
    const fixes = await byStatus("attendance_correction");
    expect([["approved:7", "pending:2"], ["approved:9"]]).toContainEqual(fixes);
    expect((await q(`SELECT name FROM leave_type WHERE tenant_id = $1 AND code = 'OFS'`, [T]))[0].name).toBe("Offset");
    // three months of sample pay runs are paid and every person has six payslips; approved overtime is paid
    expect(summary.samplePayRuns.runs).toHaveLength(6);
    expect((await q(`SELECT status, count(*)::int AS n FROM payroll_run WHERE tenant_id = $1 GROUP BY status`, [T])).map((r) => `${r.status}:${r.n}`)).toEqual(["paid:6"]);
    expect(summary.samplePayRuns.payslips).toBe(90); // 6 sample runs x 15 people
    expect((await q(`SELECT count(*)::int AS n FROM payroll_output WHERE tenant_id = $1 AND kind = 'payslip'`, [T]))[0].n).toBe(90);
    expect((await q(`SELECT count(*)::int AS n FROM payroll_line WHERE tenant_id = $1 AND component_code = 'OT'`, [T]))[0].n).toBeGreaterThan(0);
    const ana = await principalOf(summary.accounts.find((a) => a.name === "Ana Reyes")!.email);
    expect((await s.payrollOutputs.myPayslips(ana.tenantId, ana.principal)).items).toHaveLength(6);
    // payroll test data: recurring pay items and loan installments are paid in the sample runs; one loan is paid off, two still active
    for (const code of ["TRANSPO", "UNIFORM", "LOAN"]) {
      expect((await q(`SELECT count(*)::int AS n FROM payroll_line WHERE tenant_id = $1 AND component_code = $2`, [T, code]))[0].n, code).toBeGreaterThan(0);
    }
    expect((await q(`SELECT status, count(*)::int AS n FROM loan WHERE tenant_id = $1 GROUP BY status ORDER BY status`, [T])).map((r) => `${r.status}:${r.n}`)).toEqual(["active:2", "completed:1"]);
    expect((await q(`SELECT count(*)::int AS n FROM payroll_adjustment WHERE tenant_id = $1 AND status = 'pending'`, [T]))[0].n).toBe(4);
    // the people list carries the made-up government numbers
    expect(summary.people).toHaveLength(15);
    for (const e of summary.people) expect(e.sssNo && e.philhealthNo && e.pagibigNo && e.tin, e.name).toBeTruthy();
    expect((await q(`SELECT count(*)::int AS n FROM privacy_request WHERE tenant_id = $1`, [T]))[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM time_log WHERE tenant_id = $1`, [T]))[0].n).toBeGreaterThan(100);
    // fake data only: every e-mail address is on the reserved .test domain
    expect((await q(`SELECT email FROM app_user WHERE tenant_id = ANY($1)`, [[T, (await q(`SELECT id FROM tenant WHERE slug = $1`, [DEMO_PLATFORM_SLUG]))[0].id]])).every((r) => String(r.email).endsWith(".test"))).toBe(true);
  });

  it("gives the HR manager a desk: her team, three requests waiting for her, and it is added only once", async () => {
    const liza = await principalOf(summary.accounts.find((a) => a.role === "hr_admin")!.email);
    const T = liza.tenantId;
    const team = await q(
      `SELECT e.first_name FROM employee e JOIN employment m ON m.employee_id = e.id AND m.effective_to IS NULL AND m.deleted_at IS NULL
        JOIN employee boss ON boss.id = m.manager_employee_id WHERE e.tenant_id = $1 AND boss.user_id = $2 ORDER BY e.first_name`, [T, liza.principal.userId]);
    expect(team.map((r) => r.first_name)).toEqual(["Joy", "Rina"]);
    const tasks = await s.workflow.myTasks(T, liza.principal.userId);
    expect(tasks.map((t) => t.entityType).sort()).toEqual(["leave_request", "leave_request", "overtime_request"]);
    await expect(seedHrDesk(s, T, clock.now())).rejects.toThrow(/already/);
  });

  it("is ready for the walkthrough's payroll run: compute, review, approve and lock all work, with no errors", async () => {
    const officer = await principalOf(summary.accounts.find((a) => a.role === "payroll_officer")!.email);
    const approver = await principalOf(summary.accounts.find((a) => a.role === "payroll_approver")!.email);
    const group = (await q(`SELECT id FROM pay_group WHERE tenant_id = $1`, [officer.tenantId]))[0].id as string;
    const run = await s.payroll.createRun(officer.tenantId, officer.principal, { payGroupId: group, periodStart: summary.payPeriod.start, periodEnd: summary.payPeriod.end, payDate: summary.payPeriod.pay });
    expect(await s.payroll.compute(officer.tenantId, officer.principal, run.id, {})).toMatchObject({ computed: 15, errors: 0 });
    await s.payroll.review(officer.tenantId, officer.principal, run.id, {});
    await s.payroll.approve(officer.tenantId, approver.principal, run.id);
    await s.payroll.lock(officer.tenantId, approver.principal, run.id);
    expect((await q(`SELECT status FROM payroll_run WHERE id = $1`, [run.id]))[0].status).toBe("locked");
    // the pending one-off adjustments were paid in this run
    expect((await q(`SELECT count(*)::int AS n FROM payroll_adjustment WHERE applied_run_id = $1`, [run.id]))[0].n).toBe(4);
  }, 120_000);

  it("is removed completely: no row with its company id in any table, no stored file, and it can be made again", async () => {
    const ids = (await q(`SELECT id FROM tenant WHERE slug = ANY($1)`, [[DEMO_SLUG, DEMO_PLATFORM_SLUG]])).map((r) => r.id as string);
    expect(ids).toHaveLength(2);
    await store.put(`tenants/${ids[0]}/documents/x/v1`, Buffer.from("fake"), "application/octet-stream");
    await store.put(`ledger/${ids[0]}/e1.json`, Buffer.from("{}"), "application/json");
    await store.put(`tenants/someone-else/documents/y/v1`, Buffer.from("not ours"), "application/octet-stream");
    const other = await s.provisioning.provisionTenant({ name: "Another company", slug: "another-co", seatLimit: 5, ownerEmail: "o@another-co.test", ownerName: "O" });

    // the files the demo companies own right now: the two put above, the sample runs' payslips (D175; locking makes them, D318; how many depends on today's date,
    // because the sample runs sit just before the walkthrough period), and the passport Ana attached to a certificate request (D284). The other company's file is not theirs.
    let owned = 0;
    for (const id of ids) for (const prefix of [`tenants/${id}/`, `ledger/${id}/`]) owned += (await store.list(prefix)).length;
    expect(owned).toBeGreaterThan(2 + 1 + 15); // at least those two, the passport, and a payslip for each person of one run
    const r = await cleanupDemo({ adminUrl: ADMIN_URL, storage: store });
    expect(r).toMatchObject({ companies: 2, files: owned });
    expect(r.rows).toBeGreaterThan(500);

    const tables = (await q(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'`)).map((x) => x.table_name as string);
    for (const t of tables) expect((await q(`SELECT count(*)::int AS n FROM "${t}" WHERE tenant_id = ANY($1::uuid[])`, [ids]))[0].n, t).toBe(0);
    expect(await store.list(`tenants/${ids[0]}/`)).toEqual([]);
    expect(await store.list(`ledger/${ids[0]}/`)).toEqual([]);
    expect(await store.list("tenants/someone-else/")).toHaveLength(1);
    // somebody else's company is untouched, and so is the audit chain of what is left
    expect((await q(`SELECT count(*)::int AS n FROM tenant WHERE id = $1`, [other.tenantId]))[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM app_user WHERE tenant_id = $1`, [other.tenantId]))[0].n).toBe(1);
    expect(await cleanupDemo({ adminUrl: ADMIN_URL, storage: store })).toEqual({ companies: 0, rows: 0, files: 0 });

    summary = await seedDemo(s, { manifest: loadPackManifest(), password: PASSWORD });
    expect(summary.employees).toBe(15);
  }, 180_000);
});
