// RB-01: a production container refuses development-only settings unless it is explicitly a test deployment.
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const prod = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://u:p@db:5432/db?sslmode=verify-full",
  REDIS_URL: "redis://redis:6379",
  STORAGE_PROVIDER: "azure",
  STORAGE_BUCKET: "docs",
  STORAGE_AZURE_ACCOUNT: "acct",
  SECRETS_PROVIDER: "azure-key-vault",
  KMS_PROVIDER: "azure-key-vault",
  AZURE_KEY_VAULT_URL: "https://kv.vault.azure.net",
  AZURE_KEY_NAME: "k",
  EMAIL_PROVIDER: "none",
  SMS_PROVIDER: "none",
  SCAN_PROVIDER: "clamav",
  CLAMAV_HOST: "clamav",
  CLAMAV_PORT: "3310",
  APP_BASE_URL: "https://hris.example.com",
  ALLOWED_HOSTS: "hris.example.com, api.hris.example.com",
};

describe("production mode (RB-01)", () => {
  it("a proper production environment loads", () => {
    expect(() => loadConfig(prod)).not.toThrow();
  });
  it("refuses the local KMS key, env secrets, no virus scan, plain http and the demo switches", () => {
    const bad = { ...prod, KMS_PROVIDER: "local", SECRETS_PROVIDER: "env", SCAN_PROVIDER: "none", APP_BASE_URL: "http://hris.example.com", DEMO_ALLOWED: "1", MAIL_ALLOW_LOCAL_HOSTS: "true", WEBHOOK_ALLOW_LOCAL_TARGETS: "true" };
    expect(() => loadConfig(bad)).toThrow(/KMS_PROVIDER=local.*SECRETS_PROVIDER=env.*SCAN_PROVIDER=none.*https.*DEMO_ALLOWED.*MAIL_ALLOW_LOCAL_HOSTS.*WEBHOOK_ALLOW_LOCAL_TARGETS/s);
  });
  it("a test deployment says so explicitly and is then allowed", () => {
    expect(() => loadConfig({ ...prod, KMS_PROVIDER: "local", SECRETS_PROVIDER: "env", DEMO_ALLOWED: "1", ALLOW_TEST_DEPLOYMENT: "true" })).not.toThrow();
  });
  it("RB-06 / RB-31: production needs ALLOWED_HOSTS and TLS on every database connection", () => {
    expect(() => loadConfig({ ...prod, ALLOWED_HOSTS: "" })).toThrow(/ALLOWED_HOSTS is required/);
    expect(() => loadConfig({ ...prod, DATABASE_URL: "postgres://u:p@db:5432/db" })).toThrow(/DATABASE_URL must use TLS/);
    expect(() => loadConfig({ ...prod, DATABASE_PLATFORM_URL: "postgres://u:p@db:5432/db?sslmode=disable" })).toThrow(/DATABASE_PLATFORM_URL must use TLS/);
    expect(loadConfig(prod).allowedHosts).toEqual(["hris.example.com", "api.hris.example.com"]);
  });
  it("outside production nothing changes", () => {
    expect(() => loadConfig({ ...prod, NODE_ENV: "development", KMS_PROVIDER: "local", SECRETS_PROVIDER: "env" })).not.toThrow();
  });
});
