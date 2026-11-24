import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "@northgate/platform-identity";
import { createTestContext, type TestContext } from "./harness";
import { employeeInput, principalOf } from "./hr-helpers";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";

// KPI Block K5 (D313): a person's KPI scorecards are in their own data export, and an erasure blanks what was written on them (even on a
// locked, finalized scorecard) while the scores stay for the company's anonymous totals; their KPI files are queued for removal.
// Made-up people and files only.
let ctx: TestContext;
let W: PayrollWorld;
let person: { empId: string; userId: string; employeeNo: string; principal: Principal };
let card: string;
let fileKey: string;
const P = () => ctx.services.performance;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "perfpriv", { rules: false });
  P().register(W.outbox);
  // hired long ago, so that after the review they can leave long enough ago for no retention hold to apply
  const user = await ctx.addUser(W.T, "employee");
  const e = await ctx.services.employees.create(T(), W.hr, employeeInput({ userId: user.userId, birthDate: "1980-03-04", dateHired: "2005-01-01", managerEmployeeId: W.mgr.empId, lastName: "Kpi-leaver" }));
  person = { empId: e["id"] as string, userId: user.userId, employeeNo: e["employeeNo"] as string, principal: await principalOf(ctx, W.T, user.userId) };

  const cycleId = (await P().createCycle(T(), W.hr, {
    name: "2009 review (test)", periodStart: "2009-01-01", periodEnd: "2009-12-31", goalSettingOpen: "2009-01-01", goalSettingClose: "2009-01-31", assessmentOpen: "2009-12-01", assessmentClose: "2009-12-31",
  })).id;
  await P().openGoalSetting(T(), W.hr, cycleId);
  card = (await P().listScorecards(T(), person.principal, { view: "mine" })).items[0]!.id;
  const withItem = await P().addItem(T(), person.principal, card, { title: "Write the safety manual (test)", description: "My own words about the plan", measureType: "percent", weight: "100" });
  const item = withItem.items[0]!.id;
  await P().attachFile(T(), person.principal, item, { filename: "plan.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 plan (test)").toString("base64") });
  fileKey = (await q(`SELECT storage_key FROM perf_item_file WHERE item_id = $1`, [item]))[0].storage_key;
  await P().submitGoals(T(), person.principal, card);
  await ctx.services.workflow.approve(T(), W.mgr.userId, (await q(`SELECT goals_instance_id FROM perf_scorecard WHERE id = $1`, [card]))[0].goals_instance_id);
  await W.dispatch();
  await P().addCheckIn(T(), W.mgr.principal, card, { note: "Talked about the manual (test)" });
  await P().openAssessment(T(), W.hr, cycleId);
  await P().saveSelf(T(), person.principal, card, { items: [{ itemId: item, actual: "80", selfScore: "4", selfComment: "My self note" }] });
  await P().submitSelf(T(), person.principal, card);
  await P().sendToManager(T(), W.hr, { ids: [card] });
  await P().saveManager(T(), W.mgr.principal, card, { items: [{ itemId: item, managerScore: "4", managerComment: "Manager note" }], overallComment: "Overall note" });
  await P().submitManager(T(), W.mgr.principal, card);
  await P().finalize(T(), W.hr, { ids: [card] });
  await P().acknowledge(T(), person.principal, card, { comment: "Seen, thanks" });
});
afterAll(() => ctx.close());

describe("K5: KPI scorecards and the person's data", () => {
  it("the person's own data export holds their scorecards, KPIs, their words and, once final, the manager's", async () => {
    const file = await ctx.services.privacy.exports.own(T(), person.principal, {});
    const kpi = JSON.parse(file.content).sections.kpi;
    expect(kpi).toHaveLength(1);
    expect(kpi[0]).toMatchObject({ review: "2009 review (test)", status: "finalized", overallScore: "4.0000", rating: "Exceeds expectations", managerComment: "Overall note", yourComment: "Seen, thanks" });
    expect(kpi[0].kpis[0]).toMatchObject({ kpi: "Write the safety manual (test)", details: "My own words about the plan", weightPct: "100.00", actual: "80.0000", yourScore: "4.0000", yourComment: "My self note", managerComment: "Manager note" });
    const text = await ctx.services.privacy.exports.own(T(), person.principal, { format: "text" });
    expect(text.content).toContain("== KPI scorecards ==");
  });

  it("an erasure blanks the words on the locked scorecard, keeps the scores anonymous, and queues the KPI file for removal", async () => {
    await q(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [person.empId]);
    const req = await ctx.services.privacy.requests.create(T(), W.owner, { employeeId: person.empId, requestType: "erasure", channel: "email", details: "Please erase my data (test)" });
    await ctx.services.privacy.requests.verifyIdentity(T(), W.owner, req.id, { note: "Verified in person (test)" });
    await ctx.services.privacy.requests.erase(T(), W.owner, req.id, { confirmEmployeeNo: person.employeeNo });

    const [s] = await q(`SELECT status, overall_score::text AS o, rating_label, manager_comment, employee_comment FROM perf_scorecard WHERE id = $1`, [card]);
    expect(s).toEqual({ status: "finalized", o: "4.0000", rating_label: "Exceeds expectations", manager_comment: null, employee_comment: null });
    const [i] = await q(`SELECT title, description, self_comment, manager_comment, self_score::text AS ss, manager_score::text AS ms, weight::text AS w FROM perf_item WHERE scorecard_id = $1`, [card]);
    expect(i).toEqual({ title: "[erased]", description: null, self_comment: null, manager_comment: null, ss: "4.0000", ms: "4.0000", w: "100.00" });
    expect((await q(`SELECT note FROM perf_check_in WHERE scorecard_id = $1`, [card]))[0].note).toBe("[erased]");
    const [f] = await q(`SELECT f.id, f.original_name, f.deleted_at FROM perf_item_file f JOIN perf_item i ON i.id = f.item_id WHERE i.scorecard_id = $1`, [card]);
    expect(f.original_name).toBe("[erased]");
    expect(f.deleted_at).not.toBeNull();
    expect((await q(`SELECT 1 FROM stored_file_removal WHERE file_kind = 'kpi_file' AND source_id = $1`, [f.id])).length).toBe(1);
    expect(fileKey).toMatch(/^tenants\//);
  });

  it("the lock is back in force after the erasure: nothing else can change the finalized scorecard", async () => {
    await expect(q(`UPDATE perf_scorecard SET overall_score = 1 WHERE id = $1`, [card])).rejects.toThrow(/finalized and locked/);
    await expect(q(`UPDATE perf_item SET manager_score = 1 WHERE scorecard_id = $1`, [card])).rejects.toThrow(/finalized and locked/);
  });
});
