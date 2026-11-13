import { createHash } from "node:crypto";
import type { EmailAdapter, EmailMessage, ScanAdapter, ScanResult, StorageAdapter } from "@northgate/platform-adapters";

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

/** A mail server that keeps what it was given, and can be told to fail. Invitation and password-reset links reach people ONLY this way. */
export class FakeEmail implements EmailAdapter {
  readonly sent: EmailMessage[] = [];
  /** How many sends to refuse before one works, as an unreachable mail server would. */
  failNext = 0;
  async send(message: EmailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("mail server unavailable (test)");
    }
    this.sent.push(message);
  }
  to(address: string): EmailMessage[] {
    return this.sent.filter((m) => m.to.toLowerCase() === address.toLowerCase());
  }
  /** The activation link in the newest message to an address, if there is one. */
  linkFor(address: string): string | null {
    const m = this.to(address).pop();
    return m ? (/https?:\/\/\S+#\/activate\?\S+/.exec(m.text)?.[0] ?? null) : null;
  }
  /** The activation token in that link. */
  tokenFor(address: string): string | null {
    const link = this.linkFor(address);
    return link ? new URL(link.replace("#/", "/")).searchParams.get("token") : null;
  }
}

