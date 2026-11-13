import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// What follows a consent withdrawal. The rule: a withdrawal is recorded (always); where the product itself processes for that purpose and can
// stop without losing data, it stops by itself (the person is hidden from the staff directory); everywhere else a follow-up is raised for staff,
// with an instruction, until someone records that they did it. NOTHING is deleted by a withdrawal.
let ctx: TestContext;
let W: PrivacyWorld;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "crule");
});
afterAll(() => ctx.close());

const statement = (purpose: string, status: "given" | "withdrawn", over: Record<string, unknown> = {}, who = "hr", employeeId = W.emp.empId) =>
  W.as(who, "POST", "/v1/privacy/consent", { employeeId, purpose, legalBasis: "consent", status, source: "signed_form", ...over });
const openActions = async (who = "dpo") => (await W.as(who, "GET", "/v1/privacy/consent-actions?status=open")).body.items as Array<{ id: string; employeeId: string; purpose: string; handling: string; instruction: string; status: string }>;
const directory = async (q: string) => (await W.as("employee2", "GET", `/v1/directory?q=${encodeURIComponent(q)}`)).body.items as Array<{ id: string }>;

describe("the rule, as data", () => {
  it("lists every purpose with whether it rests on consent by default, and what happens when consent for it is withdrawn", async () => {
    const r = await W.as("hr", "GET", "/v1/privacy/consent/rules");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const by = Object.fromEntries(r.body.purposes.map((p: any) => [p.key, p]));
    for (const k of ["emergency_contact", "health_information", "marketing_communications"]) expect(by[k], k).toMatchObject({ restsOnConsentByDefault: true, onWithdrawal: "staff" });
    for (const k of ["hr_records", "payroll_processing", "statutory_remittances", "time_attendance", "benefits_administration", "directory_listing"]) expect(by[k].restsOnConsentByDefault, k).toBe(false);
    expect(by["directory_listing"]).toMatchObject({ onWithdrawal: "enforced" });
    for (const p of r.body.purposes) expect(p.instruction.length, p.key).toBeGreaterThan(20);
    expect(r.body.deletes).toBe(false); // the rule never deletes data
    expect(JSON.stringify(r.body)).not.toMatch(/delete (the|their|it)/i);
  });
});

describe("a withdrawal that needs a person", () => {
  it("is recorded, raises a follow-up with an instruction, and the follow-up is closed by a person who says what they did", async () => {
    await statement("emergency_contact", "given");
    ctx.clock.advance(3600_000);
    const w = await statement("emergency_contact", "withdrawn", { source: "verbal_noted", note: "Told HR in person" });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    expect(w.body).toMatchObject({ status: "withdrawn", action: { handling: "staff", status: "open", purpose: "emergency_contact" } });
    expect(w.body.action.instruction).toMatch(/stop using|do not use/i);
    const open = (await openActions()).filter((a) => a.employeeId === W.emp.empId && a.purpose === "emergency_contact");
    expect(open).toHaveLength(1);

    const list = (await W.as("dpo", "GET", "/v1/privacy/consent-actions?status=open")).body.items.find((a: any) => a.id === open[0]!.id);
    expect(list).toMatchObject({ employeeNo: W.emp.employeeNo, purposeLabel: "Holding an emergency contact" });
    expect((await W.as("hr", "POST", `/v1/privacy/consent-actions/${open[0]!.id}/resolve`, {})).status).toBe(400);
    const done = await W.as("hr", "POST", `/v1/privacy/consent-actions/${open[0]!.id}/resolve`, { note: "Removed from the call list; the paper form is locked away, not destroyed" });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: "done", resolvedNote: expect.stringContaining("call list") });
    expect(done.body.resolvedBy).toBeTruthy();
    expect((await W.as("hr", "POST", `/v1/privacy/consent-actions/${open[0]!.id}/resolve`, { note: "again" })).status).toBe(409);
    expect((await openActions()).some((a) => a.id === open[0]!.id)).toBe(false);
    expect((await W.as("dpo", "GET", "/v1/privacy/consent-actions?status=done")).body.items.some((a: any) => a.id === open[0]!.id)).toBe(true);
  });

  it("giving consent again closes the open follow-ups for that person and purpose", async () => {
    await statement("marketing_communications", "given");
    await statement("marketing_communications", "withdrawn");
    const before = (await openActions()).filter((a) => a.employeeId === W.emp.empId && a.purpose === "marketing_communications");
    expect(before).toHaveLength(1);
    await statement("marketing_communications", "given", { note: "Opted back in" });
    expect((await openActions()).filter((a) => a.employeeId === W.emp.empId && a.purpose === "marketing_communications")).toHaveLength(0);
    const done = (await W.as("dpo", "GET", "/v1/privacy/consent-actions?status=done")).body.items.find((a: any) => a.id === before[0]!.id);
    expect(done.resolvedNote).toMatch(/given again/i);
  });

  it("a statement on another basis raises nothing, and a first statement of 'given' raises nothing", async () => {
    const n = (await openActions()).length;
    await W.as("hr", "POST", "/v1/privacy/consent", { employeeId: W.emp.empId, purpose: "payroll_processing", legalBasis: "contract", status: "not_required", source: "contract" });
    await statement("health_information", "given");
    expect((await openActions()).length).toBe(n);
  });

  it("a withdrawal deletes nothing: the person, their documents, their files and their other statements are as they were", async () => {
    const p = await W.person({}, true);
    const doc = await ctx.services.documents.upload(W.T.tenantId, W.hr, p.empId, { docType: "medical", title: "Medical certificate", contentType: "application/pdf", filename: "m.pdf", content: Buffer.from("%PDF-1.4\n% FAKE-MEDICAL\n%%EOF\n") });
    const snapshot = async () =>
      JSON.stringify(
        (
          await ctx.admin.query(
            `SELECT (SELECT count(*)::int FROM employee WHERE id = $1 AND erased_at IS NULL AND deleted_at IS NULL) AS emp, (SELECT count(*)::int FROM document WHERE employee_id = $1 AND deleted_at IS NULL AND files_removed_at IS NULL) AS docs,
                    (SELECT count(*)::int FROM document_version v JOIN document d ON d.id = v.document_id WHERE d.employee_id = $1) AS versions, (SELECT count(*)::int FROM purge_run WHERE tenant_id = $2 AND mode = 'execute') AS purges,
                    (SELECT count(*)::int FROM document_file_removal WHERE employee_id = $1) AS removals, (SELECT count(*)::int FROM consent_record WHERE employee_id = $1) AS statements`,
            [p.empId, W.T.tenantId],
          )
        ).rows[0],
      );
    await statement("health_information", "given", {}, "hr", p.empId);
    const before = await snapshot();
    const filesBefore = ctx.storage.objects.size;
    const deletesBefore = ctx.storage.deleted.length;
    const w = await statement("health_information", "withdrawn", {}, "hr", p.empId);
    expect(w.status).toBe(201);
    const after = JSON.parse(await snapshot());
    expect({ ...after, statements: after.statements - 1 }).toEqual(JSON.parse(before)); // only the statement itself is new
    expect(ctx.storage.objects.size).toBe(filesBefore);
    expect(ctx.storage.deleted.length).toBe(deletesBefore);
    expect(doc.id).toBeTruthy();
    expect(w.body.action.instruction).toMatch(/deleting|erasure|decision/i); // the instruction says deletion is a separate decision, not part of the rule
  });
});

describe("a withdrawal the product applies by itself", () => {
  it("hides the person from the staff directory from the moment consent for the directory is withdrawn, and shows them again when it is given again", async () => {
    const p = await W.person({ firstName: "Visible", lastName: "Dirlist-Person" }, false);
    expect((await directory("Dirlist-Person")).map((x) => x.id)).toContain(p.empId);
    await statement("directory_listing", "given", {}, "hr", p.empId);
    expect((await directory("Dirlist-Person")).map((x) => x.id)).toContain(p.empId);

    const w = await statement("directory_listing", "withdrawn", {}, "hr", p.empId);
    expect(w.body.action).toMatchObject({ handling: "enforced", status: "done" });
    expect(w.body.action.resolvedNote).toMatch(/hidden from the (staff )?directory/i);
    expect((await directory("Dirlist-Person")).map((x) => x.id)).not.toContain(p.empId);
    expect((await openActions()).some((a) => a.employeeId === p.empId)).toBe(false); // nothing for a person to do: it has been done
    // the record is intact and HR still finds the person where they work with people
    expect((await W.as("hr", "GET", `/v1/employees/${p.empId}`)).status).toBe(200);

    await statement("directory_listing", "given", { note: "Asked to be listed again" }, "hr", p.empId);
    expect((await directory("Dirlist-Person")).map((x) => x.id)).toContain(p.empId);
  });

  it("applies only to the person who withdrew", async () => {
    const a = await W.person({ lastName: "Dirlist-A" }, false);
    const b = await W.person({ lastName: "Dirlist-B" }, false);
    await statement("directory_listing", "given", {}, "hr", a.empId);
    await statement("directory_listing", "withdrawn", {}, "hr", a.empId);
    const ids = (await directory("Dirlist-")).map((x) => x.id);
    expect(ids).not.toContain(a.empId);
    expect(ids).toContain(b.empId);
  });
});

describe("who may see and close follow-ups", () => {
  it("those who may read the privacy registers see them; those who may manage close them; nobody else", async () => {
    await statement("emergency_contact", "given", {}, "hr", W.emp2.empId);
    await statement("emergency_contact", "withdrawn", {}, "hr", W.emp2.empId);
    const id = (await openActions()).find((a) => a.employeeId === W.emp2.empId)!.id;
    for (const who of ["owner", "hr", "dpo", "auditor"]) expect((await W.as(who, "GET", "/v1/privacy/consent-actions")).status, who).toBe(200);
    for (const who of ["payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "GET", "/v1/privacy/consent-actions")).status);
    for (const who of ["auditor", "payroll", "approver", "manager", "employee"]) expect([403, 404], who).toContain((await W.as(who, "POST", `/v1/privacy/consent-actions/${id}/resolve`, { note: "x y z" })).status);
    expect((await W.as("dpo", "POST", `/v1/privacy/consent-actions/${randomUUID()}/resolve`, { note: "x y z" })).status).toBe(404);
    expect((await W.as("dpo", "POST", `/v1/privacy/consent-actions/${id}/resolve`, { note: "Stopped using it" })).status).toBe(200);
  });
});
