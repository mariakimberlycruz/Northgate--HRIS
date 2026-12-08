import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { leaveWorld, type LeaveWorld } from "../../../tests/integration/leave-helpers";
import { expectAccessible, openApp, type Page } from "./driver";

// Files on a leave request (D322), on the website: the filing form asks for a file only where the company's setting for that leave type
// says so, refuses to send without one where it is required, and the approver and the person can open what was attached.
// Made-up company and people only.
let ctx: TestContext;
let W: LeaveWorld;
const pages: Page[] = [];
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;
const as = async (who: { email: string }, route: string) => {
  const p = await openApp(ctx, W.T, { email: who.email, password: PASSWORD }, route);
  pages.push(p);
  return p;
};
const pick = async (p: Page, label: RegExp) => {
  const sel = p.field("Type of leave") as HTMLSelectElement;
  await p.choose(sel, [...sel.options].find((o) => label.test(o.textContent ?? ""))!.value);
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "e2e-lattach");
  for (const [code, name, attachment] of [["VL", "Vacation", "off"], ["EL", "Emergency", "optional"], ["SL", "Sick", "required"]] as const) {
    const t = await L().createType(T(), W.hr, { code, name, dayCount: "working", attachment });
    await L().createPolicy(T(), W.hr, { leaveTypeId: t.id, name: code, schedule: "front_loaded", daysPerPeriod: "20", accrueFrom: "2030-01-01" });
  }
  await L().runDaily(T(), "2030-01-02");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("leave attachments on the website (D322)", () => {
  it("the filing form shows the attachment box only for types that take one, and will not send a required one without a file", async () => {
    const p = await as(W.emp, "#/requests");
    await p.waitFor(() => p.button("Leave") && !(p.button("Leave") as HTMLButtonElement).disabled, "the Leave button");
    await p.click(p.button("Leave"));
    await p.waitFor(() => p.host.querySelector("[role=dialog]"), "the leave dialog");

    await pick(p, /Vacation/);
    expect(p.text()).not.toContain("Supporting file");
    await pick(p, /Emergency/);
    expect(p.text()).toContain("Supporting file (optional)");
    await pick(p, /Sick/);
    await p.waitFor(() => p.text().includes("Supporting file (needed for this leave)"), "the required box");
    expect(await p.axe()).toEqual([]);

    // sending without a file is stopped on the form, before the server is asked
    await p.click(p.button("Send request"));
    await p.waitFor(() => p.text().includes("needs a supporting file"), "the message");
    expect((await L().listRequests(T(), W.emp.principal, { employeeId: W.emp.empId })).items).toHaveLength(0);

    // a file that is too big is refused on the form
    await p.attach(p.field(/Supporting file/), new File([new Uint8Array(3 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" }));
    await p.waitFor(() => p.text().includes("big.pdf is over 3 MB"), "the size message");

    await p.type(p.field("From"), "2030-06-04");
    await p.type(p.field("To"), "2030-06-04");
    await p.attach(p.field(/Supporting file/), new File(["%PDF-1.4 certificate (test)"], "certificate.pdf", { type: "application/pdf" }));
    await p.waitFor(() => p.text().includes("certificate.pdf"), "the picked file");
    await p.click(p.button("Send request"));
    await p.waitFor(() => p.text().includes("was sent to your manager"), "the confirmation");

    const [r] = (await L().listRequests(T(), W.emp.principal, { employeeId: W.emp.empId })).items;
    expect(r!.attachments).toEqual([expect.objectContaining({ fileName: "certificate.pdf" })]);
    await p.waitFor(() => p.host.querySelector('button[aria-label="Open certificate.pdf"]'), "the file in my requests");
  });

  it("the manager sees the attached file with the request to approve", async () => {
    const m = await as(W.mgr, "#/approvals");
    await m.waitFor(() => m.host.querySelector('button[aria-label="Open certificate.pdf"]') ?? m.text().includes("1 file attached"), "the request with its file");
    await m.waitFor(() => m.host.querySelector('button[aria-label="Open certificate.pdf"]'), "the file chip in the details");
    await expectAccessible(m, "Approvals");
  });

  it("HR sets the attachment mode of a leave type from the leave setup screen", async () => {
    const p = await as(W.S.hr.user, "#/leave-admin");
    await p.waitFor(() => p.text().includes("Emergency") && p.text().includes("Attachment"), "the leave types");
    expect(p.text()).toMatch(/Required/);
    await p.click(p.button("Change Emergency"));
    await p.waitFor(() => p.host.querySelector("[role=dialog]"), "the change dialog");
    expect((p.field("Attachment when filing") as HTMLSelectElement).value).toBe("optional");
    await p.choose(p.field("Attachment when filing"), "required");
    await p.waitFor(() => p.text().includes("Only when longer than (days)"), "the limit field");
    await p.type(p.field("Only when longer than (days)"), "2");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Save changes"));
    await p.waitFor(() => !p.host.querySelector("[role=dialog]"), "the dialog to close");
    expect((await L().listTypes(T(), W.hr)).items.find((t) => t["code"] === "EL")).toMatchObject({ attachment: "required", requiresDocument: true, attachmentAfter: "2.00" });
  });
});
