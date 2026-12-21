import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { payrollWorld, type PayrollWorld } from "../../../tests/integration/payroll-helpers";
import { expectAccessible, openApp, type Page } from "./driver";
import { startZkSim } from "../../../tests/integration/zk-sim";

// 13b-3 end to end: the payroll screens against the real API and Postgres. Set-up (groups, components, loans, adjustments, opening year to
// date), a whole run from start to paid and posted with separation of duties visible on the screen, a locked run that cannot be changed,
// the breakdown with rule version and formula for every line, variance, outputs and downloads, parallel run, and the standing banner that
// says the rules are unverified. Synthetic people and synthetic rules only; nothing here is a statutory figure.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
const officer = () => W.S.payroll.user;
const approver = () => W.S.approver.user;
const pages: Page[] = [];
const open = async (who: { email: string; password: string }, route: string) => {
  const p = await openApp(ctx, W.T, who, route);
  pages.push(p);
  return p;
};
const BANNER = /Country Pack rules .* unverified/;

let sim: Awaited<ReturnType<typeof startZkSim>> | undefined;
beforeAll(async () => {
  // the "Get time clock data" card reads a network clock; this server may reach this computer only
  process.env["DEVICE_PULL_ENABLED"] = "true";
  process.env["DEVICE_PULL_ALLOWED_CIDRS"] = "127.0.0.0/8";
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "e2e-pay");
});
afterAll(async () => {
  await sim?.close();
  delete process.env["DEVICE_PULL_ENABLED"];
  delete process.env["DEVICE_PULL_ALLOWED_CIDRS"];
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("the banner", () => {
  it("is on every payroll screen while a rule in use is unverified, in words, and is not a dismissable pop-up", async () => {
    const p = await open(officer(), "#/payroll");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Pay runs", "the page");
    await p.waitFor(() => BANNER.test(p.text()), "the banner");
    expect(p.text()).toMatch(/development/i);
    const banner = p.host.querySelector(".banner")!;
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.querySelector("button")).toBeNull();
    await expectAccessible(p, "Pay runs");
    for (const route of ["#/payroll/groups", "#/payroll/components", "#/payroll/loans", "#/payroll/adjustments", "#/payroll/opening-ytd", "#/payroll/outputs", "#/payroll/parallel"]) {
      await p.go(route);
      await p.waitFor(() => BANNER.test(p.text()), `the banner on ${route}`);
    }
  });
});

describe("set-up: groups, components, loans, adjustments", () => {
  let p: Page;
  it("lists the pay groups and components, and adds a component and a group", async () => {
    p = await open(officer(), "#/payroll/groups");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Pay groups", "the page");
    await p.waitFor(() => p.text().includes("Semi-monthly"), "the existing group");
    await expectAccessible(p, "Pay groups");
    await p.click(p.button("Add pay group"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "MONTHLY");
    await p.type(p.field("Name"), "Monthly staff");
    await p.choose(p.field("Pays"), "monthly");
    await p.click(p.button("Add pay group"));
    await p.waitFor(() => p.text().includes("Monthly staff"), "the new group");

    await p.go("#/payroll/components");
    await p.waitFor(() => p.text().includes("Rice allowance"), "the components");
    await expectAccessible(p, "Pay components");
    expect(p.text()).toContain("policy.test_tax");
    await p.click(p.button("Add component"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "TRAVEL");
    await p.type(p.field("Name"), "Travel allowance");
    await p.choose(p.field("Kind"), "earning");
    await p.choose(p.field("Source"), "allowance");
    await p.click(p.button("Add component"));
    await p.waitFor(() => p.text().includes("Travel allowance"), "the new component");
  });

  it("adds a loan and an adjustment, each with a reason, and cancels them after a confirmation", async () => {
    await p.go("#/payroll/loans");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Loans", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 0 || p.text().includes("No loans"), "the page data");
    await expectAccessible(p, "Loans");
    await p.click(p.button("Add loan"));
    await p.choose(p.field("Employee"), W.emp3.empId);
    await p.type(p.field("Description"), "Salary loan (test)");
    await p.type(p.field("Amount borrowed"), "3000");
    await p.type(p.field("Number of installments"), "3");
    await p.type(p.field("First due date"), "2025-03-15");
    await p.click(p.button("Add loan"));
    await p.waitFor(() => p.text().includes("Salary loan (test)"), "the new loan");
    expect(p.text()).toContain("3,000.00");

    await p.go("#/payroll/adjustments");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Adjustments", "the page");
    await p.click(p.button("Add adjustment"));
    await p.choose(p.field("Employee"), W.emp.empId);
    await p.type(p.field("Description"), "Performance bonus (test)");
    await p.type(p.field("Amount (use a minus sign for a deduction)"), "500");
    await p.type(p.field("Effective date"), "2025-03-10");
    expect((p.button("Add adjustment") as HTMLButtonElement).disabled, "a reason is required").toBe(true);
    await p.type(p.field("Reason"), "Approved by the department head");
    await p.click(p.button("Add adjustment"));
    await p.waitFor(() => p.text().includes("Performance bonus (test)"), "the new adjustment");
    await p.click(p.button("Cancel adjustment: Performance bonus (test)"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Cancel this adjustment");
    await p.click(p.button("Keep it"));
    expect(p.text()).toContain("Performance bonus (test)");
    // cancelled for real, so that the run below is worked out from the base pay
    await p.click(p.button("Cancel adjustment: Performance bonus (test)"));
    await p.click(p.button("Cancel the adjustment"));
    await p.waitFor(() => /Cancelled/.test(p.text()), "the cancelled adjustment");
    await p.go("#/payroll/loans");
    await p.waitFor(() => p.text().includes("Salary loan (test)"), "the loan");
    await p.click(p.button("Cancel loan: Salary loan (test)"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("Cancel this loan");
    await p.click(p.button("Cancel the loan"));
    await p.waitFor(() => /Cancelled/.test(p.text()), "the cancelled loan");
  });
});

describe("opening year to date", () => {
  it("checks first, names a bad row, then loads, and lists what is loaded", async () => {
    const p = await open(officer(), "#/payroll/opening-ytd");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Opening year to date", "the page");
    await expectAccessible(p, "Opening year to date");
    const no = (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId])).rows[0].employee_no;
    const head = "employee_no,tax_year,through_date,taxable_income,tax_withheld";
    await p.type(p.field("Source of the figures"), "Previous provider register, January to December 2024 (test)");
    await p.type(p.field("Rows (CSV)"), `${head}\n${no},2024,2024-12-31,300000.00,25000.00\nNO-SUCH-PERSON,2024,2024-12-31,1.00,0.00\n`);
    await p.click(p.button("Check the figures (dry run)"));
    await p.waitFor(() => p.text().includes("Row 3"), "the named problem");
    expect(p.text()).toContain("nothing was loaded");
    expect((p.button("Load the figures") as HTMLButtonElement).disabled).toBe(true);
    await p.type(p.field("Rows (CSV)"), `${head}\n${no},2024,2024-12-31,300000.00,25000.00\n`);
    await p.click(p.button("Check the figures (dry run)"));
    await p.waitFor(() => p.text().includes("would be loaded"), "a clean check");
    await p.click(p.button("Load the figures"));
    await p.waitFor(() => p.text().includes("300,000.00"), "the loaded figures");
    await expectAccessible(p, "Opening year to date");
  });
});

describe("a pay run from start to posted", () => {
  let p: Page;
  it("the officer starts a run, computes it, and sees who is paid what", async () => {
    p = await open(officer(), "#/payroll");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Pay runs", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 1, "the pay groups");
    const groupId = (await ctx.admin.query(`SELECT id FROM pay_group WHERE tenant_id = $1 AND code = 'SEMI'`, [W.T.tenantId])).rows[0].id;
    await p.choose(p.field("Pay group"), groupId);
    await p.type(p.field("Period starts"), "2025-03-01");
    await p.type(p.field("Period ends"), "2025-03-15");
    await p.type(p.field("Pay date"), "2025-03-20");
    await p.click(p.button("Start run"));
    await p.waitFor(() => p.text().includes("Status: Draft"), "the run page");
    runId = window.location.hash.split("/")[3]!.split("?")[0]!;
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    await expectAccessible(p, /^Pay run/);

    await p.click(p.button("Compute"));
    await p.waitFor(() => p.text().includes("11,216.25"), "the computed net pay", 10000);
    expect(p.text()).toContain("Status: Computed");
    expect(p.text()).toContain("Nothing needs attention");
    expect(p.text()).toContain("3,150.00");
    await expectAccessible(p, /^Pay run/);
  });

  it("the officer reads the time clocks from the run screen (D329) without any device settings", async () => {
    const day = new Date(ctx.clock.now().getTime() - 2 * 86400_000 + 8 * 3600_000).toISOString().slice(0, 10);
    sim = await startZkSim({ records: [{ pin: "101", time: `${day} 06:01:00`, punch: 0 }, { pin: "999", time: `${day} 06:05:00`, punch: 0 }] });
    await ctx.services.biometric.assignPin(W.T.tenantId, W.hr, { pin: "101", employeeId: W.emp.empId });
    const s = Date.now().toString(36).toUpperCase();
    await ctx.services.biometric.create(W.T.tenantId, W.hr, { serialNo: `PAYI${s}`, name: "Ward 1 clock", protocol: "pull", host: "127.0.0.1", port: sim.port, directionMode: "status" });
    await ctx.services.biometric.create(W.T.tenantId, W.hr, { serialNo: `PAYU${s}`, name: "Ward 3 (USB)", protocol: "file", directionMode: "alternate" });
    p = await open(officer(), `#/payroll/runs/${runId}`);
    await p.waitFor(() => p.text().includes("Time clock data"), "the time clock card");
    await p.waitFor(() => p.text().includes("Ward 1 clock") && p.text().includes("Ward 3 (USB)"), "the clocks");
    expect(p.text()).toContain("Waiting for a file");
    expect(p.text()).not.toContain("127.0.0.1");
    expect(p.button("Import file")).toBeTruthy();
    await expectAccessible(p, /^Pay run/);
    await p.click(p.button("Get time clock data"));
    await p.waitFor(() => /new scans? added/.test(p.text()), "the result", 10000);
    expect(p.text()).toMatch(/1 new scan added/);
    expect(p.text()).toMatch(/1 scan is waiting for an ID/);
    await expectAccessible(p, /^Pay run/);
  });

  it("every line of a person's pay shows its rule version and formula", async () => {
    await p.waitFor(() => p.host.querySelector("a[aria-label^='View the lines of']"), "the link to a person's lines");
    await p.click(p.link(/View the lines of/));
    await p.waitFor(() => /^Pay breakdown/.test(p.host.querySelector("h1")?.textContent ?? ""), "the breakdown");
    await p.waitFor(() => p.text().includes("policy.test_tax@v1"), "the rule version");
    expect(p.text()).toContain("Basic pay");
    await p.waitFor(() => /round\(taxable_income \* lookup/.test(p.text()) && !p.text().includes("Loading the formula"), "the formulas to load");
    await expectAccessible(p, /^Pay breakdown/);
    await p.go(`#/payroll/runs/${runId}`);
    await p.waitFor(() => p.text().includes("11,216.25"), "the run page again");
  });

  it("someone leaves a person out with a reason, and puts them back", async () => {
    await p.click(p.button(/^Leave out/));
    expect((p.button("Leave out of this run") as HTMLButtonElement).disabled, "a reason is required").toBe(true);
    await p.type(p.field("Reason"), "On unpaid leave this period");
    await p.click(p.button("Leave out of this run"));
    await p.waitFor(() => p.text().includes("On unpaid leave this period"), "the exclusion shown in the exception list");
    await p.click(p.button(/^Put back/));
    await p.waitFor(() => !p.text().includes("On unpaid leave this period"), "the person back in");
    await p.click(p.button("Compute"));
    await p.waitFor(() => p.text().includes("11,216.25"), "the figures again", 10000);
  });

  it("the preparer reviews it, and then has no approve button, with the reason said plainly", async () => {
    await p.click(p.button("Mark as reviewed…"));
    await p.type(p.field("Comment"), "Checked against the attendance report");
    await p.click(p.button("Mark as reviewed"));
    await p.waitFor(() => p.text().includes("Status: Reviewed"), "the reviewed status");
    expect(p.text()).toMatch(/someone else must approve/i);
    expect(() => p.button("Approve")).toThrow();
    expect(() => p.button(/^Lock/)).toThrow();
    // and the server agrees: the same person is refused if they ask anyway
    const tok = (await ctx.signIn(W.T, officer())).accessToken;
    expect((await ctx.http("POST", `/v1/payroll/runs/${runId}/approve`, { token: tok })).status).toBe(403);
    await expectAccessible(p, /^Pay run/);
  });

  it("the approver approves and locks it; a locked run is read only", async () => {
    p = await open(approver(), `#/payroll/runs/${runId}`);
    await p.waitFor(() => p.text().includes("Status: Reviewed") && p.text().includes("11,216.25"), "the run page");
    expect(() => p.button("Compute")).toThrow(); // an approver does not prepare
    await p.click(p.button("Approve"));
    await p.waitFor(() => p.text().includes("Status: Approved"), "the approved status");
    await p.click(p.button("Lock run…"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toMatch(/never changes|cannot be changed/);
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Lock run"));
    await p.waitFor(() => p.text().includes("Status: Locked"), "the locked status");
    expect(p.text()).toContain("This run is locked. Nothing in it can be changed.");
    for (const b of ["Compute", "Mark as reviewed…", "Approve", "Cancel this run…"]) expect(() => p.button(b), b).toThrow();
    expect(() => p.button(/^Leave out/)).toThrow();
    await expectAccessible(p, /^Pay run/);
    await p.click(p.button("Check the stored result"));
    await p.waitFor(() => /3 of 3/.test(p.text()), "the recompute check");
    expect(p.text()).toMatch(/matched/);
  });

  it("outputs: payslips and the register are generated and can be downloaded; variance is shown", async () => {
    const o = await open(officer(), `#/payroll/runs/${runId}/outputs`);
    await o.waitFor(() => o.host.querySelector("h1")?.textContent === "Run outputs", "the page");
    await expectAccessible(o, "Run outputs");
    expect(o.text()).not.toContain("Payslips are missing"); // locking made them all (D318), so no warning (D320)
    await o.click(o.button("Release payslips…"));
    expect(o.host.querySelector("[role='dialog']")?.textContent).toMatch(/payslips/i);
    // locking the run already made the payslips (D318), so the button finds them up to date
    await o.click(o.button("Generate payslips"));
    await o.waitFor(() => o.text().includes("3 already up to date"), "the payslip result");
    await o.click(o.button("Payroll register"));
    await o.waitFor(() => o.text().includes("Payroll register SEMI"), "the register in the list");
    let blob: Blob | null = null;
    URL.createObjectURL = ((b: Blob) => { blob = b; return "blob:test"; }) as typeof URL.createObjectURL;
    await o.click(o.button(/^Download Payslip/));
    await o.waitFor(() => blob !== null, "the downloaded file");
    expect(Buffer.from(await blob!.arrayBuffer()).subarray(0, 4).toString("latin1")).toBe("%PDF");
    await expectAccessible(o, "Run outputs");

    await o.go(`#/payroll/runs/${runId}/variance`);
    await o.waitFor(() => /^Variance/.test(o.host.querySelector("h1")?.textContent ?? ""), "the variance page");
    await o.waitFor(() => o.text().includes("New") || o.text().includes("No earlier run"), "the variance table");
    await expectAccessible(o, /^Variance/);
  });

  it("the approver marks it paid with a reference, and posts it", async () => {
    p = await open(approver(), `#/payroll/runs/${runId}`);
    await p.waitFor(() => p.text().includes("Status: Locked"), "the run");
    await p.click(p.button("Mark as paid…"));
    expect((p.button("Mark as paid") as HTMLButtonElement).disabled, "a reference is required").toBe(true);
    await p.type(p.field("Payment reference"), "BATCH-2025-03-A");
    await p.click(p.button("Mark as paid"));
    await p.waitFor(() => p.text().includes("Status: Paid") && p.text().includes("BATCH-2025-03-A"), "the paid status");
    await p.click(p.button("Post to accounts"));
    await p.waitFor(() => p.text().includes("Status: Posted"), "the posted status");
    expect((await ctx.admin.query(`SELECT status FROM payroll_run WHERE id = $1`, [runId])).rows[0].status).toBe("posted");
  });
});

describe("bank templates, journal mappings, remittance and parallel run", () => {
  it("sets up a journal mapping, and a bank file template, and lists them", async () => {
    const p = await open(officer(), "#/payroll/outputs");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Statutory and bank outputs", "the page");
    await expectAccessible(p, "Statutory and bank outputs");
    await p.click(p.button("Add journal account"));
    await p.type(p.field("Component code"), "NET_PAY");
    await p.type(p.field("Account"), "2100-Payroll payable");
    await p.click(p.button("Save account"));
    await p.waitFor(() => p.text().includes("2100-Payroll payable"), "the account");
    await p.click(p.button("Add bank file layout"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Cancel"));
  });

  it("imports the old provider's results, compares them with the run, and shows the cycles", async () => {
    const p = await open(officer(), "#/payroll/parallel");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Parallel run", "the page");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 1, "the pay groups");
    await expectAccessible(p, "Parallel run");
    const groupId = (await ctx.admin.query(`SELECT id FROM pay_group WHERE tenant_id = $1 AND code = 'SEMI'`, [W.T.tenantId])).rows[0].id;
    const no = (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId])).rows[0].employee_no;
    await p.choose(p.field("Pay group"), groupId);
    await p.type(p.field("Period starts"), "2025-03-01");
    await p.type(p.field("Period ends"), "2025-03-15");
    await p.type(p.field("Label"), "Old provider, March first half (test)");
    await p.type(p.field("Their results (CSV)"), `employee_no,component_code,amount\n${no},NET,11216.25\n`);
    await p.click(p.button("Import their results"));
    await p.waitFor(() => p.text().includes("Old provider, March first half (test)"), "the import in the list");
    await p.click(p.button(/^Compare/));
    expect(await p.axe()).toEqual([]);
    await p.choose(p.field("Run to compare with"), runId);
    await p.click(p.button("Compare"));
    await p.waitFor(() => /Comparison/.test(p.text()) && !p.host.querySelector("[role='dialog']"), "the comparison");
    await expectAccessible(p, "Parallel run");
  });
});
void PASSWORD;
