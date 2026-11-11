import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";
import { leaveDefinition, submit } from "./workflow-helpers";

// The workflow HTTP surface. Requests are created by domain modules (leave, overtime...) through the service in their
// own transaction, never by a client posting arbitrary data, so there is deliberately no "create instance" endpoint.
let ctx: TestContext;
let T: TestTenant;
let employee: TestUser;
let other: TestUser;
let hr: TestUser;
let manager: TestUser;
let tok: { owner: string; employee: string; other: string; hr: string; manager: string };

const def = (over: Record<string, unknown> = {}) =>
  leaveDefinition({ key: "api_request", steps: [{ id: "hr", approver: { type: "role", role: "hr_admin" }, sla_hours: 24 }], ...over });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("wfapi");
  employee = await ctx.addUser(T, "employee");
  other = await ctx.addUser(T, "employee");
  hr = await ctx.addUser(T, "hr_admin");
  manager = await ctx.addUser(T, "manager");
  tok = {
    owner: (await ctx.signIn(T, T.owner)).accessToken,
    employee: (await ctx.signIn(T, employee)).accessToken,
    other: (await ctx.signIn(T, other)).accessToken,
    hr: (await ctx.signIn(T, hr)).accessToken,
    manager: (await ctx.signIn(T, manager)).accessToken,
  };
});
afterAll(() => ctx.close());

async function openRequest(): Promise<string> {
  const d = await ctx.http("POST", "/v1/workflows/definitions", { token: tok.owner, body: def() });
  expect(d.status).toBe(201);
  expect((await ctx.http("POST", `/v1/workflows/definitions/${d.body.id}/publish`, { token: tok.owner })).status).toBe(200);
  const inst = await submit(ctx, ctx.services.workflow, T, { definitionKey: "api_request", entityType: "api", requester: employee.userId, payload: { days: 2 } });
  return inst.id;
}

describe("definitions over HTTP", () => {
  it("only people with workflow.manage may create, edit, publish or list them", async () => {
    for (const t of [tok.employee, tok.manager]) {
      expect((await ctx.http("POST", "/v1/workflows/definitions", { token: t, body: def() })).status).toBe(403);
      expect((await ctx.http("GET", "/v1/workflows/definitions", { token: t })).status).toBe(403);
    }
    const created = await ctx.http("POST", "/v1/workflows/definitions", { token: tok.hr, body: def({ key: "by_hr" }) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ key: "by_hr", version: 1, status: "draft" });
    const upd = await ctx.http("PUT", `/v1/workflows/definitions/${created.body.id}`, { token: tok.hr, body: def({ key: "by_hr", on_approve: "hook_two" }) });
    expect(upd.status).toBe(200);
    expect((await ctx.http("POST", `/v1/workflows/definitions/${created.body.id}/publish`, { token: tok.hr })).status).toBe(200);
    expect((await ctx.http("PUT", `/v1/workflows/definitions/${created.body.id}`, { token: tok.hr, body: def({ key: "by_hr" }) })).status).toBe(409);
    const list = await ctx.http("GET", "/v1/workflows/definitions", { token: tok.owner });
    expect(list.body.definitions.some((d: any) => d.key === "by_hr" && d.status === "published")).toBe(true);
    const one = await ctx.http("GET", `/v1/workflows/definitions/${created.body.id}`, { token: tok.owner });
    expect(one.body.definition.steps[0].id).toBe("hr");
  });

  it("an invalid definition is a 400 that names the problem", async () => {
    const res = await ctx.http("POST", "/v1/workflows/definitions", { token: tok.owner, body: def({ steps: [] }) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_definition");
    const bad = await ctx.http("POST", "/v1/workflows/definitions", { token: tok.owner, body: def({ key: "x_cond", steps: [{ id: "a", approver: { type: "role", role: "hr_admin" }, condition: "process.exit(1)" }] }) });
    expect(bad.status).toBe(400);
  });

  it("malformed ids are a 404", async () => {
    expect((await ctx.http("GET", "/v1/workflows/definitions/not-a-uuid", { token: tok.owner })).status).toBe(404);
    expect((await ctx.http("GET", "/v1/workflows/instances/not-a-uuid", { token: tok.owner })).status).toBe(404);
  });
});

describe("tasks and decisions over HTTP", () => {
  it("an approver sees the task, decides it, and the requester cannot", async () => {
    const id = await openRequest();
    const mine = await ctx.http("GET", "/v1/workflows/tasks", { token: tok.hr });
    expect(mine.status).toBe(200);
    const task = mine.body.tasks.find((t: any) => t.instanceId === id);
    expect(task).toMatchObject({ stepKey: "hr", entityType: "api", requesterUserId: employee.userId });
    expect((await ctx.http("GET", "/v1/workflows/tasks", { token: tok.employee })).body.tasks.find((t: any) => t.instanceId === id)).toBeUndefined();

    for (const t of [tok.employee, tok.other, tok.manager, tok.owner]) {
      expect((await ctx.http("POST", `/v1/workflows/instances/${id}/approve`, { token: t, body: {} })).status, "not an approver").toBe(403);
    }
    const ok = await ctx.http("POST", `/v1/workflows/instances/${id}/approve`, { token: tok.hr, body: { comment: "fine" } });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("approved");
    expect((await ctx.http("POST", `/v1/workflows/instances/${id}/approve`, { token: tok.hr, body: {} })).status).toBe(409);
    expect((await ctx.http("GET", "/v1/workflows/tasks", { token: tok.hr })).body.tasks.find((t: any) => t.instanceId === id)).toBeUndefined();
  });

  it("rejecting needs a reason", async () => {
    const id = await openRequest();
    expect((await ctx.http("POST", `/v1/workflows/instances/${id}/reject`, { token: tok.hr, body: {} })).status).toBe(400);
    const res = await ctx.http("POST", `/v1/workflows/instances/${id}/reject`, { token: tok.hr, body: { reason: "Not this month" } });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("rejected");
  });

  it("the requester can cancel; a stranger cannot", async () => {
    const id = await openRequest();
    expect((await ctx.http("POST", `/v1/workflows/instances/${id}/cancel`, { token: tok.other, body: {} })).status).toBe(403);
    const res = await ctx.http("POST", `/v1/workflows/instances/${id}/cancel`, { token: tok.employee, body: { reason: "oops" } });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("cancelled");
  });

  it("who can see a request: the requester, its approvers, and workflow managers; nobody else", async () => {
    const id = await openRequest();
    for (const t of [tok.employee, tok.hr, tok.owner]) {
      const res = await ctx.http("GET", `/v1/workflows/instances/${id}`, { token: t });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: "in_progress", requesterUserId: employee.userId });
      expect(res.body.steps).toHaveLength(1);
      expect(res.body.actions.map((a: any) => a.action)).toEqual(["submit", "activate"]);
    }
    for (const t of [tok.other, tok.manager]) expect((await ctx.http("GET", `/v1/workflows/instances/${id}`, { token: t })).status).toBe(403);
    expect((await ctx.http("GET", `/v1/workflows/instances/${randomUUID()}`, { token: tok.owner })).status).toBe(404);
  });

  it("requires a signed-in user", async () => {
    expect((await ctx.http("GET", "/v1/workflows/tasks")).status).toBe(401);
    expect((await ctx.http("POST", `/v1/workflows/instances/${randomUUID()}/approve`, { body: {} })).status).toBe(401);
  });
});

describe("delegations over HTTP", () => {
  it("anyone can delegate their own approvals for a date range, list and revoke them; not other people's", async () => {
    const startsAt = new Date(ctx.clock.now().getTime() - 3600_000).toISOString();
    const endsAt = new Date(ctx.clock.now().getTime() + 86_400_000).toISOString();
    const created = await ctx.http("POST", "/v1/workflows/delegations", { token: tok.manager, body: { delegateUserId: other.userId, startsAt, endsAt } });
    expect(created.status).toBe(201);
    const list = await ctx.http("GET", "/v1/workflows/delegations", { token: tok.manager });
    expect(list.body.delegations.map((d: any) => d.id)).toContain(created.body.id);
    expect((await ctx.http("GET", "/v1/workflows/delegations", { token: tok.employee })).body.delegations).toEqual([]);
    expect((await ctx.http("DELETE", `/v1/workflows/delegations/${created.body.id}`, { token: tok.employee })).status).toBe(403);
    expect((await ctx.http("POST", "/v1/workflows/delegations", { token: tok.employee, body: { delegatorUserId: manager.userId, delegateUserId: other.userId, startsAt, endsAt } })).status).toBe(403);
    expect((await ctx.http("POST", "/v1/workflows/delegations", { token: tok.manager, body: { delegateUserId: other.userId, startsAt: endsAt, endsAt: startsAt } })).status).toBe(400);
    expect((await ctx.http("DELETE", `/v1/workflows/delegations/${created.body.id}`, { token: tok.manager })).status).toBe(204);
    expect((await ctx.http("GET", "/v1/workflows/delegations", { token: tok.manager })).body.delegations.map((d: any) => d.id)).not.toContain(created.body.id);
  });
});
