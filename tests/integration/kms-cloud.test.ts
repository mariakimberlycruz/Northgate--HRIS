import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKms, type KmsAdapter } from "@northgate/platform-adapters";
import { FieldCipher, PgDataKeyStore, rewrapDataKeys } from "@northgate/platform-tenant";
import { createTestContext, type TestContext } from "./harness";
import { startMockKeyVault, type MockKeyVault } from "./mock-keyvault";

// Block 15 (mock cloud): the Azure Key Vault and AWS KMS adapters, and moving a database from one master key to another.
// There is NO real cloud account. AWS runs against `nsmithuk/local-kms` (the real AWS KMS wire protocol, fake keys, started by
// `docker compose --profile mockcloud up -d local-kms`, seeded from infra/mockcloud/local-kms-seed.yaml). Azure runs against a stand-in
// written for these tests. Passing here shows the adapters are correct against those, not against Azure or AWS themselves.
const AWS_ENDPOINT = process.env.MOCK_AWS_KMS_ENDPOINT ?? "http://localhost:4599";
const KEY_A = "bc436485-5092-42b8-92a3-0aa8b93536dc";
const KEY_B = "7c2a9e44-31b8-4f0e-a6d5-9b1e8c3f2d70";
const fakeCreds = { accessKeyId: "AKIAFAKEFAKEFAKEFAKE", secretAccessKey: "fake-secret-fake-secret-fake-secret-00" };
const aws = (keyId: string): KmsAdapter =>
  createKms("aws-kms", { aws: { keyId, region: "ap-southeast-1", endpoint: AWS_ENDPOINT, credentials: fakeCreds } });

let vault: MockKeyVault;
let ctx: TestContext;
beforeAll(async () => {
  vault = await startMockKeyVault(["northgate-master", "other-master"]);
  ctx = await createTestContext();
});
afterAll(async () => {
  await vault.close();
  await ctx.close();
});

const azure = (name = "northgate-master", token = vault.token): KmsAdapter =>
  createKms("azure-key-vault", { azure: { vaultUrl: vault.url, keyName: name, tokenProvider: async () => token, allowInsecureHttp: true } });

const dataKey = () => new Uint8Array(randomBytes(32));

describe("AWS KMS adapter (against the local AWS KMS mock)", () => {
  it("wraps and unwraps a data key, and the wrapped form does not contain the key", async () => {
    const kms = aws(KEY_A);
    const key = dataKey();
    const wrapped = await kms.wrap(key);
    expect(Buffer.from(wrapped).includes(Buffer.from(key))).toBe(false);
    expect(Buffer.from(await kms.unwrap(wrapped))).toEqual(Buffer.from(key));
  });

  it("another key cannot open it, and a damaged blob is refused", async () => {
    const wrapped = await aws(KEY_A).wrap(dataKey());
    await expect(aws(KEY_B).unwrap(wrapped)).rejects.toThrow();
    const bad = Uint8Array.from(wrapped);
    bad[bad.length - 1] = (bad[bad.length - 1]! + 1) % 256;
    await expect(aws(KEY_A).unwrap(bad)).rejects.toThrow();
  });

  it("is bound to this application by an encryption context: a blob wrapped for something else is refused", async () => {
    const other = createKms("aws-kms", { aws: { keyId: KEY_A, region: "ap-southeast-1", endpoint: AWS_ENDPOINT, credentials: fakeCreds, context: { app: "someone-else" } } });
    const wrapped = await other.wrap(dataKey());
    await expect(aws(KEY_A).unwrap(wrapped)).rejects.toThrow();
  });

  it("fails fast and says so when the service cannot be reached, without leaking the key", async () => {
    const dead = createKms("aws-kms", { aws: { keyId: KEY_A, region: "ap-southeast-1", endpoint: "http://127.0.0.1:1", credentials: fakeCreds } });
    const key = dataKey();
    const err = await dead.wrap(key).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain(Buffer.from(key).toString("base64"));
  });

  it("refuses to be built without a key id or a region", () => {
    expect(() => createKms("aws-kms", { aws: { keyId: "", region: "ap-southeast-1" } })).toThrow(/key/i);
    expect(() => createKms("aws-kms", { aws: { keyId: KEY_A, region: "" } })).toThrow(/region/i);
    expect(() => createKms("aws-kms", {})).toThrow(/aws/i);
  });
});

describe("Azure Key Vault adapter (against a stand-in for the REST API)", () => {
  it("wraps and unwraps, sending the bearer token and no key in the clear", async () => {
    const kms = azure();
    const key = dataKey();
    const wrapped = await kms.wrap(key);
    expect(Buffer.from(wrapped).includes(Buffer.from(key))).toBe(false);
    expect(Buffer.from(await kms.unwrap(wrapped))).toEqual(Buffer.from(key));
    expect(vault.requests.every((r) => r.auth === `Bearer ${vault.token}`)).toBe(true);
  });

  it("a blob wrapped before the vault key was rotated still unwraps afterwards, and new ones use the new version", async () => {
    const kms = azure();
    const key = dataKey();
    const old = await kms.wrap(key);
    vault.rotate("northgate-master");
    expect(Buffer.from(await kms.unwrap(old))).toEqual(Buffer.from(key));
    const fresh = await kms.wrap(key);
    expect(Buffer.from(fresh).equals(Buffer.from(old))).toBe(false);
    expect(Buffer.from(await kms.unwrap(fresh))).toEqual(Buffer.from(key));
  });

  it("a wrong token, a different vault key and a damaged blob are all refused", async () => {
    const wrapped = await azure().wrap(dataKey());
    await expect(azure("northgate-master", "wrong").unwrap(wrapped)).rejects.toThrow();
    await expect(azure("other-master").unwrap(wrapped)).rejects.toThrow();
    const bad = Uint8Array.from(wrapped);
    bad[bad.length - 1] = (bad[bad.length - 1]! + 1) % 256;
    await expect(azure().unwrap(bad)).rejects.toThrow();
  });

  it("never sends the token to an address that is not the configured vault (a forged blob cannot redirect it)", async () => {
    const kms = azure();
    const wrapped = Buffer.from(await kms.wrap(dataKey()));
    // rewrite the embedded key address to another host, keeping the layout: [1B format][2B length][address][wrapped]
    const kidLen = wrapped.readUInt16BE(1);
    const kid = wrapped.subarray(3, 3 + kidLen).toString("utf8");
    const evil = Buffer.from(kid.replace("127.0.0.1", "127.0.0.2"), "utf8");
    const forged = Buffer.concat([wrapped.subarray(0, 1), Buffer.from([evil.length >> 8, evil.length & 255]), evil, wrapped.subarray(3 + kidLen)]);
    const before = vault.requests.length;
    await expect(kms.unwrap(forged)).rejects.toThrow(/vault/i);
    expect(vault.requests.length).toBe(before);
  });

  it("plain http is refused unless it is explicitly allowed (tests only), and it needs a vault and a key name", () => {
    expect(() => createKms("azure-key-vault", { azure: { vaultUrl: "http://example.test", keyName: "k", tokenProvider: async () => "t" } })).toThrow(/https/i);
    expect(() => createKms("azure-key-vault", { azure: { vaultUrl: "https://example.vault.azure.net", keyName: "", tokenProvider: async () => "t" } })).toThrow(/key/i);
    expect(() => createKms("azure-key-vault", {})).toThrow(/azure/i);
  });
});

describe("moving a database to another master key", () => {
  it("re-wraps every data key, old data still reads, the old key no longer opens them, and it is repeatable", async () => {
    const s = ctx.services;
    const t = await ctx.newTenant("rewrap");
    const ct = await s.cipher.encrypt(t.tenantId, "salary 123456", "test:rewrap");
    await s.db.withTenant(t.tenantId, async (tx) => {
      const { rotateTenantDataKey } = await import("@northgate/platform-tenant");
      await rotateTenantDataKey(tx, s.kms, t.tenantId, null, ctx.clock.now()); // two versions to move
    });
    const to = aws(KEY_A);
    const dry = await rewrapDataKeys(s.db, s.kms, to, { tenantIds: [t.tenantId], dryRun: true, now: ctx.clock.now(), fromName: "local", toName: "aws-kms" });
    expect(dry).toMatchObject({ keys: 2, rewrapped: 0, wouldRewrap: 2, alreadyDone: 0, dryRun: true });
    await expect(new FieldCipher(to, new PgDataKeyStore(s.db)).decryptString(t.tenantId, ct, "test:rewrap")).rejects.toThrow(); // nothing moved yet

    const done = await rewrapDataKeys(s.db, s.kms, to, { tenantIds: [t.tenantId], now: ctx.clock.now(), fromName: "local", toName: "aws-kms" });
    expect(done).toMatchObject({ keys: 2, rewrapped: 2, alreadyDone: 0, dryRun: false });
    const onAws = new FieldCipher(to, new PgDataKeyStore(s.db));
    expect(await onAws.decryptString(t.tenantId, ct, "test:rewrap")).toBe("salary 123456");
    expect((await onAws.encrypt(t.tenantId, "x", "c"))[1]).toBe(2); // version numbers are kept
    await expect(new FieldCipher(s.kms, new PgDataKeyStore(s.db)).decryptString(t.tenantId, ct, "test:rewrap")).rejects.toThrow();

    const again = await rewrapDataKeys(s.db, s.kms, to, { tenantIds: [t.tenantId], now: ctx.clock.now(), fromName: "local", toName: "aws-kms" });
    expect(again).toMatchObject({ rewrapped: 0, alreadyDone: 2 });

    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.master_key_rewrapped'`, [t.tenantId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toMatchObject({ from: "local", to: "aws-kms", keys: 2 });
    expect(JSON.stringify(audit[0])).not.toMatch(/wrapped_key|secret/i);
  });

  it("can go on to Azure, and a key that neither the old nor the new master can open stops the run instead of being skipped", async () => {
    const s = ctx.services;
    const t = await ctx.newTenant("rewrap2");
    const ct = await s.cipher.encrypt(t.tenantId, "bank 9999", "test:rw2");
    const toAzure = azure();
    await rewrapDataKeys(s.db, s.kms, toAzure, { tenantIds: [t.tenantId], now: ctx.clock.now(), fromName: "local", toName: "azure-key-vault" });
    expect(await new FieldCipher(toAzure, new PgDataKeyStore(s.db)).decryptString(t.tenantId, ct, "test:rw2")).toBe("bank 9999");
    const stranger = createKms("local", { localMasterKey: new Uint8Array(randomBytes(32)) });
    await expect(rewrapDataKeys(s.db, stranger, aws(KEY_A), { tenantIds: [t.tenantId], now: ctx.clock.now(), fromName: "x", toName: "y" })).rejects.toThrow(/neither/i);
    // the failed run changed nothing
    expect(await new FieldCipher(toAzure, new PgDataKeyStore(s.db)).decryptString(t.tenantId, ct, "test:rw2")).toBe("bank 9999");
  });

  it("refuses a new master that cannot give the key back, and leaves the row as it was", async () => {
    const s = ctx.services;
    const t = await ctx.newTenant("rewrap3");
    const ct = await s.cipher.encrypt(t.tenantId, "tin 1", "test:rw3");
    const broken: KmsAdapter = { wrap: async (k) => k, unwrap: async () => new Uint8Array(32) }; // returns the wrong bytes on the way back
    await expect(rewrapDataKeys(s.db, s.kms, broken, { tenantIds: [t.tenantId], now: ctx.clock.now(), fromName: "local", toName: "broken" })).rejects.toThrow(/verify/i);
    expect(await new FieldCipher(s.kms, new PgDataKeyStore(s.db)).decryptString(t.tenantId, ct, "test:rw3")).toBe("tin 1");
  });
});
