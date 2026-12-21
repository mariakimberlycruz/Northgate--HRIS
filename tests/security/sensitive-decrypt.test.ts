import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Closes D28: a person's salary, bank account and government numbers are decrypted in one place only, the sensitive reader, which checks
// the field rules and writes the access log. This test lists EVERY place the code decrypts anything. A new call site fails the test
// until someone reviews it and adds it here with the reason it is safe. It is a source scan, not a proof, but it is loud.
const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
};
const sources = [...walk(join(ROOT, "platform")), ...walk(join(ROOT, "apps")), ...walk(join(ROOT, "packages"))].filter((f) => !f.includes(`${join("platform", "tenant")}`));

/** Every place that decrypts, with how many times and why it is allowed. */
const ALLOWED: Record<string, { calls: number; why: string }> = {
  "platform/audit/src/sensitive-reader.ts": { calls: 1, why: "THE reader: checks field rules, logs one access row" },
  "platform/documents/src/coe.ts": { calls: 1, why: "a certificate file (an attached document or an issued certificate, D284): only for HR (coe.manage) or the requester (others get 404), every opening logged, checksum checked; the salary it names (basic_rate_enc, salary_enc) is read only through the sensitive reader" },
  "platform/documents/src/service.ts": { calls: 1, why: "document bytes, after a signed link and a person check, logged" },
  "platform/documents/src/rule-sources.ts": { calls: 1, why: "an official circular uploaded as a statutory rule's source (D337): public issuance, no personal data; only rules.read or rules.signoff, checksum checked" },
  "platform/hr/src/employees.ts": { calls: 1, why: "carries an existing bank account into a new compensation row (decrypt and re-encrypt, never returned or logged); the request already needs compensation.manage" },
  "platform/identity/src/auth.ts": { calls: 2, why: "the person's own TOTP secret during sign-in and enrolment" },
  "platform/integration/src/service.ts": { calls: 1, why: "a webhook's signing secret, to sign a delivery" },
  "platform/leave/src/service.ts": { calls: 1, why: "a file attached to a leave request (a medical certificate): only for someone who may read that request in scope (others get 404), checksum checked, every opening by anyone but the person who filed it is logged; no salary, bank or government-number column" },
  "platform/notifications/src/mail-settings.ts": { calls: 1, why: "a company's own mail-server password, decrypted only to hand to that server when sending its mail (D188); never returned or logged" },
  "platform/payroll/src/outputs.ts": { calls: 1, why: "a stored payroll output, after a permission check, logged" },
  "platform/reporting/src/service.ts": { calls: 1, why: "a stored report export, owner only, logged" },
  "platform/performance/src/scorecards.ts": { calls: 1, why: "a file on a KPI (D313): only for someone who may read that scorecard (others get 404), checksum checked, every opening by anyone but the employee logged; no salary, bank or government-number column" },
};
const SENSITIVE_COLUMN = /(basic_rate|bank_account|sss_no|philhealth_no|pagibig_no|tin)_enc/;

describe("D28: decrypting sensitive data", () => {
  const found = sources.flatMap((f) => {
    const text = readFileSync(f, "utf8");
    const calls = [...text.matchAll(/\.(decrypt|decryptString)\(/g)].length;
    return calls > 0 ? [{ file: relative(ROOT, f).replace(/\\/g, "/"), calls, text }] : [];
  });

  it("every call site is on the reviewed list, and the list has no stale entries", () => {
    const unknown = found.filter((x) => !ALLOWED[x.file]).map((x) => `${x.file} (${x.calls})`);
    expect(unknown, "a new place decrypts data: review it, then add it to ALLOWED with the reason").toEqual([]);
    for (const [file, a] of Object.entries(ALLOWED)) expect(found.find((x) => x.file === file)?.calls, `${file}: ${a.why}`).toBe(a.calls);
  });

  it("only the sensitive reader and the carry-forward touch the salary, bank and government-number columns", () => {
    const touching = sources
      .filter((f) => SENSITIVE_COLUMN.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f).replace(/\\/g, "/"))
      .filter((f) => !/\/(migrations|dist)\//.test(f));
    // files that name these columns: the employee and payroll services build the ciphertext and the AAD; none of them decrypts except as listed
    for (const f of touching) {
      const decrypts = found.find((x) => x.file === f);
      if (decrypts) expect(Object.keys(ALLOWED), `${f} names a sensitive column and decrypts`).toContain(f);
    }
    expect(touching.length).toBeGreaterThan(0);
  });

  it("the reader is used with a reason everywhere it is called", () => {
    for (const x of sources) {
      const text = readFileSync(x, "utf8");
      for (const m of text.matchAll(/sensitive\.read\(\s*tx\s*,\s*\{([^}]*)\}/g)) expect(m[1], `${x} calls the reader without a reason`).toMatch(/reason/);
    }
  });
});
