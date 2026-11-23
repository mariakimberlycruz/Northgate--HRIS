import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { payrollWorld, type PayrollWorld } from "../../../tests/integration/payroll-helpers";
import { sampleTemplateDocx } from "@northgate/platform-documents";
import { expectAccessible, openApp, type Page } from "./driver";

// D284 end to end: an employee picks a certificate the company offers, attaches the document it asks for, and sends the request; HR sees
// the request with the attached document. Made-up company, people and files only.
let ctx: TestContext;
let W: PayrollWorld;
const pages: Page[] = [];

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "e2e-cert", { rules: false });
  await ctx.services.coe.createType(W.T.tenantId, W.hr, { name: "Certificate of Clearance", delivery: "generated", description: "For people who have left", requirements: [{ label: "Signed clearance form" }] });
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("certificates (D284)", () => {
  it("the employee cannot send until the required document is attached; HR then sees it with the request", async () => {
    const p = await openApp(ctx, W.T, { email: W.emp.email, password: PASSWORD }, "#/certificates");
    pages.push(p);
    await p.waitFor(() => p.text().includes("Certificate of Clearance"), "the certificates on offer");
    await expectAccessible(p, "Certificates");
    // the certificate is chosen from one drop-down (D291)
    const which = p.field("Which certificate?") as HTMLSelectElement;
    await p.choose(which, [...which.options].find((o) => o.textContent?.includes("Certificate of Clearance"))!.value);
    await p.waitFor(() => p.text().includes("Signed clearance form"), "the document it asks for");
    await p.type(p.field("What is it for?"), "a new employer (test)");
    const send = p.button("Send request") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(p.text()).toContain("Still needed: Signed clearance form");
    await p.attach(p.field(/Signed clearance form/), new File(["%PDF-1.4 clearance (test)"], "clearance.pdf", { type: "application/pdf" }));
    await p.waitFor(() => p.text().includes("clearance.pdf"), "the picked file");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Send request"));
    await p.waitFor(() => p.text().includes("was sent to HR"), "the confirmation");
    await p.waitFor(() => p.host.querySelector('button[aria-label^="Download Signed clearance form"]'), "the attached document in my requests");

    const hr = await openApp(ctx, W.T, { email: W.S.hr.user.email, password: PASSWORD }, "#/admin/certificates");
    pages.push(hr);
    await hr.waitFor(() => hr.text().includes("Certificate of Clearance"), "the request in the queue");
    await expectAccessible(hr, "Certificate requests");
    expect(hr.host.querySelector('button[aria-label^="Download Signed clearance form"]')).not.toBeNull();
  });

  it("HR adds a certificate from a starting point in Documents and branding", async () => {
    const p = await openApp(ctx, W.T, { email: W.S.hr.user.email, password: PASSWORD }, "#/admin/documents?tab=types");
    pages.push(p);
    await p.waitFor(() => p.text().includes("Certificates employees can ask for"), "the tab");
    await p.click(p.button("+ New certificate"));
    await p.choose(p.field("Start from"), "bir2316");
    await p.waitFor(() => (p.field("Name employees see") as HTMLInputElement).value === "BIR Form 2316", "the starting point filled in");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Save"));
    await p.waitFor(() => p.text().includes("BIR Form 2316 added"), "the confirmation");
    expect(p.text()).toContain("HR uploads the file");
  });

  it("HR uploads the company's own Word certificate as a template (D286)", async () => {
    const p = await openApp(ctx, W.T, { email: W.S.hr.user.email, password: PASSWORD }, "#/admin/documents?tab=types");
    pages.push(p);
    await p.waitFor(() => p.text().includes("Certificates employees can ask for"), "the tab");
    await p.click(p.button("+ New certificate"));
    await p.choose(p.field("Start from"), "word");
    await p.waitFor(() => p.text().includes("Your Word template"), "the template section");
    expect((p.button("Save") as HTMLButtonElement).disabled).toBe(true);
    const docx = sampleTemplateDocx({ title: "Certificate of Employment" });
    await p.attach(p.field("Upload your template"), new File([new Uint8Array(docx)], "our-coe.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    await p.waitFor(() => p.text().includes("Will be saved: our-coe.docx"), "the picked template");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Save"));
    await p.waitFor(() => p.text().includes("added. Employees can ask for it now."), "the confirmation");
    expect(p.text()).toContain("Filled in from your Word file");
    expect(p.text()).toContain("our-coe.docx");
  });
});
