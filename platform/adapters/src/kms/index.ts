import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createAwsKms, type AwsKmsOptions } from "./aws.js";
import { createAzureKms, type AzureKmsOptions } from "./azure.js";

export type KmsProvider = "local" | "azure-key-vault" | "aws-kms";

/** Wraps and unwraps per-tenant data keys. The master key never leaves the KMS (or, locally, this adapter). */
export interface KmsAdapter {
  wrap(key: Uint8Array): Promise<Uint8Array>;
  unwrap(wrapped: Uint8Array): Promise<Uint8Array>;
}

export interface KmsOptions {
  /** 32-byte master key for the `local` provider. Development only: real deployments use Key Vault or AWS KMS. */
  localMasterKey?: Uint8Array;
  /** Settings for `aws-kms`. */
  aws?: AwsKmsOptions;
  /** Settings for `azure-key-vault`. */
  azure?: AzureKmsOptions;
}

export type { AwsKmsOptions, AzureKmsOptions };
export { managedIdentityTokens } from "./azure.js";

/** Builds the provider settings from the environment (the same names for the API and the worker). Only the chosen provider's are read. */
export function kmsOptionsFromEnv(provider: KmsProvider, env: Record<string, string | undefined>, localMasterKeyBase64?: string): KmsOptions {
  if (provider === "local") return localMasterKeyBase64 ? { localMasterKey: Buffer.from(localMasterKeyBase64, "base64") } : {};
  if (provider === "aws-kms") {
    return {
      aws: {
        keyId: env["AWS_KMS_KEY_ID"] ?? "",
        region: env["AWS_REGION"] ?? "",
        ...(env["AWS_KMS_ENDPOINT"] ? { endpoint: env["AWS_KMS_ENDPOINT"] } : {}),
      },
    };
  }
  return { azure: { vaultUrl: env["AZURE_KEY_VAULT_URL"] ?? "", keyName: env["AZURE_KEY_NAME"] ?? "" } };
}

const IV = 12;
const TAG = 16;

export function createKms(provider: KmsProvider, options: KmsOptions = {}): KmsAdapter {
  if (provider === "aws-kms") return createAwsKms(options.aws);
  if (provider === "azure-key-vault") return createAzureKms(options.azure);
  if (provider !== "local") throw new Error(`KmsAdapter provider "${String(provider)}" is not supported`);
  const master = options.localMasterKey;
  if (!master) throw new Error("The local KMS needs a master key (KMS_LOCAL_MASTER_KEY, 32 bytes, base64)");
  if (master.length !== 32) throw new Error("The local KMS master key must be exactly 32 bytes");
  const masterKey = Buffer.from(master);

  return {
    async wrap(key) {
      const iv = randomBytes(IV);
      const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
      const ct = Buffer.concat([cipher.update(key), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]);
    },
    async unwrap(wrapped) {
      const buf = Buffer.from(wrapped);
      if (buf.length < IV + TAG + 1) throw new Error("Wrapped key is malformed");
      const decipher = createDecipheriv("aes-256-gcm", masterKey, buf.subarray(0, IV));
      decipher.setAuthTag(buf.subarray(IV, IV + TAG));
      return Buffer.concat([decipher.update(buf.subarray(IV + TAG)), decipher.final()]);
    },
  };
}
