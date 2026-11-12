import { describe, expect, it } from "vitest";
import { findSensitiveKey, recordAudit, type Tx } from "./index.js";

// Closes D28: an audit row holds ids, field names and masked values, never a secret or a sensitive value. The guard looks at the KEYS of
// what is about to be written, at any depth; a key like "salary" or "password" is a programming error and is refused loudly.
const tx = (): { tx: Tx; calls: unknown[][] } => {
  const calls: unknown[][] = [];
  return { calls, tx: { query: async (_sql: string, values?: unknown[]) => { calls.push(values ?? []); return []; } } as unknown as Tx };
};
const entry = (over: Record<string, unknown>) => ({ tenantId: "t", action: "x.y", entity: "x", occurredAt: new Date(), ...over });

describe("audit payload guard", () => {
  it("finds a sensitive key at any depth, in any spelling", () => {
    expect(findSensitiveKey({ salary: 1 })).toBe("salary");
    expect(findSensitiveKey({ a: { b: [{ Basic_Rate: "1" }] } })).toBe("a.b[0].Basic_Rate");
    expect(findSensitiveKey({ "bank-account": "x" })).toBe("bank-account");
    expect(findSensitiveKey({ passwordHash: "x" })).toBe("passwordHash");
    expect(findSensitiveKey({ x: { refreshToken: "t" } })).toBe("x.refreshToken");
    for (const k of ["sss_no", "philhealthNo", "pagibig_no", "tin", "totpSecret", "secret", "apiKey", "jwtSigningSecret", "accessToken"]) expect(findSensitiveKey({ [k]: 1 }), k).toBe(k);
  });

  it("lets ordinary audit data through: ids, names of fields, counts, masked markers, hashes", () => {
    expect(findSensitiveKey({ employeeId: "e", fields: ["salary", "bank_account"], denied: ["salary"], rows: 3, sha256: "ab", prefix: "abc", scopes: ["employees:read"], masked: ["basic_rate"], tokens: 2 })).toBeNull();
    expect(findSensitiveKey(null)).toBeNull();
    expect(findSensitiveKey({ list: [1, "two", { three: 3 }] })).toBeNull();
  });

  it("recordAudit refuses a payload with a sensitive key, before anything is written, and writes a clean one", async () => {
    const a = tx();
    await expect(recordAudit(a.tx, entry({ after: { employeeId: "e", salary: "26100.00" } }) as never)).rejects.toThrowError(/audit payload.*salary/i);
    await expect(recordAudit(a.tx, entry({ before: { nested: { password: "x" } } }) as never)).rejects.toThrowError(/audit payload/i);
    expect(a.calls).toHaveLength(0);
    await recordAudit(a.tx, entry({ after: { employeeId: "e", changed: ["salary"] } }) as never);
    expect(a.calls).toHaveLength(1);
  });
});
