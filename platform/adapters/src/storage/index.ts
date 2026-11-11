import { createHash } from "node:crypto";
import { notImplemented } from "../errors.js";
import { createS3Client } from "./s3.js";

/** `s3` means any S3-compatible endpoint (AWS S3, SeaweedFS locally). */
export type StorageProvider = "azure" | "s3";

export interface StorageAdapter {
  /** Makes sure the bucket exists. Call once at start-up. */
  ensureReady(): Promise<void>;
  /** Never overwrites: a key that exists is an error, so stored versions are immutable. */
  put(key: string, body: Uint8Array, contentType: string): Promise<{ versionId: string; sha256: string }>;
  get(key: string): Promise<Uint8Array>;
}

/** The slice of an S3 client the adapter needs, so tests can supply a fake and the SDK stays inside this folder. */
export interface S3Client {
  ensureBucket(bucket: string): Promise<void>;
  putObject(bucket: string, key: string, body: Uint8Array, contentType: string): Promise<{ versionId?: string }>;
  /** Throws an error named "NoSuchKey" when the object does not exist. */
  getObject(bucket: string, key: string): Promise<Uint8Array>;
}

export interface StorageOptions {
  bucket?: string;
  /** Custom endpoint for S3-compatible servers (e.g. http://seaweedfs:8333). Omit for AWS. */
  endpoint?: string;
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

export function createStorage(provider: StorageProvider, options: StorageOptions = {}): StorageAdapter {
  if (provider !== "s3") return notImplemented(`StorageAdapter provider "${provider}"`);
  const bucket = options.bucket;
  if (!bucket) throw new Error("STORAGE_BUCKET is required for the s3 storage provider");
  const client =
    options.client ??
    createS3Client({
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      region: options.region ?? "us-east-1",
      ...(options.accessKeyId && options.secretAccessKey ? { credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey } } : {}),
    });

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
  };
}
