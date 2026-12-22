const STORAGE = ["azure", "s3"] as const;
const SECRETS = ["env", "azure-key-vault", "aws-secrets-manager"] as const;
const KMS = ["local", "azure-key-vault", "aws-kms"] as const;
const EMAIL = ["smtp", "none"] as const;
const SMS = ["none"] as const;
const SCAN = ["clamav", "none"] as const;

export interface AppConfig {
  databaseUrl: string;
  /** Only the api needs the platform-role connection (tenant provisioning). */
  databasePlatformUrl: string | undefined;
  /** Only the worker process needs the worker-role connection (cross-tenant queue and audit verification). */
  databaseWorkerUrl: string | undefined;
  /** Only the migrate role needs the owner/admin connection. */
  databaseAdminUrl: string | undefined;
  redisUrl: string;
  storageProvider: (typeof STORAGE)[number];
  secretsProvider: (typeof SECRETS)[number];
  kmsProvider: (typeof KMS)[number];
  emailProvider: (typeof EMAIL)[number];
  /** Required when EMAIL_PROVIDER=smtp. */
  smtpUrl: string | undefined;
  /** Sender address, required when EMAIL_PROVIDER=smtp. */
  emailFrom: string | undefined;
  smsProvider: (typeof SMS)[number];
  /** Required when STORAGE_PROVIDER=s3. Credentials come from the SecretsAdapter, never from here. */
  storageBucket: string | undefined;
  storageEndpoint: string | undefined;
  /** Required when STORAGE_PROVIDER=azure (the key is the secret STORAGE_AZURE_ACCOUNT_KEY; the container is STORAGE_BUCKET). */
  storageAzureAccount: string | undefined;
  storageRegion: string;
  /** Virus scanning of uploaded documents. `none` accepts files unscanned and records that. */
  scanProvider: (typeof SCAN)[number];
  clamavHost: string | undefined;
  clamavPort: number | undefined;
  appBaseUrl: string;
  otelEndpoint: string | undefined;
  /** How many reverse proxies sit in front of the api (0 = none), so the client address and its rate limit are read correctly. */
  trustProxyHops: number;
  /** RB-06: the host names this API answers to (ALLOWED_HOSTS, comma separated). Empty: any (development). */
  allowedHosts: string[];
}

type Env = Record<string, string | undefined>;

/** Reads BRS 16.2 environment variables. Reports every problem at once. */
export function loadConfig(env: Env = process.env): AppConfig {
  const errors: string[] = [];

  const required = (name: string): string => {
    const v = env[name];
    if (v === undefined || v === "") {
      errors.push(`${name} is required`);
      return "";
    }
    return v;
  };
  const oneOf = <T extends string>(name: string, allowed: readonly T[]): T => {
    const v = required(name);
    if (v !== "" && !(allowed as readonly string[]).includes(v)) {
      errors.push(`${name} must be one of ${allowed.join("|")}, got "${v}"`);
    }
    return v as T;
  };

  const cfg: AppConfig = {
    databaseUrl: required("DATABASE_URL"),
    databasePlatformUrl: env["DATABASE_PLATFORM_URL"] || undefined,
    databaseWorkerUrl: env["DATABASE_WORKER_URL"] || undefined,
    databaseAdminUrl: env["DATABASE_ADMIN_URL"] || undefined,
    redisUrl: required("REDIS_URL"),
    storageProvider: oneOf("STORAGE_PROVIDER", STORAGE),
    secretsProvider: oneOf("SECRETS_PROVIDER", SECRETS),
    kmsProvider: oneOf("KMS_PROVIDER", KMS),
    emailProvider: oneOf("EMAIL_PROVIDER", EMAIL),
    smtpUrl: env["SMTP_URL"] || undefined,
    emailFrom: env["EMAIL_FROM"] || undefined,
    smsProvider: oneOf("SMS_PROVIDER", SMS),
    storageBucket: env["STORAGE_BUCKET"] || undefined,
    storageEndpoint: env["STORAGE_ENDPOINT"] || undefined,
    storageAzureAccount: env["STORAGE_AZURE_ACCOUNT"] || undefined,
    storageRegion: env["STORAGE_REGION"] || "us-east-1",
    scanProvider: oneOf("SCAN_PROVIDER", SCAN),
    clamavHost: env["CLAMAV_HOST"] || undefined,
    clamavPort: env["CLAMAV_PORT"] ? Number(env["CLAMAV_PORT"]) : undefined,
    appBaseUrl: required("APP_BASE_URL"),
    otelEndpoint: env["OTEL_EXPORTER_OTLP_ENDPOINT"] || undefined,
    trustProxyHops: env["TRUST_PROXY_HOPS"] ? Number(env["TRUST_PROXY_HOPS"]) : 0,
    allowedHosts: (env["ALLOWED_HOSTS"] ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  };
  if (!Number.isInteger(cfg.trustProxyHops) || cfg.trustProxyHops < 0 || cfg.trustProxyHops > 5) errors.push("TRUST_PROXY_HOPS must be a whole number from 0 to 5");

  if (cfg.emailProvider === "smtp") {
    if (!cfg.smtpUrl) errors.push("SMTP_URL is required when EMAIL_PROVIDER=smtp");
    if (!cfg.emailFrom) errors.push("EMAIL_FROM is required when EMAIL_PROVIDER=smtp");
  }

  if (cfg.kmsProvider === "aws-kms") {
    for (const n of ["AWS_KMS_KEY_ID", "AWS_REGION"]) if (!env[n]) errors.push(`${n} is required when KMS_PROVIDER=aws-kms`);
  }
  if (cfg.kmsProvider === "azure-key-vault") {
    for (const n of ["AZURE_KEY_VAULT_URL", "AZURE_KEY_NAME"]) if (!env[n]) errors.push(`${n} is required when KMS_PROVIDER=azure-key-vault`);
  }

  if ((cfg.storageProvider === "s3" || cfg.storageProvider === "azure") && !cfg.storageBucket) errors.push(`STORAGE_BUCKET is required when STORAGE_PROVIDER=${cfg.storageProvider}`);
  if (cfg.storageProvider === "azure" && !cfg.storageAzureAccount) errors.push("STORAGE_AZURE_ACCOUNT is required when STORAGE_PROVIDER=azure");
  if (cfg.scanProvider === "clamav") {
    if (!cfg.clamavHost) errors.push("CLAMAV_HOST is required when SCAN_PROVIDER=clamav");
    if (cfg.clamavPort === undefined || !Number.isInteger(cfg.clamavPort) || cfg.clamavPort < 1 || cfg.clamavPort > 65535) errors.push("CLAMAV_PORT must be a port number when SCAN_PROVIDER=clamav");
  }

  // RB-01 (production mode): with NODE_ENV=production (the container image sets it), the development-only switches are refused unless
  // ALLOW_TEST_DEPLOYMENT=true says, on purpose, that this is a test deployment with fake data (the local Docker stack, the cPanel test).
  if (env["NODE_ENV"] === "production" && env["ALLOW_TEST_DEPLOYMENT"] !== "true") {
    const why = "not allowed in production (set ALLOW_TEST_DEPLOYMENT=true only for a test deployment with fake data)";
    if (cfg.kmsProvider === "local") errors.push(`KMS_PROVIDER=local is ${why}; use aws-kms or azure-key-vault`);
    // SECRETS_PROVIDER=env stays allowed: in the cloud the platform injects Key Vault / Secrets Manager references as environment
    // variables (Container Apps secrets, ECS secrets), so no secret is in a file; the cloud secret adapters are not implemented yet
    if (cfg.scanProvider === "none") errors.push(`SCAN_PROVIDER=none is ${why}; uploads must be virus-scanned`);
    if (!/^https:\/\//.test(cfg.appBaseUrl)) errors.push(`APP_BASE_URL must start with https:// in production`);
    for (const n of ["DEMO_ALLOWED", "MAIL_ALLOW_LOCAL_HOSTS", "WEBHOOK_ALLOW_LOCAL_TARGETS"]) if (env[n]) errors.push(`${n} is ${why}`);
    // RB-06: answer only to our own host names; RB-31: every database connection is encrypted and the server certificate is checked
    if (cfg.allowedHosts.length === 0) errors.push("ALLOWED_HOSTS is required in production (the API's own host names, comma separated)");
    for (const n of ["DATABASE_URL", "DATABASE_PLATFORM_URL", "DATABASE_WORKER_URL", "DATABASE_ADMIN_URL"]) {
      const v = env[n];
      if (v && !/[?&]sslmode=(require|verify-ca|verify-full)\b/.test(v)) errors.push(`${n} must use TLS in production (add ?sslmode=verify-full)`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid configuration: ${errors.join("; ")}`);
  }
  return cfg;
}
