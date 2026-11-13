import { DomainError } from "@northgate/validation";
import { newId, type Clock, type Db, type Tx } from "@northgate/platform-db";

export class SeatLimitExceededError extends DomainError {
  constructor(limit: number) {
    super(
      409,
      "seat_limit_exceeded",
      `The plan seat limit of ${limit} active employees has been reached. Contact your administrator to add seats.`,
    );
  }
}

/** Counts active seats (active employees). The employee table arrives in Block 6, which supplies the real counter. */
export interface ActiveSeatCounter {
  count(tx: Tx, tenantId: string): Promise<number>;
}

/** Placeholder until Block 6. Deliberately named so nobody mistakes it for real metering. */
export const zeroSeatCounter: ActiveSeatCounter = { count: async () => 0 };

export interface SeatStatus {
  limit: number;
  used: number;
  available: number;
}

export class SeatService {
  constructor(
    private readonly db: Db,
    private readonly counter: ActiveSeatCounter,
    private readonly clock: Clock,
  ) {}

  async status(tenantId: string): Promise<SeatStatus> {
    return this.db.withTenant(tenantId, (tx) => this.statusIn(tx, tenantId));
  }

  private async statusIn(tx: Tx, tenantId: string): Promise<SeatStatus> {
    const rows = await tx.query(`SELECT seat_limit FROM tenant WHERE id = $1`, [tenantId]);
    if (!rows[0]) throw new DomainError(404, "not_found", "Tenant not found.");
    const limit = rows[0]["seat_limit"] as number;
    const used = await this.counter.count(tx, tenantId);
    return { limit, used, available: Math.max(0, limit - used) };
  }

  /**
   * The same check, inside the caller's transaction. A per-tenant advisory lock (held until the transaction ends)
   * makes concurrent hires queue up, so two of them can never both take the last seat.
   */
  async assertCanActivateIn(tx: Tx, tenantId: string, additional = 1): Promise<void> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 5))`, [`seats:${tenantId}`]);
    const s = await this.statusIn(tx, tenantId);
    if (s.used + additional > s.limit) throw new SeatLimitExceededError(s.limit);
  }

  /**
   * For re-enabling an account (D168): refuses while the company is at or over its limit. It does not take a seat (a seat is an active employee, and
   * an account is not one), it only declines to bring someone back while there is no room. Made in the caller's transaction, under the same
   * per-company lock as a hire, so it is decided against the count as it really is. The platform's own company has no seats and is never refused.
   */
  async assertRoomForReEnableIn(tx: Tx, tenantId: string): Promise<void> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 5))`, [`seats:${tenantId}`]);
    const [t] = await tx.query(`SELECT kind FROM tenant WHERE id = $1`, [tenantId]);
    if (!t) throw new DomainError(404, "not_found", "Tenant not found.");
    if (t["kind"] === "platform") return;
    const s = await this.statusIn(tx, tenantId);
    if (s.used >= s.limit) {
      throw new DomainError(
        409,
        "seat_limit_exceeded",
        `This company is at its seat limit (${s.used} of ${s.limit} seats in use), so this account cannot be re-enabled yet. Ask the platform to add seats, or end someone's employment first.`,
      );
    }
  }

  /** Blocks creating new active employees past the limit. Never blocks payroll for existing employees (C1). */
  async assertCanActivate(tenantId: string, additional = 1): Promise<void> {
    const s = await this.status(tenantId);
    if (s.used + additional > s.limit) throw new SeatLimitExceededError(s.limit);
  }

  /** Nightly metering: one snapshot per tenant per Manila business day, updated in place if re-run. */
  async meter(tenantId: string): Promise<SeatStatus> {
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(this.clock.now());
    return this.db.withTenant(tenantId, async (tx) => {
      const s = await this.statusIn(tx, tenantId);
      await tx.query(
        `INSERT INTO tenant_seat_snapshot (id, tenant_id, snapshot_date, active_seats, seat_limit)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, snapshot_date) DO UPDATE SET active_seats = EXCLUDED.active_seats, seat_limit = EXCLUDED.seat_limit`,
        [newId(), tenantId, date, s.used, s.limit],
      );
      return s;
    });
  }
}
