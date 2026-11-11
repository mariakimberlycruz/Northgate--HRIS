import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createStorage, type S3Client } from "./storage/index.js";

/** In-memory stand-in for the S3 wire client; the real one is exercised against SeaweedFS in the compose stack. */
function fakeS3() {
  const buckets = new Map<string, Map<string, { body: Uint8Array; type: string }>>();
  const client: S3Client = {
    async ensureBucket(bucket) {
      if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    },
    async putObject(bucket, key, body, contentType) {
      const b = buckets.get(bucket);
      if (!b) throw new Error("NoSuchBucket");
      b.set(key, { body: Uint8Array.from(body), type: contentType });
      return {};
    },
    async getObject(bucket, key) {
      const o = buckets.get(bucket)?.get(key);
      if (!o) {
        const e = new Error("NoSuchKey");
        e.name = "NoSuchKey";
        throw e;
      }
      return o.body;
    },
  };
  return { client, buckets };
}

describe("s3 storage adapter", () => {
  it("stores and returns bytes, and reports the sha-256 of what it stored", async () => {
    const { client } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    const body = Buffer.from("hello storage");
    const res = await storage.put("tenants/t1/documents/d1/v1", body, "application/octet-stream");
    expect(res.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(Buffer.from(await storage.get("tenants/t1/documents/d1/v1")).toString()).toBe("hello storage");
  });

  it("a missing object is a clear error", async () => {
    const { client } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    await expect(storage.get("nope")).rejects.toThrow(/not found/i);
  });

  it("never overwrites: putting a key that exists is refused", async () => {
    const { client } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    await storage.put("k1", Buffer.from("a"), "text/plain");
    await expect(storage.put("k1", Buffer.from("b"), "text/plain")).rejects.toThrow(/exists|overwrite/i);
    expect(Buffer.from(await storage.get("k1")).toString()).toBe("a");
  });

  it("rejects keys that could escape their folder", async () => {
    const { client } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    for (const bad of ["../x", "a/../b", "/abs", "a//b", "", "x".repeat(1025), "a\0b", "a\\b"]) {
      await expect(storage.put(bad, Buffer.from("x"), "text/plain"), JSON.stringify(bad)).rejects.toThrow(/key/i);
      await expect(storage.get(bad), JSON.stringify(bad)).rejects.toThrow(/key/i);
    }
  });

  it("needs a bucket, and azure is still not implemented", () => {
    expect(() => createStorage("s3", {})).toThrow(/STORAGE_BUCKET/);
    expect(() => createStorage("azure")).toThrow(/not implemented/i);
  });
});
