import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unlockPdf } from "@northgate/platform-pdf";
import { parseCsv } from "@northgate/platform-payroll";
import { createTestContext, type TestContext } from "./harness";
import { pdfText, printed } from "./pdf-text";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// Block 12: payslips, register, bank file, journal, remittance and BIR data, variance, and the parallel-run comparison (AC-27), on the
// synthetic payroll world. Every figure is made up. Expected values are worked from the stored payroll lines, not from the outputs.
let ctx: TestContext;
let W: PayrollWorld;
let first: string; // locked run, 1 to 15 March 2025
let second: string; // later period, computed only
const O = () => ctx.services.payrollOutputs;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const csv = async (outputId: string) => parseCsv((await O().download(T(), W.officer, outputId)).bytes.toString("utf8"));
const nets = async (runId: string) => Object.fromEntries((await q(`SELECT e.employee_no, re.net::float AS net, re.gross::float AS gross FROM payroll_run_employee re JOIN employee e ON e.id = re.employee_id WHERE re.run_id = $1 AND re.status = 'computed'`, [runId])).map((r) => [r.employee_no, r]));
const sumOf = (xs: number[]) => Math.round(xs.reduce((n, x) => n + x, 0) * 100) / 100;


beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "out", { banks: true }); // two of the three have a bank account on file
  first = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" })).id;
  await P().compute(T(), W.officer, first, {});
});
afterAll(() => ctx.close());

describe("outputs come only from a locked run", () => {
  it("refuses every generator before the lock, and the database refuses a stored output for an open run", async () => {
    await expect(O().generatePayslips(T(), W.officer, first)).rejects.toMatchObject({ status: 409, code: "run_not_locked" });
    await expect(O().generateRegister(T(), W.officer, first)).rejects.toMatchObject({ status: 409, code: "run_not_locked" });
    await expect(O().generateJournal(T(), W.officer, first)).rejects.toMatchObject({ status: 409, code: "run_not_locked" });
    await expect(ctx.admin.query(`INSERT INTO payroll_output (id, tenant_id, run_id, kind, label, content_type, storage_key, size_bytes, sha256) VALUES (gen_random_uuid(), $1, $2, 'register', 'x', 'text/csv', 'k', 1, repeat('a', 64))`, [T(), first])).rejects.toThrow(/locked, paid or posted/);
  });

  it("is for those who prepare or approve, not for others", async () => {
    await P().review(T(), W.officer, first, {});
    await P().approve(T(), W.approver, first);
    await P().lock(T(), W.approver, first);
    for (const who of [W.emp.principal, W.hr, W.owner]) await expect(O().generateRegister(T(), who, first)).rejects.toMatchObject({ status: 403 });
    await expect(O().generateRegister(T(), W.officer, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ status: 404 });
  });
});

describe("payslips", () => {
  it("makes one PDF per person, stored encrypted, with the net pay on it, and a second call changes nothing", async () => {
    // locking the run made the payslips already (D318), so asking again finds all three up to date
    expect((await O().listOutputs(T(), W.officer, first, { kind: "payslip" })).items).toHaveLength(3);
    expect(await O().generatePayslips(T(), W.officer, first)).toEqual({ generated: 0, unchanged: 3 });
    expect(await O().generatePayslips(T(), W.approver, first)).toEqual({ generated: 0, unchanged: 3 });
    const outs = (await O().listOutputs(T(), W.officer, first, { kind: "payslip" })).items;
    expect(outs).toHaveLength(3);
    const net = (await nets(first))["E-100"] ?? Object.values(await nets(first))[0]!;
    const emp = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId]))[0].employee_no as string;
    const mine = outs.find((o) => o.employeeId === W.emp.empId)!;
    const { bytes: lockedBytes } = await O().download(T(), W.officer, mine.id);
    expect(lockedBytes.toString("latin1").startsWith("%PDF-")).toBe(true);
    // the downloaded copy has a password (D201): employee number, a dash, birth month and day
    expect(lockedBytes.toString("latin1")).toMatch(/\/Encrypt/);
    const [who] = await q(`SELECT employee_no, to_char(birth_date,'MMDD') AS md FROM employee WHERE id = $1`, [W.emp.empId]);
    await expect(unlockPdf(lockedBytes, "wrong")).rejects.toThrow();
    const bytes = Buffer.from(await unlockPdf(lockedBytes, `${who.employee_no}-${who.md}`));
    const text = pdfText(bytes);
    expect(text).toContain(emp);
    expect(text).toContain(printed((await nets(first))[emp]!.net));
    void net;
    // what sits in object storage is ciphertext, never the PDF
    const [row] = await q(`SELECT storage_key FROM payroll_output WHERE id = $1`, [mine.id]);
    const stored = Buffer.from(await ctx.storage.get(row.storage_key));
    expect(stored.toString("latin1")).not.toContain("%PDF-");
    expect(stored.toString("latin1")).not.toContain(emp);
  });

  it("is append-only: no role can change or delete a stored output", async () => {
    await expect(ctx.admin.query(`UPDATE payroll_output SET label = 'x' WHERE run_id = $1`, [first])).rejects.toThrow(/append-only/);
    await expect(ctx.admin.query(`DELETE FROM payroll_output WHERE run_id = $1`, [first])).rejects.toThrow(/append-only/);
  });

  it("an employee sees their own payslip only after the run is paid and the pay date has come, and every read is logged", async () => {
    // HR reads only its own payslips (D194): HR here has no employee record, so none, and never another person's
    expect((await O().myPayslips(T(), W.hr)).items).toEqual([]);
    expect((await O().myPayslips(T(), W.emp.principal)).items).toEqual([]); // locked, not paid
    const mine = (await O().listOutputs(T(), W.officer, first, { kind: "payslip" })).items.find((o) => o.employeeId === W.emp.empId)!;
    const theirs = (await O().listOutputs(T(), W.officer, first, { kind: "payslip" })).items.find((o) => o.employeeId === W.emp2.empId)!;
    await expect(O().downloadMyPayslip(T(), W.emp.principal, mine.id)).rejects.toMatchObject({ status: 403, code: "payslip_not_released" });
    await P().markPaid(T(), W.approver, first, { paymentReference: "TEST-REF" });
    const list = (await O().myPayslips(T(), W.emp.principal)).items;
    expect(list).toEqual([expect.objectContaining({ id: mine.id, runId: first, periodStart: "2025-03-01", periodEnd: "2025-03-15", payDate: "2025-03-20" })]);
    const before = (await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'payroll_output' AND entity_id = $1`, [mine.id]))[0].n as number;
    const got = await O().downloadMyPayslip(T(), W.emp.principal, mine.id);
    expect(got.bytes.toString("latin1").startsWith("%PDF-")).toBe(true);
    const [me] = await q(`SELECT employee_no, to_char(birth_date,'MMDD') AS md FROM employee WHERE id = $1`, [W.emp.empId]);
    expect(pdfText(await unlockPdf(got.bytes, `${me.employee_no}-${me.md}`))).toContain(me.employee_no);
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'payroll_output' AND entity_id = $1`, [mine.id]))[0].n).toBe(before + 1);
    // someone else's payslip looks like none at all
    await expect(O().downloadMyPayslip(T(), W.emp.principal, theirs.id)).rejects.toMatchObject({ status: 404 });
    await expect(O().downloadMyPayslip(T(), W.emp2.principal, mine.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("register", () => {
  it("lists every person and component, with totals that equal the run", async () => {
    const out = await O().generateRegister(T(), W.officer, first);
    const rows = await csv(out.id);
    const head = rows[0]!;
    expect(head.slice(0, 2)).toEqual(["employee_no", "name"]);
    expect(head.slice(-4)).toEqual(["gross", "total_deductions", "net", "employer_cost"]);
    expect(head).toEqual(expect.arrayContaining(["BASIC", "CONTRIB", "ERSHARE", "WHT"]));
    const total = rows[rows.length - 1]!;
    expect(total[0]).toBe("TOTAL");
    const n = await nets(first);
    expect(Number(total[head.indexOf("net")])).toBeCloseTo(sumOf(Object.values(n).map((x) => x.net)), 2);
    expect(Number(total[head.indexOf("gross")])).toBeCloseTo(sumOf(Object.values(n).map((x) => x.gross)), 2);
    expect(rows).toHaveLength(1 + 3 + 1);
  });
});

describe("bank file", () => {
  const layout = {
    format: "delimited", lineEnding: "lf", header: ["No", "Account", "Amount"],
    columns: [{ field: "employee_no" }, { field: "account_number" }, { field: "amount" }],
    trailer: { columns: [{ field: "literal", value: "TOTAL" }, { field: "record_count" }, { field: "total_amount" }] },
  };
  it("layouts are set up by those who manage payroll and are checked", async () => {
    await expect(O().createBankTemplate(T(), W.approver, { code: "TESTBANK", name: "Test bank", layout })).rejects.toMatchObject({ status: 403 });
    await expect(O().createBankTemplate(T(), W.officer, { code: "TESTBANK", name: "Test bank", layout: { format: "fixed", columns: [{ field: "amount" }] } })).rejects.toMatchObject({ status: 400, code: "invalid_layout" });
    await O().createBankTemplate(T(), W.officer, { code: "TESTBANK", name: "Test bank", layout });
    await expect(O().createBankTemplate(T(), W.officer, { code: "TESTBANK", name: "Again", layout })).rejects.toMatchObject({ status: 409 });
  });

  it("pays those with net pay and an account, lists those it skipped, and logs each account read", async () => {
    await expect(O().generateBankFile(T(), W.officer, first, { templateCode: "NOPE" })).rejects.toMatchObject({ status: 404 });
    await expect(O().generateBankFile(T(), W.approver, first, { templateCode: "TESTBANK" })).rejects.toMatchObject({ status: 403 }); // no right to bank accounts
    const logs = async () => (await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'employee' AND 'bank_account' = ANY(fields) AND reason LIKE $1`, [`bank file for payroll run ${first}%`]))[0].n as number;
    const before = await logs();
    const r = await O().generateBankFile(T(), W.officer, first, { templateCode: "TESTBANK" });
    expect(r.included).toBe(2);
    expect(r.skipped).toEqual([expect.objectContaining({ reason: "no bank account on file" })]);
    expect(await logs()).toBe(before + 2);
    const rows = await csv(r.output.id);
    const n = await nets(first);
    const emp = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp.empId]))[0].employee_no as string;
    const emp2 = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp2.empId]))[0].employee_no as string;
    expect(rows[0]).toEqual(["No", "Account", "Amount"]);
    expect(rows.find((x) => x[0] === emp)).toEqual([emp, "1000200030001", n[emp]!.net.toFixed(2)]);
    expect(rows.find((x) => x[0] === emp2)).toEqual([emp2, "4000500060002", n[emp2]!.net.toFixed(2)]);
    expect(rows[rows.length - 1]).toEqual(["TOTAL", "2", sumOf([n[emp]!.net, n[emp2]!.net]).toFixed(2)]);
    expect(r.total).toBe(sumOf([n[emp]!.net, n[emp2]!.net]).toFixed(2));
  });
});

describe("journal", () => {
  it("is refused while a component has no account, naming them, and needs a counter account for employer contributions", async () => {
    const e = await O().generateJournal(T(), W.officer, first).catch((x) => x);
    expect(e).toMatchObject({ status: 409, code: "journal_mapping_missing" });
    expect(e.message).toMatch(/BASIC/);
    expect(e.message).toMatch(/NET_PAY/);
    await expect(O().setJournalMapping(T(), W.approver, { code: "BASIC", account: "5000" })).rejects.toMatchObject({ status: 403 });
    await expect(O().setJournalMapping(T(), W.officer, { code: "basic", account: "5000" })).rejects.toMatchObject({ status: 400 });
  });

  it("balances: debits equal credits, net pay is credited, an employer contribution is expense and liability", async () => {
    const codes = (await q(`SELECT DISTINCT component_code FROM payroll_line WHERE run_id = $1`, [first])).map((r) => r.component_code as string);
    for (const c of codes) await O().setJournalMapping(T(), W.officer, { code: c, account: `ACC-${c}`, ...(c === "ERSHARE" ? {} : {}) });
    await O().setJournalMapping(T(), W.officer, { code: "NET_PAY", account: "ACC-NET" });
    await expect(O().generateJournal(T(), W.officer, first)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/counter account: ERSHARE/) });
    await O().setJournalMapping(T(), W.officer, { code: "ERSHARE", account: "ACC-ERSHARE", counterAccount: "LIAB-ERSHARE" });
    await O().setJournalMapping(T(), W.officer, { code: "NET_PAY", account: "ACC-NET" });
    const out = await O().generateJournal(T(), W.officer, first);
    const rows = await csv(out.id);
    const body = rows.slice(1, -1);
    const dr = sumOf(body.map((r) => Number(r[3] || 0)));
    const cr = sumOf(body.map((r) => Number(r[4] || 0)));
    expect(dr).toBe(cr);
    const net = sumOf(Object.values(await nets(first)).map((x) => x.net));
    expect(Number(body.find((r) => r[2] === "ACC-NET")![4])).toBeCloseTo(net, 2);
    expect(body.find((r) => r[2] === "ACC-ERSHARE")![3]).not.toBe("");
    expect(body.find((r) => r[2] === "LIAB-ERSHARE")![4]).not.toBe("");
    expect(rows[rows.length - 1]!.slice(2, 5)).toEqual(["TOTAL", rows[rows.length - 1]![3], rows[rows.length - 1]![4]]);
  });
});

describe("remittance and BIR data (plain CSV, not agency layouts)", () => {
  it("needs components marked for the agency, and then totals the employee and employer shares from locked runs", async () => {
    await expect(O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-03" })).rejects.toMatchObject({ status: 409, code: "no_remittance_components" });
    await expect(O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-13" })).rejects.toMatchObject({ status: 400 });
    await expect(O().generateRemittance(T(), W.officer, { agency: "sss", month: "2024-01" })).rejects.toMatchObject({ status: 409, code: "no_locked_runs" });
    await ctx.admin.query(`UPDATE pay_component SET remit_agency = 'sss', remit_part = 'employee' WHERE code = 'CONTRIB' AND tenant_id = $1`, [T()]);
    await ctx.admin.query(`UPDATE pay_component SET remit_agency = 'sss', remit_part = 'employer' WHERE code = 'ERSHARE' AND tenant_id = $1`, [T()]);
    await expect(ctx.admin.query(`UPDATE pay_component SET remit_agency = 'sss', remit_part = 'tax' WHERE code = 'CONTRIB' AND tenant_id = $1`, [T()])).rejects.toThrow(); // an employee deduction is not a tax
    const out = await O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-03" });
    const rows = await csv(out.id);
    expect(rows[0]).toEqual(["employee_no", "name", "sss_no", "employee_share", "employer_share", "ec", "total"]);
    const ee = sumOf((await q(`SELECT amount::float AS a FROM payroll_line WHERE run_id = $1 AND component_code = 'CONTRIB'`, [first])).map((r) => r.a));
    const er = sumOf((await q(`SELECT amount::float AS a FROM payroll_line WHERE run_id = $1 AND component_code = 'ERSHARE'`, [first])).map((r) => r.a));
    const total = rows[rows.length - 1]!;
    expect(total.slice(0, 1)).toEqual(["TOTAL"]);
    expect(Number(total[3])).toBeCloseTo(ee, 2);
    expect(Number(total[4])).toBeCloseTo(er, 2);
    expect(rows.slice(1, -1)).toHaveLength(3);
    // the government number is the real one, read through the sensitive reader, for the person who has one; empty for those who do not
    const no3 = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp3.empId]))[0].employee_no as string;
    expect(rows.find((r) => r[0] === no3)![2]).toBe("3312345678");
    expect(rows.slice(1, -1).filter((r) => r[0] !== no3).every((r) => r[2] === "")).toBe(true);
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'employee' AND 'sss_no' = ANY(fields) AND reason LIKE 'sss remittance data%'`))[0].n).toBeGreaterThan(0);
  });

  it("D338: the same data in the company's own layout for the agency (columns, separator, formats), and only that agency's layout", async () => {
    const layout = { delimiter: ";", header: false, totalRow: true, digitsOnlyNumbers: true, monthFormat: "MMYYYY", columns: [{ header: "SSS", field: "agency_no" }, { header: "Name", field: "full_name" }, { header: "Period", field: "month" }, { header: "EE", field: "employee_share" }, { header: "ER", field: "employer_share" }] };
    await expect(O().saveRemitLayout(T(), W.emp.principal, { code: "SSSR3", name: "SSS contribution list", agency: "sss", layout })).rejects.toMatchObject({ status: 403 });
    await O().saveRemitLayout(T(), W.owner, { code: "SSSR3", name: "SSS contribution list", agency: "sss", layout });
    await O().saveRemitLayout(T(), W.owner, { code: "HDMF1", name: "Pag-IBIG list", agency: "pagibig", layout });
    expect((await O().listRemitLayouts(T(), W.officer)).items.map((x) => x["code"])).toEqual(["HDMF1", "SSSR3"]);
    await expect(O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-03", layoutCode: "HDMF1" })).rejects.toMatchObject({ status: 409, code: "layout_agency_mismatch" });
    await expect(O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-03", layoutCode: "NOPE" })).rejects.toMatchObject({ status: 404 });
    const out = await O().generateRemittance(T(), W.officer, { agency: "sss", month: "2025-03", layoutCode: "SSSR3" });
    const text = (await O().download(T(), W.officer, out.id)).bytes.toString("utf8");
    const lines = text.trim().split("\r\n");
    expect(lines).toHaveLength(4); // three people and the total, no header
    const no3 = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp3.empId]))[0].employee_no as string;
    expect(no3).toBeTruthy();
    expect(lines.some((l) => l.startsWith("3312345678;") && l.split(";")[2] === "032025")).toBe(true);
    expect(lines.at(-1)!.startsWith("TOTAL;")).toBe(true);
  });

  it("BIR 1601-C data for the month and the 1604-C annual data total the tax withheld", async () => {
    const wht = sumOf((await q(`SELECT amount::float AS a FROM payroll_line WHERE run_id = $1 AND kind = 'tax'`, [first])).map((r) => r.a));
    for (const input of [{ form: "1601C", month: "2025-03" }, { form: "1604C", year: "2025" }]) {
      const rows = await csv((await O().generateBirData(T(), W.officer, input)).id);
      expect(rows[0]).toEqual(["employee_no", "name", "tin", "gross_compensation", "mandatory_contributions", "taxable_compensation", "tax_withheld"]);
      expect(Number(rows[rows.length - 1]![6])).toBeCloseTo(wht, 2);
      const no3 = (await q(`SELECT employee_no FROM employee WHERE id = $1`, [W.emp3.empId]))[0].employee_no as string;
      expect(rows.find((r) => r[0] === no3)![2]).toBe("123456789");
    }
    await expect(O().generateBirData(T(), W.officer, { form: "2316", year: "2025" })).rejects.toMatchObject({ status: 400 });
    await expect(O().generateBirData(T(), W.officer, { form: "1604C", year: "2019" })).rejects.toMatchObject({ status: 409, code: "no_locked_runs" });
  });
});

describe("variance against the previous run", () => {
  it("shows what changed by person and component, and flags big moves", async () => {
    expect(await O().variance(T(), W.officer, first)).toMatchObject({ previousRunId: null });
    second = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: "2025-03-16", periodEnd: "2025-03-31", payDate: "2025-04-05" })).id;
    await P().compute(T(), W.officer, second, {});
    const v = (await O().variance(T(), W.officer, second, { thresholdPercent: "5" })) as any;
    expect(v.previousRunId).toBe(first);
    expect(v.previousPeriod).toBe("2025-03-01 to 2025-03-15");
    expect(v.people.length).toBeGreaterThan(0);
    const changed = v.people.find((p: any) => p.status === "changed");
    expect(changed).toBeDefined();
    const now = (await nets(second))[changed.employeeNo]!.net;
    const was = (await nets(first))[changed.employeeNo]!.net;
    expect(Number(changed.change)).toBeCloseTo(now - was, 2);
    expect(changed.flagged).toBe(Math.abs(Number(changed.changePercent)) >= 5);
    await expect(O().variance(T(), W.officer, second, { thresholdPercent: "-1" })).rejects.toMatchObject({ status: 400 });
    await expect(O().variance(T(), W.emp.principal, second)).rejects.toMatchObject({ status: 403 });
  });
});

describe("AC-27 parallel run", () => {
  let importId: string;
  const rowsFor = async () => {
    const lines = await q(`SELECT e.employee_no, l.component_code, SUM(l.amount)::float AS a FROM payroll_line l JOIN employee e ON e.id = l.employee_id WHERE l.run_id = $1 GROUP BY e.employee_no, l.component_code ORDER BY 1, 2`, [first]);
    return lines.map((l) => [l.employee_no, l.component_code, l.a.toFixed(2)]);
  };

  it("imports the customer's results, checks the file, and refuses the same file twice", async () => {
    const good = await rowsFor();
    const body = (rows: string[][]) => ({ payGroupId: W.groupId, periodStart: "2025-03-01", periodEnd: "2025-03-15", label: "Customer cycle 1", csv: ["employee_no,component_code,amount", ...rows.map((r) => r.join(","))].join("\n") });
    await expect(O().importParallel(T(), W.emp.principal, body(good))).rejects.toMatchObject({ status: 403 });
    await expect(O().importParallel(T(), W.officer, { ...body(good), csv: "a,b,c\n1,2,3" })).rejects.toMatchObject({ status: 400, code: "invalid_csv" });
    await expect(O().importParallel(T(), W.officer, body([["E-1", "basic", "10"]]))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/bad component_code/) });
    await expect(O().importParallel(T(), W.officer, body([["E-1", "BASIC", "ten"]]))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/bad amount/) });
    await expect(O().importParallel(T(), W.officer, body([["E-1", "BASIC", "10"], ["E-1", "BASIC", "11"]]))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/twice/) });
    await expect(O().importParallel(T(), W.officer, { ...body(good), periodEnd: "2025-02-01" })).rejects.toMatchObject({ status: 400 });
    // the customer's payroll differs from Northgate's in three ways: a line off by 0.50 (within tolerance), a line off by 25.00, and a line Northgate does not have
    const first3 = good.find((r) => r[1] === "BASIC")!;
    const customer = good.map((r) => (r === first3 ? [r[0]!, r[1]!, (Number(r[2]) + 25).toFixed(2)] : r[1] === "CONTRIB" ? [r[0]!, r[1]!, (Number(r[2]) - 0.5).toFixed(2)] : r));
    customer.push([first3[0]!, "MEAL", "300.00"]);
    const imp = await O().importParallel(T(), W.officer, body(customer));
    expect(imp.rows).toBe(customer.length);
    importId = imp.id;
    await expect(O().importParallel(T(), W.officer, body(customer))).rejects.toMatchObject({ status: 409, code: "duplicate_import" });
    expect((await O().listParallelImports(T(), W.officer, W.groupId)).items).toEqual([expect.objectContaining({ id: importId, label: "Customer cycle 1", rows: customer.length })]);
    (global as any).__first3 = first3;
  });

  it("lists the differences by person and component, within the tolerance counted as a match", async () => {
    const first3 = (global as any).__first3 as string[];
    await expect(O().compareParallel(T(), W.emp.principal, importId, { runId: first })).rejects.toMatchObject({ status: 403 });
    await expect(O().compareParallel(T(), W.officer, importId, { runId: second })).rejects.toMatchObject({ status: 409, code: "period_mismatch" });
    await expect(O().compareParallel(T(), W.officer, importId, { runId: first, tolerance: "abc" })).rejects.toMatchObject({ status: 400 });
    const r = (await O().compareParallel(T(), W.officer, importId, { runId: first })) as any;
    const mismatch = r.differences.find((d: any) => d.status === "mismatch");
    expect(mismatch).toMatchObject({ employeeNo: first3[0], component: "BASIC", difference: "-25.00" });
    expect(r.differences.find((d: any) => d.status === "missing_in_northgate")).toMatchObject({ employeeNo: first3[0], component: "MEAL" });
    // the 0.50 differences on the contribution lines are inside the 1.00 tolerance
    expect(r.differences.some((d: any) => d.component === "CONTRIB" && d.status === "mismatch")).toBe(false);
    expect(r.mismatches).toBe(1);
    expect(r.missingInNorthgate).toBe(1);
    expect(r.byComponent.find((c: any) => c.component === "BASIC")).toMatchObject({ mismatches: 1, totalAbsoluteDifference: "25.00" });
    expect(Number(r.matchRatePercent)).toBeGreaterThan(50);
    expect(r.peopleInNorthgateNotInImport).toEqual([]);
    // a tighter tolerance turns the 0.50 differences into mismatches
    const tight = (await O().compareParallel(T(), W.officer, importId, { runId: first, tolerance: "0.10" })) as any;
    expect(tight.mismatches).toBeGreaterThan(r.mismatches);
    // the comparison is stored, as a CSV
    const out = (await O().listOutputs(T(), W.officer, first, { kind: "parallel_comparison" })).items;
    expect(out.length).toBe(2);
    const rows = await csv(r.outputId);
    expect(rows[0]).toEqual(["employee_no", "component", "customer", "northgate", "difference", "status"]);
  });

  it("tracks convergence over cycles: the match rate of each stored comparison", async () => {
    const c = (await O().convergence(T(), W.officer, W.groupId)).cycles;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ periodStart: "2025-03-01", periodEnd: "2025-03-15" });
    await expect(O().convergence(T(), W.emp.principal, W.groupId)).rejects.toMatchObject({ status: 403 });
  });
});
