import { createSecrets } from "@northgate/platform-adapters";
import { loadConfig } from "@northgate/validation";
import { buildServices } from "./compose.js";

/**
 * One-shot job (ROLE=bootstrap-platform): creates the vendor's platform tenant and its first Super Admin.
 * Prints a one-time activation token to stdout. Run it once, activate immediately, and treat the log line as a secret.
 * Env: PLATFORM_SLUG, PLATFORM_ADMIN_EMAIL, PLATFORM_ADMIN_NAME.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required");
  const slug = process.env["PLATFORM_SLUG"] ?? "platform";
  const email = process.env["PLATFORM_ADMIN_EMAIL"];
  if (!email) throw new Error("PLATFORM_ADMIN_EMAIL is required");
  const secrets = createSecrets(config.secretsProvider);
  const services = buildServices({
    appUrl: config.databaseUrl,
    platformUrl: config.databasePlatformUrl,
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64"),
    kmsProvider: config.kmsProvider,
  });
  try {
    const { tenantId, inviteToken } = await services.provisioning.bootstrapPlatform({
      slug,
      adminEmail: email,
      adminName: process.env["PLATFORM_ADMIN_NAME"] ?? "Platform Admin",
    });
    console.log(JSON.stringify({ level: "info", role: "bootstrap-platform", tenantId, slug, activationToken: inviteToken }));
  } finally {
    await services.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
