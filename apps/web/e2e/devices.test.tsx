import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "../../../tests/integration/attendance-helpers";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// The HR Devices screen (D317, D319): register a device, connect it (an ADMS clock by serial number, anything else by a secret token shown
// once), see who it last talked to, give an ID to a person and have the waiting scans become punches. Real web app, real API, real Postgres.
// Synthetic people and made-up serial numbers only.
let ctx: TestContext;
let W: AttWorld;
const pages: Page[] = [];
const hr = () => W.S.hr.user;
const open = async (who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, W.T, who, route);
  pages.push(p);
  return p;
};
const SN = `WEB${Date.now().toString(36).toUpperCase()}`;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "e2e-dev");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("HR: biometric devices", () => {
  let p: Page;
  let token = "";

  it("starts empty and is accessible", async () => {
    p = await open(hr(), "#/attendance/devices");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Biometric devices", "the page");
    await p.waitFor(() => p.text().includes("No devices yet"), "the empty list");
    await expectAccessible(p, "Biometric devices");
  });

  it("adds a push (ADMS) clock and shows how to connect it", async () => {
    await p.click(p.button("Add device"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Name"), "Main gate");
    await p.type(p.field("Where it is"), "Head office");
    await p.type(p.field("Serial number"), SN);
    await p.click(p.button("Add device"));
    await p.waitFor(() => p.text().includes(`Serial number: ${SN}`), "the connection steps");
    await p.click(p.button("Close"));
    await p.waitFor(() => p.text().includes("Main gate") && p.text().includes("Push (ADMS)") && p.text().includes("Never"), "the device in the list");
  });

  it("adds a generic device and shows its token once", async () => {
    await p.click(p.button("Add device"));
    await p.choose(p.field("How it connects"), "generic");
    await p.type(p.field("Name"), "Warehouse");
    await p.type(p.field("Device label"), `${SN}G`);
    await p.click(p.button("Add device"));
    const code = await p.waitFor(() => [...p.host.querySelectorAll("code.wrap")].find((c) => c.textContent!.startsWith("ngd_")), "the token");
    token = code.textContent!;
    expect(p.text()).toContain("/v1/devices/ingest");
    await p.click(p.button("Close"));
    // the token is gone from the page, and the list never holds it
    expect(p.text()).not.toContain(token);
    await p.waitFor(() => p.text().includes("Secret token"), "the generic device in the list");
  });

  it("a scan from an unknown ID waits, and giving the ID to a person turns it into their punch", async () => {
    const res = await ctx.http("POST", "/v1/devices/ingest", { token, body: { punches: [{ pin: "9001", time: "2025-05-05T08:00:00+08:00", direction: "in" }] } });
    expect(res.status).toBe(200);
    await p.go("#/attendance/devices");
    await p.waitFor(() => p.text().includes("IDs waiting for a person") && p.text().includes("9001"), "the waiting ID");
    await p.click(p.button("Give ID 9001 to a person"));
    expect(await p.axe()).toEqual([]);
    const empNo = await W.empNo(W.emp);
    const option = [...p.field("Employee").querySelectorAll("option")].find((o) => o.textContent!.includes(`(${empNo})`))!;
    await p.choose(p.field("Employee"), (option as HTMLOptionElement).value);
    await p.click(p.button("Save ID"));
    await p.waitFor(() => !p.text().includes("Give ID 9001") && p.text().includes(empNo), "the ID assigned");
    const rows = (await ctx.admin.query(`SELECT source FROM time_log WHERE tenant_id = $1 AND employee_id = $2`, [W.T.tenantId, W.emp.empId])).rows;
    expect(rows.some((r) => r.source === "device")).toBe(true);
  });

  it("switches a device off and on, and makes a new token that replaces the old one", async () => {
    await p.click(p.button("Switch off Warehouse"));
    await p.waitFor(() => !!p.button("Switch on Warehouse"), "the device switched off");
    const off = await ctx.http("POST", "/v1/devices/ingest", { token, body: { punches: [] } });
    expect(off.status).toBe(401);
    await p.click(p.button("Switch on Warehouse"));
    await p.waitFor(() => !!p.button("Switch off Warehouse"), "the device switched on");

    await p.click(p.button("New token for Warehouse"));
    await p.click(p.button("Make new token"));
    const code = await p.waitFor(() => [...p.host.querySelectorAll("code.wrap")].find((c) => c.textContent!.startsWith("ngd_")), "the new token");
    const next = code.textContent!;
    expect(next).not.toBe(token);
    const old = await ctx.http("POST", "/v1/devices/ingest", { token, body: { punches: [] } });
    expect(old.status).toBe(401);
    const fresh = await ctx.http("POST", "/v1/devices/ingest", { token: next, body: { punches: [] } });
    expect(fresh.status).toBe(200);
  });

  it("is not offered to an employee", async () => {
    const e = await open({ email: W.emp.email, password: PASSWORD }, "#/attendance/devices");
    await e.settle();
    expect(e.text()).not.toContain("Add device");
  });
});
