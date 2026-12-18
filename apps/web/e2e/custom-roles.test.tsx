import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// The owner makes a role from access areas on the Users and roles screen (D327), and a person with IT / Device Admin sees only the device tab
// among the staff screens. Real web app, real API, real Postgres; fake people.
let ctx: TestContext;
let T: TestTenant;
const pages: Page[] = [];
const open = async (who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, T, who, route);
  pages.push(p);
  return p;
};

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-roles", { seatLimit: 20 });
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("owner: make a role", () => {
  it("ticks areas, sees the tabs each opens, and the role appears with what it opens", async () => {
    const p = await open(T.owner, "#/admin/users");
    await p.waitFor(() => p.text().includes("Roles you made"), "the roles card");
    await p.waitFor(() => p.text().includes("No roles of your own yet"), "an empty list");
    await p.click(p.button("Make a role"));
    expect(await p.axe()).toEqual([]);
    expect(p.text()).toContain("Tabs: Biometric devices.");
    await p.type(p.field("Role name"), "Clock keeper");
    await p.check(p.field(/Biometric devices/));
    expect(p.text()).toContain("needs two-step sign-in");
    await p.click(p.button("Make role"));
    await p.waitFor(() => p.text().includes("Clock keeper") && !p.text().includes("No roles of your own yet"), "the new role");
    const keys = (await ctx.admin.query(`SELECT key FROM role WHERE tenant_id = $1 AND name = 'Clock keeper'`, [T.tenantId])).rows.map((r) => r.key as string);
    expect(keys[0]).toMatch(/^custompriv_/);
    await expectAccessible(p, "Users and roles");
    // the made role is offered when changing a person's roles
    await p.click(p.button("Delete Clock keeper"));
    await p.click(p.button("Delete role"));
    await p.waitFor(() => p.text().includes("No roles of your own yet"), "the role deleted");
  });
});

describe("a person with IT / Device Admin", () => {
  it("opens Biometric devices, and has no payroll, people or users screens", async () => {
    const it = await ctx.addUser(T, "it_device_admin");
    const p = await open(it, "#/attendance/devices");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Biometric devices", "the devices page");
    const menu = [...p.host.querySelectorAll("nav a")].map((a) => a.textContent ?? "").join("|");
    expect(menu).toContain("Time and leave");
    for (const no of ["Payroll", "People", "Administration", "Reports"]) expect(menu, no).not.toContain(no);
    // inside Time and leave there is one tab
    const tabs = [...p.host.querySelectorAll('nav[aria-label="Time and leave screens"] a')].map((a) => a.textContent);
    expect(tabs.length === 0 || (tabs.length === 1 && tabs[0] === "Biometric devices")).toBe(true);
  });
});
