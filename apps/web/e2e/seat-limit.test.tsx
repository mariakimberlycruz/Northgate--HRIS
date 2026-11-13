import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "../../../tests/integration/harness";
import { employeeInput, staff, type Staff } from "../../../tests/integration/hr-helpers";
import { expectAccessible, openApp, type Page } from "./driver";

// D168 on the owner's screen: the company is at its seat limit, the owner chooses Enable on a disabled person, and the dialog shows the platform's
// own words (the numbers and what to do). Nothing changes; when seats are added the same dialog then works. Real app, real API, real Postgres.
let ctx: TestContext;
let T: TestTenant;
let S: Staff;
let person: TestUser;
const pages: Page[] = [];
const statusOf = async () => (await ctx.admin.query(`SELECT status FROM app_user WHERE id = $1`, [person.userId])).rows[0].status as string;
const alertText = (p: Page) => [...p.host.querySelectorAll("[role='alert']")].map((a) => a.textContent ?? "").join(" ");

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-seat", { seatLimit: 3 });
  S = await staff(ctx, T);
  for (let i = 0; i < 3; i++) await ctx.services.employees.create(T.tenantId, S.hr.principal, employeeInput()); // 3 of 3 seats in use
  person = await ctx.addUser(T, "payroll_officer");
  const owner = (await ctx.signIn(T, T.owner)).accessToken;
  expect((await ctx.http("POST", `/v1/users/${person.userId}/disable`, { token: owner })).status).toBe(200);
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("the owner's re-enable screen at the seat limit", () => {
  it("shows the seat limit message in the dialog, in the platform's own words, and changes nothing", async () => {
    const p = await openApp(ctx, T, T.owner, "#/admin/users");
    pages.push(p);
    await p.waitFor(() => p.text().includes("Disabled"), "the disabled person in the list");
    await p.click(p.button("Enable payroll_officer user"));
    expect(p.text()).toContain("Enable this account?");
    await p.click(p.button("Enable account"));
    await p.waitFor(() => /seat limit/i.test(alertText(p)), "the seat limit message in the dialog");

    // what is shown is exactly what the API says (the screen adds nothing and hides nothing)
    const api = await ctx.http("POST", `/v1/users/${person.userId}/enable`, { token: (await ctx.signIn(T, T.owner)).accessToken });
    expect(api.status).toBe(409);
    expect(api.body.code).toBe("seat_limit_exceeded");
    expect(alertText(p).trim()).toBe(api.body.message);
    expect(alertText(p)).toContain("3 of 3 seats in use");
    expect(alertText(p)).toMatch(/add seats/i);
    expect(alertText(p)).toMatch(/end someone's employment/i);

    // the dialog stays open so the owner can cancel, and the person is still disabled, in the list and in the database
    expect(p.text()).toContain("Enable this account?");
    expect(await statusOf()).toBe("disabled");
    expect(await p.axe()).toEqual([]);
    await expectAccessible(p, "Users and roles");
    await p.click(p.button("Cancel"));
    expect(p.text()).not.toContain("Enable this account?");
    expect(p.text()).toContain("Disabled");
    expect((await ctx.admin.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'user.enabled' AND entity_id = $2`, [T.tenantId, person.userId])).rows).toHaveLength(0);
  });

  it("when seats are added, the same action then works on the same screen", async () => {
    const p = await openApp(ctx, T, T.owner, "#/admin/users");
    pages.push(p);
    await p.waitFor(() => p.text().includes("Disabled"), "the disabled person in the list");
    await p.click(p.button("Enable payroll_officer user"));
    await p.click(p.button("Enable account"));
    await p.waitFor(() => /seat limit/i.test(alertText(p)), "the message again, while there is still no room");
    await ctx.admin.query(`UPDATE tenant SET seat_limit = 4 WHERE id = $1`, [T.tenantId]); // seats added while the dialog is open
    await p.click(p.button("Enable account"));
    await p.waitFor(() => p.text().includes("Account enabled"), "the confirmation");
    expect(p.text()).not.toContain("Enable this account?");
    expect(await statusOf()).toBe("active");
    expect(alertText(p)).toBe("");
  });
});
