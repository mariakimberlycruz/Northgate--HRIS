import { describe, expect, it } from "vitest";
import { createSecrets } from "./secrets/index.js";
import { createKms } from "./kms/index.js";
import { createStorage } from "./storage/index.js";

describe("adapter factories", () => {
  it("env secrets adapter reads from the given environment", async () => {
    const secrets = createSecrets("env", { MY_SECRET: "abc" });
    expect(await secrets.get("MY_SECRET")).toBe("abc");
  });

  it("env secrets adapter fails loudly on a missing secret", async () => {
    await expect(createSecrets("env", {}).get("NOPE")).rejects.toThrow(/NOPE/);
  });

  it("unimplemented providers fail at construction, not silently", () => {
    expect(() => createStorage("azure")).toThrow(/STORAGE_BUCKET/); // azure is implemented now: it fails at construction for want of its settings
    expect(() => createStorage("gcs" as never)).toThrow(/not implemented/i);
    expect(() => createKms("aws" as never)).toThrow(/not supported/i); // a provider name that does not exist; the real cloud ones are tested in tests/integration/kms-cloud.test.ts
  });

  it("local KMS wraps and unwraps a data key and never returns the key in the clear", async () => {
    const kms = createKms("local", { localMasterKey: new Uint8Array(32).fill(7) });
    const dataKey = new Uint8Array(32).fill(9);
    const wrapped = await kms.wrap(dataKey);
    expect(Buffer.from(wrapped).includes(Buffer.from(dataKey))).toBe(false);
    expect(Buffer.from(await kms.unwrap(wrapped))).toEqual(Buffer.from(dataKey));
  });

  it("local KMS rejects a tampered wrapped key and a wrong master key", async () => {
    const kms = createKms("local", { localMasterKey: new Uint8Array(32).fill(7) });
    const wrapped = await kms.wrap(new Uint8Array(32).fill(9));
    const tampered = Uint8Array.from(wrapped);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! + 1) % 256;
    await expect(kms.unwrap(tampered)).rejects.toThrow();
    const other = createKms("local", { localMasterKey: new Uint8Array(32).fill(8) });
    await expect(other.unwrap(wrapped)).rejects.toThrow();
  });

  it("local KMS requires a 32-byte master key", () => {
    expect(() => createKms("local")).toThrow(/master key/i);
    expect(() => createKms("local", { localMasterKey: new Uint8Array(16) })).toThrow(/32/);
  });
});
