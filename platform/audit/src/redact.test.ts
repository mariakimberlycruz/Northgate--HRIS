// RB-18 / RB-50: log lines never carry secrets or personal data.
import { describe, expect, it } from "vitest";
import { logLine, redactLog, redactText } from "./redact.js";

describe("log redaction (RB-18)", () => {
  it("removes a Postgres unique-violation detail that would name the person", () => {
    const msg = 'duplicate key value violates unique constraint "users_email_key" Key (tenant_id, email)=(7d1c, maria.santos@acme.ph) already exists.';
    const out = redactText(msg);
    expect(out).not.toContain("maria.santos");
    expect(out).toContain("Key (tenant_id, email)=([REDACTED])");
  });
  it("removes credentials from connection strings, bearer tokens and JWTs", () => {
    const out = redactText("connect postgres://northgate_app:S3cr3t!@db:5432/x failed; header Bearer abcdefghijklmnop; eyJhbGciOi.eyJzdWIiOiJ4In0.c2lnbmF0dXJl");
    expect(out).not.toMatch(/S3cr3t|abcdefghijklmnop|eyJhbGciOi/);
    expect(out).toContain("postgres://[REDACTED]@db:5432/x");
  });
  it("removes government numbers, e-mails and bank-like numbers", () => {
    const out = redactText("SSS 34-1234567-8 TIN 123-456-789-000 PhilHealth 12-345678901-2 Pag-IBIG 1234-5678-9012 acct 001234567890 to a@b.co");
    expect(out).not.toMatch(/34-1234567-8|123-456-789|345678901|5678-9012|001234567890|a@b\.co/);
  });
  it("blanks fields whose name is sensitive, at any depth, and keeps the rest", () => {
    const out = redactLog({ msg: "job done", tenantId: "t1", count: 3, data: { password: "x", nested: [{ activationToken: "tok", sss: "1" }], netPay: "12000.00" } }) as {
      msg: unknown;
      tenantId: unknown;
      count: unknown;
      data: { password: unknown; nested: Array<{ activationToken: unknown; sss: unknown }>; netPay: unknown };
    };
    expect(out.msg).toBe("job done");
    expect(out.tenantId).toBe("t1");
    expect(out.count).toBe(3);
    expect(out.data.password).toBe("[REDACTED]");
    expect(out.data.nested[0].activationToken).toBe("[REDACTED]");
    expect(out.data.nested[0].sss).toBe("[REDACTED]");
    expect(out.data.netPay).toBe("[REDACTED]");
  });
  it("an Error keeps its name and a cleaned message", () => {
    expect(JSON.parse(logLine({ err: new Error("login for juan@acme.ph failed") }))).toEqual({ err: { name: "Error", message: "login for [REDACTED_EMAIL] failed" } });
  });
});
