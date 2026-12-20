import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";
import { fakeBody, fakeManifest, platformSetup } from "./rules-helpers";

// D336: on a deployment in the client's own cloud the operator switches CLIENT_RULE_SIGNOFF on, and the company's payroll head (role
// payroll_rule_signoff) signs off each statutory rule against the official issuance. Off (the shared service), only the vendor's
// payroll specialist can. Synthetic pack data only.
const setup = async (ctx: TestContext, label: string) => {
  const P = await platformSetup(ctx);
  const T = await ctx.newTenant(label);
  // a third synthetic rule cites a document path, so the uploaded-source rule (D337) applies to it
  const m = fakeManifest() as { rules: unknown[] };
  m.rules.push({ key: "ph.test_cited", ruleType: "other", name: "Synthetic rule citing a document (test data)", versions: [{ effectiveFrom: "2025-01-01", sourceRef: "inputs/test/circular-1.pdf | Sec. 1 table (test) | effective 2025-01-01", body: fakeBody() }] });
  await ctx.services.countryPacks.install(T.tenantId, P.admin1.principal, m);
  await ctx.services.countryPacks.publish(T.tenantId, P.admin2.principal, "ph", "v1");
  const signoff = await ctx.addUser(T, "payroll_rule_signoff");
  const principal = await ctx.services.access.loadPrincipal(T.tenantId, signoff.userId);
  const [v] = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id = $1 AND s.key = 'ph.test_contribution'`, [T.tenantId])).rows;
  return { P, T, principal, versionId: v.id as string };
};

describe("client sign-off switched on", () => {
  let ctx: TestContext;
  let T: TestTenant;
  let S: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    ctx = await createTestContext({ clientRuleSignoff: true });
    S = await setup(ctx, "signon");
    T = S.T;
  });
  afterAll(() => ctx.close());

  it("the company's payroll head signs off a statutory rule, with a note, and the audit says it was the client", async () => {
    await expect(ctx.services.rules.verify(T.tenantId, S.principal, S.versionId, {})).rejects.toMatchObject({ status: 400 }); // a note is required
    const v = await ctx.services.rules.verify(T.tenantId, S.principal, S.versionId, { note: "Checked against the circular's table, rows 1 to 3 (test)" });
    expect(v.verification).toBe("verified");
    const [a] = (await ctx.admin.query(`SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'rule_version.verify' ORDER BY occurred_at DESC LIMIT 1`, [T.tenantId])).rows;
    expect(a.after).toMatchObject({ key: "ph.test_contribution", by: "client_signoff" });
  });

  it("nobody else in the company can: not the owner, not payroll", async () => {
    const owner = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.admin.query(`SELECT id FROM app_user WHERE tenant_id = $1 AND lower(email) = lower($2)`, [T.tenantId, T.owner.email])).rows[0].id);
    const officer = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.addUser(T, "payroll_officer")).userId);
    const [other] = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id = $1 AND s.key = 'ph.test_multiplier'`, [T.tenantId])).rows;
    for (const p of [owner, officer]) await expect(ctx.services.rules.verify(T.tenantId, p, other.id, { note: "should be refused (test)" })).rejects.toMatchObject({ status: 403 });
  });

  it("the sign-off list shows each statutory version with its source and state, and says the role may sign off", async () => {
    const r = await ctx.services.rules.signoffList(T.tenantId, S.principal);
    expect(r).toMatchObject({ enabled: true, canSignOff: true });
    expect(r.versions.map((v) => v["key"]).sort()).toEqual(["ph.test_cited", "ph.test_contribution", "ph.test_multiplier"]);
    expect(r.versions.find((v) => v["key"] === "ph.test_contribution")).toMatchObject({ verification: "verified", sourceRef: expect.stringContaining("SYNTHETIC") });
    const employee = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.addUser(T, "employee")).userId);
    await expect(ctx.services.rules.signoffList(T.tenantId, employee)).rejects.toMatchObject({ status: 403 });
  });

  it("D337: a rule that cites a document can be signed off only once that document is uploaded; the upload covers the path and can be opened", async () => {
    const [cited] = (await ctx.admin.query(`SELECT v.id FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id WHERE v.tenant_id = $1 AND s.key = 'ph.test_cited'`, [T.tenantId])).rows;
    await expect(ctx.services.rules.verify(T.tenantId, S.principal, cited.id, { note: "checked (test)" })).rejects.toMatchObject({ status: 409, code: "source_missing", details: { missing: ["test/circular-1.pdf"] } });
    const pdf = Buffer.from("%PDF-1.4\n% synthetic test document, not an official issuance\n%%EOF\n");
    const up = (who = S.principal, path = "inputs/test/circular-1.pdf", bytes = pdf) => ctx.services.ruleSources.upload(T.tenantId, who, { path, filename: "Circular 1.pdf", contentType: "application/pdf", contentBase64: bytes.toString("base64") });
    await expect(up(S.principal, "test/not-cited.pdf")).rejects.toMatchObject({ status: 404, code: "source_not_cited" });
    const employee = await ctx.services.access.loadPrincipal(T.tenantId, (await ctx.addUser(T, "employee")).userId);
    await expect(up(employee)).rejects.toMatchObject({ status: 403 });
    await expect(up(S.principal, "inputs/test/circular-1.pdf", Buffer.from("not a pdf"))).rejects.toMatchObject({ status: 400 });
    const first = await up();
    expect(first).toMatchObject({ citedPath: "test/circular-1.pdf", sizeBytes: pdf.length });
    const second = await up(S.principal, "test/circular-1.pdf", Buffer.concat([pdf, Buffer.from("% second copy\n")]));
    expect((await ctx.services.ruleSources.list(T.tenantId, S.principal)).items.map((d) => d.id)).toEqual([second.id]);
    const list = await ctx.services.rules.signoffList(T.tenantId, S.principal);
    expect(list.canUpload).toBe(true);
    expect(list.versions.find((v) => v["key"] === "ph.test_cited")!["sources"]).toEqual([{ path: "test/circular-1.pdf", document: expect.objectContaining({ id: second.id }) }]);
    const f = await ctx.services.ruleSources.download(T.tenantId, S.principal, first.id);
    expect(Buffer.from(f.bytes).equals(pdf)).toBe(true);
    const v = await ctx.services.rules.verify(T.tenantId, S.principal, cited.id, { note: "Checked against the uploaded circular, Sec. 1 table (test)" });
    expect(v.verification).toBe("verified");
    const audit = (await ctx.admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'rule_source_document.upload'`, [T.tenantId])).rows[0].n;
    expect(audit).toBe(2);
  });

  it("only the owner can give the role", async () => {
    const { OWNER_ONLY_ROLES } = await import("@northgate/platform-identity");
    expect(OWNER_ONLY_ROLES.has("payroll_rule_signoff")).toBe(true);
  });
});

describe("client sign-off switched off (the shared service)", () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it("the same role is refused, and the vendor's specialist still verifies", async () => {
    const S = await setup(ctx, "signoff");
    await expect(ctx.services.rules.verify(S.T.tenantId, S.principal, S.versionId, { note: "should be refused (test)" })).rejects.toMatchObject({ status: 403 });
    expect(await ctx.services.rules.signoffList(S.T.tenantId, S.principal)).toMatchObject({ enabled: false, canSignOff: false });
    const v = await ctx.services.rules.verify(S.T.tenantId, S.P.specialist.principal, S.versionId, { note: "Checked by the vendor's specialist (test)" });
    expect(v.verification).toBe("verified");
  });
});
