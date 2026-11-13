import { createHash } from "node:crypto";
import type { ScanAdapter, ScanResult, StorageAdapter } from "@northgate/platform-adapters";

/** In-memory object store with the same rules as the real adapter: keys are never overwritten. */
export class FakeStorage implements StorageAdapter {
  readonly objects = new Map<string, Uint8Array>();
  async ensureReady(): Promise<void> {}
  async put(key: string, body: Uint8Array): Promise<{ versionId: string; sha256: string }> {
    if (this.failPuts > 0) {
      this.failPuts--;
      throw new Error("storage unavailable (test)");
    }
    if (this.objects.has(key)) throw new Error(`Object already exists: ${key}`);
    this.objects.set(key, Uint8Array.from(body));
    return { versionId: "1", sha256: createHash("sha256").update(body).digest("hex") };
  }
  async get(key: string): Promise<Uint8Array> {
    const o = this.objects.get(key);
    if (!o) throw new Error(`Object not found: ${key}`);
    return o;
  }
  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  /** How many writes to refuse before one works, as an unreachable or failing store would. */
  failPuts = 0;
  /** How many deletes to refuse before one works, as an unreachable or failing store would. */
  failDeletes = 0;
  readonly deleted: string[] = [];
  async delete(key: string): Promise<{ removed: boolean }> {
    if (this.failDeletes > 0) {
      this.failDeletes--;
      throw new Error("storage unavailable (test)");
    }
    const removed = this.objects.delete(key);
    this.deleted.push(key);
    return { removed };
  }
}

/** Flags anything containing "EICAR-TEST" as malware; can be switched off like an unreachable scanner. */
export class FakeScanner implements ScanAdapter {
  calls = 0;
  down = false;
  async scan(body: Uint8Array): Promise<ScanResult> {
    this.calls++;
    if (this.down) throw new Error("scanner unavailable");
    return Buffer.from(body).includes("EICAR-TEST") ? { clean: false, signature: "Fake.Malware" } : { clean: true };
  }
}
