import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { notImplemented } from "../errors.js";

export type KmsProvider = "local" | "azure-key-vault" | "aws-kms";

/** Wraps and unwraps per-tenant data keys. The master key never leaves the KMS (or, locally, this adapter). */
export interface KmsAdapter {
  wrap(key: Uint8Array): Promise<Uint8Array>;
  unwrap(wrapped: Uint8Array): Promise<Uint8Array>;
}

export interface KmsOptions {
  /** 32-byte master key for the `local` provider. Development only: real deployments use Key Vault or AWS KMS. */
  localMasterKey?: Uint8Array;
}

const IV = 12;
const TAG = 16;

export function createKms(provider: KmsProvider, options: KmsOptions = {}): KmsAdapter {
  if (provider !== "local") {
    return notImplemented(`KmsAdapter provider "${provider}"`);
  }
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
