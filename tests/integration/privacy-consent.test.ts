import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// Consent and legal-basis records, per employee and per purpose, with history that is never rewritten.
let ctx: TestContext;
let W: PrivacyWorld;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "cons");
});
afterAll(() => ctx.close());

const record = (over: Record<string, unknown> = {}, who = "hr") =>
  W.as(who, "POST", "/v1/privacy/consent", { employeeId: W.emp.empId, purpose: "payroll_processing", legalBasis: "contract", status: "not_required", source: "contract", ...over });

describe("purposes and statements", () => {
  it("lists the purposes the product knows, each with a suggested basis", async () => {
    const r = await W.as("hr", "GET", "/v1/privacy/consent/purposes");
    expect(r.status).toBe(200);
    const keys = r.body.purposes.map((p: any) => p.key);
    expect(keys).toEqual(expect.arrayContaining(["hr_records", "payroll_processing", "statutory_remittances", "time_attendance", "benefits_administration", "directory_listing", "emergency_contact", "health_information", "marketing_communications"]));
    for (const p of r.body.purposes) expect(p).toMatchObject({ key: expect.any(String), label: expect.any(String), suggestedBasis: expect.any(String) });
  });

  it("records a statement per person and purpose; the current state is the latest, and the person sees what is missing", async () => {
    expect((await record()).status).toBe(201);
    expect((await record({ purpose: "emergency_contact", legalBasis: "consent", status: "given", source: "signed_form", evidenceRef: "Signed form EC-1 (fake), in the 201 file" })).status).toBe(201);
    const cur = (await W.as("hr", "GET", `/v1/privacy/consent?employeeId=${W.emp.empId}`)).body;
    expect(cur.current.find((c: any) => c.purpose === "payroll_processing")).toMatchObject({ legalBasis: "contract", status: "not_required" });
    expect(cur.current.find((c: any) => c.purpose === "emergency_contact")).toMatchObject({ legalBasis: "consent", status: "given", evidenceRef: expect.stringContaining("EC-1") });
    expect(cur.missing).toEqual(expect.arrayContaining(["marketing_communications", "health_information"]));
    expect(cur.missing).not.toContain("payroll_processing");
  });

  it("a withdrawal is a new statement after the given one; the history keeps both, newest first, with who and when", async () => {
    ctx.clock.advance(3600_000);
    expect((await record({ purpose: "emergency_contact", legalBasis: "consent", status: "withdrawn", source: "verbal_noted", note: "Told HR in person that they withdraw this" }, "dpo")).status).toBe(201);
    const cur = (await W.as("hr", "GET", `/v1/privacy/consent?employeeId=${W.emp.empId}`)).body;
    expect(cur.current.find((c: any) => c.purpose === "emergency_contact")).toMatchObject({ status: "withdrawn" });
    const hist = (await W.as("hr", "GET", `/v1/privacy/consent/history?employeeId=${W.emp.empId}&purpose=emergency_contact`)).body;
    expect(hist.items.map((h: any) => h.status)).toEqual(["withdrawn", "given"]);
    for (const h of hist.items) expect(h).toMatchObject({ recordedBy: expect.any(String), recordedAt: expect.any(String), source: expect.any(String) });
  });

  it("keeps basis and status consistent, and refuses what is not valid", async () => {
    for (const bad of [
      { legalBasis: "consent", status: "not_required" },
      { legalBasis: "contract", status: "given" },
      { purpose: "selling_data" },
      { legalBasis: "because" },
      { source: "telepathy" },
      { employeeId: "nope" },
      { effectiveOn: "someday" },
      { note: "x".repeat(501) },
    ]) expect((await record(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await record({ employeeId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("is append-only in the database: a statement can be neither changed nor deleted, even by the application role", async () => {
    const asApp = (sql: string) => ctx.services.db.withTenant(W.T.tenantId, async (tx) => { await tx.query(sql); });
    await expect(asApp(`UPDATE consent_record SET status = 'given'`)).rejects.toThrow(/history|permission denied/);
    await expect(asApp(`DELETE FROM consent_record`)).rejects.toThrow(/history|permission denied/);
  });
});

describe("the person's own view", () => {
  it("an employee sees their own statements and history, and nobody else's", async () => {
    const mine = await W.as("employee", "GET", "/v1/me/consent");
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.current.length).toBeGreaterThan(0);
    expect(mine.body.history.length).toBeGreaterThanOrEqual(3);
    const theirs = await W.as("employee2", "GET", "/v1/me/consent");
    expect(theirs.body.current).toEqual([]);
    expect(JSON.stringify(theirs.body)).not.toContain(W.emp.empId);
    expect((await W.as("employee", "GET", `/v1/privacy/consent?employeeId=${W.emp.empId}`)).status).toBe(403);
    expect((await W.as("employee", "POST", "/v1/privacy/consent", { employeeId: W.emp.empId, purpose: "marketing_communications", legalBasis: "consent", status: "given", source: "in_product" })).status).toBe(403);
  });
});
