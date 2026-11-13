import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createStorage } from "./storage/index.js";

// Against a real Azure Blob server: the Azurite emulator (free) in the compose "mockcloud" profile. Skipped unless LIVE_AZURITE_ENDPOINT is set:
//   docker compose --profile mockcloud up -d azurite
//   LIVE_AZURITE_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1 vitest run platform/adapters/src/storage.azure.live.test.ts
// The account and key are Azurite's published development ones (fake, public). It uses a container of its own and removes what it creates.
const endpoint = process.env["LIVE_AZURITE_ENDPOINT"];
const ACCOUNT = "devstoreaccount1";
const KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
describe.skipIf(!endpoint)("azure blob adapter against Azurite", () => {
  const storage = () => createStorage("azure", { bucket: "northgate-adapter-test", endpoint: endpoint!, azureAccount: ACCOUNT, azureKey: KEY });

  it("creates the container, stores, reads, never overwrites, deletes for good, and a second delete is a no-op", async () => {
    const s = storage();
    await s.ensureReady();
    await s.ensureReady(); // safe to repeat
    const key = `live-test/${randomUUID()}/v1`;
    const put = await s.put(key, Buffer.from("fake encrypted bytes"), "application/octet-stream");
    expect(put.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(await s.get(key)).toString()).toBe("fake encrypted bytes");
    await expect(s.put(key, Buffer.from("other"), "text/plain")).rejects.toThrow(/exists|overwrite/i);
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

  it("removes only the key it is given, and reads back every byte of a larger file", async () => {
    const s = storage();
    await s.ensureReady();
    const base = `live-test/${randomUUID()}`;
    const big = Buffer.alloc(300_000, 7);
    await s.put(`${base}/a`, Buffer.from("a"), "text/plain");
    await s.put(`${base}/ab`, big, "application/octet-stream");
    await s.delete(`${base}/a`);
    await expect(s.get(`${base}/a`)).rejects.toThrow(/not found/i);
    const back = Buffer.from(await s.get(`${base}/ab`));
    expect(back.length).toBe(big.length);
    expect(back.equals(big)).toBe(true);
    await s.delete(`${base}/ab`);
  });
});
