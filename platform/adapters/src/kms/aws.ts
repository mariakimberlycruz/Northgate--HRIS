import { DecryptCommand, EncryptCommand, KMSClient } from "@aws-sdk/client-kms";
import type { KmsAdapter } from "./index.js";

export interface AwsKmsOptions {
  /** Key id, key ARN or alias of the customer-managed key that wraps the tenant data keys. */
  keyId: string;
  region: string;
  /** For a local mock only (for example the AWS KMS mock in docker compose). Leave unset against the real service. */
  endpoint?: string;
  /** Only for the mock. On AWS the default chain applies (an instance or task role, workload identity), never keys in config. */
  credentials?: { accessKeyId: string; secretAccessKey: string };
  /** Binds every wrapped key to this application; a blob wrapped under another context is refused. */
  context?: Record<string, string>;
}

const DEFAULT_CONTEXT = { app: "northgate-hris", purpose: "tenant-data-key" };

/**
 * Wraps and unwraps tenant data keys with an AWS KMS key. The data key is sent to KMS (Encrypt) and the sealed blob comes back; the
 * master key never leaves KMS. Tested against a mock of the real wire protocol, NOT against AWS.
 */
export function createAwsKms(o: AwsKmsOptions | undefined): KmsAdapter {
  if (!o) throw new Error("The aws-kms provider needs its settings (AWS_KMS_KEY_ID and AWS_REGION)");
  if (!o.keyId?.trim()) throw new Error("The aws-kms provider needs a key id (AWS_KMS_KEY_ID)");
  if (!o.region?.trim()) throw new Error("The aws-kms provider needs a region (AWS_REGION)");
  const client = new KMSClient({
    region: o.region,
    maxAttempts: 2,
    ...(o.endpoint ? { endpoint: o.endpoint } : {}),
    ...(o.credentials ? { credentials: o.credentials } : {}),
  });
  const context = o.context ?? DEFAULT_CONTEXT;
  return {
    async wrap(key) {
      try {
        const r = await client.send(new EncryptCommand({ KeyId: o.keyId, Plaintext: key, EncryptionContext: context }));
        if (!r.CiphertextBlob) throw new Error("no ciphertext returned");
        return Uint8Array.from(r.CiphertextBlob);
      } catch (e) {
        throw new Error(`AWS KMS could not wrap the key: ${(e as Error).name}`);
      }
    },
    async unwrap(wrapped) {
      try {
        const r = await client.send(new DecryptCommand({ KeyId: o.keyId, CiphertextBlob: wrapped, EncryptionContext: context }));
        if (!r.Plaintext) throw new Error("no plaintext returned");
        return Uint8Array.from(r.Plaintext);
      } catch (e) {
        throw new Error(`AWS KMS could not unwrap the key: ${(e as Error).name}`);
      }
    },
  };
}
