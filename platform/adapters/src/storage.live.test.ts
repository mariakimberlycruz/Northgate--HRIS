import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createStorage } from "./storage/index.js";

// Against a real S3-compatible server (the SeaweedFS in the compose stack). Skipped unless LIVE_STORAGE_ENDPOINT is set, so the ordinary
// run needs no server:
//   LIVE_STORAGE_ENDPOINT=http://localhost:8333 LIVE_STORAGE_KEY=... LIVE_STORAGE_SECRET=... vitest run platform/adapters/src/storage.live.test.ts
// It uses a bucket of its own and removes the objects it creates. Fake content only.
const endpoint = process.env["LIVE_STORAGE_ENDPOINT"];
describe.skipIf(!endpoint)("s3 adapter against a live S3-compatible server", () => {
  const storage = () =>
    createStorage("s3", {
      bucket: process.env["LIVE_STORAGE_BUCKET"] ?? "northgate-adapter-test",
      endpoint: endpoint!,
      region: "us-east-1",
      accessKeyId: process.env["LIVE_STORAGE_KEY"] ?? "",
      secretAccessKey: process.env["LIVE_STORAGE_SECRET"] ?? "",
    });

  it("puts, reads, deletes for good, and a second delete is a no-op", async () => {
    const s = storage();
    await s.ensureReady();
    const key = `live-test/${randomUUID()}/v1`;
    await s.put(key, Buffer.from("fake encrypted bytes"), "application/octet-stream");
    expect(Buffer.from(await s.get(key)).toString()).toBe("fake encrypted bytes");
    expect(await s.delete(key)).toEqual({ removed: true });
    await expect(s.get(key)).rejects.toThrow(/not found/i);
    expect(await s.delete(key)).toEqual({ removed: false });
  });

  it("lists what is under a prefix, in order, and not what was deleted", async () => {
    const s = storage();
    await s.ensureReady();
    const base = `live-test/${randomUUID()}/`;
    await s.put(`${base}b`, Buffer.from("b"), "text/plain");
    await s.put(`${base}a`, Buffer.from("a"), "text/plain");
    expect(await s.list(base)).toEqual([`${base}a`, `${base}b`]);
    await s.delete(`${base}a`);
    expect(await s.list(base)).toEqual([`${base}b`]);
    await s.delete(`${base}b`);
    expect(await s.list(base)).toEqual([]);
  });

  it("removes only the key it is given", async () => {
    const s = storage();
    await s.ensureReady();
    const base = `live-test/${randomUUID()}`;
    await s.put(`${base}/a`, Buffer.from("a"), "text/plain");
    await s.put(`${base}/ab`, Buffer.from("ab"), "text/plain");
    await s.delete(`${base}/a`);
    await expect(s.get(`${base}/a`)).rejects.toThrow(/not found/i);
    expect(Buffer.from(await s.get(`${base}/ab`)).toString()).toBe("ab");
    await s.delete(`${base}/ab`);
  });
});
