import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// Files on a leave request (D322). Each leave type says: no attachment (off), a file if the person wants (optional), or a file always
// (required). The files are scanned, encrypted, kept with the request and opened by whoever may read it. Synthetic data only.
let ctx: TestContext;
let W: LeaveWorld;
let off: string;
let optional: string;
let required: string;
const L = () => ctx.services.leave;
const T = () => W.T.tenantId;

const pdf = (body = "%PDF-1.4\n%%EOF\n", filename = "certificate.pdf") => ({ filename, contentType: "application/pdf", contentBase64: Buffer.from(body).toString("base64") });
let next = 0;
/** A different weekday each time, so requests never overlap. */
const when = () => {
  for (;;) {
    const d = new Date(Date.UTC(2030, 5, 3 + next++));
    if (d.getUTCDay() % 6 !== 0) return d.toISOString().slice(0, 10);
  }
};
const file = (who: { principal: any }, typeId: string, attachments?: unknown) => {
  const d = when();
  return L().request(T(), who.principal, { leaveTypeId: typeId, startDate: d, endDate: d, ...(attachments === undefined ? {} : { attachments }) });
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "lattach");
  off = (await L().createType(T(), W.hr, { code: "VL", name: "Vacation", dayCount: "working" })).id;
  optional = (await L().createType(T(), W.hr, { code: "EL", name: "Emergency", dayCount: "working", attachment: "optional" })).id;
  required = (await L().createType(T(), W.hr, { code: "SL", name: "Sick", dayCount: "working", attachment: "required" })).id;
  for (const [id, n] of [[off, "vl"], [optional, "el"], [required, "sl"]] as const) {
    await L().createPolicy(T(), W.hr, { leaveTypeId: id, name: n, schedule: "front_loaded", daysPerPeriod: "20", accrueFrom: "2030-01-01" });
  }
  await L().runDaily(T(), "2030-01-02");
});
afterAll(() => ctx.close());

describe("the company chooses per leave type", () => {
  it("lists the mode, and keeps the older requiresDocument switch in step with it", async () => {
    const items = (await L().listTypes(T(), W.hr)).items;
    const by = (c: string) => items.find((t) => t["code"] === c)!;
    expect(by("VL")).toMatchObject({ attachment: "off", requiresDocument: false });
    expect(by("EL")).toMatchObject({ attachment: "optional", requiresDocument: false });
    expect(by("SL")).toMatchObject({ attachment: "required", requiresDocument: true });
    // the older switch still works for older clients
    const old = await L().createType(T(), W.hr, { code: "OLD", name: "Old style", dayCount: "working", requiresDocument: true });
    expect((await L().listTypes(T(), W.hr)).items.find((t) => t["id"] === old.id)).toMatchObject({ attachment: "required", requiresDocument: true });
  });

  it("can be switched at any time, and the change is audited", async () => {
    const t = await L().createType(T(), W.hr, { code: "FLEX", name: "Flexible", dayCount: "working" });
    expect(await L().updateType(T(), W.hr, t.id, { attachment: "required" })).toMatchObject({ attachment: "required", requiresDocument: true });
    expect(await L().updateType(T(), W.hr, t.id, { attachment: "optional" })).toMatchObject({ attachment: "optional", requiresDocument: false });
    expect(await L().updateType(T(), W.hr, t.id, { requiresDocument: true })).toMatchObject({ attachment: "required" });
    expect(await L().updateType(T(), W.hr, t.id, { requiresDocument: false })).toMatchObject({ attachment: "off", requiresDocument: false });
    const a = await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'leave_type.update'`, [T(), t.id]);
    expect(a.rows[0].n).toBe(4);
    await expect(L().updateType(T(), W.emp.principal, t.id, { attachment: "off" })).rejects.toMatchObject({ status: 403 });
    await expect(L().updateType(T(), W.hr, t.id, { attachment: "sometimes" })).rejects.toMatchObject({ status: 400 });
  });

  it("shows the mode on the balance lines, so the filing form knows whether to ask for a file", async () => {
    const lines = (await L().balance(T(), W.emp.principal, W.emp.empId)).balances;
    expect(lines.find((b) => b.code === "VL")?.attachment).toBe("off");
    expect(lines.find((b) => b.code === "EL")?.attachment).toBe("optional");
    expect(lines.find((b) => b.code === "SL")?.attachment).toBe("required");
  });
});

describe("filing with a file", () => {
  it("refuses a request without a file when the type requires one, and accepts it with one", async () => {
    await expect(file(W.emp, required)).rejects.toMatchObject({ status: 422, code: "document_required" });
    await expect(file(W.emp, required, [])).rejects.toMatchObject({ status: 422, code: "document_required" });
    const r = await file(W.emp, required, [pdf()]);
    expect(r.status).toBe("pending");
    expect(r.attachments).toEqual([expect.objectContaining({ fileName: "certificate.pdf", contentType: "application/pdf", sizeBytes: 15 })]);
  });

  it("takes a file or none when it is optional, and refuses one when the type does not take attachments", async () => {
    expect((await file(W.emp, optional)).attachments).toEqual([]);
    expect((await file(W.emp, optional, [pdf(), pdf("%PDF-1.4\nsecond\n", "second.pdf")])).attachments).toHaveLength(2);
    await expect(file(W.emp, off, [pdf()])).rejects.toMatchObject({ status: 422, code: "attachment_not_allowed" });
    expect((await file(W.emp, off)).attachments).toEqual([]);
  });

  it("checks the files themselves: type, content, size, count and malware", async () => {
    await expect(file(W.emp, optional, [{ filename: "x.exe", contentType: "application/x-msdownload", contentBase64: Buffer.from("MZ").toString("base64") }])).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
    await expect(file(W.emp, optional, [pdf("not really a pdf")])).rejects.toMatchObject({ status: 400, code: "content_mismatch" });
    await expect(file(W.emp, optional, [pdf("%PDF-1.4\n" + "x".repeat(3 * 1024 * 1024))])).rejects.toMatchObject({ status: 413, code: "too_large" });
    await expect(file(W.emp, optional, [pdf(), pdf(), pdf(), pdf()])).rejects.toMatchObject({ status: 422, code: "too_many_files" });
    await expect(file(W.emp, optional, [pdf("%PDF-1.4\nEICAR-TEST\n")])).rejects.toMatchObject({ status: 422, code: "malware_detected" });
    ctx.scanner.down = true;
    await expect(file(W.emp, optional, [pdf()])).rejects.toMatchObject({ status: 503, code: "scan_unavailable" });
    ctx.scanner.down = false;
  });

  it("files nothing at all when the request itself is refused", async () => {
    const before = (await ctx.admin.query(`SELECT count(*)::int AS n FROM leave_request_file WHERE tenant_id = $1`, [T()])).rows[0].n;
    const stored = ctx.storage.objects.size;
    // the file is fine, but the dates are before the hire date, so the request is refused and nothing is stored
    await expect(L().request(T(), W.emp.principal, { leaveTypeId: optional, startDate: "2001-01-01", endDate: "2001-01-01", attachments: [pdf()] })).rejects.toMatchObject({ status: 400 });
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM leave_request_file WHERE tenant_id = $1`, [T()])).rows[0].n).toBe(before);
    expect(ctx.storage.objects.size).toBe(stored);
  });
});

describe("keeping and opening the files", () => {
  it("stores them encrypted, and the approver, HR and the employee can open the same bytes", async () => {
    const body = "%PDF-1.4\nthe doctor's note\n";
    const r = await file(W.emp, required, [pdf(body, "note.pdf")]);
    const row = (await ctx.admin.query(`SELECT * FROM leave_request_file WHERE request_id = $1`, [r.id])).rows[0];
    expect(row).toMatchObject({ original_name: "note.pdf", content_type: "application/pdf", size_bytes: body.length });
    const stored = await ctx.storage.get(row.storage_key);
    expect(Buffer.from(stored).includes("doctor")).toBe(false); // encrypted at rest
    for (const who of [W.emp.principal, W.mgr.principal, W.hr]) {
      const f = await L().downloadFile(T(), who, r.attachments[0]!.id);
      expect(Buffer.from(f.bytes).toString()).toBe(body);
      expect(f).toMatchObject({ fileName: "note.pdf", contentType: "application/pdf" });
    }
    // the request carries its files for the reader too
    expect((await L().getRequest(T(), W.mgr.principal, r.id)).attachments).toHaveLength(1);
    expect((await L().listRequests(T(), W.hr, { employeeId: W.emp.empId })).items.find((x) => x.id === r.id)!.attachments).toHaveLength(1);
  });

  it("logs every opening by someone other than the person who filed it", async () => {
    const r = await file(W.emp, required, [pdf()]);
    const fid = r.attachments[0]!.id;
    const count = async () => (await ctx.admin.query(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND entity = 'leave_request_file' AND entity_id = $2`, [T(), fid])).rows[0].n;
    await L().downloadFile(T(), W.emp.principal, fid);
    expect(await count()).toBe(0);
    await L().downloadFile(T(), W.mgr.principal, fid);
    expect(await count()).toBe(1);
  });

  it("is invisible to a colleague with no right to read the request", async () => {
    const r = await file(W.emp, required, [pdf()]);
    await expect(L().downloadFile(T(), W.emp2.principal, r.attachments[0]!.id)).rejects.toMatchObject({ status: 404 });
    await expect(L().downloadFile(T(), W.emp.principal, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ status: 404 });
    await expect(L().downloadFile(T(), W.emp.principal, "not-an-id")).rejects.toMatchObject({ status: 404 });
  });

  it("cannot be changed or deleted afterwards, even by a database administrator", async () => {
    const r = await file(W.emp, required, [pdf()]);
    await expect(ctx.admin.query(`UPDATE leave_request_file SET original_name = 'x' WHERE request_id = $1`, [r.id])).rejects.toThrow(/append-only/);
    await expect(ctx.admin.query(`DELETE FROM leave_request_file WHERE request_id = $1`, [r.id])).rejects.toThrow(/append-only/);
  });

  it("a store that is down refuses the request, and no request is left behind", async () => {
    const before = (await L().listRequests(T(), W.emp.principal, { employeeId: W.emp.empId })).items.length;
    ctx.storage.failPuts = 1;
    await expect(file(W.emp, required, [pdf()])).rejects.toThrow();
    expect((await L().listRequests(T(), W.emp.principal, { employeeId: W.emp.empId })).items.length).toBe(before);
  });

  it("stays after the request is cancelled, so what the approver saw is still on record", async () => {
    const r = await file(W.emp, required, [pdf()]);
    await L().cancel(T(), W.emp.principal, r.id);
    expect((await L().downloadFile(T(), W.hr, r.attachments[0]!.id)).fileName).toBe("certificate.pdf");
  });
});

describe("required only when the leave is longer than N (D323)", () => {
  let sick: string;
  /** Monday to Wednesday of a different week each time: three working days. */
  const span = (days: number) => {
    for (;;) {
      const start = new Date(Date.UTC(2031, 0, 6 + 7 * next++)); // a Monday
      const end = new Date(start.getTime() + (days - 1) * 86_400_000);
      return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
    }
  };
  const fileFor = (typeId: string, days: number, attachments?: unknown) =>
    L().request(T(), W.emp.principal, { leaveTypeId: typeId, ...span(days), ...(attachments === undefined ? {} : { attachments }) });

  beforeAll(async () => {
    sick = (await L().createType(T(), W.hr, { code: "SLO", name: "Sick over two", dayCount: "working", attachment: "required", attachmentAfter: "2" })).id;
    await L().createPolicy(T(), W.hr, { leaveTypeId: sick, name: "slo", schedule: "front_loaded", daysPerPeriod: "40", accrueFrom: "2030-01-01" });
    await L().runDaily(T(), "2030-01-02");
  });

  it("needs no file up to the limit and a file above it, and the message says so", async () => {
    expect((await fileFor(sick, 1)).status).toBe("pending");
    expect((await fileFor(sick, 2)).status).toBe("pending"); // exactly 2 is not "more than 2"
    await expect(fileFor(sick, 3)).rejects.toMatchObject({ status: 422, code: "document_required", message: expect.stringContaining("over 2.00 days") });
    expect((await fileFor(sick, 3, [pdf()])).attachments).toHaveLength(1);
    // a file is still welcome below the limit
    expect((await fileFor(sick, 1, [pdf()])).attachments).toHaveLength(1);
  });

  it("is shown on the type and on the balance line, so the form can tell the person", async () => {
    expect((await L().listTypes(T(), W.hr)).items.find((t) => t["id"] === sick)).toMatchObject({ attachment: "required", attachmentAfter: "2.00" });
    expect((await L().balance(T(), W.emp.principal, W.emp.empId)).balances.find((b) => b.leaveTypeId === sick)).toMatchObject({ attachmentAfter: "2.00" });
  });

  it("can be set, changed and cleared any time; it only goes with a required attachment", async () => {
    const t = await L().createType(T(), W.hr, { code: "FLX", name: "Flexible limit", dayCount: "working" });
    await expect(L().updateType(T(), W.hr, t.id, { attachmentAfter: "2" })).rejects.toMatchObject({ status: 400 });
    await expect(L().createType(T(), W.hr, { code: "BAD", name: "Bad", dayCount: "working", attachment: "optional", attachmentAfter: "2" })).rejects.toMatchObject({ status: 400 });
    expect(await L().updateType(T(), W.hr, t.id, { attachment: "required", attachmentAfter: "3" })).toMatchObject({ attachmentAfter: "3.00" });
    expect(await L().updateType(T(), W.hr, t.id, { attachmentAfter: "5" })).toMatchObject({ attachmentAfter: "5.00" });
    expect(await L().updateType(T(), W.hr, t.id, { attachmentAfter: null })).toMatchObject({ attachment: "required", attachmentAfter: null });
    await L().updateType(T(), W.hr, t.id, { attachmentAfter: "4" });
    // leaving "required" drops the limit with it
    expect(await L().updateType(T(), W.hr, t.id, { attachment: "optional" })).toMatchObject({ attachment: "optional", attachmentAfter: null });
    await expect(L().updateType(T(), W.hr, t.id, { attachment: "required", attachmentAfter: "0" })).rejects.toMatchObject({ status: 400 });
  });

  it("is converted with the type when it is switched between days and hours", async () => {
    const t = await L().createType(T(), W.hr, { code: "CNV", name: "Converted", dayCount: "working", attachment: "required", attachmentAfter: "2" });
    await L().changeUnit(T(), W.hr, t.id, { unit: "hours", hoursPerDay: "8", reason: "test" });
    expect((await L().listTypes(T(), W.hr)).items.find((x) => x["id"] === t.id)).toMatchObject({ unit: "hours", attachmentAfter: "16.00" });
  });
});

describe("erasing a person", () => {
  it("blanks the file's name, marks it removed and queues the stored file for removal, while nothing else about it can change", async () => {
    const leaver = await W.person("employee", { managerEmployeeId: W.mgr.empId, dateHired: "2005-01-01", birthDate: "1980-03-04", lastName: "Leave-leaver" });
    await L().runDaily(T(), "2030-01-02");
    const r = await file(leaver, required, [pdf("%PDF-1.4\nmedical (test)\n", "medical.pdf")]);
    const [f] = (await ctx.admin.query(`SELECT id, storage_key FROM leave_request_file WHERE request_id = $1`, [r.id])).rows;
    await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [leaver.empId]);
    const emp = (await ctx.admin.query(`SELECT employee_no FROM employee WHERE id = $1`, [leaver.empId])).rows[0];
    const req = await ctx.services.privacy.requests.create(T(), W.S.owner.principal, { employeeId: leaver.empId, requestType: "erasure", channel: "email", details: "Please erase my data (test)" });
    await ctx.services.privacy.requests.verifyIdentity(T(), W.S.owner.principal, req.id, { note: "Verified in person (test)" });
    await ctx.services.privacy.requests.erase(T(), W.S.owner.principal, req.id, { confirmEmployeeNo: emp.employee_no });

    const [after] = (await ctx.admin.query(`SELECT original_name, deleted_at FROM leave_request_file WHERE id = $1`, [f.id])).rows;
    expect(after.original_name).toBe("[erased]");
    expect(after.deleted_at).not.toBeNull();
    expect((await ctx.admin.query(`SELECT 1 FROM stored_file_removal WHERE file_kind = 'leave_file' AND source_id = $1`, [f.id])).rows).toHaveLength(1);
    // the erased file no longer shows on the request or opens
    expect((await L().getRequest(T(), W.hr, r.id)).attachments).toEqual([]);
    await expect(L().downloadFile(T(), W.hr, f.id)).rejects.toMatchObject({ status: 404 });
    // and the row still cannot be edited or deleted by anything else
    await expect(ctx.admin.query(`UPDATE leave_request_file SET size_bytes = 1 WHERE id = $1`, [f.id])).rejects.toThrow(/append-only/);
    await expect(ctx.admin.query(`DELETE FROM leave_request_file WHERE id = $1`, [f.id])).rejects.toThrow(/append-only/);
  });
});
