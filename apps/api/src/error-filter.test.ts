// RB-18: an unexpected error is logged, but never with the personal data a database error message can carry.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorFilter } from "./http.js";

const host = () => {
  const sent: { status?: number; body?: unknown } = {};
  const res = { status: (n: number) => ((sent.status = n), { json: (b: unknown) => void (sent.body = b) }) };
  return { sent, host: { switchToHttp: () => ({ getResponse: () => res }) } as never };
};

describe("ErrorFilter logging (RB-18)", () => {
  afterEach(() => vi.restoreAllMocks());
  it("a 500 logs a redacted message and tells the client nothing", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sent, host: h } = host();
    new ErrorFilter().catch(new Error('duplicate key value violates unique constraint "u" Key (tenant_id, email)=(t1, maria.santos@acme.ph) already exists.'), h);
    expect(sent.status).toBe(500);
    expect(JSON.stringify(sent.body)).not.toContain("maria");
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).not.toContain("maria.santos@acme.ph");
    expect(line).toContain("[REDACTED]");
  });
});
