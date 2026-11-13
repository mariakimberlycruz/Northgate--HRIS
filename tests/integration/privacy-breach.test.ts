import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// The personal data breach register: a 72-hour clock from knowledge or reasonable belief (NPC Circular 16-03), a timeline that is never
// rewritten, and a record of when the Commission and the people affected were told. The Commission's own text: docs/privacy/breach-register.md.
let ctx: TestContext;
let W: PrivacyWorld;
let signInOther: () => Promise<string>;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "brch");
  const o = await ctx.newTenant("brch-other");
  signInOther = async () => (await ctx.signIn(o, o.owner)).accessToken;
});
afterAll(() => ctx.close());

const H = 3600_000;
const open = async (over: Record<string, unknown> = {}) =>
  W.as("dpo", "POST", "/v1/privacy/breaches", { title: "Mis-sent pay file (fake)", description: "A test file went to the wrong mailbox. No real data.", breachKind: "confidentiality", ...over });

describe("the register and its clock", () => {
  it("starts the clock at discovery: the Commission is due 72 hours later and the full report 5 days later, and the timeline starts with the detection", async () => {
    const discovered = new Date(ctx.clock.now().getTime() - 2 * H).toISOString();
    const r = await open({ discoveredAt: discovered, affectedCount: 12 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(Date.parse(r.body.npcDueAt) - Date.parse(discovered)).toBe(72 * H);
    expect(Date.parse(r.body.fullReportDueAt) - Date.parse(discovered)).toBe(5 * 24 * H);
    expect(r.body).toMatchObject({ status: "open", overdue: false, npcNotifiedAt: null });
    expect(r.body.hoursRemaining).toBeCloseTo(70, 0);
    const one = (await W.as("dpo", "GET", `/v1/privacy/breaches/${r.body.id}`)).body;
    expect(one.events.map((e: any) => e.eventType)).toEqual(["detected"]);
    expect(one.events[0].actorUserId).toBeTruthy();
  });

  it("counts down with the clock and turns overdue after 72 hours without notification", async () => {
    const r = await open();
    ctx.clock.advance(71 * H);
    let one = (await W.as("dpo", "GET", `/v1/privacy/breaches/${r.body.id}`)).body;
    expect(one.overdue).toBe(false);
    expect(one.hoursRemaining).toBeCloseTo(1, 0);
    ctx.clock.advance(2 * H);
    one = (await W.as("dpo", "GET", `/v1/privacy/breaches/${r.body.id}`)).body;
    expect(one).toMatchObject({ overdue: true });
    expect(one.hoursRemaining).toBeLessThan(0);
    const late = await W.as("dpo", "GET", "/v1/privacy/breaches?overdue=true");
    expect(late.body.items.some((b: any) => b.id === r.body.id)).toBe(true);
    expect(late.body.items.every((b: any) => b.overdue)).toBe(true);
  });

  it("refuses a discovery time in the future, one before the event, and a malformed breach", async () => {
    for (const bad of [
      { discoveredAt: new Date(ctx.clock.now().getTime() + 5 * H).toISOString() },
      { occurredAt: new Date(ctx.clock.now().getTime() + H).toISOString() },
      { breachKind: "oops" },
      { title: "" },
      { affectedCount: -1 },
      { dataCategories: "all of it" },
    ]) expect((await open(bad)).status, JSON.stringify(bad)).toBe(400);
  });
});

describe("assessment, notification and closing", () => {
  it("derives whether it is likely notifiable from the Commission's three conditions, and flags 100 or more people", async () => {
    const r = await open({ affectedCount: 150 });
    const id = r.body.id;
    let one = (await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { sensitiveInvolved: true, acquiredByUnauthorised: true })).body;
    expect(one.likelyNotifiable).toBeNull(); // not all three answered yet
    one = (await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { realRiskSeriousHarm: true, status: "assessing", dataCategories: ["names", "government identifiers"] })).body;
    expect(one).toMatchObject({ likelyNotifiable: true, hundredOrMore: true, status: "assessing" });
    one = (await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { realRiskSeriousHarm: false })).body;
    expect(one.likelyNotifiable).toBe(false);
    expect((await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { status: "closed" })).status).toBe(400); // closing has its own step
    expect((await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { affectedCount: "many" })).status).toBe(400);
  });

  it("records when the Commission was told: on time needs nothing more, late needs a reason; both are on the timeline", async () => {
    const onTime = (await open()).body.id;
    ctx.clock.advance(10 * H);
    const n1 = await W.as("dpo", "POST", `/v1/privacy/breaches/${onTime}/notify-npc`, {});
    expect(n1.status, JSON.stringify(n1.body)).toBe(200);
    expect(n1.body).toMatchObject({ overdue: false, npcLate: false });
    expect(n1.body.npcNotifiedAt).toBeTruthy();
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${onTime}/notify-npc`, {})).status).toBe(409); // once

    const late = (await open()).body.id;
    ctx.clock.advance(80 * H);
    const refused = await W.as("dpo", "POST", `/v1/privacy/breaches/${late}/notify-npc`, {});
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("late_reason_required");
    const n2 = await W.as("dpo", "POST", `/v1/privacy/breaches/${late}/notify-npc`, { lateReason: "Scope was unknown until the mailbox log arrived (test)" });
    expect(n2.body).toMatchObject({ npcLate: true, overdue: false });
    const events = (await W.as("dpo", "GET", `/v1/privacy/breaches/${late}`)).body.events.map((e: any) => e.eventType);
    expect(events).toEqual(["detected", "npc_notified"]);
    // a notification time in the future, or before the discovery, is not believable
    const b = (await open()).body.id;
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${b}/notify-npc`, { notifiedAt: new Date(ctx.clock.now().getTime() + 3 * H).toISOString() })).status).toBe(400);
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${b}/notify-npc`, { notifiedAt: new Date(ctx.clock.now().getTime() - 5 * 24 * H).toISOString() })).status).toBe(400);
  });

  it("records the people told and the full report filed, and adds notes to the timeline in time order", async () => {
    const id = (await open()).body.id;
    await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/events`, { eventType: "contained", note: "Mailbox rule removed and the message recalled", happenedAt: new Date(ctx.clock.now().getTime() - 30 * 60_000).toISOString() });
    await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/events`, { eventType: "note", note: "Checked with the recipient (fake)" });
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/notify-subjects`, {})).status).toBe(200);
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/file-report`, {})).status).toBe(200);
    const one = (await W.as("dpo", "GET", `/v1/privacy/breaches/${id}`)).body;
    expect(one.events.map((e: any) => e.eventType)).toEqual(expect.arrayContaining(["detected", "contained", "note", "subjects_notified", "full_report_filed"]));
    const times = one.events.map((e: any) => Date.parse(e.happenedAt));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(one.subjectsNotifiedAt).toBeTruthy();
    expect(one.fullReportFiledAt).toBeTruthy();
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/events`, { eventType: "npc_notified", note: "backdoor" })).status).toBe(400); // that has its own step
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/events`, { eventType: "note" })).status).toBe(400);
  });

  it("closing needs a reason, and a likely-notifiable breach cannot be closed before the Commission has been told", async () => {
    const id = (await open({ affectedCount: 5 })).body.id;
    await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { sensitiveInvolved: true, acquiredByUnauthorised: true, realRiskSeriousHarm: true });
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/close`, {})).status).toBe(400);
    const blocked = await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/close`, { reason: "Resolved" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("npc_not_notified");
    await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/notify-npc`, {});
    const closed = await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/close`, { reason: "Contained, the Commission and the people were told, no further action" });
    expect(closed.body).toMatchObject({ status: "closed" });
    expect(closed.body.closedAt).toBeTruthy();
    expect((await W.as("dpo", "POST", `/v1/privacy/breaches/${id}/events`, { eventType: "note", note: "late" })).status).toBe(409);
    expect((await W.as("dpo", "PATCH", `/v1/privacy/breaches/${id}`, { affectedCount: 1 })).status).toBe(409);
  });

  it("the timeline and the register cannot be rewritten or deleted, even by the application role", async () => {
    const asApp = (sql: string) => ctx.services.db.withTenant(W.T.tenantId, async (tx) => { await tx.query(sql); });
    await expect(asApp(`UPDATE breach_event SET note = 'rewritten'`)).rejects.toThrow(/append-only|permission denied/);
    await expect(asApp(`DELETE FROM breach_event`)).rejects.toThrow(/append-only|permission denied/);
    await expect(asApp(`DELETE FROM breach`)).rejects.toThrow(/never deleted|permission denied/);
    await expect(asApp(`UPDATE breach SET npc_due_at = npc_due_at + interval '30 days'`)).rejects.toThrow();
  });

  it("another company's breach is invisible, and a made-up id is a 404", async () => {
    const id = (await open()).body.id;
    const other = await signInOther();
    expect([403, 404]).toContain((await ctx.http("GET", `/v1/privacy/breaches/${id}`, { token: other })).status);
    expect((await ctx.http("GET", "/v1/privacy/breaches", { token: other })).body.items.every((b: any) => b.id !== id)).toBe(true);
    expect((await W.as("dpo", "GET", `/v1/privacy/breaches/${randomUUID()}`)).status).toBe(404);
    expect((await W.as("dpo", "GET", "/v1/privacy/breaches/not-an-id")).status).toBe(404);
  });
});
