import { recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { revokeSessionsInTx, syncManagerRolesIn } from "@northgate/platform-identity";
import type { SeatService } from "@northgate/platform-tenant";
import { DomainError } from "@northgate/validation";
import { businessDate } from "./access.js";

type Row = Record<string, any>;

/**
 * Status, seat, linked account and sessions all change together with a separation: the employee becomes separated, the
 * seat is freed, the login is disabled and every session ends. Runs in the caller's transaction.
 */
export async function applySeparation(tx: Tx, tenantId: string, emp: Row, on: string, actorUserId: string | null, now: Date): Promise<void> {
  await tx.query(`UPDATE employee SET status = 'separated', separated_on = $2::date, updated_by = $3 WHERE id = $1`, [emp["id"], on, actorUserId]);
  if (emp["user_id"]) {
    const disabled = await tx.query(`UPDATE app_user SET status = 'disabled' WHERE id = $1 AND status = 'active' RETURNING id`, [emp["user_id"]]);
    await revokeSessionsInTx(tx, { userId: emp["user_id"] }, "employee_separated", now);
    if (disabled.length > 0) {
      await recordAudit(tx, { tenantId, action: "user.disabled", entity: "app_user", entityId: emp["user_id"], actorUserId, reason: "employee_separated", occurredAt: now });
    }
  }
}

/** The daily jobs: separations whose date has arrived, and pre-hires whose hire date has arrived. Needs no key material. */
export class HrSweeper {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly seats: SeatService,
  ) {}

  private today(): string {
    return businessDate(this.clock.now());
  }

  async sweepSeparations(tenantId: string): Promise<number> {
    return this.db.withTenant(tenantId, async (tx) => {
      const due = await tx.query(
        `SELECT e.*, to_char(m.effective_from,'YYYY-MM-DD') AS sep_on FROM employee e
           JOIN employment m ON m.employee_id = e.id AND m.event_type = 'separation' AND m.deleted_at IS NULL AND m.effective_from <= $1::date
          WHERE e.status <> 'separated' AND e.deleted_at IS NULL ORDER BY e.id FOR UPDATE OF e`,
        [this.today()],
      );
      for (const r of due) await applySeparation(tx, tenantId, r, r["sep_on"], null, this.clock.now());
      return due.length;
    });
  }

  /** Activates pre-hires whose date has come, if a seat is free; a blocked one is audited and tried again tomorrow. */
  async activatePreHires(tenantId: string): Promise<{ activated: number; blocked: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const due = await tx.query(`SELECT id FROM employee WHERE status = 'pre_hire' AND date_hired <= $1::date AND deleted_at IS NULL ORDER BY date_hired, id FOR UPDATE`, [this.today()]);
      let activated = 0;
      let blocked = 0;
      for (const e of due) {
        await tx.query("SAVEPOINT activate_one");
        try {
          await this.seats.assertCanActivateIn(tx, tenantId);
          await tx.query(`UPDATE employee SET status = 'active' WHERE id = $1`, [e["id"]]);
          await tx.query("RELEASE SAVEPOINT activate_one");
          activated++;
        } catch (err) {
          await tx.query("ROLLBACK TO SAVEPOINT activate_one");
          if (!(err instanceof DomainError)) throw err;
          blocked++;
          await recordAudit(tx, { tenantId, action: "employee.activation_blocked", entity: "employee", entityId: e["id"], after: { reason: err.code }, occurredAt: this.clock.now() });
        }
      }
      return { activated, blocked };
    });
  }

  /** People who have reports today and an account without the Manager role get it (D240): reporting lines dated ahead, and anything missed. */
  async syncManagerRoles(tenantId: string): Promise<number> {
    return this.db.withTenant(tenantId, (tx) => syncManagerRolesIn(tx, tenantId, null, this.today(), this.clock.now()));
  }

  /** Both sweeps for every active customer tenant. Failures are collected and thrown at the end so the job is seen to fail. */
  async sweepAll(): Promise<{ tenants: number; separated: number; activated: number; blocked: number; managers: number }> {
    const tenants = await this.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const total = { tenants: tenants.length, separated: 0, activated: 0, blocked: 0, managers: 0 };
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        total.separated += await this.sweepSeparations(t["id"]);
        const a = await this.activatePreHires(t["id"]);
        total.activated += a.activated;
        total.blocked += a.blocked;
        total.managers += await this.syncManagerRoles(t["id"]);
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`HR daily sweep failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return total;
  }
}
