import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { attWorld, type AttWorld } from "./attendance-helpers";

// Biometric IDs in bulk and the same arrival on the web and on a clock (D332). Made-up people and IDs only.
let ctx: TestContext;
let W: AttWorld;
let other: AttWorld;
const B = () => ctx.services.biometric;
const T = () => W.T.tenantId;
let deviceId = "";

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "pin");
  other = await attWorld(ctx, "pin2");
  deviceId = (await B().create(T(), W.hr, { serialNo: `PIN${Date.now().toString(36).toUpperCase()}`, name: "Ward 2 (USB)", protocol: "file", directionMode: "alternate" })).id;
});
afterAll(() => ctx.close());

const csv = (rows: string[][], header = "employee_no,biometric_id") => `${[header, ...rows.map((r) => r.join(","))].join("\r\n")}\r\n`;

describe("biometric IDs for people already on file, in bulk", () => {
  it("a dry run reports each row and changes nothing", async () => {
    const no1 = await W.empNo(W.emp);
    const no2 = await W.empNo(W.emp2);
    const r = await B().importPins(T(), W.hr, { csv: csv([[no1, "201"], [no2, "202"], ["NOPE-1", "203"], [no1, "204"], [no2, "bad id!"]]), dryRun: true });
    expect(r).toMatchObject({ dryRun: true, total: 5, imported: 2, rejected: 3, released: 0 });
    expect(r.rows.map((x) => x.errors.join(" "))).toEqual([expect.stringMatching(/no employee has the number/), expect.stringMatching(/appears more than once/), expect.stringMatching(/letters and digits/)]);
    expect((await ctx.admin.query(`SELECT 1 FROM employee WHERE tenant_id = $1 AND biometric_id IS NOT NULL`, [T()])).rows).toHaveLength(0);
  });

  it("applies the good rows, and the scans a clock already holds for those IDs become punches", async () => {
    // a scan from ID 201 arrived before anyone owned it
    await B().importFile(T(), W.hr, deviceId, { text: "No\tDate\tTime\n201\t2026-03-09\t08:00:00\n201\t2026-03-09\t17:00:00\n", options: {} });
    expect((await ctx.admin.query(`SELECT 1 FROM biometric_held_punch WHERE tenant_id = $1 AND resolved_at IS NULL`, [T()])).rows).toHaveLength(2);
    const no1 = await W.empNo(W.emp);
    const no2 = await W.empNo(W.emp2);
    const r = await B().importPins(T(), W.hr, { csv: csv([[no1, "201"], [no2, "202"]]) });
    expect(r).toMatchObject({ imported: 2, rejected: 0, released: 2 });
    const got = (await ctx.admin.query(`SELECT direction FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), W.emp.empId])).rows;
    expect(got.map((x) => x.direction)).toEqual(["in", "out"]);
    expect((await B().pins(T(), W.hr)).items.map((p) => p.pin)).toEqual(["201", "202"]);
  });

  it("refuses an ID someone else has, a wrong header, and a person who may not manage devices; another company sees nothing", async () => {
    const no1 = await W.empNo(W.emp);
    const no2 = await W.empNo(W.emp2);
    const swap = await B().importPins(T(), W.hr, { csv: csv([[no1, "202"]]) });
    expect(swap).toMatchObject({ imported: 0, rejected: 1 });
    expect(swap.rows[0]!.errors.join(" ")).toMatch(/already belongs to/);
    await expect(B().importPins(T(), W.hr, { csv: "employee_no,pin\nA,1\n" })).rejects.toMatchObject({ status: 400 });
    await expect(B().importPins(T(), W.emp.principal, { csv: csv([[no2, "300"]]) })).rejects.toMatchObject({ status: 403 });
    // the other company numbers its people on its own: the same ID there is its own person's, and changes nothing here
    const o = await B().importPins(other.T.tenantId, other.hr, { csv: csv([[no1, "201"]]) });
    expect(o).toMatchObject({ imported: 1, rejected: 0 });
    expect((await B().pins(T(), W.hr)).items.map((p) => p.pin)).toEqual(["201", "202"]);
  });
});

describe("new hires can arrive with their biometric ID", () => {
  const HEAD = "first_name,last_name,birth_date,sex,email_work,date_hired,employment_type,employee_no,biometric_id";
  const row = (n: number, pin: string) => `Bio${n},Hire${n},1990-01-0${n},F,bio${n}.${Date.now().toString(36)}@example.test,2026-01-05,regular,BIO-${n}-${Date.now().toString(36)},${pin}`;

  it("sets the ID on the new employee, and catches an ID that is taken or repeated in the file", async () => {
    const r = await ctx.services.imports.run(T(), W.hr, [HEAD, row(1, "301"), row(2, "301"), row(3, "201"), row(4, "302")].join("\r\n") + "\r\n", { dryRun: false });
    expect(r).toMatchObject({ imported: 2, rejected: 2 });
    expect(r.rows.map((x) => x.errors.join(" "))).toEqual([expect.stringMatching(/also on line/), expect.stringMatching(/already belongs to/)]);
    const ids = (await ctx.admin.query(`SELECT biometric_id FROM employee WHERE tenant_id = $1 AND employee_no LIKE 'BIO-%' ORDER BY biometric_id`, [T()])).rows;
    expect(ids.map((x) => x.biometric_id)).toEqual(["301", "302"]);
  });
});

describe("the same arrival on the web and on the clock (D332)", () => {
  it("the day keeps the earliest in and the latest out, whichever source it came from, and shows no missing punch", async () => {
    const date = "2026-03-10";
    // the web (an imported punch stands in for it): in at 08:05, out at 17:00
    await W.punches(W.emp, [[date, "08:05", "in"], [date, "17:00", "out"]]);
    // the clock: in at 07:55, out at 17:10
    await B().importFile(T(), W.hr, deviceId, { text: `No\tDate\tTime\n201\t${date}\t07:55:00\n201\t${date}\t17:10:00\n`, options: {} });
    // the clock's upload queued the recompute; run it now, as the scheduled job does
    await ctx.services.attendance.recompute(T(), W.hr, W.emp.empId, { from: date, to: date });
    const d = await W.day(W.emp, date);
    expect(d.status).not.toBe("incomplete");
    // 07:55 to 17:10 is 555 minutes; the web alone would give 535 and the clock alone 555 only because it is the wider pair
    expect(d.workedMinutes).toBe(555);
  });

  it("a clock scan after a web in-punch is still an in: the web punch does not turn it into an out", async () => {
    const date = "2026-03-11";
    await W.punches(W.emp2, [[date, "07:58", "in"]]);
    await B().importFile(T(), W.hr, deviceId, { text: `No\tDate\tTime\n202\t${date}\t08:03:00\n`, options: {} });
    const rows = (await ctx.admin.query(`SELECT direction, source FROM time_log WHERE tenant_id = $1 AND employee_id = $2 ORDER BY punched_at`, [T(), W.emp2.empId])).rows;
    expect(rows.map((r) => `${r.source}:${r.direction}`)).toEqual(["import:in", "device:in"]);
  });
});
