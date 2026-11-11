import { describe, expect, it } from "vitest";
import { createKms } from "@northgate/platform-adapters";
import { FieldCipher, InMemoryDataKeyStore } from "./field-cipher.js";

const kms = createKms("local", { localMasterKey: new Uint8Array(32).fill(3) });
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";

async function setup() {
  const store = new InMemoryDataKeyStore();
  await store.addKey(T1, await FieldCipher.newWrappedKey(kms));
  await store.addKey(T2, await FieldCipher.newWrappedKey(kms));
  return { store, cipher: new FieldCipher(kms, store) };
}

describe("FieldCipher", () => {
  it("round-trips and never leaves plaintext in the ciphertext", async () => {
    const { cipher } = await setup();
    const blob = await cipher.encrypt(T1, "123-456-789", "app_user.tin:1");
    expect(Buffer.from(blob).includes(Buffer.from("123-456-789"))).toBe(false);
    expect(await cipher.decryptString(T1, blob, "app_user.tin:1")).toBe("123-456-789");
  });

  it("uses a fresh nonce each time", async () => {
    const { cipher } = await setup();
    const a = await cipher.encrypt(T1, "same", "ctx");
    const b = await cipher.encrypt(T1, "same", "ctx");
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("binds ciphertext to its context (AAD)", async () => {
    const { cipher } = await setup();
    const blob = await cipher.encrypt(T1, "secret", "row-1");
    await expect(cipher.decryptString(T1, blob, "row-2")).rejects.toThrow();
  });

  it("detects tampering", async () => {
    const { cipher } = await setup();
    const blob = Uint8Array.from(await cipher.encrypt(T1, "secret", "ctx"));
    blob[blob.length - 1] = (blob[blob.length - 1]! + 1) % 256;
    await expect(cipher.decryptString(T1, blob, "ctx")).rejects.toThrow();
  });

  it("isolates tenants: another tenant's key cannot decrypt", async () => {
    const { cipher } = await setup();
    const blob = await cipher.encrypt(T1, "secret", "ctx");
    await expect(cipher.decryptString(T2, blob, "ctx")).rejects.toThrow();
  });

  it("old ciphertext still decrypts after a new key version is added", async () => {
    const { cipher, store } = await setup();
    const old = await cipher.encrypt(T1, "old", "ctx");
    await store.addKey(T1, await FieldCipher.newWrappedKey(kms));
    const fresh = await cipher.encrypt(T1, "new", "ctx");
    expect(await cipher.decryptString(T1, old, "ctx")).toBe("old");
    expect(await cipher.decryptString(T1, fresh, "ctx")).toBe("new");
    expect(old[1]).not.toBe(fresh[1]); // key version byte differs
  });

  it("fails clearly when a tenant has no data key", async () => {
    const { cipher } = await setup();
    await expect(cipher.encrypt("00000000-0000-7000-8000-0000000000ff", "x", "ctx")).rejects.toThrow(/data key/i);
  });
});
