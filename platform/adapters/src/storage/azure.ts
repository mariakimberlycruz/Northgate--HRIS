import { BlobServiceClient, StorageSharedKeyCredential } from "@azure/storage-blob";
import type { S3Client } from "./index.js";

export interface AzureClientOptions {
  /** A full connection string (as the portal or Azurite gives it), or ... */
  connectionString?: string;
  /** ... an account name and key, with an optional blob endpoint (Azurite: http://127.0.0.1:10000/devstoreaccount1). */
  account?: string;
  accountKey?: string;
  endpoint?: string;
}

const status = (e: unknown): number | undefined => (e as { statusCode?: number }).statusCode;
const code = (e: unknown): string | undefined => (e as { code?: string; details?: { errorCode?: string } }).details?.errorCode ?? (e as { code?: string }).code;
const isNotFound = (e: unknown) => status(e) === 404 || code(e) === "BlobNotFound" || code(e) === "ContainerNotFound";

/**
 * The only place the Azure Blob SDK is imported (BRS 7.1). It speaks the same small contract as the S3 client (the adapter on top is shared),
 * so every rule of the adapter (never overwrite, the key checks, delete for good, list) is the same for both providers.
 */
export function createAzureClient(o: AzureClientOptions): S3Client {
  const service = o.connectionString
    ? BlobServiceClient.fromConnectionString(o.connectionString)
    : new BlobServiceClient(o.endpoint ?? `https://${o.account}.blob.core.windows.net`, new StorageSharedKeyCredential(o.account ?? "", o.accountKey ?? ""));
  const container = (name: string) => service.getContainerClient(name);
  return {
    async ensureBucket(bucket) {
      await container(bucket).createIfNotExists();
    },
    async putObject(bucket, key, body, contentType) {
      try {
        const r = await container(bucket).getBlockBlobClient(key).uploadData(body, { blobHTTPHeaders: { blobContentType: contentType }, conditions: { ifNoneMatch: "*" } });
        return r.versionId ? { versionId: r.versionId } : {};
      } catch (e) {
        // "if none match" is the server's own refusal to overwrite, whatever raced us
        if (status(e) === 409 || status(e) === 412 || code(e) === "BlobAlreadyExists" || code(e) === "ConditionNotMet") throw new Error(`Object already exists, refusing to overwrite: ${key}`);
        throw e;
      }
    },
    async getObject(bucket, key) {
      try {
        return new Uint8Array(await container(bucket).getBlobClient(key).downloadToBuffer());
      } catch (e) {
        if (isNotFound(e)) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
        throw e;
      }
    },
    async deleteObject(bucket, key) {
      const blob = container(bucket).getBlobClient(key);
      const existed = await blob.exists();
      // An account that keeps versions turns a plain delete into "the current version becomes an old version" and leaves the data: remove every
      // version of exactly this blob. An account that does not list versions (the emulator) has nothing to remove here.
      try {
        for await (const item of container(bucket).listBlobsFlat({ prefix: key, includeVersions: true })) {
          if (item.name === key && item.versionId) await blob.withVersion(item.versionId).delete().catch((e: unknown) => (isNotFound(e) ? undefined : Promise.reject(e)));
        }
      } catch {
        /* versions are not offered here */
      }
      await blob.deleteIfExists({ deleteSnapshots: "include" });
      if (await blob.exists()) throw new Error(`delete did not remove the object: ${key}`);
      return { existed };
    },
    async listObjects(bucket, prefix) {
      const keys: string[] = [];
      for await (const item of container(bucket).listBlobsFlat({ prefix })) keys.push(item.name);
      return keys.sort();
    },
  };
}
