import type { Db } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";

/** Structural, so this file needs only what it calls. */
export interface BackfillDeps {
  db: Db;
  outputs: { generatePayslips(tenantId: string, principal: Principal, runId: string): Promise<{ generated: number; unchanged: number }> };
  /** The person who locked the run, as the payroll rules see them. */
  loadPrincipal(tenantId: string, userId: string): Promise<Principal>;
}

/** Runs handled per company in one pass, newest first, so a long backlog never holds up the current pay run. */
export const BACKFILL_RUNS_PER_PASS = 10;

/**
 * Makes payslips that should exist and do not (D320). A locked, paid or posted run has one payslip per person paid. They are normally made when the run is
 * locked (D318), but a run locked earlier, or one whose payslips failed to make, has none. This job makes them as the person who locked the run, so
 * the file records who was responsible. It is safe to run any time: a run with all its payslips is not touched, and once the backlog is done it does
 * nothing. The release e-mails (D285) then follow on their own for any run still inside the notice window. Failures are collected and thrown at
 * the end so the job is seen to fail, and the run is tried again on the next pass.
 */
export class PayslipBackfill {
  constructor(private readonly d: BackfillDeps) {}

  /** One company: returns how many runs had payslips made. */
  async sweep(tenantId: string): Promise<{ runs: number; payslips: number }> {
    const runs = await this.d.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT r.id, r.locked_by FROM payroll_run r
          WHERE r.status IN ('locked', 'paid', 'posted') AND r.deleted_at IS NULL AND r.locked_by IS NOT NULL
            AND EXISTS (SELECT 1 FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id
                         WHERE re.run_id = r.id AND re.status = 'computed' AND e.deleted_at IS NULL AND e.erased_at IS NULL
                           AND NOT EXISTS (SELECT 1 FROM payroll_output o WHERE o.run_id = r.id AND o.employee_id = re.employee_id AND o.kind = 'payslip'))
          ORDER BY r.pay_date DESC, r.id LIMIT $1`,
        [BACKFILL_RUNS_PER_PASS],
      ),
    );
    let made = 0;
    let done = 0;
    for (const r of runs) {
      const principal = await this.d.loadPrincipal(tenantId, r["locked_by"]);
      const res = await this.d.outputs.generatePayslips(tenantId, principal, r["id"]);
      made += res.generated;
      done++;
    }
    return { runs: done, payslips: made };
  }

  /** The job: every active customer company. */
  async sweepAll(): Promise<{ tenants: number; runs: number; payslips: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let runs = 0;
    let payslips = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        const r = await this.sweep(t["id"]);
        runs += r.runs;
        payslips += r.payslips;
      } catch (err) {
        failures.push(`${t["id"]}: ${(err as Error).message}`);
      }
    }
    if (failures.length > 0) throw new Error(`Payslip backfill failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, runs, payslips };
  }
}
