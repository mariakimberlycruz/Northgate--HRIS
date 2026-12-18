import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// From the fingerprint clock to the payslip (D333). The payroll world (made-up people and rates, see payroll-helpers.ts) already has web punches
// with a late arrival (4 Mar), a missing day (6 Mar) and an early leave (10 Mar). The clock's file for the same days is then imported, and the run is
// computed: the clock's earlier in and later out replace the web times, the missing day is filled, and the pay follows.
let ctx: TestContext;
let W: PayrollWorld;
const P = () => ctx.services.payroll;
const T = () => W.T.tenantId;
const lines = async (runId: string, employeeId: string) => (await P().listLines(T(), W.officer, runId, { employeeId })).lines.map((l) => [l.componentCode, l.amount]);

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "paybio");
});
afterAll(() => ctx.close());

describe("biometric punches in a pay run", () => {
  let runId = "";

  it("without the clock's file, the web punches give a late, an absence and an early leave", async () => {
    runId = (await P().createRun(T(), W.officer, { payGroupId: W.groupId, periodStart: W.period.start, periodEnd: W.period.end, payDate: W.period.pay })).id;
    await P().compute(T(), W.officer, runId, {});
    const l = await lines(runId, W.emp.empId);
    expect(l).toEqual(expect.arrayContaining([["ABSENCE", "-1200.00"], ["LATE", "-75.00"], ["UNDERTIME", "-150.00"]]));
  });

  it("after the clock's file is imported, the same run takes the earliest in and the latest out, and pays accordingly", async () => {
    const B = ctx.services.biometric;
    const dev = await B.create(T(), W.hr, { serialNo: `PAY${Date.now().toString(36).toUpperCase()}`, name: "Ward 6 (USB)", protocol: "file", directionMode: "alternate" });
    await B.assignPin(T(), W.hr, { pin: "501", employeeId: W.emp.empId });
    const file = [
      "No\tDate\tTime",
      "501\t2025-03-04\t07:55:00", // the web said 08:30 (30 minutes late); the clock saw the person at 07:55
      "501\t2025-03-06\t08:00:00", // a day with no web punches at all (an absence)
      "501\t2025-03-06\t17:00:00",
      "501\t2025-03-10\t07:58:00", // the web said out at 16:00; the clock saw the person leave at 17:05
      "501\t2025-03-10\t17:05:00",
    ].join("\n");
    const r = await B.importFile(T(), W.hr, dev.id, { text: file, options: {} });
    expect(r.counts).toMatchObject({ stored: 5, held: 0 });

    // the run was already computed: computing again picks up the changed days for that person only
    const again = await P().compute(T(), W.officer, runId, {});
    expect(again).toMatchObject({ computed: 1, skipped: 2, errors: 0 });
    const l = await lines(runId, W.emp.empId);
    expect(l.map((x) => x[0])).toEqual(["BASIC", "RICE", "OT", "CONTRIB", "ERSHARE", "WHT"]);
    expect(l.find((x) => x[0] === "BASIC")![1]).toBe("13050.00");
    const e = (await P().listRunEmployees(T(), W.officer, runId)).items.find((x) => x.employeeId === W.emp.empId)!;
    // 13050 + 750 rice + 337.50 overtime = 14137.50; the others on the run did not change
    expect(e.gross).toBe("14137.50");
    expect(e.status).toBe("computed");
  });

  it("the Time entries view shows the same times the pay was worked out from", async () => {
    const A = ctx.services.attendance;
    const r = await A.timeEntries(T(), W.hr, W.emp.empId, { from: "2025-03-04", to: "2025-03-10" });
    const hm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit" }) : null);
    const d4 = r.days.find((x) => x.date === "2025-03-04")!;
    expect([hm(d4.timeIn), hm(d4.timeOut)]).toEqual(["07:55", "17:00"]);
    expect(d4.lateMinutes).toBe(0);
    const d6 = r.days.find((x) => x.date === "2025-03-06")!;
    expect([hm(d6.timeIn), hm(d6.timeOut)]).toEqual(["08:00", "17:00"]);
    expect(d6.status).toBe("present");
    const d10 = r.days.find((x) => x.date === "2025-03-10")!;
    expect([hm(d10.timeIn), hm(d10.timeOut)]).toEqual(["07:58", "17:05"]);
    expect(d10.undertimeMinutes).toBe(0);
  });
});
