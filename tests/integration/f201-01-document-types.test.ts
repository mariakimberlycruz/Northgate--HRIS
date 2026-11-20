import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { employeeInput } from "./hr-helpers";

// 201 file, Slice 1 (decision D269): document types as company data, requirement rules, and uploads checked against the types.
//   F201-01 types are per-company rows with tenant_id and RLS; another company's types are never visible or usable
//   F201-02 every company starts with the Part A catalogue (42 types + "other"), each marked unconfirmed by counsel, retention blank
//   F201-03 HR and the owner can add, edit and deactivate types; every change is audited with identifiers only
//   F201-04 every other role is refused when changing types or rules; anyone signed in can read the active list
//   F201-05 requirement rules by company, employment type and position; the most specific rule wins, "required" wins a tie
//   F201-06 uploads accept the company's active type codes and refuse unknown, inactive or another company's codes
//   F201-07 who may see an employee's requirement list: HR and the employee themself; not their manager or other staff
// Fake data only.
let ctx: TestContext;
let A: TestTenant;
let B: TestTenant;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
let tokB: string;
let empId: string;
let otherEmpId: string;
let companyId: string;
let posNurse: string;
let posClerk: string;
let posB: string;

const ROLES = ["hr_admin", "payroll_officer", "payroll_approver", "manager", "employee", "auditor", "data_protection_officer"] as const;
const REFUSED = ["payroll_officer", "payroll_approver", "manager", "employee", "auditor", "data_protection_officer"] as const;

const pdf = () => Buffer.from(`%PDF-1.4\n% fake 201 document\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
const upload = (token: string, employeeId: string, docType: string) =>
  ctx.http("POST", `/v1/employees/${employeeId}/documents`, {
    token,
    body: { docType, title: "A fake document", contentType: "application/pdf", filename: "doc.pdf", contentBase64: pdf().toString("base64") },
  });
const types = async (token: string, q = "") => (await ctx.http("GET", `/v1/document-types${q}`, { token })).body.documentTypes as Array<Record<string, any>>;
const typeId = async (code: string) => (await types(tok["owner"]!, "?includeInactive=true")).find((t) => t["code"] === code)!["id"] as string;
const requirements = async (token: string, employeeId: string) => ctx.http("GET", `/v1/employees/${employeeId}/document-requirements`, { token });
const isRequired = async (code: string, employeeId = empId) =>
  ((await requirements(tok["hr_admin"]!, employeeId)).body.requirements as Array<Record<string, any>>).find((r) => r["code"] === code)!["required"] as boolean;

beforeAll(async () => {
  ctx = await createTestContext();
  A = await ctx.newTenant("f201a", { seatLimit: 50 });
  B = await ctx.newTenant("f201b", { seatLimit: 10 });
  tok["owner"] = (await ctx.signIn(A, A.owner)).accessToken;
  for (const role of ROLES) {
    const u = await ctx.addUser(A, role);
    uid[role] = u.userId;
    tok[role] = (await ctx.signIn(A, u)).accessToken;
  }
  tokB = (await ctx.signIn(B, B.owner)).accessToken;

  const org = async (token: string, kind: string, body: Record<string, unknown>) => (await ctx.http("POST", `/v1/org/${kind}`, { token, body })).body.id as string;
  posNurse = await org(tok["owner"]!, "positions", { code: "NURSE", title: "Company nurse" });
  posClerk = await org(tok["owner"]!, "positions", { code: "CLERK", title: "Clerk" });
  posB = await org(tokB, "positions", { code: "NURSE", title: "Nurse at B" });

  const mk = async (over: Record<string, unknown>) => {
    const r = await ctx.http("POST", "/v1/employees", { token: tok["hr_admin"]!, body: employeeInput(over) });
    if (r.status !== 201) throw new Error(`employee ${r.status} ${JSON.stringify(r.body)}`);
    return r.body as Record<string, any>;
  };
  const mgr = await mk({ userId: uid["manager"] });
  const emp = await mk({ userId: uid["employee"], managerEmployeeId: mgr["id"], positionId: posNurse, employmentType: "probationary" });
  empId = emp["id"];
  companyId = emp["companyId"];
  otherEmpId = (await mk({ userId: uid["payroll_officer"], positionId: posClerk, employmentType: "regular" }))["id"];
});
afterAll(() => ctx.close());

describe("F201-02 the starting catalogue", () => {
  it("gives every company Part A's 42 types plus 'other', all unconfirmed by counsel and with no retention period", async () => {
    const list = await types(tok["owner"]!);
    expect(list).toHaveLength(43);
    for (const t of list) expect(t).toMatchObject({ counselConfirmed: false, retentionMonths: null, active: true });
    const codes = list.map((t) => t["code"]);
    // the five codes documents were already filed under keep working
    expect(codes).toEqual(expect.arrayContaining(["contract", "id_copy", "certificate", "medical", "other"]));
    const by = (c: string) => list.find((t) => t["code"] === c)!;
    expect(by("contract")).toMatchObject({ category: "hiring", requiredLevel: "required", sensitive: false });
    expect(by("id_copy")).toMatchObject({ category: "identity", requiredLevel: "required", sensitive: true, hasExpiry: true });
    expect(by("medical")).toMatchObject({ category: "medical", sensitive: true });
    expect(by("notice_to_explain")).toMatchObject({ category: "discipline", requiredLevel: "if_applicable", sensitive: true });
    expect(by("professional_license")).toMatchObject({ category: "education", requiredLevel: "if_applicable", hasExpiry: true });
    expect(by("exit_interview")).toMatchObject({ category: "separation", requiredLevel: "optional" });
    // every category from Part A is used
    expect(new Set(list.map((t) => t["category"]))).toEqual(
      new Set(["hiring", "identity", "government_tax", "education", "medical", "family", "employment", "discipline", "separation", "other"]),
    );
    // Part A "Required" and "Required by company policy": hiring 4, identity 3, government 4, medical 1, family 1, employment 3
    expect(list.filter((t) => t["requiredLevel"] === "required")).toHaveLength(16);
  });

  it("gives another company its own copy", async () => {
    const a = await types(tok["owner"]!);
    const b = await types(tokB);
    expect(b).toHaveLength(43);
    expect(new Set(b.map((t) => t["id"])).size).toBe(43);
    for (const t of b) expect(a.map((x) => x["id"])).not.toContain(t["id"]);
  });
});

describe("F201-01 isolation", () => {
  it("each tenant's rows are only its own, at the database layer", async () => {
    const rows = await ctx.services.db.withTenant(A.tenantId, (tx) => tx.query(`SELECT tenant_id FROM document_type UNION ALL SELECT tenant_id FROM document_requirement_rule`));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r["tenant_id"]).toBe(A.tenantId);
  });

  it("another company's type or rule id is a 404, never a change", async () => {
    const bType = (await types(tokB))[0]!["id"];
    expect((await ctx.http("PATCH", `/v1/document-types/${bType}`, { token: tok["owner"]!, body: { name: "Hijacked" } })).status).toBe(404);
    const rule = await ctx.http("POST", "/v1/document-requirement-rules", { token: tokB, body: { documentTypeId: bType, positionId: posB, requirement: "required" } });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    expect((await ctx.http("DELETE", `/v1/document-requirement-rules/${rule.body.id}`, { token: tok["owner"]! })).status).toBe(404);
    expect((await types(tokB)).find((t) => t["id"] === bType)!["name"]).not.toBe("Hijacked");
  });

  it("a rule cannot point at another company's type or position", async () => {
    const bType = (await types(tokB))[0]!["id"];
    const own = await typeId("professional_license");
    expect((await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["owner"]!, body: { documentTypeId: bType, employmentType: "regular", requirement: "required" } })).status).toBe(404);
    expect((await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["owner"]!, body: { documentTypeId: own, positionId: posB, requirement: "required" } })).status).toBe(404);
  });
});

describe("F201-03 HR manages the catalogue", () => {
  it("adds a type, audited with identifiers only", async () => {
    const res = await ctx.http("POST", "/v1/document-types", {
      token: tok["hr_admin"]!,
      body: { code: "forklift_cert", name: "Forklift operator certificate", category: "education", requiredLevel: "if_applicable", hasExpiry: true, sensitive: false },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ code: "forklift_cert", counselConfirmed: false, active: true, retentionMonths: null });
    const audit = (await ctx.admin.query(`SELECT entity_id, after FROM audit_log WHERE tenant_id=$1 AND action='document_type.create' ORDER BY seq DESC LIMIT 1`, [A.tenantId])).rows[0];
    expect(audit.entity_id).toBe(res.body.id);
    expect(audit.after).toMatchObject({ code: "forklift_cert", category: "education" });
  });

  it("refuses a duplicate code, a bad category or level, and fields that are not editable", async () => {
    const post = (body: Record<string, unknown>) => ctx.http("POST", "/v1/document-types", { token: tok["hr_admin"]!, body: { code: "x_type", name: "X", category: "hiring", requiredLevel: "optional", ...body } });
    expect((await post({ code: "contract" })).status).toBe(409);
    expect((await post({ category: "gossip" })).status).toBe(400);
    expect((await post({ requiredLevel: "maybe" })).status).toBe(400);
    expect((await post({ code: "Has Spaces" })).status).toBe(400);
    expect((await post({ counselConfirmed: true })).status).toBe(400); // counsel's confirmation is not set here
    expect((await post({ retentionMonths: -1 })).status).toBe(400);
  });

  it("edits a type (name, level, flags, retention) but never its code", async () => {
    const id = await typeId("id_photo");
    const res = await ctx.http("PATCH", `/v1/document-types/${id}`, { token: tok["hr_admin"]!, body: { name: "2x2 ID photo", requiredLevel: "required", retentionMonths: 60 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ code: "id_photo", name: "2x2 ID photo", requiredLevel: "required", retentionMonths: 60 });
    expect((await ctx.http("PATCH", `/v1/document-types/${id}`, { token: tok["hr_admin"]!, body: { code: "renamed" } })).status).toBe(400);
    const audit = (await ctx.admin.query(`SELECT before, after FROM audit_log WHERE tenant_id=$1 AND action='document_type.update' AND entity_id=$2 ORDER BY seq DESC LIMIT 1`, [A.tenantId, id])).rows[0];
    expect(audit.before).toMatchObject({ requiredLevel: "optional" });
    expect(audit.after).toMatchObject({ requiredLevel: "required", retentionMonths: 60 });
  });

  it("deactivates a type: gone from the default list, kept with includeInactive", async () => {
    const id = await typeId("interview_assessment");
    expect((await ctx.http("PATCH", `/v1/document-types/${id}`, { token: tok["owner"]!, body: { active: false } })).status).toBe(200);
    expect((await types(tok["employee"]!)).map((t) => t["code"])).not.toContain("interview_assessment");
    expect((await types(tok["owner"]!, "?includeInactive=true")).find((t) => t["id"] === id)).toMatchObject({ active: false });
  });
});

describe("F201-04 refusals", () => {
  it("every other role is refused when adding or editing a type, or adding or removing a rule", async () => {
    const id = await typeId("job_description");
    const ruleRes = await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: id, employmentType: "casual", requirement: "not_required" } });
    expect(ruleRes.status).toBe(201);
    for (const role of REFUSED) {
      const t = tok[role]!;
      expect((await ctx.http("POST", "/v1/document-types", { token: t, body: { code: `r_${role}`, name: "x", category: "other", requiredLevel: "optional" } })).status, role).toBe(403);
      expect((await ctx.http("PATCH", `/v1/document-types/${id}`, { token: t, body: { name: "x" } })).status, role).toBe(403);
      expect((await ctx.http("POST", "/v1/document-requirement-rules", { token: t, body: { documentTypeId: id, employmentType: "regular", requirement: "required" } })).status, role).toBe(403);
      expect((await ctx.http("DELETE", `/v1/document-requirement-rules/${ruleRes.body.id}`, { token: t })).status, role).toBe(403);
      expect((await ctx.http("GET", "/v1/document-requirement-rules", { token: t })).status, role).toBe(403);
    }
    expect((await ctx.http("GET", "/v1/document-types")).status).toBe(401);
  });

  it("anyone signed in reads the active list (an employee needs it to upload)", async () => {
    for (const role of ROLES) expect((await types(tok[role]!)).length, role).toBeGreaterThan(30);
  });
});

describe("F201-05 requirement rules", () => {
  it("without rules, a type is required when its level is 'required'", async () => {
    expect(await isRequired("contract")).toBe(true);
    expect(await isRequired("professional_license")).toBe(false);
    const res = await requirements(tok["hr_admin"]!, empId);
    const lic = (res.body.requirements as Array<Record<string, any>>).find((r) => r["code"] === "professional_license");
    expect(lic).toMatchObject({ required: false, source: "default", category: "education" });
    // "other" and inactive types are not requirements at all
    const codes = (res.body.requirements as Array<Record<string, any>>).map((r) => r["code"]);
    expect(codes).not.toContain("other");
    expect(codes).not.toContain("interview_assessment");
  });

  it("a position rule makes a license required only for that position", async () => {
    const lic = await typeId("professional_license");
    const r = await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: lic, positionId: posNurse, requirement: "required" } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await isRequired("professional_license", empId)).toBe(true); // the nurse
    expect(await isRequired("professional_license", otherEmpId)).toBe(false); // the clerk
    const line = ((await requirements(tok["hr_admin"]!, empId)).body.requirements as Array<Record<string, any>>).find((x) => x["code"] === "professional_license");
    expect(line).toMatchObject({ required: true, source: "rule", ruleId: r.body.id });
  });

  it("the most specific rule wins, and 'required' wins a tie", async () => {
    const nbi = await typeId("nbi_clearance");
    const post = (body: Record<string, unknown>) => ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: nbi, ...body } });
    // company-wide: not required; for probationary staff in this company: required
    expect((await post({ companyId, requirement: "not_required" })).status).toBe(201);
    expect(await isRequired("nbi_clearance", empId)).toBe(false);
    expect(await isRequired("nbi_clearance", otherEmpId)).toBe(false);
    expect((await post({ companyId, employmentType: "probationary", requirement: "required" })).status).toBe(201);
    expect(await isRequired("nbi_clearance", empId)).toBe(true); // probationary
    expect(await isRequired("nbi_clearance", otherEmpId)).toBe(false); // regular

    // two rules of equal weight that disagree: required wins
    const tor = await typeId("diploma_tor");
    expect((await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: tor, employmentType: "regular", requirement: "required" } })).status).toBe(201);
    expect((await ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: tor, positionId: posClerk, requirement: "not_required" } })).status).toBe(201);
    expect(await isRequired("diploma_tor", otherEmpId)).toBe(true);
  });

  it("refuses a rule with no condition, a duplicate, a bad employment type, and removes one (audited)", async () => {
    const asset = await typeId("asset_issuance");
    const post = (body: Record<string, unknown>) => ctx.http("POST", "/v1/document-requirement-rules", { token: tok["hr_admin"]!, body: { documentTypeId: asset, requirement: "required", ...body } });
    expect((await post({})).status).toBe(400);
    expect((await post({ employmentType: "intern" })).status).toBe(400);
    const first = await post({ positionId: posClerk });
    expect(first.status).toBe(201);
    expect((await post({ positionId: posClerk })).status).toBe(409);
    expect(await isRequired("asset_issuance", otherEmpId)).toBe(true);
    expect((await ctx.http("DELETE", `/v1/document-requirement-rules/${first.body.id}`, { token: tok["hr_admin"]! })).status).toBe(204);
    expect(await isRequired("asset_issuance", otherEmpId)).toBe(false);
    const actions = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id=$1 AND entity_id=$2 ORDER BY seq`, [A.tenantId, first.body.id])).rows.map((r) => r.action);
    expect(actions).toEqual(["document_rule.create", "document_rule.delete"]);
  });

  it("lists the rules for HR, with the type's code", async () => {
    const res = await ctx.http("GET", "/v1/document-requirement-rules", { token: tok["hr_admin"]! });
    expect(res.status).toBe(200);
    expect(res.body.rules.length).toBeGreaterThanOrEqual(5);
    expect(res.body.rules.find((r: Record<string, any>) => r["positionId"] === posNurse)).toMatchObject({ documentTypeCode: "professional_license", requirement: "required" });
  });
});

describe("F201-06 uploads use the company's types", () => {
  it("accepts any active Part A code and a type HR added", async () => {
    for (const code of ["contract", "psa_birth_certificate", "forklift_cert"]) {
      const res = await upload(tok["hr_admin"]!, empId, code);
      expect(res.status, `${code} ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.docType).toBe(code);
    }
  });

  it("refuses an unknown code, an inactive type, and another company's own type", async () => {
    expect((await upload(tok["hr_admin"]!, empId, "no_such_type")).status).toBe(400);
    expect((await upload(tok["hr_admin"]!, empId, "interview_assessment")).status).toBe(400);
    const bOnly = await ctx.http("POST", "/v1/document-types", { token: tokB, body: { code: "b_only_type", name: "B only", category: "other", requiredLevel: "optional" } });
    expect(bOnly.status).toBe(201);
    expect((await upload(tok["hr_admin"]!, empId, "b_only_type")).status).toBe(400);
  });
});

describe("F201-07 who sees an employee's requirement list", () => {
  it("HR, the owner and the employee themself; not their manager, not other staff, not another company", async () => {
    expect((await requirements(tok["hr_admin"]!, empId)).status).toBe(200);
    expect((await requirements(tok["owner"]!, empId)).status).toBe(200);
    expect((await requirements(tok["employee"]!, empId)).status).toBe(200);
    for (const role of ["manager", "payroll_officer", "payroll_approver", "auditor"] as const) {
      expect([403, 404], role).toContain((await requirements(tok[role]!, empId)).status);
    }
    expect((await requirements(tokB, empId)).status).toBe(404);
  });
});
