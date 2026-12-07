import { createSecrets } from "@northgate/platform-adapters";
import { loadConfig } from "@northgate/validation";
import { buildServices } from "./compose.js";

/**
 * One-shot job (ROLE=bootstrap-company): the clean start of a real deployment. Creates the vendor's platform company with its first Super
 * Admin (skipped if it exists) and ONE customer company with its owner. No fake people, no sample data, no demo flag.
 * Prints one-time activation tokens to stdout: run it once, activate at once, and treat the log lines as secrets.
 * Safe to run again: a company that already exists is left alone (no token is printed for it).
 * Env: OWNER_EMAIL (required), OWNER_NAME, COMPANY_NAME, COMPANY_SLUG, SEAT_LIMIT, PLATFORM_SLUG.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.databasePlatformUrl) throw new Error("DATABASE_PLATFORM_URL is required");
  const email = process.env["OWNER_EMAIL"]?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("OWNER_EMAIL is required and must be an e-mail address");
  const ownerName = process.env["OWNER_NAME"] ?? "Company Owner";
  const companyName = process.env["COMPANY_NAME"] ?? "My Company";
  const companySlug = process.env["COMPANY_SLUG"] ?? "company";
  const platformSlug = process.env["PLATFORM_SLUG"] ?? "platform";
  const seatLimit = Number(process.env["SEAT_LIMIT"] ?? "50");
  if (!Number.isInteger(seatLimit) || seatLimit < 1) throw new Error("SEAT_LIMIT must be a whole number of at least 1");
  if (!/^[a-z0-9][a-z0-9-]{1,38}$/.test(companySlug)) throw new Error("COMPANY_SLUG: lower-case letters, digits and hyphens, 2 to 39 characters");

  const secrets = createSecrets(config.secretsProvider);
  const services = buildServices({
    appUrl: config.databaseUrl,
    platformUrl: config.databasePlatformUrl,
    jwtSecret: await secrets.get("JWT_SIGNING_SECRET"),
    kmsMasterKey: config.kmsProvider === "local" ? Buffer.from(await secrets.get("KMS_LOCAL_MASTER_KEY"), "base64") : Buffer.alloc(0),
    kmsProvider: config.kmsProvider,
  });
  try {
    if (await services.tenants.resolveBySlug(platformSlug)) {
      console.log(JSON.stringify({ level: "info", role: "bootstrap-company", msg: "platform company exists; left alone", slug: platformSlug }));
    } else {
      const p = await services.provisioning.bootstrapPlatform({ slug: platformSlug, adminEmail: email, adminName: ownerName });
      console.log(JSON.stringify({ level: "info", role: "bootstrap-company", kind: "platform", tenantId: p.tenantId, slug: platformSlug, email, activationToken: p.inviteToken }));
    }
    if (await services.tenants.resolveBySlug(companySlug)) {
      console.log(JSON.stringify({ level: "info", role: "bootstrap-company", msg: "company exists; left alone", slug: companySlug }));
    } else {
      const c = await services.provisioning.provisionTenant({ name: companyName, slug: companySlug, seatLimit, ownerEmail: email, ownerName });
      console.log(JSON.stringify({ level: "info", role: "bootstrap-company", kind: "customer", tenantId: c.tenantId, slug: companySlug, email, activationToken: c.inviteToken }));
    }
  } finally {
    await services.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
