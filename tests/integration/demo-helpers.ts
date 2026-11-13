import { ensureLoginRoles, runMigrations } from "@northgate/platform-db";
import type { Services } from "../../apps/api/src/compose";
import { DEMO_SLUG, type DemoSummary } from "../../apps/api/src/demo";

// Shared by the demo cleanup tests: a fingerprint of the audit log and of every payroll table, and a locked payroll run made by the demo's own people.
type Query = (sql: string, params?: unknown[]) => Promise<Array<Record<string, any>>>;

export const FINGERPRINT_TABLES = ["audit_log", "payroll_run", "payroll_run_employee", "payroll_line", "payroll_output"] as const;
export type Fingerprint = Record<string, { rows: number; sum: string | null }>;

/** Row count and an md5 over every column of every row, per table: identical before and after means no row was touched, not merely recounted. */
export async function fingerprint(q: Query): Promise<Fingerprint> {
  const out: Fingerprint = {};
  for (const t of FINGERPRINT_TABLES) {
    const r = (await q(`SELECT count(*)::int AS n, md5(string_agg(x::text, '|' ORDER BY x.id)) AS sum FROM "${t}" x`))[0]!;
    out[t] = { rows: r["n"], sum: r["sum"] };
  }
  return out;
}

export const lockedRuns = async (q: Query): Promise<number> => (await q(`SELECT count(*)::int AS n FROM payroll_run WHERE status = 'locked'`))[0]!["n"] as number;

/** Makes sure the demo company has a locked payroll run (through the demo's own payroll officer and approver). Returns how many locked runs exist. */
export async function lockDemoPayroll(s: Services, q: Query, summary: DemoSummary): Promise<number> {
  if ((await lockedRuns(q)) > 0) return lockedRuns(q);
  const tenantId = (await q(`SELECT id FROM tenant WHERE slug = $1`, [DEMO_SLUG]))[0]!["id"] as string;
  const principalOf = async (role: string) => {
    const email = summary.accounts.find((a) => a.role === role)!.email;
    const u = (await q(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [tenantId, email]))[0]!["id"] as string;
    return s.access.loadPrincipal(tenantId, u);
  };
  const officer = await principalOf("payroll_officer");
  const approver = await principalOf("payroll_approver");
  const group = (await q(`SELECT id FROM pay_group WHERE tenant_id = $1`, [tenantId]))[0]!["id"] as string;
  const run = await s.payroll.createRun(tenantId, officer, { payGroupId: group, periodStart: summary.payPeriod.start, periodEnd: summary.payPeriod.end, payDate: summary.payPeriod.pay });
  await s.payroll.compute(tenantId, officer, run.id, {});
  await s.payroll.review(tenantId, officer, run.id, {});
  await s.payroll.approve(tenantId, approver, run.id);
  await s.payroll.lock(tenantId, approver, run.id);
  return lockedRuns(q);
}

/**
 * Migrates a new throwaway database and gives the application roles their passwords. Roles belong to the whole database SERVER, not to one database,
 * so two test files doing this at the same moment can collide ("tuple concurrently updated", or a role created twice). Several files make throwaway
 * databases and the test runner runs files in parallel, so this tries again, a few times, on exactly those errors and no others.
 */
export async function prepareDatabase(adminUrl: string, passwords: { appPassword: string; platformPassword: string; workerPassword: string }): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await runMigrations(adminUrl);
      await ensureLoginRoles(adminUrl, passwords);
      return;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (attempt >= 6 || !/tuple concurrently updated|already exists|deadlock detected/i.test(m)) throw e;
      await new Promise((r) => setTimeout(r, 150 * attempt + Math.floor(Math.random() * 200)));
    }
  }
}
