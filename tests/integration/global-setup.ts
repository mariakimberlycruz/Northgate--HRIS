import pg from "pg";
import { runMigrations, ensureLoginRoles } from "@northgate/platform-db";
import { APP_PW, PLATFORM_PW, TEST_DB, WORKER_PW, testUrls } from "./harness";

/** Fresh database per test run. Needs a reachable Postgres (docker compose up -d postgres). */
export default async function setup(): Promise<void> {
  const maint = new pg.Client({ connectionString: testUrls.adminMaintenance });
  try {
    await maint.connect();
  } catch (err) {
    throw new Error(
      `Integration tests need Postgres. Start it with "docker compose up -d postgres" ` +
        `or set TEST_PG_ADMIN_URL. Cause: ${(err as Error).message}`,
    );
  }
  await maint.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await maint.query(`CREATE DATABASE ${TEST_DB}`);
  await maint.end();
  await runMigrations(testUrls.admin);
  await ensureLoginRoles(testUrls.admin, { appPassword: APP_PW, platformPassword: PLATFORM_PW, workerPassword: WORKER_PW });
}
