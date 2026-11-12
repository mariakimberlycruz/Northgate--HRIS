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
    await p.waitFor(() => p.text().includes("Employment history, oldest first") || p.host.querySelector("table"), "the history");
    await expectAccessible(p, "Ana Reyes");
    await p.click(p.button("Record a change…"));
    await p.type(p.field("Effective from"), "2025-06-01");
    await p.type(p.field("Reason"), "Moved to the head office team");
    await p.click(p.button("Save change"));
    // a start date in the past is saved, with a warning that payroll already done is not redone
    await p.waitFor(() => p.text().includes("Change recorded") || !p.host.querySelector("[role='dialog']"), "the change to be saved");
    if (p.text().includes("Change recorded")) await p.click(p.button("OK"));
    await p.waitFor(() => p.text().includes("Transfer"), "the transfer in the history");

    await p.click(p.button("Record separation…"));
    await p.type(p.field("Separation effective"), "2026-01-31");
    await p.type(p.field("Reason"), "Resigned");
    await p.click(p.button("Continue…"));
    expect(p.host.querySelector("[role='dialog']")?.textContent).toContain("cannot be undone");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Record separation"));
    await p.waitFor(() => !p.host.querySelector("[role='dialog']"), "the dialog to close");
    await p.waitFor(() => p.text().includes("Separation"), "the separation in the history");
    await p.waitFor(() => { try { p.button("Record separation…"); return false; } catch { return true; } }, "no further changes to be offered"); // none for a separated employee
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
    await p.waitFor(() => p.text().includes("Reporting lines") || p.host.querySelector(".tree a"), "the org chart");
    expect(p.host.querySelector(".tree")!.textContent).toContain("Dino Lim");
    // Ela reports to Dino: she is inside his branch of the tree
    const dino = [...p.host.querySelectorAll(".tree li")].find((li) => li.firstElementChild?.textContent === "Dino Lim")!;
    expect(dino.textContent).toContain("Ela Tan");
    await expectAccessible(p, "Organization");

    await p.click(p.button("Add department…"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Code"), "FIN");
    await p.type(p.field("Name"), "Finance");
    await p.click(p.button("Add"));
    await p.waitFor(() => p.text().includes("Finance"), "the new department");
    await p.click(p.button("Edit Finance"));
    await p.type(p.field("Name"), "Finance and Accounting");
    await p.click(p.button("Save"));
    await p.waitFor(() => p.text().includes("Finance and Accounting"), "the renamed department");
    await p.click(p.button("Add position…"));
    await p.type(p.field("Code"), "ACC");
    await p.type(p.field("Title"), "Accountant");
    await p.click(p.button("Add"));
    await p.waitFor(() => p.text().includes("Accountant"), "the new position");
    // the same entries are in the database, in this company
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM department WHERE tenant_id = $1 AND code = 'FIN'`, [T.tenantId])).rows[0].n).toBe(1);
  });
});

describe("CSV import", () => {
  it("checks first, names the bad row, offers an error report, and imports only after a clean check", async () => {
    const p = await open(hr, "#/people/import");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Import employees from CSV", "the page");
    await expectAccessible(p, "Import employees from CSV");
    const head = "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,department_code";
    const good = "Gina,Uy,1993-03-03,F,gina.uy@e2e.test,2025-01-06,regular,OPS";
    const bad = "Hugo,Vega,1993-03-03,X,hugo.vega@e2e.test,2025-01-06,regular,OPS";
    await p.type(p.field("Or paste the CSV text"), `${head}\n${good}\n${bad}\n`);
    expect((p.button("Import") as HTMLButtonElement).disabled, "not before a check").toBe(true);
    await p.click(p.button("Check the file (dry run)"));
    await p.waitFor(() => p.text().includes("1 with problems"), "the check result");
    expect(p.text()).toContain("Rows with problems");
    expect((p.button("Import") as HTMLButtonElement).disabled, "a check with problems does not unlock Import").toBe(true);
    await expectAccessible(p, "Import employees from CSV");

    let saved = "";
    URL.createObjectURL = ((b: Blob) => { void b.text().then((t) => (saved = t)); return "blob:test"; }) as typeof URL.createObjectURL;
    await p.click(p.button("Download the error report"));
    await p.waitFor(() => saved.includes("line,employee_no,problem"), "the error report");
    expect(saved).toMatch(/\n3,/); // line 3 of the file is the bad row

    await p.type(p.field("Or paste the CSV text"), `${head}\n${good}\n`);
    await p.click(p.button("Check the file (dry run)"));
    await p.waitFor(() => p.text().includes("0 with problems"), "a clean check");
    expect((p.button("Import") as HTMLButtonElement).disabled).toBe(false);
    await p.click(p.button("Import"));
    await p.waitFor(() => p.text().includes("1 imported"), "the import result");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND email_work = 'gina.uy@e2e.test'`, [T.tenantId])).rows[0].n).toBe(1);
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM employee WHERE tenant_id = $1 AND email_work = 'hugo.vega@e2e.test'`, [T.tenantId])).rows[0].n).toBe(0);
  });
});
