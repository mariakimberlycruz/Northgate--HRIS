import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";
import { drain, newNotifier } from "./notification-helpers";

// Documents: upload with a virus scan, versioning, encryption at rest, signed 5-minute download links, expiry alerts.
let ctx: TestContext;
let T: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let empId: string;
let otherEmpId: string;

const MARKER = "TOP-SECRET-CONTRACT-TEXT-0042";
const pdf = (text = MARKER) => Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const upload = (who: string, employeeId: string, over: Record<string, unknown> = {}, content: Buffer = pdf()) =>
  ctx.http("POST", `/v1/employees/${employeeId}/documents`, {
    token: tok[who]!,
    body: { docType: "contract", title: "Employment contract", contentType: "application/pdf", filename: "contract.pdf", contentBase64: content.toString("base64"), ...over },
  });
const manilaDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(ctx.clock.now().getTime() + offsetDays * 86_400_000));

beforeAll(async () => {
  ctx = await createTestContext();
  T = await ctx.newTenant("docs", { seatLimit: 100 });
  for (const role of ["hr_admin", "manager", "employee"]) {
    const u = await ctx.addUser(T, role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(T, u)).accessToken;
  }
  const other = await ctx.addUser(T, "employee");
  uid["other"] = other.userId;
  tok["other"] = (await ctx.signIn(T, other)).accessToken;
  const mk = async (over: Record<string, unknown>) => (await ctx.http("POST", "/v1/employees", { token: tok["hr_admin"]!, body: employeeInput(over) })).body.id as string;
  const mgrEmp = await mk({ userId: uid["manager"] });
  empId = await mk({ userId: uid["employee"], managerEmployeeId: mgrEmp });
  otherEmpId = await mk({ userId: uid["other"] });
});
afterAll(() => ctx.close());

describe("upload", () => {
  it("stores the document encrypted, scans it first, and records its hash", async () => {
    const calls = ctx.scanner.calls;
    const content = pdf();
    const res = await upload("hr_admin", empId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ version: 1, docType: "contract", title: "Employment contract", scanStatus: "clean" });
    expect(ctx.scanner.calls).toBe(calls + 1);

    const row = (await ctx.admin.query(`SELECT storage_key, size_bytes, sha256, content_type FROM document_version WHERE document_id=$1`, [res.body.id])).rows[0];
    expect(row).toMatchObject({ size_bytes: content.length, sha256: createHash("sha256").update(content).digest("hex"), content_type: "application/pdf" });
    const stored = Buffer.from(await ctx.storage.get(row.storage_key));
    expect(stored.includes(Buffer.from(MARKER))).toBe(false); // ciphertext at rest
    expect(stored.includes(Buffer.from("%PDF"))).toBe(false);
    expect(row.storage_key).toContain(T.tenantId); // grouped by tenant
  });

  it("refuses malware, stores nothing, and says why", async () => {
    const objects = ctx.storage.objects.size;
    const docs = Number((await ctx.admin.query(`SELECT count(*) FROM document WHERE tenant_id=$1`, [T.tenantId])).rows[0].count);
    const res = await upload("hr_admin", empId, {}, pdf("EICAR-TEST payload"));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("malware_detected");
    expect(ctx.storage.objects.size).toBe(objects);
    expect(Number((await ctx.admin.query(`SELECT count(*) FROM document WHERE tenant_id=$1`, [T.tenantId])).rows[0].count)).toBe(docs);
    const audit = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id=$1 AND action='document.rejected_malware' ORDER BY seq DESC LIMIT 1`, [T.tenantId])).rows[0];
    expect(audit.after).toMatchObject({ signature: "Fake.Malware", employeeId: empId });
  });

  it("fails closed when the scanner is down: the upload is refused, not waved through", async () => {
    ctx.scanner.down = true;
    try {
      const objects = ctx.storage.objects.size;
      const res = await upload("hr_admin", empId);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("scan_unavailable");
      expect(ctx.storage.objects.size).toBe(objects);
    } finally {
      ctx.scanner.down = false;
    }
  });

  it("allows only expected file types, checks the content matches the declared type, and limits the size", async () => {
    expect((await upload("hr_admin", empId, { contentType: "application/x-msdownload", filename: "x.exe" })).body.code).toBe("unsupported_type");
    expect((await upload("hr_admin", empId, { contentType: "application/pdf" }, Buffer.from("MZ\x90\x00 this is not a pdf"))).body.code).toBe("content_mismatch");
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    expect((await upload("hr_admin", empId, { contentType: "image/png", filename: "id.png", docType: "id_copy", title: "ID" }, png)).status).toBe(201);
    const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(10 * 1024 * 1024)]);
    const res = await upload("hr_admin", empId, {}, big);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("too_large");
    expect((await upload("hr_admin", empId, { docType: "nonsense" })).status).toBe(400);
    expect((await upload("hr_admin", empId, { contentBase64: "!!!not base64!!!" })).status).toBe(400);
    expect((await upload("hr_admin", empId, { contentBase64: "" })).status).toBe(400);
  });

  it("is limited to people who manage employees", async () => {
    for (const who of ["manager", "employee", "other"]) expect((await upload(who, empId)).status, who).toBe(403);
  });
});

describe("versions", () => {
  it("a new version is added, the old one is kept untouched, and the list shows both", async () => {
    const first = await upload("hr_admin", empId, { title: "Handbook receipt" }, pdf("version one"));
    const docId = first.body.id as string;
    const v1Key = (await ctx.admin.query(`SELECT storage_key FROM document_version WHERE document_id=$1 AND version=1`, [docId])).rows[0].storage_key;
    const v1Bytes = Buffer.from(await ctx.storage.get(v1Key));

    const second = await ctx.http("POST", `/v1/documents/${docId}/versions`, {
      token: tok["hr_admin"]!,
      body: { contentType: "application/pdf", filename: "handbook-v2.pdf", contentBase64: pdf("version two").toString("base64") },
    });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ id: docId, version: 2 });
    expect(Buffer.from(await ctx.storage.get(v1Key)).equals(v1Bytes)).toBe(true);

    const doc = await ctx.http("GET", `/v1/documents/${docId}`, { token: tok["hr_admin"]! });
    expect(doc.body.currentVersion).toBe(2);
    expect(doc.body.versions.map((v: any) => v.version)).toEqual([1, 2]);
    const list = await ctx.http("GET", `/v1/employees/${empId}/documents`, { token: tok["hr_admin"]! });
    expect(list.body.documents.find((d: any) => d.id === docId)).toMatchObject({ currentVersion: 2, title: "Handbook receipt" });
  });

  it("versions of one document cannot be written twice, and only people who manage employees can add them", async () => {
    const docId = (await upload("hr_admin", empId)).body.id as string;
    expect((await ctx.http("POST", `/v1/documents/${docId}/versions`, { token: tok["employee"]!, body: { contentType: "application/pdf", filename: "x.pdf", contentBase64: pdf().toString("base64") } })).status).toBe(403);
    const keys = (await ctx.admin.query(`SELECT storage_key FROM document_version WHERE document_id=$1`, [docId])).rows.map((r) => r.storage_key);
    await expect(ctx.storage.put(keys[0], Buffer.from("overwrite"))).rejects.toThrow(/exists/i);
  });

  it("document version rows cannot be changed or removed", async () => {
    const docId = (await upload("hr_admin", empId)).body.id as string;
    await expect(ctx.services.db.withTenant(T.tenantId, (tx) => tx.query(`UPDATE document_version SET sha256='x' WHERE document_id=$1`, [docId]))).rejects.toThrow(/permission denied/i);
    await expect(ctx.admin.query(`UPDATE document_version SET sha256='x' WHERE document_id=$1`, [docId])).rejects.toThrow(/append-only/i);
  });
});

describe("download links", () => {
  async function doc(content = pdf()) {
    return (await upload("hr_admin", empId, { title: "Link test", filename: "../../etc/pass\r\nwd.pdf" }, content)).body.id as string;
  }
  const link = (who: string, docId: string, body: Record<string, unknown> = { reason: "HR review" }) =>
    ctx.http("POST", `/v1/documents/${docId}/download-link`, { token: tok[who]!, body });

  it("needs a reason; returns a link that expires in five minutes", async () => {
    const id = await doc();
    expect((await link("hr_admin", id, {})).status).toBe(400);
    const res = await link("hr_admin", id);
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^\/v1\/documents\/download\?token=/);
    expect(new Date(res.body.expiresAt).getTime() - ctx.clock.now().getTime()).toBe(5 * 60_000);
  });

  it("the link works without a bearer token, returns the decrypted file safely, and logs the read", async () => {
    const id = await doc();
    const res = await link("hr_admin", id, { reason: "Contract review for audit" });
    const file = await fetch(ctx.baseUrl + res.body.url);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(pdf())).toBe(true);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"\r\n\\/]*\.pdf"/);
    expect(file.headers.get("content-disposition")).not.toMatch(/\.\.|etc/);
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("cache-control")).toMatch(/no-store/);

    const rows = (await ctx.admin.query(`SELECT actor_user_id, actor_role, entity, entity_id, fields, reason FROM access_log WHERE tenant_id=$1 AND entity='document' AND entity_id=$2`, [T.tenantId, id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: uid["hr_admin"], actor_role: "hr_admin", fields: ["document"], reason: "Contract review for audit" });
    await fetch(ctx.baseUrl + res.body.url); // a second download is a second read
    expect((await ctx.admin.query(`SELECT 1 FROM access_log WHERE entity_id=$1`, [id])).rows).toHaveLength(2);
  });

  it("expires after five minutes, and a tampered link is refused", async () => {
    const id = await doc();
    const res = await link("hr_admin", id);
    // change a character well inside the signature (the last character of a base64url signature carries unused bits, so changing only it can leave the same bytes and a valid link)
    const at = res.body.url.length - 10;
    const tampered = res.body.url.slice(0, at) + (res.body.url[at] === "A" ? "B" : "A") + res.body.url.slice(at + 1);
    expect((await fetch(ctx.baseUrl + tampered)).status).toBe(401);
    expect((await fetch(ctx.baseUrl + "/v1/documents/download?token=garbage")).status).toBe(401);
    expect((await fetch(ctx.baseUrl + "/v1/documents/download")).status).toBe(400);
    ctx.clock.advance(5 * 60_000 + 1000);
    const late = await fetch(ctx.baseUrl + res.body.url);
    expect(late.status).toBe(401);
    expect((await late.json()).code).toBe("link_expired");
    ctx.clock.advance(-(5 * 60_000 + 1000));
  });

  it("serves the version asked for", async () => {
    const id = await doc(pdf("first version"));
    await ctx.http("POST", `/v1/documents/${id}/versions`, { token: tok["hr_admin"]!, body: { contentType: "application/pdf", filename: "v2.pdf", contentBase64: pdf("second version").toString("base64") } });
    const v1 = await link("hr_admin", id, { reason: "history", version: 1 });
    const v2 = await link("hr_admin", id, { reason: "current" });
    expect(Buffer.from(await (await fetch(ctx.baseUrl + v1.body.url)).arrayBuffer()).toString()).toContain("first version");
    expect(Buffer.from(await (await fetch(ctx.baseUrl + v2.body.url)).arrayBuffer()).toString()).toContain("second version");
    expect((await link("hr_admin", id, { reason: "x", version: 9 })).status).toBe(404);
  });

  it("an employee can read their own documents, and nobody else's; a manager cannot read a report's documents", async () => {
    const id = await doc();
    expect((await link("employee", id, { reason: "my copy" })).status).toBe(200);
    expect((await ctx.http("GET", `/v1/employees/${empId}/documents`, { token: tok["employee"]! })).status).toBe(200);
    expect((await link("other", id)).status).toBe(403);
    expect((await ctx.http("GET", `/v1/employees/${empId}/documents`, { token: tok["other"]! })).status).toBe(403);
    expect((await link("manager", id)).status).toBe(403);
    expect((await ctx.http("GET", `/v1/employees/${empId}/documents`, { token: tok["manager"]! })).status).toBe(403);
    expect((await ctx.http("GET", `/v1/documents/${id}`, { token: tok["other"]! })).status).toBe(403);
  });

  it("a link is a short-lived bearer link, and every use of it is logged", async () => {
    const id = await doc();
    const res = await link("hr_admin", id, { reason: "audit trail check" });
    const before = (await ctx.admin.query(`SELECT 1 FROM access_log WHERE entity_id=$1`, [id])).rows.length;
    await fetch(ctx.baseUrl + res.body.url);
    expect((await ctx.admin.query(`SELECT 1 FROM access_log WHERE entity_id=$1`, [id])).rows.length).toBe(before + 1);
  });
});

describe("expiry alerts", () => {
  it("raises each alert once: 30 days, 7 days, and on the day; and HR Admins are told in the notification centre", async () => {
    const notifier = newNotifier(ctx, T);
    const res = await upload("hr_admin", otherEmpId, { title: "Work permit", docType: "certificate", expiresOn: manilaDate(10) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.id as string;
    const count = async () => (await ctx.admin.query(`SELECT payload FROM outbox WHERE tenant_id=$1 AND topic='document.expiring' AND payload->>'documentId'=$2 ORDER BY created_at`, [T.tenantId, id])).rows.map((r) => r.payload);

    expect(await ctx.services.documents.sweepExpiry(T.tenantId)).toBeGreaterThanOrEqual(1);
    expect(await count()).toHaveLength(1);
    expect((await count())[0]).toMatchObject({ documentId: id, employeeId: otherEmpId, threshold: 30, daysLeft: 10 });
    await ctx.services.documents.sweepExpiry(T.tenantId);
    expect(await count()).toHaveLength(1); // once per threshold

    ctx.clock.advance(3 * 86_400_000); // 7 days left
    await ctx.services.documents.sweepExpiry(T.tenantId);
    expect((await count()).map((p) => p.threshold)).toEqual([30, 7]);
    ctx.clock.advance(7 * 86_400_000); // the day it expires
    await ctx.services.documents.sweepExpiry(T.tenantId);
    expect((await count()).map((p) => p.threshold)).toEqual([30, 7, 0]);
    ctx.clock.advance(-10 * 86_400_000);

    await drain(notifier.outbox);
    const hrNotices = await notifier.svc.list(T.tenantId, uid["hr_admin"]!, { limit: 200 });
    const notice = hrNotices.notifications.find((n) => n.templateKey === "document.expiring" && n.data["documentId"] === id);
    expect(notice).toBeDefined();
    expect(notice!.title).toMatch(/expir/i);
    expect(notice!.category).toBe("hr");
    expect((await notifier.svc.list(T.tenantId, uid["employee"]!, { limit: 200 })).notifications.some((n) => n.templateKey === "document.expiring")).toBe(false);
  });

  it("ignores documents with no expiry date and documents far from expiring", async () => {
    const before = Number((await ctx.admin.query(`SELECT count(*) FROM outbox WHERE tenant_id=$1 AND topic='document.expiring'`, [T.tenantId])).rows[0].count);
    await upload("hr_admin", otherEmpId, { title: "No expiry" });
    await upload("hr_admin", otherEmpId, { title: "Far away", expiresOn: manilaDate(400) });
    await ctx.services.documents.sweepExpiry(T.tenantId);
    expect(Number((await ctx.admin.query(`SELECT count(*) FROM outbox WHERE tenant_id=$1 AND topic='document.expiring'`, [T.tenantId])).rows[0].count)).toBe(before);
  });
});
