import pg from "pg";
import { isUuid } from "./ids.js";

export interface Tx {
  query<R extends Record<string, any> = Record<string, any>>(text: string, values?: unknown[]): Promise<R[]>;
}

class PgTx implements Tx {
  constructor(private readonly client: pg.PoolClient) {}
  async query<R extends Record<string, any> = Record<string, any>>(text: string, values?: unknown[]): Promise<R[]> {
    const res = await this.client.query(text, values as unknown[] | undefined);
    return res.rows as R[];
  }
}

export interface DbOptions {
  /** Connection as the `northgate_app` role: RLS applies, no BYPASSRLS. */
  appUrl: string;
  /** Connection as the `northgate_platform` role: sees tenant rows only. Optional for worker roles. */
  platformUrl?: string;
  /** Connection as the `northgate_worker` role: cross-tenant queue and audit access, no HR data. Worker role only. */
  workerUrl?: string;
  max?: number;
}

/**
 * Every query runs in a transaction. Tenant context is set with a transaction-local setting that the RLS policies
 * read, so it cannot leak between pooled connections.
 */
export class Db {
  private readonly app: pg.Pool;
  private readonly platform: pg.Pool | undefined;
  private readonly worker: pg.Pool | undefined;

  constructor(opts: DbOptions) {
    this.app = new pg.Pool({ connectionString: opts.appUrl, max: opts.max ?? 10 });
    this.platform = opts.platformUrl ? new pg.Pool({ connectionString: opts.platformUrl, max: 3 }) : undefined;
    this.worker = opts.workerUrl ? new pg.Pool({ connectionString: opts.workerUrl, max: 5 }) : undefined;
  }

  private async run<T>(
    pool: pg.Pool,
    setup: ((c: pg.PoolClient) => Promise<unknown>) | undefined,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (setup) await setup(client);
      const out = await fn(new PgTx(client));
      await client.query("COMMIT");
      return out;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* connection already broken */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!isUuid(tenantId)) throw new Error("withTenant requires a tenant UUID");
    return this.run(this.app, (c) => c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]), fn);
  }

  /** No tenant context. Under RLS this sees nothing; used for the pre-auth slug lookup function only. */
  anonymous<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(this.app, undefined, fn);
  }

  withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!this.platform) throw new Error("Platform database connection is not configured");
    return this.run(this.platform, undefined, fn);
  }

  /** Cross-tenant, no tenant context. Only the queue, audit verification and tenant list are reachable by grant. */
  withWorker<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!this.worker) throw new Error("Worker database connection is not configured");
    return this.run(this.worker, undefined, fn);
  }

  async close(): Promise<void> {
    await this.app.end();
    await this.platform?.end();
    await this.worker?.end();
  }
}
