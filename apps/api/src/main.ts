import "reflect-metadata";
import { createScanner, createSecrets, createStorage, kmsOptionsFromEnv } from "@northgate/platform-adapters";
import { loadConfig } from "@northgate/validation";
import { buildServices, createApp, DEFAULT_AUTH_LIMITS } from "./compose.js";

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // fail fast on bad environment
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required for the api role");
  const secrets = createSecrets(config.secretsProvider);

  const storage =
    config.storageProvider === "s3"
      ? createStorage("s3", {
          ...(config.storageBucket ? { bucket: config.storageBucket } : {}),
          ...(config.storageEndpoint ? { endpoint: config.storageEndpoint } : {}),
          region: config.storageRegion,
          accessKeyId: await secrets.get("STORAGE_ACCESS_KEY_ID"),
          secretAccessKey: await secrets.get("STORAGE_SECRET_ACCESS_KEY"),
        })
      : createStorage(config.storageProvider); // azure: not implemented yet, fails here at start-up rather than at first upload
  await storage.ensureReady();
  const scanner = createScanner(config.scanProvider, { ...(config.clamavHost ? { host: config.clamavHost } : {}), ...(config.clamavPort ? { port: config.clamavPort } : {}) });

  const services = buildServices({
    storage,
    scanner,
    appUrl: config.databaseUrl,
    platformUrl: config.databasePlatformUrl,
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: config.kmsProvider === "local" ? Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64") : Buffer.alloc(0),
    kmsProvider: config.kmsProvider,
    kmsOptions: kmsOptionsFromEnv(config.kmsProvider, process.env),
  });
  const app = await createApp(services, { authRateLimit: DEFAULT_AUTH_LIMITS, trustProxyHops: config.trustProxyHops });
  const port = Number(process.env["PORT"] ?? 3000);
  await app.listen(port, "0.0.0.0");
  console.log(JSON.stringify({ level: "info", role: "api", msg: "listening", port }));
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
