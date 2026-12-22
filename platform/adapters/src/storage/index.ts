import { createHash } from "node:crypto";
import { notImplemented } from "../errors.js";
import { createAzureClient } from "./azure.js";
import { createS3Client } from "./s3.js";

/** `s3` means any S3-compatible endpoint (AWS S3, SeaweedFS locally); `azure` is Azure Blob storage (the Azurite emulator locally). */
export type StorageProvider = "azure" | "s3";

export interface StorageAdapter {
  /** Makes sure the bucket exists. Call once at start-up. */
  ensureReady(): Promise<void>;
  /** Never overwrites: a key that exists is an error, so stored versions are immutable. */
  put(key: string, body: Uint8Array, contentType: string): Promise<{ versionId: string; sha256: string }>;
  get(key: string): Promise<Uint8Array>;
  /**
   * Removes the object for good (on a bucket that keeps versions, every version and delete marker too). Deleting what is not there is not
   * an error: `removed` says whether there was something. A delete the server accepted but that did not take effect throws.
   */
  delete(key: string): Promise<{ removed: boolean }>;
  /** Every key that starts with the prefix, in ascending order. Used to read the erasure ledger back after a restore. */
  list(prefix: string): Promise<string[]>;
}

/** The slice of an object-store client the adapter needs (an S3 wire client, or Azure Blob behind the same contract), so tests can supply a fake and each SDK stays inside this folder. */
export interface S3Client {
  ensureBucket(bucket: string): Promise<void>;
  putObject(bucket: string, key: string, body: Uint8Array, contentType: string): Promise<{ versionId?: string }>;
  /** Throws an error named "NoSuchKey" when the object does not exist. */
  getObject(bucket: string, key: string): Promise<Uint8Array>;
  /** Removes the object and, on a bucket that keeps versions, every version and delete marker; throws if it is still there afterwards. */
  deleteObject(bucket: string, key: string): Promise<{ existed: boolean }>;
  /** Every key that starts with the prefix, ascending, across as many pages as there are. */
  listObjects(bucket: string, prefix: string): Promise<string[]>;
}

export interface StorageOptions {
  bucket?: string;
  /** Custom endpoint for S3-compatible servers (e.g. http://seaweedfs:8333; omit for AWS), or the Azure blob endpoint (Azurite: http://127.0.0.1:10000/devstoreaccount1). */
  endpoint?: string;
  /** Azure: the storage account name and its key, or a full connection string. The bucket is the blob container. */
  azureAccount?: string;
  azureKey?: string;
  connectionString?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  client?: S3Client;
}

function checkKey(key: string): void {
  if (
    key.length === 0 || key.length > 1024 || key.startsWith("/") || key.includes("//") || key.includes("\\") || key.includes("\0") ||
    key.split("/").some((p) => p === ".." || p === ".")
  ) {
    throw new Error(`Invalid storage key: ${JSON.stringify(key.slice(0, 60))}`);
  }
}

function checkPrefix(prefix: string): void {
  if (prefix.length === 0 || prefix.length > 1024 || prefix.startsWith("/") || prefix.includes("\\") || prefix.includes("\0") || prefix.split("/").some((p) => p === ".." || p === ".")) {
    throw new Error(`Invalid storage prefix: ${JSON.stringify(prefix.slice(0, 60))}`);
  }
}

export function createStorage(provider: StorageProvider, options: StorageOptions = {}): StorageAdapter {
  if (provider !== "s3" && provider !== "azure") return notImplemented(`StorageAdapter provider "${provider}"`);
  const bucket = options.bucket;
  if (!bucket) throw new Error(`STORAGE_BUCKET is required for the ${provider} storage provider${provider === "azure" ? " (the blob container)" : ""}`);
  let client: S3Client;
  if (options.client) client = options.client;
  else if (provider === "azure") {
    if (!options.connectionString) {
      if (!options.azureAccount) throw new Error("Azure Blob storage needs a connection string, or an account name (STORAGE_AZURE_ACCOUNT) and its key");
      if (!options.azureKey) throw new Error("Azure Blob storage needs the account key (secret STORAGE_AZURE_ACCOUNT_KEY) or a connection string");
    }
    client = createAzureClient({
      ...(options.connectionString ? { connectionString: options.connectionString } : { account: options.azureAccount!, accountKey: options.azureKey! }),
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
    });
  } else {
    client = createS3Client({
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      region: options.region ?? "us-east-1",
      ...(options.accessKeyId && options.secretAccessKey ? { credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey } } : {}),
    });
  }

  const read = async (key: string): Promise<Uint8Array | null> => {
    try {
      return await client.getObject(bucket, key);
    } catch (err) {
      if ((err as Error).name === "NoSuchKey") return null;
      throw err;
    }
  };

  return {
    ensureReady: () => client.ensureBucket(bucket),
    async put(key, body, contentType) {
      checkKey(key);
      if ((await read(key)) !== null) throw new Error(`Object already exists, refusing to overwrite: ${key}`);
      const res = await client.putObject(bucket, key, body, contentType);
      return { versionId: res.versionId ?? "", sha256: createHash("sha256").update(body).digest("hex") };
    },
    async get(key) {
      checkKey(key);
      const o = await read(key);
      if (o === null) throw new Error(`Object not found: ${key}`);
      return o;
    },
    async delete(key) {
      checkKey(key);
      const r = await client.deleteObject(bucket, key);
      return { removed: r.existed };
    },
    async list(prefix) {
      checkPrefix(prefix);
      return client.listObjects(bucket, prefix);
    },
  };
}

/** What the services read from their environment about storage; the secrets (keys) come through the secrets provider, never from here. */
export interface StorageSettings {
  provider: StorageProvider;
  bucket?: string | undefined;
  endpoint?: string | undefined;
  region: string;
  azureAccount?: string | undefined;
}

/** One place that builds the object store from the environment, for the api, the worker and the restore tool alike. */
export async function createStorageFromSettings(s: StorageSettings, secret: (name: string) => Promise<string>): Promise<StorageAdapter> {
  if (s.provider === "azure") {
    if (!s.azureAccount) throw new Error("STORAGE_AZURE_ACCOUNT is required when STORAGE_PROVIDER=azure");
    return createStorage("azure", { ...(s.bucket ? { bucket: s.bucket } : {}), ...(s.endpoint ? { endpoint: s.endpoint } : {}), azureAccount: s.azureAccount, azureKey: await secret("STORAGE_AZURE_ACCOUNT_KEY") });
  }
  // RB-29 / RB-30: on AWS the task's IAM role is the credential (no long-lived access keys). Keys are used only when both are set
  // (S3-compatible stores such as the local SeaweedFS); otherwise the SDK's default chain picks up the role.
  const optional = async (n: string): Promise<string | undefined> => {
    try {
      return (await secret(n)) || undefined;
    } catch {
      return undefined;
    }
  };
  const accessKeyId = await optional("STORAGE_ACCESS_KEY_ID");
  const secretAccessKey = await optional("STORAGE_SECRET_ACCESS_KEY");
  return createStorage("s3", {
    ...(s.bucket ? { bucket: s.bucket } : {}),
    ...(s.endpoint ? { endpoint: s.endpoint } : {}),
    region: s.region,
    ...(accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : {}),
  });
}

