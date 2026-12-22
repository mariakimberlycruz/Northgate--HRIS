import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const LOCK_KEY = 727_274;

/** Applies pending *.sql files in name order, each in its own transaction. Run as the owner/admin role. */
export async function runMigrations(adminUrl: string, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name as string));
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(`${dir}/${file}`, "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
      applied.push(file);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
  return applied;
}

/** Gives the two application roles a password and LOGIN. Idempotent. */
export async function ensureLoginRoles(
  adminUrl: string,
  passwords: { appPassword: string; platformPassword: string; workerPassword: string },
): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`ALTER ROLE northgate_app LOGIN PASSWORD ${client.escapeLiteral(passwords.appPassword)}`);
    await client.query(`ALTER ROLE northgate_platform LOGIN PASSWORD ${client.escapeLiteral(passwords.platformPassword)}`);
    await client.query(`ALTER ROLE northgate_worker LOGIN PASSWORD ${client.escapeLiteral(passwords.workerPassword)}`);
    // RB-37 step 6: a runaway query or a transaction left open cannot hold the database. Request-time roles get 60 s; the worker, which
    // runs payroll and report jobs, gets 10 minutes. Idle-in-transaction sessions are closed after 5 minutes for all three.
    for (const [role, timeout] of [["northgate_app", "60s"], ["northgate_platform", "60s"], ["northgate_worker", "10min"]] as const) {
      await client.query(`ALTER ROLE ${role} SET statement_timeout = '${timeout}'`);
      await client.query(`ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '5min'`);
    }
  } finally {
    await client.end();
  }
}

export function passwordFromUrl(url: string): string {
  return decodeURIComponent(new URL(url).password);
}
