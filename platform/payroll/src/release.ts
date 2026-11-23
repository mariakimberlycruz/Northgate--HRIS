import { newId, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";

/** Structural, so this package does not depend on the jobs package. */
export interface ReleaseOutbox {
  enqueue(tx: Tx, m: { tenantId: string; topic: string; payload: Record<string, unknown>; dedupeKey: string; availableAt?: Date }): Promise<void>;
}

export interface ReleaseDeps {
  db: Db;
  clock: Clock;
  outbox: ReleaseOutbox;
}

/** How long after the pay date a person may still be told: a run marked paid late is still announced, old runs never are. */
export const RELEASE_NOTICE_DAYS = 7;

const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Payslip release notices (D285). A payslip is released when its run is paid or posted and the pay date has come (D94); the person paid is
 * then told once, in the app and by e-mail, through the `payslip.released` notification. Nothing about the pay is in the event: the notice
 * reads the period and pay date only. A row in payslip_release_notice, written in the same transaction as the event, makes it once per person
 * per run however often the job runs. Only runs whose pay date is today or in the last RELEASE_NOTICE_DAYS days are considered.
 */
export class PayslipReleaseNotifier {
  constructor(private readonly d: ReleaseDeps) {}

  /** One company: returns how many people were told. */
  async sweep(tenantId: string): Promise<number> {
    const today = businessDate(this.d.clock.now());
    const now = this.d.clock.now();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const due = await tx.query(
        `SELECT DISTINCT o.run_id, o.employee_id, e.user_id
           FROM payroll_output o
           JOIN payroll_run r ON r.id = o.run_id
           JOIN payroll_run_employee re ON re.run_id = r.id AND re.employee_id = o.employee_id AND re.status = 'computed'
           JOIN employee e ON e.id = o.employee_id
           JOIN app_user u ON u.id = e.user_id AND u.status = 'active' AND u.deleted_at IS NULL
          WHERE o.kind = 'payslip' AND r.status IN ('paid', 'posted') AND r.deleted_at IS NULL
            AND r.pay_date <= $1::date AND r.pay_date >= $2::date
            AND e.deleted_at IS NULL AND e.erased_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM payslip_release_notice n WHERE n.run_id = o.run_id AND n.employee_id = o.employee_id)
          ORDER BY o.run_id, o.employee_id`,
        [today, addDays(today, -RELEASE_NOTICE_DAYS)],
      );
      let told = 0;
      for (const p of due) {
        const made = await tx.query(
          `INSERT INTO payslip_release_notice (id, tenant_id, run_id, employee_id, user_id, notified_at) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, run_id, employee_id) DO NOTHING RETURNING id`,
          [newId(), tenantId, p["run_id"], p["employee_id"], p["user_id"], now],
        );
        if (made.length === 0) continue;
        await this.d.outbox.enqueue(tx, {
          tenantId,
          topic: "payslip.released",
          payload: { runId: p["run_id"], employeeId: p["employee_id"], userId: p["user_id"] },
          dedupeKey: `payslip.released:${p["run_id"]}:${p["employee_id"]}`,
          availableAt: now,
        });
        told++;
      }
      return told;
    });
  }

  /** The job: every active customer company. Failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<{ tenants: number; told: number }> {
    const tenants = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let told = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        told += await this.sweep(t["id"]);
      } catch (err) {
        failures.push(`${t["id"]}: ${(err as Error).message}`);
      }
    }
    if (failures.length > 0) throw new Error(`Payslip release notices failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, told };
  }
}
