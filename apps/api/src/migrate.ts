import { ensureLoginRoles, passwordFromUrl, runMigrations } from "@northgate/platform-db";
import { loadConfig } from "@northgate/validation";

/** One-shot job (ROLE=migrate): applies migrations as the owner role, then sets the app roles' passwords. */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.databaseAdminUrl) throw new Error("DATABASE_ADMIN_URL is required for the migrate role");
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required for the migrate role");
  if (!config.databaseWorkerUrl) throw new Error("DATABASE_WORKER_URL is required for the migrate role");
  const applied = await runMigrations(config.databaseAdminUrl);
  await ensureLoginRoles(config.databaseAdminUrl, {
    appPassword: passwordFromUrl(config.databaseUrl),
    platformPassword: passwordFromUrl(config.databasePlatformUrl),
    workerPassword: passwordFromUrl(config.databaseWorkerUrl),
  });
  console.log(JSON.stringify({ level: "info", role: "migrate", applied }));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
