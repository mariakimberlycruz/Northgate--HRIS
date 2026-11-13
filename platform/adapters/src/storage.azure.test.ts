import { describe, expect, it } from "vitest";
import { createStorage, createStorageFromSettings, type S3Client } from "./storage/index.js";

/** In-memory stand-in for the Azure client, with the one rule that makes Azure different from a plain map: an upload with "if none match" refuses an existing blob. */
function fakeAzure() {
  const containers = new Map<string, Map<string, Uint8Array>>();
  const client: S3Client = {
    async ensureBucket(b) {
      if (!containers.has(b)) containers.set(b, new Map());
    },
    async putObject(b, k, body) {
      const c = containers.get(b);
      if (!c) throw new Error("ContainerNotFound");
      if (c.has(k)) throw new Error(`Object already exists, refusing to overwrite: ${k}`);
      c.set(k, Uint8Array.from(body));
      return { versionId: "2026-11-14T08:00:00.0000000Z" };
    },
    async getObject(b, k) {
      const o = containers.get(b)?.get(k);
      if (!o) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return o;
    },
    async deleteObject(b, k) {
      return { existed: containers.get(b)?.delete(k) ?? false };
    },
    async listObjects(b, prefix) {
      return [...(containers.get(b)?.keys() ?? [])].filter((k) => k.startsWith(prefix)).sort();
    },
  };
  return { client, containers };
}

describe("the azure blob adapter, through the same adapter contract as the S3 one", () => {
  it("stores, reads, lists, deletes and refuses to overwrite", async () => {
    const { client } = fakeAzure();
    const s = createStorage("azure", { bucket: "documents", client });
    await s.ensureReady();
    const put = await s.put("tenants/t1/documents/d1/v1", Buffer.from("sealed bytes"), "application/octet-stream");
    expect(put.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(put.versionId).toBeTruthy();
    expect(Buffer.from(await s.get("tenants/t1/documents/d1/v1")).toString()).toBe("sealed bytes");
    await expect(s.put("tenants/t1/documents/d1/v1", Buffer.from("other"), "text/plain")).rejects.toThrow(/exists|overwrite/i);
    expect(Buffer.from(await s.get("tenants/t1/documents/d1/v1")).toString()).toBe("sealed bytes");
    await s.put("ledger/t1/a.json", Buffer.from("{}"), "application/json");
    expect(await s.list("ledger/t1/")).toEqual(["ledger/t1/a.json"]);
    expect(await s.delete("tenants/t1/documents/d1/v1")).toEqual({ removed: true });
    expect(await s.delete("tenants/t1/documents/d1/v1")).toEqual({ removed: false });
    await expect(s.get("tenants/t1/documents/d1/v1")).rejects.toThrow(/not found/i);
  });

  it("rejects keys and prefixes that could escape their folder, before calling the server", async () => {
    let calls = 0;
    const { client } = fakeAzure();
    const counting: S3Client = { ...client, deleteObject: async (b, k) => (calls++, client.deleteObject(b, k)), listObjects: async (b, p) => (calls++, client.listObjects(b, p)) };
    const s = createStorage("azure", { bucket: "documents", client: counting });
    for (const bad of ["../x", "a/../b", "/abs", "a//b", ""]) await expect(s.delete(bad), JSON.stringify(bad)).rejects.toThrow(/key/i);
    for (const bad of ["", "../x", "/abs"]) await expect(s.list(bad), JSON.stringify(bad)).rejects.toThrow(/prefix|key/i);
    expect(calls).toBe(0);
  });

  it("needs a container, and a way to sign in: a connection string, or an account name and key", () => {
    expect(() => createStorage("azure", { azureAccount: "acct", azureKey: "a2V5" })).toThrow(/STORAGE_BUCKET/);
    expect(() => createStorage("azure", { bucket: "documents" })).toThrow(/account/i);
    expect(() => createStorage("azure", { bucket: "documents", azureAccount: "acct" })).toThrow(/key/i);
    expect(() => createStorage("azure", { bucket: "documents", azureAccount: "acct", azureKey: "a2V5" })).not.toThrow();
    expect(() => createStorage("azure", { bucket: "documents", connectionString: "DefaultEndpointsProtocol=http;AccountName=a;AccountKey=a2V5;BlobEndpoint=http://127.0.0.1:10000/a;" })).not.toThrow();
  });

  it("is chosen by the settings the services read at start-up (the same function for the api, the worker and the restore tool)", async () => {
    const secrets: Record<string, string> = { STORAGE_AZURE_ACCOUNT_KEY: "a2V5", STORAGE_ACCESS_KEY_ID: "k", STORAGE_SECRET_ACCESS_KEY: "s" };
    const get = async (n: string) => secrets[n] ?? "";
    expect(typeof (await createStorageFromSettings({ provider: "azure", bucket: "documents", region: "x", azureAccount: "acct" }, get)).delete).toBe("function");
    await expect(createStorageFromSettings({ provider: "azure", bucket: "documents", region: "x" }, get)).rejects.toThrow(/STORAGE_AZURE_ACCOUNT/);
    expect(typeof (await createStorageFromSettings({ provider: "s3", bucket: "b", region: "us-east-1", endpoint: "http://localhost:8333" }, get)).list).toBe("function");
  });
});
