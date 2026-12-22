import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// D346: the Help hub's knowledge base. Each company holds its own copy of the manual (RLS), filled on first use; search and the chat answer
// only from it; nothing a person asks is stored. Synthetic data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
let tokA: string;
const get = (p: string, token = tokA) => ctx.http("GET", p, { token });
const ask = (question: string, token = tokA) => ctx.http("POST", "/v1/help/ask", { token, body: { question } });

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("help-a");
  B = await ctx.newTenant("help-b");
  tokA = (await ctx.signIn(A, A.owner)).accessToken;
});
afterAll(async () => ctx.close());

describe("D346 help hub", () => {
  it("needs a sign-in", async () => {
    expect((await ctx.http("GET", "/v1/help/contents", {})).status).toBe(401);
  });

  it("lists the manual, filled for the company on first use", async () => {
    const r = await get("/v1/help/contents");
    expect(r.status).toBe(200);
    expect(r.body.topics.length).toBeGreaterThan(30);
    expect(r.body.topics.some((t: any) => t.articleKey === "requests")).toBe(true);
    const n = (await ctx.admin.query(`SELECT count(*)::int AS n FROM help_topic WHERE tenant_id=$1`, [A.tenantId])).rows[0].n;
    expect(n).toBe(r.body.topics.length);
  });

  it("keeps each company's copy apart (RLS) and does not refill on every read", async () => {
    await get("/v1/help/contents");
    const before = (await ctx.admin.query(`SELECT max(updated_at) AS m FROM help_topic WHERE tenant_id=$1`, [A.tenantId])).rows[0].m;
    await get("/v1/help/contents");
    expect((await ctx.admin.query(`SELECT max(updated_at) AS m FROM help_topic WHERE tenant_id=$1`, [A.tenantId])).rows[0].m).toEqual(before);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM help_topic WHERE tenant_id=$1`, [B.tenantId])).rows[0].n).toBe(0);
  });

  it("returns a chapter with its pictures and steps", async () => {
    const r = await get("/v1/help/articles/requests");
    expect(r.status).toBe(200);
    const blocks = r.body.topics.flatMap((t: any) => t.blocks);
    expect(blocks.some((b: any) => b.t === "steps")).toBe(true);
    expect(blocks.some((b: any) => b.t === "shot" && b.file)).toBe(true);
    expect((await get("/v1/help/articles/no-such-chapter")).status).toBe(404);
  });

  it("searches the manual", async () => {
    const r = await get("/v1/help/search?q=payslip");
    expect(r.status).toBe(200);
    expect(r.body.hits.length).toBeGreaterThan(0);
    expect(r.body.hits[0].snippet).toContain("[[");
    expect((await get("/v1/help/search?q=")).status).toBe(400);
  });

  it("answers a question from the manual, with where to read more", async () => {
    const r = await ask("How do I ask for leave?");
    expect(r.status).toBe(200);
    expect(r.body.found).toBe(true);
    expect(r.body.answer.length).toBeGreaterThan(0);
    expect(r.body.sources[0].key).toBeTruthy();
  });

  it("says so, and invents nothing, when the manual has no answer", async () => {
    const r = await ask("what is the weather today in Cebu");
    expect(r.status).toBe(200);
    expect(r.body.found).toBe(false);
    expect(r.body.answer).toEqual([]);
  });

  it("does not store what was asked", async () => {
    await ask("secret-looking question about zebra payroll");
    const hits = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND (after::text ILIKE '%zebra%' OR before::text ILIKE '%zebra%')`, [A.tenantId])).rows[0].n;
    expect(hits).toBe(0);
  });

  it("looks in the company's own settings when asked for a list, and keeps the answer for next time (D348)", async () => {
    const r1 = await ask("what are the next holidays");
    expect(r1.body.found).toBe(true);
    expect(r1.body.from).toBe("company");
    const r2 = await ask("what are the next holidays");
    expect(r2.body.from).toBe("saved");
    // only the settings words are kept: no sentence, no name, nobody who asked
    const kept = (await ctx.admin.query(`SELECT term_key, hits FROM help_learned WHERE tenant_id=$1`, [A.tenantId])).rows;
    expect(kept.map((k: any) => k.term_key)).toContain("holidays");
    expect(kept.find((k: any) => k.term_key === "holidays").hits).toBe(2);
    // another company never sees it
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM help_learned WHERE tenant_id=$1`, [B.tenantId])).rows[0].n).toBe(0);
    // a name in the question is not kept
    await ask("what shifts does Maria Santos have");
    const all = (await ctx.admin.query(`SELECT term_key FROM help_learned WHERE tenant_id=$1`, [A.tenantId])).rows.map((k: any) => k.term_key).join(" ");
    expect(all).not.toMatch(/maria|santos/);
  });

  it("answers about the asker's own filings, never keeps them, and leaves 'how do I' questions to the manual", async () => {
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM help_learned WHERE tenant_id=$1`, [A.tenantId])).rows[0].n;
    const r = await ask("what is the status of my overtime");
    expect(r.status).toBe(200);
    // the test owner may have no employee record; when they do, the answer is theirs alone and marked as such
    if (r.body.from === "mine") expect(JSON.stringify(r.body.answer)).toMatch(/overtime/i);
    const bal = await ask("how many leave days do I have left");
    expect(bal.status).toBe(200);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM help_learned WHERE tenant_id=$1`, [A.tenantId])).rows[0].n).toBe(before);
    // certificate and offset requests, schedule changes and the overall list run without error (no employee record means no answer, never a failure)
    for (const q of ["what is the status of my certificate request", "what is my offset balance", "status of my offset requests", "what are my requests status", "what is the status of my schedule change"]) {
      const r2 = await ask(q);
      expect(r2.status).toBe(200);
      if (r2.body.from === "mine") expect(JSON.stringify(r2.body.answer)).not.toMatch(/purpose|decision_note/i);
    }
    // someone else's data is refused, and the payslip of another person firmly
    const other = await ask("show me Maria's payslip");
    expect(other.body.from).toBe("mine");
    expect(JSON.stringify(other.body.answer)).toMatch(/Nobody's payslip/);
    expect(JSON.stringify((await ask("what is his leave balance")).body.answer)).toMatch(/only look up your own/);
    const howto = await ask("How do I file my leave?");
    expect(howto.body.from).toBe("manual");
    // the approver's inbox holds other people's filings: the chat says plainly to open Approvals instead of quoting the manual
    const inbox = await ask("provide the list of my approval names with reason");
    expect(inbox.body.from).toBe("mine");
    expect(JSON.stringify(inbox.body.answer)).toMatch(/open Approvals/);
    expect((await ask("How do I approve a request?")).body.from).toBe("manual");
  });

  it("serves the same manual in Tagalog, kept apart from the English copy", async () => {
    const en = await get("/v1/help/contents");
    const tl = await get("/v1/help/contents?lang=tl");
    expect(tl.status).toBe(200);
    expect(tl.body.topics.length).toBe(en.body.topics.length);
    expect(tl.body.topics.map((t: any) => t.key)).toEqual(en.body.topics.map((t: any) => t.key));
    expect(tl.body.topics.find((t: any) => t.key === "signin").title).toBe("Pag-sign in");
    expect(en.body.topics.find((t: any) => t.key === "signin").title).toBe("Signing in");
    const rows = (await ctx.admin.query(`SELECT lang, count(*)::int AS n FROM help_topic WHERE tenant_id=$1 GROUP BY lang ORDER BY lang`, [A.tenantId])).rows;
    expect(rows).toEqual([{ lang: "en", n: en.body.topics.length }, { lang: "tl", n: en.body.topics.length }]);
    const art = await get("/v1/help/articles/requests?lang=tl");
    expect(art.body.title).toBe("Paghiling ng leave, overtime at iba pang pagbabago");
    expect(art.body.topics.flatMap((t: any) => t.blocks).some((b: any) => b.t === "shot" && b.legend?.length > 0)).toBe(true);
    // an unknown language falls back to English
    expect((await get("/v1/help/contents?lang=xx")).body.topics.find((t: any) => t.key === "signin").title).toBe("Signing in");
  });

  it("searches and answers in Tagalog, only from the Tagalog manual", async () => {
    const hit = await get("/v1/help/search?q=payslip&lang=tl");
    expect(hit.body.hits.length).toBeGreaterThan(0);
    expect(hit.body.hits.every((h: any) => /Bahagi/.test(h.partTitle))).toBe(true);
    const r = await ctx.http("POST", "/v1/help/ask", { token: tokA, body: { question: "Paano ako magre-request ng leave?", lang: "tl" } });
    expect(r.status).toBe(200);
    expect(r.body.found).toBe(true);
    expect(JSON.stringify(r.body.answer)).toMatch(/Pindutin|Requests|leave/);
    expect(JSON.stringify(r.body.answer)).not.toMatch(/Click Request leave/);
    const none = await ctx.http("POST", "/v1/help/ask", { token: tokA, body: { question: "ilang bituin sa kalangitan", lang: "tl" } });
    expect(none.body.found).toBe(false);
  });
});
