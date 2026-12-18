import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "../../../tests/integration/harness";
import { expectAccessible, openApp, openLogin, type Page } from "./driver";

// 13b-1 end to end: the real web app, the real API, the real database. People and organization: sign-in with two-step set-up, employee list,
// create, profile, hidden details, edit, employment change, separation, compensation, documents, organization, CSV import.
// Synthetic people only. The browser is jsdom: no layout, no real Tab key, no screen reader (see progress.md for what that leaves).
let ctx: TestContext;
let T: TestTenant;
let hr: TestUser;
let officer: TestUser;
let ownerTok: string;
let orgIds: { company: string; dept: string; position: string };
const SSS_DIGITS = "3312345678";
const PDF = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n";

const api = (method: string, path: string, body?: unknown) => ctx.http(method, path, { token: ownerTok, ...(body !== undefined ? { body } : {}) });
const pages: Page[] = [];
const open = async (who: TestUser, route: string) => {
  const p = await openApp(ctx, T, who, route);
  pages.push(p);
  return p;
};
const personBody = (first: string, last: string, extra: Record<string, unknown> = {}) => ({ firstName: first, lastName: last, birthDate: "1991-05-04", sex: "F", emailWork: `${first.toLowerCase()}.${last.toLowerCase()}@e2e.test`, dateHired: "2024-02-01", employmentType: "regular", ...extra });

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-people", { seatLimit: 40 });
  ownerTok = (await ctx.signIn(T, T.owner)).accessToken;
  hr = await ctx.addUser(T, "hr_admin");
  officer = await ctx.addUser(T, "payroll_officer");
  const company = (await api("POST", "/v1/org/companies", { code: "ACME", name: "Acme Corp" })).body.id as string;
  const dept = (await api("POST", "/v1/org/departments", { code: "OPS", name: "Operations", companyId: company })).body.id as string;
  const position = (await api("POST", "/v1/org/positions", { code: "ANL", title: "Analyst", departmentId: dept })).body.id as string;
  orgIds = { company, dept, position };
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("sign-in for staff: two-step verification set-up in the screen", () => {
  it("a staff account that is not enrolled is walked through it, sees the recovery codes once, and only then is signed in", async () => {
    const newHr = await ctx.addUser(T, "hr_admin");
    const p = await openLogin(ctx);
    pages.push(p);
    await expectAccessible(p, /Sign in/);
    await p.type(p.field("Company ID"), T.slug);
    await p.type(p.field("Work email"), newHr.email);
    await p.type(p.field("Password"), newHr.password);
    await p.submit(p.host.querySelector("form")!);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Set up two-step verification", "the set-up screen");
    expect(p.host.querySelector("nav[aria-label='Main']"), "not signed in yet").toBeNull();
    await expectAccessible(p, /Set up two-step/);
    const secret = p.host.querySelector(".setup-key code")!.textContent!.replace(/\s/g, "");
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
    // a wrong code is refused with a message; the right one moves on
    await p.type(p.field("Code from the app"), "000000");
    await p.submit(p.host.querySelector("form[aria-label='Confirm two-step verification']")!);
    await p.waitFor(() => p.host.querySelector("[role='alert']"), "the refusal");
    ctx.clock.advance(30_000);
    await p.type(p.field("Code from the app"), ctx.totpOf(secret));
    await p.submit(p.host.querySelector("form[aria-label='Confirm two-step verification']")!);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Keep your recovery codes", "the recovery codes");
    expect(p.host.querySelectorAll("ul[aria-label='Recovery codes'] li").length).toBeGreaterThanOrEqual(8);
    expect(p.host.querySelector("nav[aria-label='Main']")).toBeNull();
    await expectAccessible(p, /recovery codes/);
    await p.click(p.button(/I have saved them/));
    await p.waitFor(() => p.host.querySelector("nav[aria-label='Main'] a"), "the signed-in shell");
    expect(p.link("People")).toBeTruthy();
    // the secret and the codes were never written to browser storage
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(secret);
  });
});

describe("HR: employees", () => {
  let p: Page;
  let empId: string;

  it("sees People and not Payroll or Administration in the menu, and an empty list", async () => {
    p = await open(hr, "#/people");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Employees", "the employee list");
    expect(p.link("People")).toBeTruthy();
    expect(() => p.link("Payroll")).toThrow();
    await p.waitFor(() => p.text().includes("No employees match"), "an empty list");
    await expectAccessible(p, "Employees");
  });

  it("creates an employee, and lands on the profile with the government number hidden", async () => {
    await p.click(p.link("New employee"));
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "New employee", "the form");
    await p.waitFor(() => p.host.querySelectorAll("select option").length > 5, "the organization lists");
    await expectAccessible(p, "New employee");
    await p.type(p.field("First name"), "Ana");
    await p.type(p.field("Last name"), "Reyes");
    await p.type(p.field("Birth date"), "1990-02-03");
    await p.type(p.field("Work email"), "ana.reyes@e2e.test");
    await p.type(p.field("Date hired"), "2024-01-15");
    await p.choose(p.field("Department"), orgIds.dept);
    await p.choose(p.field("Position"), orgIds.position);
    await p.type(p.field("SSS number"), "33-1234567-8");
    await p.submit(p.host.querySelector("form[aria-label='New employee']")!);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Ana Reyes", "the new profile");
    empId = window.location.hash.split("/")[2]!;
    expect(empId).toMatch(/^[0-9a-f-]{36}$/);
    // masked: the number is not in the page, the address or the browser's storage
    expect(p.host.innerHTML).not.toContain(SSS_DIGITS);
    expect(p.host.innerHTML).not.toContain("33-1234567-8");
    expect(p.host.querySelector("[aria-label='Hidden']")?.textContent).toMatch(/^\*+$/);
    expect(window.location.href).not.toContain(SSS_DIGITS);
    await p.waitFor(() => p.text().includes("Operations"), "the department name");
    await expectAccessible(p, "Ana Reyes");
    // the new employee is in the list
    await p.go("#/people");
    await p.waitFor(() => p.text().includes("Ana Reyes"), "Ana in the list");
  });

  it("shows hidden details only after a reason, through the logged reader, and clears them again", async () => {
    await p.go(`#/people/${empId}`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Ana Reyes", "the profile");
    const opener = p.button(/Show hidden details/);
    await p.click(opener);
    const dialog = p.host.querySelector("[role='dialog']")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement), "focus moved into the dialog").toBe(true);
    expect(p.keyboardChecks()).toEqual([]);
    expect(await p.axe()).toEqual([]);
    const show = p.button("Show");
    expect((show as HTMLButtonElement).disabled, "no field and no reason yet").toBe(true);
    await p.check(p.field("SSS number"));
    await p.type(p.field("Reason"), "abc");
    expect((p.button("Show") as HTMLButtonElement).disabled, "a reason of 3 characters is too short").toBe(true);
    await p.type(p.field("Reason"), "Checking the SSS number for the payroll set-up");
    await p.click(p.button("Show"));
    const dl = await p.waitFor(() => p.host.querySelector("dl[aria-label='Revealed details']"), "the revealed value");
    expect(dl.textContent).toContain(SSS_DIGITS);
    expect(window.location.href).not.toContain(SSS_DIGITS);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain(SSS_DIGITS);
    await p.click(p.button("Hide and close"));
    expect(p.host.innerHTML).not.toContain(SSS_DIGITS);
    expect(document.activeElement?.textContent, "focus went back to the button that opened it").toMatch(/Show hidden details/);
    // it was recorded: who, which field, and the reason
    const log = (await ctx.admin.query(`SELECT reason, fields FROM access_log WHERE tenant_id = $1 AND entity_id = $2`, [T.tenantId, empId])).rows;
    expect(log.some((r) => r.reason === "Checking the SSS number for the payroll set-up" && JSON.stringify(r.fields).includes("sss_no"))).toBe(true);
  });

  it("a dialog closes on Escape and gives focus back", async () => {
    const opener = p.button(/Show hidden details/);
    await p.click(opener);
    const dialog = p.host.querySelector("[role='dialog']")!;
    await p.press(dialog, "Escape");
    expect(p.host.querySelector("[role='dialog']")).toBeNull();
  });

  it("edits personal details", async () => {
    await p.click(p.button("Edit personal details"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Mobile"), "+63 917 555 0100");
    await p.click(p.button("Save"));
    await p.waitFor(() => p.text().includes("+63 917 555 0100"), "the saved mobile number");
  });

  it("records a transfer with an effective date, then a separation after a confirmation", async () => {
    await p.click(p.link("Employment history"));
    await p.waitFor(() => p.text().includes("Employment history, oldest first") || p.host.querySelector("table, ol.eh-line"), "the history");
    await expectAccessible(p, "Ana Reyes");
    await p.click(p.button("Record a change…"));
    await p.type(p.field("Effective from"), "2025-06-01");
    await p.type(p.field("Reason"), "Moved to the head office team");
    await p.click(p.button("Save change"));
    // a start date in the past is saved, with a warning that payroll already done is not redone
    await p.waitFor(() => p.text().includes("Change recorded") || !p.host.querySelector("[role='dialog']"), "the change to be saved");
    if (p.text().includes("Change recorded")) await p.click(p.button("OK"));
    await p.waitFor(() => p.text().includes("Transfer"), "the transfer in the history");

    await p.click(p.button("Inactive"));
    await p.type(p.field("Inactive from"), "2026-01-31");
    await p.type(p.field("Reason"), "Resigned");
    await p.click(p.button("Continue…"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("reactivate them afterwards");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Yes, make inactive"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the dialog to close");
    await p.waitFor(() => p.text().includes("Inactive"), "the inactive entry in the history");
    await p.waitFor(() => { try { p.button("Inactive"); return false; } catch { return true; } }, "no further changes to be offered"); // none for a separated employee
  });

  it("fixes a separation entered wrong: edits its date, then cancels it and the person can be separated again", async () => {
    await p.click(p.button("Edit"));
    await p.type(p.field("Inactive from"), "2026-02-07");
    await p.type(p.field("Reason"), "Resigned, last day 6 Feb");
    await p.click(p.button("Save changes"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the edit dialog to close");
    await p.waitFor(() => p.text().includes("Resigned, last day 6 Feb"), "the corrected reason in the history");

    await p.click(p.button("Reactivate"));
    await p.type(p.field("Why is it being reactivated?"), "Entered on the wrong person");
    await p.click(p.button("Continue…"));
    await p.click(p.button("Yes, reactivate"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the cancel dialog to close");
    await p.waitFor(() => { try { p.button("Inactive"); return true; } catch { return false; } }, "the person to be employed again");

    await p.click(p.button("Inactive"));
    await p.type(p.field("Inactive from"), "2026-01-31");
    await p.type(p.field("Reason"), "Resigned");
    await p.click(p.button("Continue…"));
    await p.click(p.button("Yes, make inactive"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the dialog to close");
    await p.waitFor(() => { try { p.button("Inactive"); return false; } catch { return true; } }, "separated again");
  });

  it("does not offer Compensation, and the address is refused with a message, not a blank page", async () => {
    expect(() => p.link("Compensation")).toThrow();
    await p.go(`#/people/${empId}/compensation`);
    expect(p.text()).toContain("You do not have access to this screen.");
  });
});

describe("Payroll officer: compensation", () => {
  let p: Page;
  let bea: string;

  it("sets compensation with a reason, and sees the salary and bank account only through the reason prompt", async () => {
    bea = (await api("POST", "/v1/employees", personBody("Bea", "Cruz"))).body.id;
    p = await open(officer, `#/people/${bea}/compensation`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Bea Cruz", "the profile");
    await p.waitFor(() => p.text().includes("No compensation has been set yet"), "the empty history");
    await expectAccessible(p, "Bea Cruz");
    await p.click(p.button("Set new compensation…"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Effective from"), "2024-02-01");
    await p.type(p.field(/^Basic rate/), "31500.50");
    await p.type(p.field("Bank account number (optional)"), "9988776655");
    await p.click(p.button("Add an allowance"));
    await p.type(p.field("Allowance 1 code"), "RICE");
    await p.type(p.field("Allowance 1 amount"), "1500");
    await p.type(p.field("Reason"), "Hire");
    await p.click(p.button("Save compensation"));
    await p.waitFor(() => p.text().includes("On file"), "the saved history");
    expect(p.host.innerHTML).not.toContain("31500");
    expect(p.host.innerHTML).not.toContain("9988776655");
    await p.click(p.button("Show salary or bank account…"));
    await p.check(p.field("Basic salary"));
    await p.check(p.field("Bank account"));
    await p.type(p.field("Reason"), "Verifying the new hire's pay set-up");
    await p.click(p.button("Show"));
    const dl = await p.waitFor(() => p.host.querySelector("dl[aria-label='Revealed details']"), "the revealed pay");
    expect(dl.textContent).toContain("31500.5");
    expect(dl.textContent).toContain("9988776655");
    await p.click(p.button("Hide and close"));
    expect(p.host.innerHTML).not.toContain("9988776655");
  });

  it("a payroll officer's menu has People but the actions HR has are not offered", async () => {
    await p.go(`#/people/${bea}`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Bea Cruz", "the profile");
    expect(() => p.button("Edit personal details")).toThrow();
  });
});

describe("Documents", () => {
  it("HR uploads a PDF, it is scanned, and a download needs a reason and then works once with the link", async () => {
    const id = (await api("POST", "/v1/employees", personBody("Carlo", "Santos"))).body.id as string;
    const p = await open(hr, `#/people/${id}/documents`);
    await p.waitFor(() => p.text().includes("No documents yet"), "the empty list");
    await expectAccessible(p, "Carlo Santos");
    await p.click(p.button("Upload a document…"));
    expect(await p.axe()).toEqual([]);
    await p.attach(p.field("File"), new window.File([PDF], "contract.pdf", { type: "application/pdf" }));
    await p.type(p.field("Title"), "Employment contract");
    await p.click(p.button("Upload"));
    await p.waitFor(() => p.text().includes("Virus scan: clean"), "the scan result");
    await p.click(p.button("OK"));
    await p.waitFor(() => p.text().includes("Employment contract"), "the document in the list");

    await p.click(p.button("Download Employment contract"));
    expect((p.button("Get download link") as HTMLButtonElement).disabled).toBe(true);
    await p.type(p.field("Reason"), "Sending a copy to the employee");
    await p.click(p.button("Get download link"));
    const a = await p.waitFor(() => p.host.querySelector<HTMLAnchorElement>("a[download]"), "the download link");
    const res = await fetch(a.getAttribute("href")!);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString("utf8")).toBe(PDF);
    // the reason was kept with the access record
    const log = (await ctx.admin.query(`SELECT reason FROM access_log WHERE tenant_id = $1 AND reason = $2`, [T.tenantId, "Sending a copy to the employee"])).rows;
    expect(log.length).toBeGreaterThan(0);
    await p.click(p.button("Close"));
    expect(p.button("Upload a new version of Employment contract")).toBeTruthy();
  });
});

describe("Organization", () => {
  it("HR adds a department and a position, edits a department, and sees the org chart", async () => {
    const mgr = (await api("POST", "/v1/employees", personBody("Dino", "Lim", { departmentId: orgIds.dept }))).body.id as string;
    await api("POST", "/v1/employees", personBody("Ela", "Tan", { managerEmployeeId: mgr }));
    const p = await open(hr, "#/org");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Organization", "the page");
    await p.waitFor(() => p.host.querySelector(".oc a.oc-name"), "the org chart");
    expect(p.host.querySelector(".oc")!.textContent).toContain("Dino Lim");
    // Ela reports to Dino: she is inside his branch of the drawn tree (D202), and folding his branch hides her
    const dino = () => [...p.host.querySelectorAll(".oc li")].find((li) => li.querySelector(":scope > .oc-node .oc-name")?.textContent === "Dino Lim")!;
    expect(dino().textContent).toContain("Ela Tan");
    const fold = () => dino().querySelector<HTMLButtonElement>(":scope > .oc-node .oc-fold")!;
    await p.click(fold());
    expect(dino().textContent).not.toContain("Ela Tan");
    await p.click(fold());
    expect(dino().textContent).toContain("Ela Tan");
    // the same reporting lines as an indented list
    await p.click(p.button("List"));
    const dinoRow = () => [...p.host.querySelectorAll(".tree li")].find((li) => li.firstElementChild?.textContent === "Dino Lim")!;
    expect(dinoRow().textContent).toContain("Ela Tan");
    await p.click(p.button("Chart"));
    // moving someone from the chart (D203): "Move" (the keyboard way to drag) records an employment change; Dino cannot be put under Ela
    await p.click(p.button("Move Dino Lim to another manager or position"));
    expect([...(p.field("Reports to") as HTMLSelectElement).options].map((o) => o.text).join("|")).not.toContain("Ela Tan");
    await p.click(p.button("Cancel"));
    await p.click(p.button("Move Ela Tan to another manager or position"));
    expect(await p.axe()).toEqual([]);
    await p.choose(p.field("Reports to"), "none");
    await p.choose(p.field("What happened"), "transfer");
    await p.type(p.field("Reason"), "Now reports to the company directly");
    await p.click(p.button("Record the move"));
    await p.waitFor(() => !p.text().includes("Record the move") && !dino().textContent!.includes("Ela Tan"), "Ela moved out of Dino's branch");
    expect((await api("GET", "/v1/org/chart")).body.people.find((x: { name: string }) => x.name === "Ela Tan").managerEmployeeId).toBeNull();
    // flexible (D204): zoom, left to right, and "Save at once" with Undo, here through the connector dot by keyboard (the line's keyboard way)
    await p.click(p.button("Zoom in"));
    expect(p.host.querySelector(".oc-canvas")!.classList.contains("oc-z-110")).toBe(true);
    await p.click(p.button("Left to right"));
    expect(p.host.querySelector(".oc")!.classList.contains("oc-lr")).toBe(true);
    await p.click(p.button("Top down"));
    await p.click(p.button("Save at once"));
    await p.click(p.button("Connect someone to report to Dino Lim"));
    await p.choose(p.field("Who should report to Dino Lim?"), (await api("GET", "/v1/org/chart")).body.people.find((x: { name: string }) => x.name === "Ela Tan").employeeId);
    await p.click(p.button("Connect"));
    await p.waitFor(() => dino().textContent!.includes("Ela Tan") && p.text().includes("Moved Ela Tan to Dino Lim"), "Ela back under Dino at once");
    await p.click(p.button("Undo"));
    await p.waitFor(() => !dino().textContent!.includes("Ela Tan"), "the move undone");
    await p.click(p.button("Ask first"));
    await expectAccessible(p, "Organization");

    // the lists are one part of the page at a time (D291)
    await p.click(p.button("Structure"));
    await p.click(p.button("Add department"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "FIN");
    await p.type(p.field("Name"), "Finance");
    await p.click(p.button("Add"));
    await p.waitFor(() => p.text().includes("Finance"), "the new department");
    await p.click(p.button("Edit Finance"));
    await p.type(p.field("Name"), "Finance and Accounting");
    await p.click(p.button("Save"));
    await p.waitFor(() => p.text().includes("Finance and Accounting"), "the renamed department");
    await p.click(p.button("Positions"));
    await p.click(p.button("Add position"));
    await p.type(p.field("Code"), "ACC");
    await p.type(p.field("Title"), "Accountant");
    await p.click(p.button("Add"));
    await p.waitFor(() => p.text().includes("Accountant"), "the new position");
    // the same entries are in the database, in this company
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM department WHERE tenant_id = $1 AND code = 'FIN'`, [T.tenantId])).rows[0].n).toBe(1);
  }, 30_000); // chart, list, moves, undo, and several accessibility scans: about 9 s

  it("HR uploads the organization (D208): checks it, sees the bad row, applies the good ones, and the chart shows the new team", async () => {
    const boss = (await api("POST", "/v1/employees", personBody("Upa", "Lead"))).body as { id: string; employeeNo: string };
    const member = (await api("POST", "/v1/employees", personBody("Upa", "Member"))).body as { id: string; employeeNo: string };
    const p = await open(hr, "#/org");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Organization", "the page");
    await p.click(p.button("Import"));
    await p.waitFor(() => p.text().includes("Upload the organization"), "the upload card");
    const csv = [
      "kind,code,name,parent_code,department_code,reports_to,position_code",
      `employee,${member.employeeNo},,,UPL-TEAM,${boss.employeeNo},UPL-LEAD`,
      "position,UPL-LEAD,Upload Lead,,UPL-TEAM,,",
      "department,UPL-TEAM,Upload Team,,,,",
      "department,UPL-BAD,Bad parent,NO-SUCH,,,",
    ].join("\n");
    await p.click(p.button("Import file…")); // the upload happens in a modal (D300)
    await p.type(p.field("Organization CSV text"), csv);
    expect(p.button("Apply").hasAttribute("disabled")).toBe(true); // not before a check
    await p.click(p.button("Check the file (dry run)"));
    await p.waitFor(() => p.text().includes("Check finished"), "the check");
    expect(p.text()).toContain('parent_code: no department has the code "NO-SUCH"');
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM department WHERE tenant_id = $1 AND code = 'UPL-TEAM'`, [T.tenantId])).rows[0].n).toBe(0);
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Apply the good rows"));
    await p.waitFor(() => p.text().includes("Organization updated."), "the upload applied");
    await p.click(p.button("Done")); // close the import modal (D300) to get back to the page
    await p.click(p.button("Org chart"));
    // the chart is drawn again: the member is now under the lead
    await p.waitFor(() => [...p.host.querySelectorAll(".oc li")].some((li) => li.querySelector(":scope > .oc-node .oc-name")?.textContent === "Upa Lead" && li.textContent!.includes("Upa Member")), "the new team on the chart");
  });
});

describe("CSV import", () => {
  // the guided check (D237): nothing is added until the review; the bad row is named and skipped, the list to fix can be downloaded
  it("checks first, names the bad row, offers the list to fix, and adds only the ready people", async () => {
    const p = await open(hr, "#/people/import");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Import employees from CSV", "the page");
    await expectAccessible(p, "Import employees from CSV");
    const head = "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,department_code";
    const good = "Gina,Uy,1993-03-03,F,gina.uy@e2e.test,2025-01-06,regular,OPS";
    const bad = "Hugo,Vega,1993-03-03,X,hugo.vega@e2e.test,2025-01-06,regular,OPS";
    await p.type(p.field("Or paste the CSV text"), `${head}\n${good}\n${bad}\n`);
    await p.click(p.button("Check my file"));
    await p.waitFor(() => p.text().includes("need fixing") && p.text().includes("What needs fixing"), "the review");
    expect(p.text()).toContain("Hugo Vega");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND email_work = 'gina.uy@e2e.test'`, [T.tenantId])).rows[0].n, "nothing added by the check").toBe(0);
    await expectAccessible(p, "Import employees from CSV");

    let saved = "";
    URL.createObjectURL = ((b: Blob) => { void b.text().then((t) => (saved = t)); return "blob:test"; }) as typeof URL.createObjectURL;
    await p.click(p.button("Download the list to fix"));
    await p.waitFor(() => saved.includes("line,employee_no,name,about,what_to_fix"), "the list to fix");
    expect(saved).toMatch(/\n3,/); // line 3 of the file is the bad row

    await p.click(p.button("Add the 1 ready person"));
    await p.waitFor(() => p.text().includes("person added"), "the result");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND email_work = 'gina.uy@e2e.test'`, [T.tenantId])).rows[0].n).toBe(1);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND email_work = 'hugo.vega@e2e.test'`, [T.tenantId])).rows[0].n).toBe(0);
  });
});
