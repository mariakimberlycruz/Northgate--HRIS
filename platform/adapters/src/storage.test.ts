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
    async deleteObject(bucket, key) {
      const b = buckets.get(bucket);
      const existed = b?.delete(key) ?? false;
      return { existed };
    },
    async listObjects(bucket, prefix) {
      return [...(buckets.get(bucket)?.keys() ?? [])].filter((k) => k.startsWith(prefix)).sort();
    },
  };
  return { client, buckets };
}

/** A bucket that keeps versions: deleting a key only adds a delete marker unless every version is removed, as on S3 with versioning on. */
function versionedS3() {
  const versions = new Map<string, Array<{ id: string; body: Uint8Array | null }>>(); // body null = a delete marker
  const bucketNames = new Set<string>();
  let n = 0;
  const live = (key: string) => {
    const v = versions.get(key);
    return v && v.length > 0 && v[v.length - 1]!.body !== null ? v[v.length - 1]!.body : null;
  };
  const client: S3Client = {
    async ensureBucket(bucket) {
      bucketNames.add(bucket);
    },
    async putObject(_bucket, key, body) {
      const id = `v${++n}`;
      versions.set(key, [...(versions.get(key) ?? []), { id, body: Uint8Array.from(body) }]);
      return { versionId: id };
    },
    async getObject(_bucket, key) {
      const o = live(key);
      if (!o) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return o;
    },
    async deleteObject(_bucket, key) {
      const existed = live(key) !== null;
      versions.delete(key); // the real client lists every version and delete marker and removes each one
      return { existed };
    },
    async listObjects(_bucket, prefix) {
      return [...versions.keys()].filter((k) => k.startsWith(prefix) && live(k) !== null).sort();
    },
  };
  return { client, versions };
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

  it("deletes an object for good, says whether there was one, and a second delete is a harmless no-op", async () => {
    const { client, buckets } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    await storage.put("tenants/t1/documents/d1/v1", Buffer.from("secret contents"), "application/octet-stream");
    expect(await storage.delete("tenants/t1/documents/d1/v1")).toEqual({ removed: true });
    expect(buckets.get("docs")!.size).toBe(0);
    await expect(storage.get("tenants/t1/documents/d1/v1")).rejects.toThrow(/not found/i);
    expect(await storage.delete("tenants/t1/documents/d1/v1")).toEqual({ removed: false });
    expect(await storage.delete("never/existed")).toEqual({ removed: false });
  });

  it("removes only the object asked for", async () => {
    const { client, buckets } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    await storage.put("a/1", Buffer.from("one"), "text/plain");
    await storage.put("a/2", Buffer.from("two"), "text/plain");
    await storage.delete("a/1");
    expect([...buckets.get("docs")!.keys()]).toEqual(["a/2"]);
  });

  it("refuses a key that could escape its folder, before calling the server", async () => {
    let calls = 0;
    const { client } = fakeS3();
    const counting: S3Client = { ...client, deleteObject: async (b, k) => (calls++, client.deleteObject(b, k)) };
    const storage = createStorage("s3", { bucket: "docs", client: counting });
    for (const bad of ["../x", "a/../b", "/abs", "a//b", "", "x".repeat(1025), "a\0b", "a\\b"]) await expect(storage.delete(bad), JSON.stringify(bad)).rejects.toThrow(/key/i);
    expect(calls).toBe(0);
  });

  it("on a bucket that keeps versions, nothing of the file is left behind (a delete marker alone would leave the data)", async () => {
    const { client, versions } = versionedS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    await storage.put("k1", Buffer.from("first"), "text/plain");
    expect(await storage.delete("k1")).toEqual({ removed: true });
    expect(versions.has("k1")).toBe(false);
    await expect(storage.get("k1")).rejects.toThrow(/not found/i);
  });

  it("a delete that the server accepts but that did not take effect is an error, never a success", async () => {
    const { client } = fakeS3();
    const lying: S3Client = { ...client, deleteObject: async () => { throw new Error("delete did not remove the object"); } };
    const storage = createStorage("s3", { bucket: "docs", client: lying });
    await expect(storage.delete("k1")).rejects.toThrow(/did not remove/);
  });

  it("lists the keys under a prefix, in order, and nothing of another prefix (a deleted object is not listed)", async () => {
    const { client } = fakeS3();
    const storage = createStorage("s3", { bucket: "docs", client });
    await storage.ensureReady();
    for (const k of ["ledger/t1/0003", "ledger/t1/0001", "ledger/t2/0001", "docs/x"]) await storage.put(k, Buffer.from(k), "text/plain");
    expect(await storage.list("ledger/t1/")).toEqual(["ledger/t1/0001", "ledger/t1/0003"]);
    await storage.delete("ledger/t1/0001");
    expect(await storage.list("ledger/t1/")).toEqual(["ledger/t1/0003"]);
    expect(await storage.list("nothing/")).toEqual([]);
    for (const bad of ["", "../x", "/abs", "a\\b", "x".repeat(1025)]) await expect(storage.list(bad), JSON.stringify(bad)).rejects.toThrow(/prefix|key/i);
  });

  it("needs a bucket, and a provider that does not exist is not implemented", () => {
    expect(() => createStorage("s3", {})).toThrow(/STORAGE_BUCKET/);
    expect(() => createStorage("gcs" as never)).toThrow(/not implemented/i);
  });
});
