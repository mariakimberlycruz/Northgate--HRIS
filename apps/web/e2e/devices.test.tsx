import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attWorld, type AttWorld } from "../../../tests/integration/attendance-helpers";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";
import { startZkSim } from "../../../tests/integration/zk-sim";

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
  // pulling by IP address: this test's server may reach this computer only
  process.env["DEVICE_PULL_ENABLED"] = "true";
  process.env["DEVICE_PULL_ALLOWED_CIDRS"] = "127.0.0.0/8";
  ctx = await createTestContext();
  W = await attWorld(ctx, "e2e-dev");
});
afterAll(async () => {
  delete process.env["DEVICE_PULL_ENABLED"];
  delete process.env["DEVICE_PULL_ALLOWED_CIDRS"];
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
    // leave the page and come back, so the list is read again
    await p.go("#/attendance");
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

  it("imports a USB file: shows the layout, asks for the date order, previews the counts, then stores the punches", async () => {
    const ip = p;
    await ip.go("#/attendance");
    await ip.go("#/attendance/devices");
    await ip.waitFor(() => ip.text().includes("Warehouse"), "the list");
    await ip.click(ip.button("Add device"));
    await ip.choose(ip.field("How it connects"), "file");
    await ip.type(ip.field("Name"), "Ward 3 unit");
    await ip.type(ip.field("Device label"), `${SN}U`);
    await ip.click(ip.button("Add device"));
    await ip.waitFor(() => ip.text().includes("USB file"), "the USB device in the list");
    // the ID on the device (digits), not the employee number
    const empNo = "7001";
    await ctx.admin.query(`UPDATE employee SET biometric_id = $2 WHERE id = $1`, [W.emp2.empId, empNo]);
    await ip.click(ip.button("Import a file into Ward 3 unit"));
    expect(await ip.axe()).toEqual([]);
    // the clock writes YY/MM/DD, which can be read two ways: nothing is imported until HR says which
    await ip.attach(ip.field("Attendance file"), new File([`${empNo}\t26/06/02\t22:00:05\n${empNo}\t26/06/03\t06:01:10\n`], "ATTLOG.dat", { type: "text/plain" }));
    await ip.waitFor(() => ip.text().includes("more than one order"), "the date question");
    expect(ip.button("Import").hasAttribute("disabled")).toBe(true);
    await ip.choose(ip.field("Dates are written as"), "ymd");
    await ip.waitFor(() => ip.text().includes("2 new scans would be stored"), "the preview");
    expect((await ctx.admin.query(`SELECT 1 FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND source = 'device'`, [W.T.tenantId, W.emp2.empId])).rows).toHaveLength(0);
    expect(await ip.axe()).toEqual([]);
    await ip.click(ip.button("Import"));
    await ip.waitFor(() => ip.text().includes("Imported. 2 new scans stored"), "the result");
    const rows = (await ctx.admin.query(`SELECT direction FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND source = 'device' ORDER BY punched_at`, [W.T.tenantId, W.emp2.empId])).rows;
    expect(rows.map((r) => r.direction)).toEqual(["in", "out"]);
  });

  it("adds a network clock by IP address, checks it, and pulls its log into punches", async () => {
    const day = new Date(ctx.clock.now().getTime() - 2 * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10);
    const sim = await startZkSim({ records: [{ pin: "7001", time: `${day} 08:00:00`, punch: 0 }, { pin: "7001", time: `${day} 17:00:00`, punch: 1 }] });
    try {
      await p.go("#/attendance");
      await p.go("#/attendance/devices");
      await p.waitFor(() => p.text().includes("Warehouse"), "the list");
      await p.click(p.button("Add device"));
      await p.choose(p.field("How it connects"), "pull");
      await p.type(p.field("Name"), "Ward 5 clock");
      await p.type(p.field("Device label"), `${SN}P`);
      await p.type(p.field("IP address"), "8.8.8.8");
      await p.click(p.button("Add device"));
      // an address outside the allowed ranges is refused, with the reason
      await p.waitFor(() => p.text().includes("outside the address ranges"), "the refusal");
      await p.type(p.field("IP address"), "127.0.0.1");
      // Test connection tries the address typed on the form, before it is saved (D335)
      await p.type(p.field("Port"), "1");
      await p.click(p.button("Test connection"));
      await p.waitFor(() => p.text().includes("Not connected") && p.text().includes("Could not connect"), "the failed test");
      await p.type(p.field("Port"), String(sim.port));
      expect(p.text()).not.toContain("Not connected"); // changing the address clears the old answer
      await p.click(p.button("Test connection"));
      await p.waitFor(() => p.text().includes("Connected. The device holds 2 attendance records"), "the good test");
      expect(await p.axe()).toEqual([]);
      await p.click(p.button("Add device"));
      await p.waitFor(() => p.text().includes(`127.0.0.1:${sim.port}`) && p.text().includes("IP address (pulled)"), "the device in the list");
      await p.click(p.button("Pull now from Ward 5 clock"));
      expect(await p.axe()).toEqual([]);
      // the narrower read offers dates and a people checklist with Select all (D331), and is still accessible
      await p.choose(p.field("What to pull"), "some");
      await p.waitFor(() => p.text().includes("Select all") && p.text().includes("From date") && p.text().includes("To date"), "the dates and people");
      expect(await p.axe()).toEqual([]);
      await p.choose(p.field("What to pull"), "new");
      await p.click(p.button("Check the device"));
      await p.waitFor(() => p.text().includes("The device holds 2 scans") && p.text().includes("Nothing is stored yet"), "the preview");
      expect((await ctx.admin.query(`SELECT 1 FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND device_id LIKE $3`, [W.T.tenantId, W.emp2.empId, `${SN}P%`])).rows).toHaveLength(0);
      await p.click(p.button("Pull"));
      await p.waitFor(() => p.text().includes("Pulled: 2 new scans stored"), "the result");
      const rows = (await ctx.admin.query(`SELECT direction FROM time_log WHERE tenant_id = $1 AND employee_id = $2 AND device_id LIKE $3 ORDER BY punched_at`, [W.T.tenantId, W.emp2.empId, `${SN}P%`])).rows;
      expect(rows.map((r) => r.direction)).toEqual(["in", "out"]);
    } finally {
      await sim.close();
    }
  });

  it("is not offered to an employee", async () => {
    const e = await open({ email: W.emp.email, password: PASSWORD }, "#/attendance/devices");
    await e.settle();
    expect(e.text()).not.toContain("Add device");
  });
});
