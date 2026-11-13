import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const valid = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  STORAGE_PROVIDER: "s3",
  SECRETS_PROVIDER: "env",
  KMS_PROVIDER: "local",
  EMAIL_PROVIDER: "smtp",
  SMTP_URL: "smtp://localhost:1025",
  EMAIL_FROM: "no-reply@northgate.test",
  SMS_PROVIDER: "none",
  STORAGE_BUCKET: "northgate-documents",
  SCAN_PROVIDER: "clamav",
  CLAMAV_HOST: "localhost",
  CLAMAV_PORT: "3310",
  APP_BASE_URL: "http://localhost:3000",
};

describe("loadConfig", () => {
  it("parses a valid environment", () => {
    const cfg = loadConfig(valid);
    expect(cfg.storageProvider).toBe("s3");
    expect(cfg.redisUrl).toBe("redis://localhost:6379");
  });

  it("a cloud KMS needs its own settings, and the local key is not needed for it", () => {
    expect(() => loadConfig({ ...valid, KMS_PROVIDER: "aws-kms" })).toThrow(/AWS_KMS_KEY_ID.*AWS_REGION/s);
    expect(() => loadConfig({ ...valid, KMS_PROVIDER: "aws-kms", AWS_KMS_KEY_ID: "alias/x", AWS_REGION: "ap-southeast-1" })).not.toThrow();
    expect(() => loadConfig({ ...valid, KMS_PROVIDER: "azure-key-vault" })).toThrow(/AZURE_KEY_VAULT_URL.*AZURE_KEY_NAME/s);
    expect(() => loadConfig({ ...valid, KMS_PROVIDER: "azure-key-vault", AZURE_KEY_VAULT_URL: "https://v.vault.azure.net", AZURE_KEY_NAME: "k" })).not.toThrow();
  });

  it("azure blob storage needs a container and an account name; the key comes from the secrets provider, never from here", () => {
    expect(() => loadConfig({ ...valid, STORAGE_PROVIDER: "azure" })).toThrow(/STORAGE_AZURE_ACCOUNT/);
    const noBucket: Record<string, string> = { ...valid };
    delete noBucket["STORAGE_BUCKET"];
    expect(() => loadConfig({ ...noBucket, STORAGE_PROVIDER: "azure", STORAGE_AZURE_ACCOUNT: "acct" })).toThrow(/STORAGE_BUCKET/);
    const cfg = loadConfig({ ...valid, STORAGE_PROVIDER: "azure", STORAGE_AZURE_ACCOUNT: "acct", STORAGE_ENDPOINT: "http://azurite:10000/devstoreaccount1" });
    expect(cfg).toMatchObject({ storageProvider: "azure", storageAzureAccount: "acct", storageEndpoint: "http://azurite:10000/devstoreaccount1", storageBucket: "northgate-documents" });
  });

  it("lists every missing variable in one error", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL.*REDIS_URL|REDIS_URL.*DATABASE_URL/s);
  });

  it("needs a server and a sender when email goes through SMTP, and neither otherwise", () => {
    const bare: Record<string, string> = { ...valid };
    delete bare["SMTP_URL"];
    delete bare["EMAIL_FROM"];
    expect(() => loadConfig(bare)).toThrow(/SMTP_URL.*EMAIL_FROM/s);
    expect(() => loadConfig({ ...bare, SMTP_URL: "smtp://localhost:1025" })).toThrow(/EMAIL_FROM/);
    expect(() => loadConfig({ ...bare, EMAIL_PROVIDER: "none" })).not.toThrow();
    const cfg = loadConfig(valid);
    expect(cfg.smtpUrl).toBe("smtp://localhost:1025");
    expect(cfg.emailFrom).toBe("no-reply@northgate.test");
  });

  it("needs a bucket for s3 storage, and a host and port for the clamav scanner", () => {
    const bare: Record<string, string> = { ...valid };
    delete bare["STORAGE_BUCKET"];
    expect(() => loadConfig(bare)).toThrow(/STORAGE_BUCKET/);
    const noHost: Record<string, string> = { ...valid };
    delete noHost["CLAMAV_HOST"];
    expect(() => loadConfig(noHost)).toThrow(/CLAMAV_HOST/);
    expect(() => loadConfig({ ...valid, CLAMAV_PORT: "abc" })).toThrow(/CLAMAV_PORT/);
    expect(() => loadConfig({ ...noHost, SCAN_PROVIDER: "none" })).not.toThrow();
    expect(loadConfig(valid)).toMatchObject({ storageBucket: "northgate-documents", storageRegion: "us-east-1", scanProvider: "clamav", clamavPort: 3310 });
  });

  it("rejects an unknown storage provider", () => {
    expect(() => loadConfig({ ...valid, STORAGE_PROVIDER: "ftp" })).toThrow(/STORAGE_PROVIDER/);
  });
});
