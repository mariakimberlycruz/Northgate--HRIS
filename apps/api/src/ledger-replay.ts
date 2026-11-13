import { pathToFileURL } from "node:url";
import { createSecrets, createStorage, kmsOptionsFromEnv } from "@northgate/platform-adapters";
import { loadConfig } from "@northgate/validation";
import { buildServices, type Services } from "./compose.js";

/**
 * THE RESTORE STEP (decision D159). Run it after the database has been restored from a backup: it reads the erasure ledger from object
 * storage (which a database restore does not touch) and erases again whoever the restored database has brought back, and repeats every purge
 * it undid. Safe to repeat. Start with --dry-run to see what it would do.
 *
 *   ROLE=ledger-replay node dist/ledger-replay.js --all [--dry-run]
 *   ROLE=ledger-replay node dist/ledger-replay.js --tenant <company id> [--dry-run]
 *
 * Needs the same environment as the api (database, storage, key service). Prints one line of counts as JSON and exits 1 if any entry did not verify
 * or the chain has a break, so a missing or altered ledger entry is never silently skipped.
 */
export interface ReplayOptions {
  tenantId?: string;
  all?: boolean;
  tenantIds?: string[];
  dryRun?: boolean;
}

export async function replayLedger(services: Pick<Services, "privacyLedger">, o: ReplayOptions) {
  if (o.all) return services.privacyLedger.replayAll({ ...(o.dryRun ? { dryRun: true } : {}), ...(o.tenantIds ? { tenantIds: o.tenantIds } : {}) });
  if (!o.tenantId) throw new Error("Say which company (--tenant <id>) or --all");
  return services.privacyLedger.replay(o.tenantId, o.dryRun ? { dryRun: true } : {});
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const all = args.includes("--all");
  const tenantId = args.includes("--tenant") ? args[args.indexOf("--tenant") + 1] : undefined;
  if (!all && !tenantId) throw new Error("Usage: ledger-replay --all | --tenant <company id> [--dry-run]");

  const config = loadConfig();
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required");
  const secrets = createSecrets(config.secretsProvider);
  if (config.storageProvider !== "s3") throw new Error("The erasure ledger lives in object storage: set STORAGE_PROVIDER");
  const storage = createStorage("s3", {
    ...(config.storageBucket ? { bucket: config.storageBucket } : {}),
    ...(config.storageEndpoint ? { endpoint: config.storageEndpoint } : {}),
    region: config.storageRegion,
    accessKeyId: await secrets.get("STORAGE_ACCESS_KEY_ID"),
    secretAccessKey: await secrets.get("STORAGE_SECRET_ACCESS_KEY"),
  });
  await storage.ensureReady();
  const services = buildServices({
    storage,
    appUrl: config.databaseUrl,
    platformUrl: config.databasePlatformUrl,
    ...(config.databaseWorkerUrl ? { workerUrl: config.databaseWorkerUrl } : {}),
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: config.kmsProvider === "local" ? Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64") : Buffer.alloc(0),
    kmsProvider: config.kmsProvider,
    kmsOptions: kmsOptionsFromEnv(config.kmsProvider, process.env),
  });
  try {
    const r = await replayLedger(services, { ...(all ? { all: true } : { tenantId: tenantId! }), dryRun });
    console.log(JSON.stringify({ level: "info", role: "ledger-replay", dryRun, ...r }));
    if (r.invalid > 0 || r.chainBreaks > 0) {
      console.error(`The ledger has ${r.invalid} entries that did not verify and ${r.chainBreaks} breaks in its chain. Do not trust this restore until they are explained.`);
      process.exitCode = 1;
    }
  } finally {
    await services.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
