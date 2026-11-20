import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";

// 201 file, Slice 3 (D269): who may open which category of document, and the log of every act on a document.
//   F201-20 category access is company data: by default identity and government/tax documents open to the owner, HR and payroll;
//           medical and discipline to the owner and HR only; managers, approvers, auditors and the DPO see no 201 document
//   F201-21 refusals: for every role without access and every sensitive category, a document is left out of the list, and get,
//           download link, new version and delete are refused; another company always gets 404
//   F201-22 the employee sees their own list and files, in every category
//   F201-23 only the owner changes category access; it takes effect at once and is audited
//   F201-24 every list, view, download, verification and delete is audited with identifiers and counts, never contents or titles
//   F201-25 HR deletes a document with a reason; it leaves the list and the checklist
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let tokB: string;
let empId: string;
let peerId: string;
const doc: Record<string, string> = {};

const ROLES = ["hr_admin", "payroll_officer", "payroll_approver", "manager", "auditor", "data_protection_officer", "employee", "peer"] as const;
const SECRET_TITLE = "Title-That-Must-Not-Be-Logged";
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const upload = async (code: string) => {
  const r = await ctx.http("POST", `/v1/employees/${empId}/documents`, {
    token: tok["hr_admin"]!,
    body: { docType: code, title: `${SECRET_TITLE} ${code}`, contentType: "application/pdf", filename: `${code}.pdf`, contentBase64: pdf(code).toString("base64") },
  });
  if (r.status !== 201) throw new Error(`${code} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
};
const listed = async (who: string) => {
  const r = await ctx.http("GET", `/v1/employees/${empId}/documents`, { token: tok[who]! });
  return r.status === 200 ? (r.body.documents as Array<Record<string, any>>).map((d) => d["docType"] as string) : r.status;
};
const link = (who: string, id: string, reason = "checking the file") => ctx.http("POST", `/v1/documents/${id}/download-link`, { token: tok[who]!, body: { reason } });

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201e", { seatLimit: 50 });
  B = await ctx.newTenant("f201f", { seatLimit: 10 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ROLES) {
    const u = await ctx.addUser(A, role === "peer" ? "employee" : role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
  tokB = (await ctx.signIn(B, B.owner)).accessToken;
  const mk = async (over: Record<string, unknown>) => (await ctx.http("POST", "/v1/employees", { token: tok["owner"]!, body: employeeInput(over) })).body.id as string;
  const mgr = await mk({ userId: uid["manager"] });
  empId = await mk({ userId: uid["employee"], managerEmployeeId: mgr });
  peerId = await mk({ userId: uid["peer"], managerEmployeeId: mgr });
  for (const code of ["contract", "id_copy", "sss_proof", "medical", "notice_to_explain", "final_pay_computation"]) doc[code] = await upload(code);
});
afterAll(() => ctx.close());

describe("F201-20 default category access", () => {
  it("is listed per category for the owner", async () => {
    const res = await ctx.http("GET", "/v1/file201/category-access", { token: tok["owner"]! });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const by = Object.fromEntries((res.body.categories as Array<{ category: string; roles: string[] }>).map((c) => [c.category, [...c.roles].sort()]));
    expect(by["medical"]).toEqual(["hr_admin", "owner"]);
    expect(by["discipline"]).toEqual(["hr_admin", "owner"]);
    expect(by["identity"]).toEqual(["hr_admin", "owner", "payroll_officer"]);
    expect(by["government_tax"]).toEqual(["hr_admin", "owner", "payroll_officer"]);
    expect(by["separation"]).toEqual(["hr_admin", "owner", "payroll_officer"]);
    expect(by["hiring"]).toEqual(["hr_admin", "owner"]);
  });

  it("HR and the owner see every category; payroll sees identity, government/tax and separation only", async () => {
    expect([...((await listed("hr_admin")) as string[])].sort()).toEqual(["contract", "final_pay_computation", "id_copy", "medical", "notice_to_explain", "sss_proof"]);
    expect([...((await listed("owner")) as string[])].sort()).toHaveLength(6);
    expect([...((await listed("payroll_officer")) as string[])].sort()).toEqual(["final_pay_computation", "id_copy", "sss_proof"]);
  });
});

describe("F201-21 refusals", () => {
  it("roles with no category see no list at all", async () => {
    for (const role of ["payroll_approver", "manager", "auditor", "data_protection_officer", "peer"]) expect(await listed(role), role).toBe(403);
  });

  it("every role without access is refused get, link, new version and delete, for every sensitive category", async () => {
    const access: Record<string, string[]> = { payroll_officer: ["id_copy", "sss_proof", "final_pay_computation"] };
    for (const role of ["payroll_officer", "payroll_approver", "manager", "auditor", "data_protection_officer", "peer"]) {
      for (const code of ["id_copy", "sss_proof", "medical", "notice_to_explain", "contract"]) {
        const allowed = (access[role] ?? []).includes(code);
        const get = await ctx.http("GET", `/v1/documents/${doc[code]}`, { token: tok[role]! });
        expect(get.status, `${role} get ${code}`).toBe(allowed ? 200 : 403);
        expect((await link(role, doc[code]!)).status, `${role} link ${code}`).toBe(allowed ? 200 : 403);
        const ver = await ctx.http("POST", `/v1/documents/${doc[code]}/versions`, { token: tok[role]!, body: { contentType: "application/pdf", filename: "x.pdf", contentBase64: pdf("v").toString("base64") } });
        expect(ver.status, `${role} version ${code}`).toBe(403);
        expect((await ctx.http("DELETE", `/v1/documents/${doc[code]}`, { token: tok[role]!, body: { reason: "x" } })).status, `${role} delete ${code}`).toBe(403);
      }
    }
  });

  it("another company gets 404 on every document", async () => {
    for (const code of Object.keys(doc)) {
      expect((await ctx.http("GET", `/v1/documents/${doc[code]}`, { token: tokB })).status).toBe(404);
      expect((await ctx.http("POST", `/v1/documents/${doc[code]}/download-link`, { token: tokB, body: { reason: "x" } })).status).toBe(404);
      expect((await ctx.http("DELETE", `/v1/documents/${doc[code]}`, { token: tokB, body: { reason: "x" } })).status).toBe(404);
    }
  });
});

describe("F201-22 the employee's own file", () => {
  it("lists and opens every one of their own documents, and nobody else's", async () => {
    expect([...((await listed("employee")) as string[])].sort()).toHaveLength(6);
    for (const code of ["medical", "notice_to_explain", "sss_proof"]) expect((await link("employee", doc[code]!)).status, code).toBe(200);
    expect((await ctx.http("GET", `/v1/employees/${peerId}/documents`, { token: tok["employee"]! })).status).toBe(403);
  });
});

describe("F201-23 changing category access", () => {
  it("only the owner changes it; the change applies at once and is audited", async () => {
    const body = { category: "employment", roles: ["owner", "hr_admin", "auditor"] };
    for (const role of ["hr_admin", "payroll_officer", "auditor", "employee"]) expect((await ctx.http("PUT", "/v1/file201/category-access", { token: tok[role]!, body })).status, role).toBe(403);
    expect((await ctx.http("PUT", "/v1/file201/category-access", { token: tok["owner"]!, body: { category: "gossip", roles: [] } })).status).toBe(400);
    expect((await ctx.http("PUT", "/v1/file201/category-access", { token: tok["owner"]!, body: { category: "medical", roles: ["no_such_role"] } })).status).toBe(400);
    const empDoc = await upload("handbook_acknowledgement");
    expect((await ctx.http("PUT", "/v1/file201/category-access", { token: tok["owner"]!, body })).status).toBe(200);
    expect(await listed("auditor")).toEqual(["handbook_acknowledgement"]);
    expect((await link("auditor", empDoc)).status).toBe(200);
    expect((await link("auditor", doc["medical"]!)).status).toBe(403);
    const audit = (await ctx.admin.query(`SELECT before, after FROM audit_log WHERE tenant_id=$1 AND action='file201.category_access' ORDER BY seq DESC LIMIT 1`, [A.tenantId])).rows[0];
    expect(audit.before).toMatchObject({ category: "employment", roles: ["hr_admin", "owner"] });
    expect(audit.after).toMatchObject({ category: "employment", roles: ["auditor", "hr_admin", "owner"] });
  });
});

describe("F201-24 the log", () => {
  it("records list, view, download link, open and verification with identifiers only", async () => {
    // seq runs per company and month; the log's own insertion order (id) of this company's rows is what is compared
    const before = new Set((await ctx.admin.query(`SELECT id FROM audit_log WHERE tenant_id=$1`, [A.tenantId])).rows.map((r) => r.id));
    await listed("hr_admin");
    await ctx.http("GET", `/v1/documents/${doc["medical"]}`, { token: tok["hr_admin"]! });
    const l = await link("hr_admin", doc["medical"]!, "fit-to-work review");
    expect((await ctx.http("GET", l.body.url)).status).toBe(200);
    await ctx.http("POST", `/v1/documents/${doc["medical"]}/verify`, { token: tok["hr_admin"]!, body: {} });
    const rows = (await ctx.admin.query(`SELECT id, action, entity_id, before, after, reason FROM audit_log WHERE tenant_id=$1 ORDER BY chain_month, seq`, [A.tenantId])).rows.filter((r) => !before.has(r.id));
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["document.list", "document.view", "document.download_link", "document.verify"]));
    expect(rows.find((r) => r.action === "document.list")!.after).toMatchObject({ employeeId: empId, count: 7 }); // the six above + the handbook acknowledgement from F201-23
    expect(rows.find((r) => r.action === "document.view")!.after).toMatchObject({ employeeId: empId, docType: "medical" });
    expect(rows.find((r) => r.action === "document.download_link")!.reason).toBe("fit-to-work review");
    expect(JSON.stringify(rows)).not.toContain(SECRET_TITLE);
    const read = (await ctx.admin.query(`SELECT reason, fields FROM access_log WHERE tenant_id=$1 AND entity='document' AND entity_id=$2 ORDER BY occurred_at DESC LIMIT 1`, [A.tenantId, doc["medical"]])).rows[0];
    expect(read.reason).toBe("fit-to-work review");
  });
});

describe("F201-25 deleting a document", () => {
  it("needs a reason; HR only; it leaves the list and the checklist and is audited", async () => {
    expect((await ctx.http("DELETE", `/v1/documents/${doc["contract"]}`, { token: tok["employee"]!, body: { reason: "mine" } })).status).toBe(403);
    expect((await ctx.http("DELETE", `/v1/documents/${doc["contract"]}`, { token: tok["hr_admin"]!, body: {} })).status).toBe(400);
    const del = await ctx.http("DELETE", `/v1/documents/${doc["contract"]}`, { token: tok["hr_admin"]!, body: { reason: "uploaded to the wrong person" } });
    expect(del.status).toBe(204);
    expect(await listed("hr_admin")).not.toContain("contract");
    const item = ((await ctx.http("GET", `/v1/employees/${empId}/file201`, { token: tok["hr_admin"]! })).body.items as Array<Record<string, any>>).find((i) => i["code"] === "contract");
    expect(item).toMatchObject({ status: "missing" });
    expect((await ctx.http("GET", `/v1/documents/${doc["contract"]}`, { token: tok["hr_admin"]! })).status).toBe(404);
    const audit = (await ctx.admin.query(`SELECT after, reason FROM audit_log WHERE tenant_id=$1 AND action='document.delete' AND entity_id=$2`, [A.tenantId, doc["contract"]])).rows[0];
    expect(audit).toMatchObject({ reason: "uploaded to the wrong person" });
    expect(audit.after).toMatchObject({ employeeId: empId, docType: "contract" });
  });
});
