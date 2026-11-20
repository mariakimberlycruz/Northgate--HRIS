import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { pdfText, printed } from "./pdf-text";
import { unlockPdf } from "@northgate/platform-pdf";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// D180 to D182: company-defined pay items (recurring and one-off) flowing through a pay run and its recompute check; the payslip, report
// and certificate PDFs drawn from each company's document settings (letterhead, logo, layout); and certificates of employment from
// request to download. Made-up company, people and amounts only; no statutory figures are asserted.
let ctx: TestContext;
let W: PayrollWorld;
let runId: string;
let ids: Record<string, string> = {};
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const LOGO = readFileSync(fileURLToPath(new URL("../../apps/web/public/icon-192.png", import.meta.url))).toString("base64");

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "docs");
  const item = async (code: string, name: string, kind: "earning" | "deduction", over: Record<string, unknown> = {}) =>
    (await P().createComponent(T(), W.owner, { code, name, kind, source: "item", sortOrder: 50, ...over })).id;
  ids = {
    transpo: await item("TRANSPO", "Transportation allowance", "earning", { taxable: false }),
    commission: await item("COMMISSION", "Sales commission", "earning", { taxable: true }),
    canteen: await item("CANTEEN", "Canteen", "deduction"),
    hmo: await item("HMOSHARE", "HMO share", "deduction", { preTax: true }),
    advance: await item("CASHADV", "Cash advance", "deduction"),
  };
});
afterAll(() => ctx.close());

describe("pay items the company defines (D181)", () => {
  it("a pay item is an earning or a deduction, with no rule; only payroll managers create one", async () => {
    await expect(P().createComponent(T(), W.owner, { code: "BADTAX", name: "x", kind: "tax", source: "item" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createComponent(T(), W.owner, { code: "BADRULE", name: "x", kind: "earning", source: "item", ruleKey: "policy.x" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createComponent(T(), W.emp.principal, { code: "MINE", name: "x", kind: "earning", source: "item" })).rejects.toMatchObject({ status: 403 });
  });

  it("recurring items are given per person by the payroll officer, not by others, and never edited in place", async () => {
    await P().createPayItem(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.transpo!, amount: "1000", startDate: "2025-01-01", note: "test" });
    await P().createPayItem(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.canteen!, amount: "250", startDate: "2025-01-01" });
    await P().createPayItem(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.hmo!, amount: "300", startDate: "2025-01-01" });
    // starts after this period: not in the March run
    await P().createPayItem(T(), W.officer, { employeeId: W.emp2.empId, componentId: ids.transpo!, amount: "800", startDate: "2025-04-01" });
    await expect(P().createPayItem(T(), W.emp.principal, { employeeId: W.emp.empId, componentId: ids.transpo!, amount: "9999", startDate: "2025-01-01" })).rejects.toMatchObject({ status: 403 });
    const rice = (await q(`SELECT id FROM pay_component WHERE tenant_id = $1 AND source <> 'item' LIMIT 1`, [T()]))[0].id as string;
    await expect(P().createPayItem(T(), W.officer, { employeeId: W.emp.empId, componentId: rice, amount: "1", startDate: "2025-01-01" })).rejects.toMatchObject({ status: 400, code: "not_a_pay_item" });
    await expect(P().createPayItem(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.canteen!, amount: "0", startDate: "2025-01-01" })).rejects.toMatchObject({ status: 400 });
    const [row] = await q(`SELECT id FROM employee_pay_item WHERE tenant_id = $1 AND component_id = $2`, [T(), ids.canteen]);
    await expect(ctx.admin.query(`UPDATE employee_pay_item SET amount = 1 WHERE id = $1`, [row.id])).rejects.toThrow(/not edited in place/);
    const list = (await P().listPayItems(T(), W.officer, { employeeId: W.emp.empId })).items;
    expect(list.map((i) => i.componentCode).sort()).toEqual(["CANTEEN", "HMOSHARE", "TRANSPO"]);
  });

  it("one-off payments name their pay item: the amount is positive and the item decides paid or deducted", async () => {
    const bonus = await P().createAdjustment(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.commission!, amount: "700", effectiveDate: "2025-03-10", reason: "March sales (test)" });
    expect(bonus).toMatchObject({ description: "Sales commission", amount: "700.00", taxable: true, componentId: ids.commission });
    const adv = await P().createAdjustment(T(), W.officer, { employeeId: W.emp2.empId, componentId: ids.advance!, amount: "200", effectiveDate: "2025-03-10", reason: "Advance (test)" });
    expect(adv.amount).toBe("-200.00");
    await expect(P().createAdjustment(T(), W.officer, { employeeId: W.emp.empId, componentId: ids.commission!, amount: "-5", reason: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createAdjustment(T(), W.officer, { employeeId: W.emp.empId, amount: "5", reason: "x" })).rejects.toMatchObject({ status: 400 });
  });

  it("the run shows each item on its own line, pre-tax items reduce taxable income, and the totals add up", async () => {
    runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
    await P().compute(T(), W.officer, runId, {});
    const lines = await q(`SELECT component_code, kind, amount::text AS amount, taxable, pre_tax, ref_type FROM payroll_line WHERE run_id = $1 AND employee_id = $2 ORDER BY seq`, [runId, W.emp.empId]);
    const by = (c: string) => lines.find((l) => l.component_code === c);
    expect(by("TRANSPO")).toMatchObject({ kind: "earning", amount: "1000.0000", taxable: false, ref_type: "employee_pay_item" });
    expect(by("COMMISSION")).toMatchObject({ kind: "adjustment", amount: "700.0000", taxable: true, ref_type: "payroll_adjustment" });
    expect(by("CANTEEN")).toMatchObject({ kind: "deduction", amount: "250.0000", pre_tax: false });
    expect(by("HMOSHARE")).toMatchObject({ kind: "deduction", amount: "300.0000", pre_tax: true });
    const emp2 = await q(`SELECT component_code, amount::text AS amount FROM payroll_line WHERE run_id = $1 AND employee_id = $2`, [runId, W.emp2.empId]);
    expect(emp2.find((l) => l.component_code === "TRANSPO")).toBeUndefined();
    expect(emp2.find((l) => l.component_code === "CASHADV")?.amount).toBe("-200.0000");
    const [re] = await q(`SELECT gross::numeric AS g, total_deductions::numeric AS d, net::numeric AS n FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2`, [runId, W.emp.empId]);
    expect(Number(re.g) - Number(re.d)).toBeCloseTo(Number(re.n), 2);
  });

  it("a locked run still recomputes exactly after an item is stopped later", async () => {
    await P().review(T(), W.officer, runId, {});
    await P().approve(T(), W.approver, runId);
    await P().lock(T(), W.approver, runId);
    const transpo = (await P().listPayItems(T(), W.officer, { employeeId: W.emp.empId })).items.find((i) => i.componentCode === "TRANSPO")!;
    const stopped = await P().stopPayItem(T(), W.officer, transpo.id, { stopFrom: "2025-03-01" });
    expect(stopped.stoppedFrom).toBe("2025-03-01");
    await expect(P().stopPayItem(T(), W.officer, transpo.id, { stopFrom: "2025-04-01" })).rejects.toMatchObject({ status: 409 });
    expect(await P().verifyLocked(T(), W.officer, runId)).toMatchObject({ matched: 3, mismatches: [] });
  });
});

describe("document settings and the payslip (D180)", () => {
  it("only document managers change the settings; payroll staff may read them", async () => {
    await expect(ctx.services.documentSettings.update(T(), W.emp.principal, { legalName: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.documentSettings.update(T(), W.officer, { legalName: "x" })).rejects.toMatchObject({ status: 403 });
    expect((await ctx.services.documentSettings.get(T(), W.officer)).payslip.title).toBe("Payslip");
    await expect(ctx.services.documentSettings.get(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
    const s = await ctx.services.documentSettings.update(T(), W.hr, { legalName: "Docs Test Corporation", address: "1 Test Street", registrationLine: "TIN 000 (test)", primaryColor: "#0f7b6c", signatoryName: "Test Signatory", signatoryTitle: "HR Manager" });
    expect(s).toMatchObject({ legalName: "Docs Test Corporation", primaryColor: "#0F7B6C", logo: null });
    await expect(ctx.services.documentSettings.update(T(), W.hr, { coe: { body: "Hello {{password}}" } })).rejects.toMatchObject({ status: 400 });
  });

  it("takes a PNG or JPEG logo and refuses anything else", async () => {
    await expect(ctx.services.documentSettings.setLogo(T(), W.hr, { contentBase64: Buffer.from("<svg onload=alert(1)>").toString("base64") })).rejects.toMatchObject({ status: 400, code: "logo_type" });
    const s = await ctx.services.documentSettings.setLogo(T(), W.hr, { contentBase64: LOGO });
    expect(s.logo?.type).toBe("png");
    expect(s.logo?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("the payslip carries the letterhead, the logo and every pay item, and follows the payslip settings", async () => {
    await ctx.services.payrollOutputs.generatePayslips(T(), W.officer, runId);
    const mine = (await ctx.services.payrollOutputs.listOutputs(T(), W.officer, runId, { kind: "payslip" })).items.find((o) => o.employeeId === W.emp.empId)!;
    const [who] = await q(`SELECT employee_no || '-' || to_char(birth_date,'MMDD') AS pw FROM employee WHERE id = $1`, [W.emp.empId]);
    const bytes = Buffer.from(await unlockPdf((await ctx.services.payrollOutputs.download(T(), W.officer, mine.id)).bytes, who.pw));
    const text = pdfText(bytes);
    expect(bytes.toString("latin1")).toMatch(/\/Subtype \/Image/);
    for (const s of ["Docs Test Corporation", "Payslip", "Transportation allowance (test)", "Sales commission", "Canteen", "HMO share", "NET PAY"]) expect(text).toContain(s);
    expect(text).toMatch(/year to date/i);
    const [re] = await q(`SELECT net::text AS n FROM payroll_run_employee WHERE run_id = $1 AND employee_id = $2`, [runId, W.emp.empId]);
    expect(text).toContain(printed(re.n));

    const current = (await ctx.services.documentSettings.get(T(), W.hr)).payslip;
    await ctx.services.documentSettings.update(T(), W.hr, { payslip: { ...current, title: "Pay advice", layout: "compact", showYearToDate: false, note: "Questions? Ask payroll (test)." } });
    const again = await ctx.services.payrollOutputs.generatePayslips(T(), W.officer, runId);
    expect(again.generated).toBe(3); // the layout changed, so each payslip has a new version
    const latest = (await ctx.services.payrollOutputs.listOutputs(T(), W.officer, runId, { kind: "payslip" })).items.filter((o) => o.employeeId === W.emp.empId);
    const newest = latest.sort((a, b) => String(b.generatedAt).localeCompare(String(a.generatedAt)))[0]!;
    const text2 = pdfText(await unlockPdf((await ctx.services.payrollOutputs.download(T(), W.officer, newest.id)).bytes, who.pw));
    expect(text2).toContain("Pay advice");
    expect(text2).toContain("Questions? Ask payroll (test).");
    expect(text2).not.toMatch(/year to date/i);
    expect((await ctx.services.payrollOutputs.generatePayslips(T(), W.officer, runId)).unchanged).toBe(3);
  });

  it("previews any document with sample data and a draft that is not saved", async () => {
    for (const kind of ["payslip", "coe", "report"] as const) {
      const pdf = await ctx.services.documentSettings.preview(T(), W.hr, { kind, draft: { legalName: "Draft Name Inc." } });
      expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdfText(pdf)).toContain("Draft Name Inc.");
    }
    expect((await ctx.services.documentSettings.get(T(), W.hr)).legalName).toBe("Docs Test Corporation");
    await expect(ctx.services.documentSettings.preview(T(), W.emp.principal, { kind: "payslip" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("certificates of employment (D182)", () => {
  let plain: string;
  let withSalary: string;

  it("an employee asks for their own; HR sees the queue; others cannot", async () => {
    plain = (await ctx.services.coe.request(T(), W.emp.principal, { purpose: "a bank loan (test)" })).id;
    withSalary = (await ctx.services.coe.request(T(), W.emp.principal, { purpose: "a visa (test)", includeSalary: true })).id;
    expect((await ctx.services.coe.listMine(T(), W.emp.principal)).items).toHaveLength(2);
    expect((await ctx.services.coe.listMine(T(), W.emp2.principal)).items).toHaveLength(0);
    expect((await ctx.services.coe.list(T(), W.hr, { status: "pending" })).items.map((x) => x.id).sort()).toEqual([plain, withSalary].sort());
    await expect(ctx.services.coe.list(T(), W.emp.principal, {})).rejects.toMatchObject({ status: 403 });
    await expect(ctx.services.coe.issue(T(), W.emp.principal, plain, {})).rejects.toMatchObject({ status: 403 });
  });

  it("HR issues a plain certificate; it is drawn from what was frozen, and only the person and HR may download it", async () => {
    const issued = await ctx.services.coe.issue(T(), W.hr, plain, {});
    expect(issued.status).toBe("issued");
    expect(issued.referenceNo).toMatch(/^COE-\d{8}-[0-9A-F]{6}$/);
    const file = await ctx.services.coe.download(T(), W.emp.principal, plain);
    const text = pdfText(file.bytes);
    for (const s of ["Certificate of Employment", "TO WHOM IT MAY CONCERN", "EMPLOYEE NO.", "DATE HIRED", "LENGTH OF SERVICE", "Docs Test Corporation", "a bank loan (test)", "Test Signatory", issued.referenceNo!]) expect(text).toContain(s);
    await expect(ctx.services.coe.download(T(), W.emp2.principal, plain)).rejects.toMatchObject({ status: 404 });
    expect((await ctx.services.coe.download(T(), W.hr, plain)).fileName).toBe(`${issued.referenceNo}.pdf`);
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND entity = 'coe_request' AND entity_id = $2`, [T(), plain]))[0].n).toBe(2);
    await expect(ctx.services.coe.issue(T(), W.hr, plain, {})).rejects.toMatchObject({ status: 409 });
  });

  it("a stated salary needs an issuer allowed to see salaries; it is stored encrypted and every download reads it through the logged reader", async () => {
    await expect(ctx.services.coe.issue(T(), W.hr, withSalary, {})).rejects.toMatchObject({ status: 403 });
    expect((await ctx.services.coe.listMine(T(), W.emp.principal)).items.find((x) => x.id === withSalary)?.status).toBe("pending");
    await ctx.services.coe.issue(T(), W.officer, withSalary, {});
    const [row] = await q(`SELECT salary_enc, snapshot::text AS snap FROM coe_request WHERE id = $1`, [withSalary]);
    expect(row.salary_enc).not.toBeNull();
    expect(row.snap).not.toMatch(/26,?100/);
    const reads = async () => (await q(`SELECT count(*)::int AS n FROM access_log WHERE tenant_id = $1 AND 'salary' = ANY(fields) AND reason LIKE 'download of certificate%'`, [T()]))[0].n as number;
    const before = await reads();
    expect(pdfText((await ctx.services.coe.download(T(), W.emp.principal, withSalary)).bytes)).toContain("PHP 26,100.00");
    expect(await reads()).toBe(before + 1);
  });

  it("an employee may cancel a waiting request; declining needs a reason; nobody decides their own", async () => {
    const third = (await ctx.services.coe.request(T(), W.emp2.principal, { purpose: "school (test)" })).id;
    await expect(ctx.services.coe.reject(T(), W.hr, third, {})).rejects.toMatchObject({ status: 400 });
    expect((await ctx.services.coe.reject(T(), W.hr, third, { note: "Please use the HR portal form (test)" })).status).toBe("rejected");
    const fourth = (await ctx.services.coe.request(T(), W.emp2.principal, { purpose: "travel (test)" })).id;
    await expect(ctx.services.coe.cancel(T(), W.emp.principal, fourth)).rejects.toMatchObject({ status: 404 });
    expect((await ctx.services.coe.cancel(T(), W.emp2.principal, fourth)).status).toBe("cancelled");
    await expect(ctx.services.coe.download(T(), W.emp2.principal, fourth)).rejects.toMatchObject({ status: 409 });
  });

  it("the company can switch off salary on certificates", async () => {
    const coe = (await ctx.services.documentSettings.get(T(), W.hr)).coe;
    await ctx.services.documentSettings.update(T(), W.hr, { coe: { ...coe, allowSalary: false } });
    await expect(ctx.services.coe.request(T(), W.emp2.principal, { purpose: "x", includeSalary: true })).rejects.toMatchObject({ status: 409, code: "salary_not_allowed" });
  });
});
