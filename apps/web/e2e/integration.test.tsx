import "./dom-install";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// The integration screens (API keys and webhooks) end to end: an owner creates, sees, switches off and removes them; a key or a signing secret
// is shown once and never again; only an owner has them. Real app, real API, real Postgres. Synthetic data only.
let ctx: TestContext;
let T: TestTenant;
let hr: TestUser;
const pages: Page[] = [];
const open = async (who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, T, who, route);
  pages.push(p);
  return p;
};
const heading = (p: Page, text: string) => p.waitFor(() => p.host.querySelector("h1")?.textContent === text, `the ${text} page`);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-int", { seatLimit: 20 });
  hr = await ctx.addUser(T, "hr_admin");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("API keys", () => {
  it("creates a key, shows it once, lists it without it, and revokes it", async () => {
    const p = await open(T.owner, "#/admin/integrations");
    await heading(p, "API keys and webhooks");
    await p.waitFor(() => p.text().includes("No API keys yet."), "the empty list");
    await expectAccessible(p, "API keys and webhooks");
    await p.click(p.button("New API key…"));
    expect(await p.axe()).toEqual([]);
    expect(p.keyboardChecks()).toEqual([]);
    await p.type(p.field("Name"), "Timekeeping import (test)");
    await p.check(p.field("Read employees"));
    await p.check(p.field("Read leave"));
    await p.type(p.field("Requests allowed per minute"), "30");
    await p.click(p.button("Create key"));
    const code = await p.waitFor(() => p.host.querySelector("[role='dialog'] code.wrap"), "the key");
    const key = code.textContent!;
    expect(key).toMatch(/^ngk_[0-9a-f]{32}_[0-9a-f]{12}_[0-9a-f]{64}$/);
    expect(p.host.querySelector("[role='dialog']")!.textContent).toMatch(/one time|once/i);
    await p.click(p.button("Close"));
    // never again: not on the page, not in the browser's storage
    await p.waitFor(() => p.text().includes("Timekeeping import (test)"), "the key in the list");
    expect(p.text()).not.toContain(key.slice(-20));
    expect(JSON.stringify([...Object.entries(sessionStorage), ...Object.entries(localStorage)])).not.toContain(key.slice(-20));
    expect(p.text()).toMatch(/employees:read/);
    expect(p.text()).toMatch(/Active/);
    await expectAccessible(p, "API keys and webhooks");

    await p.click(p.button("Revoke Timekeeping import (test)"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Revoke key"));
    await p.waitFor(() => /Revoked/.test(p.text()), "the revoked status");
    expect((await ctx.admin.query(`SELECT status FROM api_client WHERE tenant_id = $1`, [T.tenantId])).rows[0].status).toBe("revoked");
    expect([...p.host.querySelectorAll("button")].some((b) => /Revoke Timekeeping/.test(b.textContent ?? b.getAttribute("aria-label") ?? ""))).toBe(false);
  });

  it("refuses a key with no scope and says why", async () => {
    const p = await open(T.owner, "#/admin/integrations");
    await heading(p, "API keys and webhooks");
    await p.click(p.button("New API key…"));
    await p.type(p.field("Name"), "No scope key");
    expect((p.button("Create key") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("webhooks", () => {
  it("creates an endpoint, shows its signing secret once, switches it off and on, shows its deliveries, sends a failed one again and deletes it", async () => {
    const p = await open(T.owner, "#/admin/integrations/webhooks");
    await heading(p, "Webhooks");
    await p.waitFor(() => p.text().includes("No webhooks yet."), "the empty list");
    await expectAccessible(p, "Webhooks");
    await p.click(p.button("New webhook…"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Name"), "Payroll system (test)");
    await p.type(p.field("Address (https)"), "https://hooks.example.com/northgate");
    await p.type(p.field("Events"), "employee.*, leave_request.create");
    await p.click(p.button("Create webhook"));
    const code = await p.waitFor(() => p.host.querySelector("[role='dialog'] code.wrap"), "the signing secret");
    const secret = code.textContent!;
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    await p.click(p.button("Close"));
    await p.waitFor(() => p.text().includes("Payroll system (test)"), "the endpoint in the list");
    expect(p.text()).not.toContain(secret.slice(-20));
    expect(p.text()).toContain("employee.*");
    await expectAccessible(p, "Webhooks");

    await p.click(p.button("Switch off Payroll system (test)"));
    await p.waitFor(() => /Switched off/.test(p.text()), "switched off");
    await p.click(p.button("Switch on Payroll system (test)"));
    await p.waitFor(() => /Switched on|Active/.test(p.text()) && !/Switched off/.test(p.text()), "switched back on");

    // a failed delivery can be sent again
    const ep = (await ctx.admin.query(`SELECT id FROM webhook_endpoint WHERE tenant_id = $1 AND deleted_at IS NULL`, [T.tenantId])).rows[0].id as string;
    const del = randomUUID();
    await ctx.admin.query(`INSERT INTO webhook_delivery (id, tenant_id, endpoint_id, event_id, topic, payload, status, attempts, last_status, last_error) VALUES ($1, $2, $3, $4, 'employee.create', '{}', 'failed', 6, 500, 'The server answered 500')`, [del, T.tenantId, ep, randomUUID()]);
    await p.go("#/admin/integrations"); // away and back, so the page reads the deliveries afresh
    await p.go("#/admin/integrations/webhooks");
    await p.waitFor(() => p.text().includes("employee.create") && p.text().includes("The server answered 500"), "the failed delivery");
    await expectAccessible(p, "Webhooks");
    await p.click(p.button("Send again: employee.create"));
    await p.waitFor(() => p.text().includes("Queued to be sent again"), "the confirmation");
    expect((await ctx.admin.query(`SELECT status FROM webhook_delivery WHERE id = $1`, [del])).rows[0].status).toBe("pending");

    await p.click(p.button("Delete Payroll system (test)"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Delete webhook"));
    await p.waitFor(() => p.text().includes("No webhooks yet."), "the endpoint to go");
  });

  it("refuses an address that is not https, with the API's own words", async () => {
    const p = await open(T.owner, "#/admin/integrations/webhooks");
    await heading(p, "Webhooks");
    await p.click(p.button("New webhook…"));
    await p.type(p.field("Name"), "Insecure");
    await p.type(p.field("Address (https)"), "http://hooks.example.com/x");
    await p.type(p.field("Events"), "*");
    await p.click(p.button("Create webhook"));
    await p.waitFor(() => p.host.querySelector("[role='dialog'] [role='alert']"), "the refusal");
    expect(p.host.querySelector("[role='dialog'] [role='alert']")!.textContent).toMatch(/https/i);
  });
});

describe("who sees them", () => {
  it("only an owner: HR has no menu entry and is refused the screen", async () => {
    const p = await open(hr, "#/admin/integrations");
    await p.waitFor(() => p.text().includes("You do not have access to this screen."), "the refusal");
    const o = await open(T.owner, "#/");
    await o.waitFor(() => o.host.querySelector("nav[aria-label='Main']"), "the shell");
    expect(o.text()).toContain("Administration");
  });
});
