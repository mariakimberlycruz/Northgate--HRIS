import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "../../../tests/integration/harness";
import { expectAccessible, openApp, type Page } from "./driver";

// The 201 file on the website (D269), end to end: the real web app, the real API, the real database.
//   HR: the profile's "201 file" tab (completion, upload with the type chosen, verify, request, cancel a request, download, delete, export),
//       the regularization warning, the "201 files" list and its Incomplete filter, the reports, and the settings.
//   The employee: "My 201 file", the open request, uploading the requested document, and downloading their own document.
//   A manager and a payroll officer: no 201 tab and no 201 actions.
// Every screen gets the accessibility scan (axe) and the keyboard checks. Synthetic people only.
let ctx: TestContext;
let T: TestTenant;
let hr: TestUser;
let staffEmp: TestUser;
let mgr: TestUser;
let officer: TestUser;
let ownerTok: string;
let anaId: string; // the employee who signs in (probationary, file incomplete)
let benId: string; // a complete file
const typeName: Record<string, string> = {};
const PDF = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n";
const pdfBody = (tag: string) => ({ contentType: "application/pdf", filename: `${tag}.pdf`, contentBase64: Buffer.from(PDF).toString("base64") });

const api = (method: string, path: string, body?: unknown) => ctx.http(method, path, { token: ownerTok, ...(body !== undefined ? { body } : {}) });
const pages: Page[] = [];
const open = async (who: TestUser, route: string) => {
  const p = await openApp(ctx, T, who, route);
  pages.push(p);
  return p;
};
const person = (first: string, last: string, extra: Record<string, unknown> = {}) => ({ firstName: first, lastName: last, birthDate: "1991-05-04", sex: "F", emailWork: `${first.toLowerCase()}.${last.toLowerCase()}@e2e.test`, dateHired: "2024-02-01", employmentType: "regular", ...extra });
const dialog = (p: Page) => p.host.querySelector("[role='dialog']");
/** The checklist row of one document type on the page. */
const row = (p: Page, code: string) => [...p.host.querySelectorAll("li.doc-item")].find((li) => li.querySelector("strong")?.textContent === typeName[code]);

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("e2e-201", { seatLimit: 40 });
  ownerTok = (await ctx.signIn(T, T.owner)).accessToken;
  hr = await ctx.addUser(T, "hr_admin");
  staffEmp = await ctx.addUser(T, "employee");
  mgr = await ctx.addUser(T, "manager");
  officer = await ctx.addUser(T, "payroll_officer");
  const company = (await api("POST", "/v1/org/companies", { code: "ACME", name: "Acme Corp" })).body.id as string;
  const dept = (await api("POST", "/v1/org/departments", { code: "OPS", name: "Operations", companyId: company })).body.id as string;
  const mgrId = (await api("POST", "/v1/employees", person("Mila", "Cruz", { userId: mgr.userId, departmentId: dept }))).body.id as string;
  anaId = (await api("POST", "/v1/employees", person("Ana", "Reyes", { userId: staffEmp.userId, managerEmployeeId: mgrId, departmentId: dept, employmentType: "probationary" }))).body.id as string;
  benId = (await api("POST", "/v1/employees", person("Ben", "Lim", { departmentId: dept }))).body.id as string;
  for (const t of (await api("GET", "/v1/document-types")).body.documentTypes as Array<{ code: string; name: string }>) typeName[t.code] = t.name;
  // Ben's file is complete: every required document uploaded and verified
  const items = (await api("GET", `/v1/employees/${benId}/file201`)).body.items as Array<{ code: string; required: boolean; hasExpiry: boolean }>;
  for (const i of items.filter((x) => x.required)) {
    const up = await api("POST", `/v1/employees/${benId}/documents`, { docType: i.code, title: i.code, ...pdfBody(i.code), ...(i.hasExpiry ? { expiresOn: "2030-12-31" } : {}) });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect((await api("POST", `/v1/documents/${up.body.id}/verify`, {})).status).toBe(200);
  }
  expect((await api("GET", `/v1/employees/${benId}/file201`)).body.percent).toBe(100);
}, 120_000);
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("HR: the 201 file tab on the profile", () => {
  let p: Page;

  it("shows the tab, the completion and the items by category with their status", async () => {
    p = await open(hr, `#/people/${anaId}`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Ana Reyes", "the profile");
    await p.click(p.link("201 file"));
    await p.waitFor(() => p.text().includes("0 of 16 verified"), "the completion");
    expect(p.text()).toContain("0% complete");
    expect(p.host.querySelector("h3")?.textContent).toBe("Hiring");
    expect(row(p, "contract")?.textContent).toContain("Missing");
    await expectAccessible(p, "Ana Reyes");
  });

  it("uploads with the type already chosen, then verifies it", async () => {
    await p.click(p.button(`Upload ${typeName["contract"]}`));
    expect((p.field("Type") as HTMLSelectElement).value).toBe("contract");
    expect(await p.axe()).toEqual([]);
    await p.attach(p.field("File"), new window.File([PDF], "contract.pdf", { type: "application/pdf" }));
    await p.click(p.button("Upload"));
    await p.waitFor(() => p.text().includes("Virus scan"), "the upload result");
    await p.click(p.button("OK"));
    await p.waitFor(() => row(p, "contract")?.textContent?.includes("Uploaded, not verified"), "the uploaded status");
    expect(p.text()).toContain("0 of 16 verified");
    await p.click(p.button(`Verify ${typeName["contract"]}`));
    await p.waitFor(() => row(p, "contract")?.textContent?.includes("Verified"), "the verified status");
    await p.waitFor(() => p.text().includes("1 of 16 verified"), "the new completion");
    expect(() => p.button(`Verify ${typeName["contract"]}`)).toThrow();
  });

  it("requests a document from the employee with a note and a due date, and cancels another request", async () => {
    await p.click(p.button(`Request ${typeName["nbi_clearance"]} from the employee`));
    expect(await p.axe()).toEqual([]);
    expect(p.keyboardChecks()).toEqual([]);
    await p.type(p.field("Note to the employee (optional)"), "A clear scan, please");
    await p.type(p.field("Due date (optional)"), "2030-01-15");
    await p.click(p.button("Send request"));
    await p.waitFor(() => !dialog(p) && row(p, "nbi_clearance")?.textContent?.includes("Requested, due"), "the request on the item");

    await p.click(p.button(`Request ${typeName["id_copy"]} from the employee`));
    await p.click(p.button("Send request"));
    await p.waitFor(() => !dialog(p) && row(p, "id_copy")?.textContent?.includes("Requested"), "the second request");
    await p.click(p.button(`Cancel the request for ${typeName["id_copy"]}`));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Cancel the request"));
    await p.waitFor(() => !dialog(p) && !row(p, "id_copy")?.textContent?.includes("Requested"), "the request gone");
    expect(p.button(`Request ${typeName["id_copy"]} from the employee`)).toBeTruthy();
  });

  it("downloads a document only after a reason", async () => {
    await p.click(p.button(`Download ${typeName["contract"]}`));
    expect((p.button("Get download link") as HTMLButtonElement).disabled).toBe(true);
    await p.type(p.field("Reason"), "Checking the signed copy");
    await p.click(p.button("Get download link"));
    const a = await p.waitFor(() => p.host.querySelector<HTMLAnchorElement>("a[download]"), "the download link");
    expect((await fetch(a.getAttribute("href")!)).status).toBe(200);
    await p.click(p.button("Close"));
  });

  it("exports the 201 file as a PDF after a reason, leaving out sensitive documents when asked", async () => {
    await p.click(p.button("Export 201 file…"));
    expect(await p.axe()).toEqual([]);
    expect((p.button("Download PDF") as HTMLButtonElement).disabled).toBe(true);
    await p.type(p.field("Reason"), "Audit request");
    await p.check(p.field("Leave out sensitive documents"));
    await p.click(p.button("Download PDF"));
    await p.waitFor(() => dialog(p)?.textContent?.includes("Saved") && dialog(p)?.textContent?.includes(".pdf"), "the export saved");
    const log = (await ctx.admin.query(`SELECT 1 FROM access_log WHERE tenant_id = $1 AND reason = $2`, [T.tenantId, "201 file export: Audit request"])).rows;
    expect(log.length).toBeGreaterThan(0);
    await p.click(p.button("Close"));
    await p.waitFor(() => !dialog(p), "the dialog closed");
  });

  it("deletes a document only after a reason; the line goes back to missing and the delete is recorded", async () => {
    const up = await api("POST", `/v1/employees/${anaId}/documents`, { docType: "id_copy", title: "Wrong person's ID", ...pdfBody("id-copy") });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    await p.go(`#/people/${anaId}`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Ana Reyes", "the profile");
    await p.click(p.link("201 file"));
    await p.waitFor(() => row(p, "id_copy")?.textContent?.includes("Uploaded, not verified"), "the uploaded document");
    await p.click(p.button(`Delete ${typeName["id_copy"]}`));
    expect(await p.axe()).toEqual([]);
    expect(p.keyboardChecks()).toEqual([]);
    expect((p.button("Delete document") as HTMLButtonElement).disabled).toBe(true);
    await p.type(p.field("Reason"), "Uploaded to the wrong employee");
    await p.click(p.button("Delete document"));
    await p.waitFor(() => !dialog(p) && p.text().includes("was deleted."), "the delete confirmed");
    await p.waitFor(() => row(p, "id_copy")?.textContent?.includes("Missing"), "the line back to missing");
    expect(() => p.button(`Delete ${typeName["id_copy"]}`)).toThrow();
    const audit = (await ctx.admin.query(`SELECT reason FROM audit_log WHERE tenant_id = $1 AND action = 'document.delete' AND entity_id = $2`, [T.tenantId, up.body.id])).rows;
    expect(audit.map((r) => r.reason)).toEqual(["Uploaded to the wrong employee"]);
  });

  it("regularizing someone with an incomplete file shows the warning, and the change is still recorded", async () => {
    await p.click(p.link("Employment history"));
    await p.click(p.button("Record a change…"));
    await p.choose(p.field("What happened"), "regularization");
    await p.choose(p.field("Employment type"), "regular");
    await p.type(p.field("Reason"), "Passed probation");
    await p.click(p.button("Save change"));
    await p.waitFor(() => dialog(p)?.textContent?.includes("Change recorded"), "the warning");
    expect(dialog(p)?.textContent).toMatch(/201/);
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("OK"));
    await p.waitFor(() => p.text().includes("Regularization"), "the regularization in the history");
  });
});

describe("HR: 201 files list, reports and settings", () => {
  let p: Page;

  it("lists the files with their completion; Incomplete only leaves out the complete one and links to the 201 tab", async () => {
    p = await open(hr, "#/file201");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "201 files", "the list");
    expect(p.link("201 files")).toBeTruthy(); // in the People menu
    await p.waitFor(() => p.text().includes("Ben Lim") && p.text().includes("Ana Reyes"), "both employees");
    expect(p.text()).toContain("100%");
    await expectAccessible(p, "201 files");
    await p.check(p.field("Incomplete only"));
    await p.waitFor(() => !p.text().includes("Ben Lim"), "Ben left out");
    expect(p.text()).toContain("Ana Reyes");
    await p.click(p.link("Ana Reyes"));
    await p.waitFor(() => window.location.hash === `#/people/${anaId}/file201` && p.text().includes("verified"), "Ana's 201 tab");
  });

  it("shows completeness by department and company, and the gaps by status", async () => {
    await p.go("#/file201/reports");
    await p.waitFor(() => p.text().includes("Operations"), "completeness by department");
    await expectAccessible(p, "201 file reports");
    await p.choose(p.field("Group by"), "company");
    await p.waitFor(() => p.text().includes("Acme Corp"), "completeness by company");
    await p.waitFor(() => p.text().includes(typeName["id_copy"]!), "the gaps");
    await p.choose(p.field("Status"), "expired");
    await p.waitFor(() => p.text().includes("No gaps."), "no expired documents");
    await p.choose(p.field("Status"), "missing");
    await p.waitFor(() => p.text().includes(typeName["id_copy"]!) && !p.text().includes("No gaps."), "the missing documents");
  });

  it("settings: every type is unconfirmed by counsel; HR edits a type, adds and deletes a rule, saves reminders; category access is read-only", async () => {
    await p.go("#/file201/settings");
    await p.waitFor(() => p.text().includes(typeName["contract"]!) && p.text().includes("Reminders and warnings"), "the settings");
    const types = (await api("GET", "/v1/document-types?includeInactive=true")).body.documentTypes as unknown[];
    expect(p.host.querySelectorAll("table .badge-warn").length).toBe(types.length);
    expect(p.text()).toContain("Unconfirmed by counsel");
    await expectAccessible(p, "201 file settings");

    await p.click(p.button(`Edit ${typeName["medical"]}`));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Retention (months)"), "60");
    await p.click(p.button("Save"));
    await p.waitFor(() => !dialog(p) && p.text().includes("60 months"), "the retention saved");

    await p.click(p.button("Add a rule…"));
    expect(await p.axe()).toEqual([]);
    const tor = ((await api("GET", "/v1/document-types")).body.documentTypes as Array<{ id: string; code: string }>).find((t) => t.code === "medical")!;
    await p.choose(p.field("Document type"), tor.id);
    await p.choose(p.field("Employment type"), "probationary");
    await p.click(p.button("Add rule"));
    await p.waitFor(() => !dialog(p) && p.text().includes("Probationary"), "the rule listed");
    await p.click(p.button(`Delete the rule for ${typeName["medical"]}`));
    await p.click(p.button("Delete rule"));
    await p.waitFor(() => !dialog(p) && p.text().includes("No rules"), "the rule deleted");

    await p.type(p.field("Remind on these days after hire"), "15, 45");
    await p.click(p.button("Save reminders"));
    await p.waitFor(() => p.text().includes("Reminder settings saved."), "the reminders saved");
    expect((await api("GET", "/v1/file201/settings")).body.reminderDays).toEqual([15, 45]);

    expect(p.text()).toContain("Only the owner can change who may open each category.");
    expect(() => p.button(/Change who may open/)).toThrow();
  });

  it("the owner changes who may open a category", async () => {
    const o = await openApp(ctx, T, T.owner, "#/file201/settings");
    pages.push(o);
    await o.waitFor(() => o.host.querySelector("button[aria-label='Change who may open Medical']"), "the owner's change buttons");
    await o.click(o.button("Change who may open Medical"));
    expect(await o.axe()).toEqual([]);
    await o.check(o.field("Auditor"));
    await o.click(o.button("Save"));
    await o.waitFor(() => !dialog(o), "the dialog closed");
    const access = (await api("GET", "/v1/file201/category-access")).body.categories as Array<{ category: string; roles: string[] }>;
    expect(access.find((c) => c.category === "medical")?.roles).toContain("auditor");
  });
});

describe("The employee: My 201 file", () => {
  it("sees the checklist and the open request, and uploads the requested document", async () => {
    const p = await open(staffEmp, "#/my-201");
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "My 201 file", "the page");
    expect(p.link("My 201 file")).toBeTruthy();
    await p.waitFor(() => p.text().includes("Requested by HR") && p.text().includes("A clear scan, please"), "the open request");
    await p.waitFor(() => p.text().includes("of 16 verified"), "the checklist");
    expect(() => p.button(/^Verify/)).toThrow();
    await expectAccessible(p, "My 201 file");

    await p.click(p.button(`Upload ${typeName["nbi_clearance"]}`));
    expect(await p.axe()).toEqual([]);
    expect(p.keyboardChecks()).toEqual([]);
    await p.attach(p.field("File"), new window.File([PDF], "nbi.pdf", { type: "application/pdf" }));
    await p.type(p.field("Expires on"), "2030-06-30");
    await p.click(p.button("Upload"));
    await p.waitFor(() => !dialog(p) && p.text().includes("HR will check it."), "the upload confirmed");
    await p.waitFor(() => p.text().includes("Nothing to upload right now."), "the request closed");
    const nbi = ((await api("GET", `/v1/employees/${anaId}/file201`)).body.items as Array<{ code: string; status: string }>).find((i) => i.code === "nbi_clearance");
    expect(nbi?.status).toBe("uploaded");

    // the employee opens their own document: a reason, then a short-lived link that works
    await p.click(await p.waitFor(() => p.host.querySelector<HTMLButtonElement>(`button[aria-label='Download ${typeName["nbi_clearance"]}']`), "the download button"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Reason"), "My own copy");
    await p.click(p.button("Get download link"));
    const a = await p.waitFor(() => p.host.querySelector<HTMLAnchorElement>("a[download]"), "the download link");
    expect((await fetch(a.getAttribute("href")!)).status).toBe(200);
    await p.click(p.button("Close"));
    expect(() => p.button(/^Delete/)).toThrow();
  });
});

describe("Not for managers or payroll", () => {
  it("a manager has no 201 files menu and the 201 tab address is refused", async () => {
    const p = await open(mgr, "#/");
    expect(() => p.link("201 files")).toThrow();
    await p.go(`#/people/${anaId}/file201`);
    await p.waitFor(() => p.text().includes("You do not have access to this screen."), "the refusal");
    expect(() => p.button(/^Verify/)).toThrow();
    expect(p.text()).not.toContain("verified");
  });

  it("a payroll officer sees the profile without a 201 file tab, and the address is refused", async () => {
    const p = await open(officer, `#/people/${anaId}`);
    await p.waitFor(() => p.host.querySelector("h1")?.textContent === "Ana Reyes", "the profile");
    expect(() => p.link("201 file")).toThrow();
    expect(() => p.link("201 files")).toThrow();
    await p.go(`#/people/${anaId}/file201`);
    await p.waitFor(() => p.text().includes("You do not have access to this screen."), "the refusal");
    expect(() => p.button("Export 201 file…")).toThrow();
  });
});
