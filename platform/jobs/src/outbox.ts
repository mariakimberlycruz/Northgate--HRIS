import { newId, type Clock, type Db, type Tx } from "@northgate/platform-db";

export interface OutboxMessage {
  id: string;
  tenantId: string;
  topic: string;
  payload: Record<string, unknown>;
  /** Delivery attempt this is (1 for the first). */
  attempts: number;
}

/** Handlers must be idempotent: delivery is at-least-once (a worker may die after delivering, before marking). */
export type OutboxHandler = (message: OutboxMessage) => Promise<void>;

export interface NewOutboxMessage {
  tenantId: string;
  topic: string;
  /** Ids and non-sensitive data only. Never salary, government IDs, bank details or secrets. */
  payload: Record<string, unknown>;
  /** A second message with the same key for the same tenant is ignored. */
  dedupeKey?: string;
  availableAt?: Date;
}

export interface OutboxOptions {
  /** BRS C5: max 8 attempts, then dead-letter. */
  maxAttempts?: number;
  /** How long a claim holds a message before another worker may take it over. */
  leaseMs?: number;
  /** BRS C5: alert when the dead-letter queue exceeds this. */
  deadLetterAlertThreshold?: number;
  /** Only claim topics starting with this. Unset in production; lets tests keep their queues apart. */
  topicPrefix?: string;
  /** Only claim this tenant's messages. Unset in production; lets tests keep their queues apart. */
  tenantId?: string;
}

export interface DispatchResult {
  claimed: number;
  delivered: number;
  retried: number;
  dead: number;
}

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;

/** Exponential: 30 s, 1 min, 2 min, ... capped at 1 h. `attempt` is the attempt that just failed (1-based). */
export function backoffMs(attempt: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** (Math.max(1, attempt) - 1), MAX_BACKOFF_MS);
}

/**
 * Transactional outbox (BRS C5). `enqueue` runs inside the business transaction, so the message exists if and only if
 * the change committed. The worker side claims due messages across tenants with SKIP LOCKED and a lease, runs the
 * handler for the topic, and marks the result. Delivery never blocks or fails the business transaction.
 */
export class OutboxService {
  private readonly handlers = new Map<string, OutboxHandler[]>();
  private readonly maxAttempts: number;
  private readonly leaseMs: number;
  private readonly alertThreshold: number;
  private readonly topicPrefix: string | null;
  private readonly tenantId: string | null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    opts: OutboxOptions = {},
  ) {
    this.maxAttempts = opts.maxAttempts ?? 8;
    this.leaseMs = opts.leaseMs ?? 5 * 60_000;
    this.alertThreshold = opts.deadLetterAlertThreshold ?? 100;
    this.topicPrefix = opts.topicPrefix ?? null;
    this.tenantId = opts.tenantId ?? null;
  }

  backoffMs(attempt: number): number {
    return backoffMs(attempt);
  }

  /** Several modules may react to one topic; each handler must be idempotent, because a failure of one retries them all. */
  register(topic: string, handler: OutboxHandler): void {
    this.handlers.set(topic, [...(this.handlers.get(topic) ?? []), handler]);
  }

  async enqueue(tx: Tx, m: NewOutboxMessage): Promise<void> {
    await tx.query(
      `INSERT INTO outbox (id, tenant_id, topic, payload, dedupe_key, next_attempt_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [newId(), m.tenantId, m.topic, JSON.stringify(m.payload), m.dedupeKey ?? null, m.availableAt ?? this.clock.now()],
    );
  }

  /** Takes due messages (and those whose lease expired), counting the attempt. Exposed for tests and tooling. */
  async claimBatch(limit = 50): Promise<OutboxMessage[]> {
    const now = this.clock.now();
    const leaseUntil = new Date(now.getTime() + this.leaseMs);
    const rows = await this.db.withWorker((tx) =>
      tx.query(
        `UPDATE outbox o SET attempts = o.attempts + 1, locked_until = $2
          WHERE o.id IN (
            SELECT id FROM outbox
             WHERE status = 'pending' AND next_attempt_at <= $1 AND (locked_until IS NULL OR locked_until <= $1)
               AND ($4::text IS NULL OR starts_with(topic, $4)) AND ($5::uuid IS NULL OR tenant_id = $5)
             ORDER BY next_attempt_at, id LIMIT $3 FOR UPDATE SKIP LOCKED)
          RETURNING o.id, o.tenant_id, o.topic, o.payload, o.attempts`,
        [now, leaseUntil, limit, this.topicPrefix, this.tenantId],
      ),
    );
    return rows.map((r) => ({
      id: r["id"] as string,
      tenantId: r["tenant_id"] as string,
      topic: r["topic"] as string,
      payload: r["payload"] as Record<string, unknown>,
      attempts: r["attempts"] as number,
    }));
  }

  async dispatchBatch(limit = 50): Promise<DispatchResult> {
    const batch = await this.claimBatch(limit);
    const result: DispatchResult = { claimed: batch.length, delivered: 0, retried: 0, dead: 0 };
    for (const m of batch) {
      try {
        const handlers = this.handlers.get(m.topic);
        if (!handlers || handlers.length === 0) throw new Error(`no handler registered for topic "${m.topic}"`);
        for (const handler of handlers) await handler(m);
        await this.db.withWorker((tx) =>
          tx.query(
            `UPDATE outbox SET status='delivered', delivered_at=$2, locked_until=NULL, last_error=NULL WHERE id=$1`,
            [m.id, this.clock.now()],
          ),
        );
        result.delivered++;
      } catch (err) {
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
        if (m.attempts >= this.maxAttempts) {
          await this.db.withWorker((tx) =>
            tx.query(`UPDATE outbox SET status='dead', locked_until=NULL, last_error=$2 WHERE id=$1`, [m.id, message]),
          );
          result.dead++;
        } else {
          const next = new Date(this.clock.now().getTime() + backoffMs(m.attempts));
          await this.db.withWorker((tx) =>
            tx.query(`UPDATE outbox SET locked_until=NULL, next_attempt_at=$2, last_error=$3 WHERE id=$1`, [m.id, next, message]),
          );
          result.retried++;
        }
      }
    }
    return result;
  }

  /**
   * Puts dead-lettered messages back in the queue with a fresh set of attempts ("replay from the DLQ", BRS 13.3).
   * Narrow it with a topic or message ids; returns how many were replayed.
   */
  async replayDead(filter: { topic?: string; ids?: string[] } = {}): Promise<number> {
    const rows = await this.db.withWorker((tx) =>
      tx.query(
        `UPDATE outbox SET status = 'pending', attempts = 0, next_attempt_at = $1, locked_until = NULL, last_error = NULL
          WHERE status = 'dead' AND ($2::text IS NULL OR topic = $2) AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
            AND ($4::uuid IS NULL OR tenant_id = $4)
          RETURNING id`,
        [this.clock.now(), filter.topic ?? null, filter.ids ?? null, this.tenantId],
      ),
    );
    return rows.length;
  }

  async stats(): Promise<{ pending: number; dead: number; alert: boolean }> {
    const rows = await this.db.withWorker((tx) =>
      tx.query(`SELECT status, count(*)::int AS n FROM outbox WHERE status IN ('pending','dead') GROUP BY status`),
    );
    const n = (s: string) => (rows.find((r) => r["status"] === s)?.["n"] as number | undefined) ?? 0;
    const dead = n("dead");
    return { pending: n("pending"), dead, alert: dead > this.alertThreshold };
  }
}
