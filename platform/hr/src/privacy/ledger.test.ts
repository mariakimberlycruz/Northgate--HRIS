import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkChain, ledgerKey, sealEntry, verifyEntry, type LedgerEntry } from "./ledger.js";

// The erasure ledger's entries are identifiers and timestamps only, sealed with a hash. These tests are about the entry itself.
const T = randomUUID();
const base = () => ({ v: 1 as const, id: randomUUID(), tenantId: T, kind: "anonymise" as const, dataClass: "employee_anonymisation" as const, ids: [randomUUID()], extraIds: [], requestId: randomUUID(), purgeRunId: randomUUID(), at: "2026-11-14T08:00:00.000Z", prev: "" });

describe("a ledger entry", () => {
  it("is sealed with a hash of its own content, and verifies", () => {
    const e = sealEntry(base());
    expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyEntry(JSON.parse(JSON.stringify(e)))).toEqual({ ok: true, entry: e });
  });

  it("fails to verify when any field was changed after it was sealed", () => {
    const e = sealEntry(base());
    for (const change of [{ ids: [randomUUID()] }, { at: "2026-11-15T08:00:00.000Z" }, { dataClass: "outbox" }, { kind: "purge" }, { tenantId: randomUUID() }, { purgeRunId: randomUUID() }]) {
      const r = verifyEntry({ ...e, ...change });
      expect(r.ok, JSON.stringify(change)).toBe(false);
    }
    expect(verifyEntry({ ...e, sha256: "0".repeat(64) }).ok).toBe(false);
  });

  it("carries nothing but identifiers, a kind, a class and timestamps: any other field is refused, even a hash-correct one", () => {
    const withName = { ...base(), employeeName: "Ana Reyes" };
    const sealed = sealEntry(withName as never);
    expect(verifyEntry(sealed).ok).toBe(false);
    expect(verifyEntry({ ...sealEntry(base()), email: "a@b.test" }).ok).toBe(false);
    // ids must be identifiers, not text
    expect(verifyEntry(sealEntry({ ...base(), ids: ["Ana Reyes"] })).ok).toBe(false);
    expect(verifyEntry(sealEntry({ ...base(), ids: ["33-1234567-8"] })).ok).toBe(false);
    expect(verifyEntry(sealEntry({ ...base(), at: "last Tuesday" })).ok).toBe(false);
    expect(verifyEntry(sealEntry({ ...base(), kind: "wipe" as never })).ok).toBe(false);
    expect(verifyEntry(sealEntry({ ...base(), dataClass: "payroll" as never })).ok).toBe(false); // payroll, time and audit are never purged, so they are never in the ledger
    expect(verifyEntry(null).ok).toBe(false);
    expect(verifyEntry("text").ok).toBe(false);
  });

  it("is stored under its company and its own id, so entries sort by time", () => {
    const a = sealEntry(base());
    expect(ledgerKey(T, a.id)).toBe(`ledger/${T}/${a.id}.json`);
    expect(() => ledgerKey("../x", a.id)).toThrow();
    expect(() => ledgerKey(T, "../../x")).toThrow();
  });
});

describe("the chain", () => {
  const chain = (n: number): LedgerEntry[] => {
    const out: LedgerEntry[] = [];
    for (let i = 0; i < n; i++) out.push(sealEntry({ ...base(), prev: out.length ? out[out.length - 1]!.sha256 : "" }));
    return out;
  };

  it("is intact when each entry names the one before it", () => {
    expect(checkChain(chain(4))).toEqual({ breaks: 0 });
    expect(checkChain([])).toEqual({ breaks: 0 });
  });

  it("shows a break where an entry is missing or out of place", () => {
    const c = chain(4);
    expect(checkChain([c[0]!, c[2]!, c[3]!]).breaks).toBe(1); // the second is missing
    expect(checkChain([c[1]!, c[2]!, c[3]!]).breaks).toBe(1); // the first is missing: the new first names an entry that is not there
    expect(checkChain([c[0]!, c[2]!, c[1]!, c[3]!]).breaks).toBeGreaterThanOrEqual(1);
  });
});
