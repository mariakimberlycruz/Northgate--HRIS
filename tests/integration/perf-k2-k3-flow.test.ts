import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxService } from "@northgate/platform-jobs";
import { JOB_DEFINITIONS } from "@northgate/platform-jobs";
import { businessDate } from "@northgate/platform-hr";
import { createTestContext, type TestContext } from "./harness";
import { payrollWorld, type PayrollWorld } from "./payroll-helpers";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";
import { principalOfOwner } from "./hr-helpers";

// KPI Blocks K2 and K3 (brs/BRS-addendum-kpi.md, D310): the whole scorecard flow on made-up people and KPIs.
// AC-K01 lifecycle, AC-K03 goal approval, AC-K05 attendance KPIs, AC-K06 the lock and reopen, AC-K07 privacy, AC-K08 mid-cycle changes,
// AC-K09 notices, AC-K11 HR between every step, AC-K12 the employee's own KPIs with details, % and files.
let ctx: TestContext;
let W: PayrollWorld;
let notices: OutboxService;
const P = () => ctx.services.performance;
const T = () => W.T.tenantId;
const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
const pdf = (tag: string) => ({ filename: `${tag}.pdf`, contentType: "application/pdf", contentBase64: Buffer.from(`%PDF-1.4 ${tag} (test)`).toString("base64") });
const goalsInstance = async (id: string) => (await q(`SELECT goals_instance_id FROM perf_scorecard WHERE id = $1`, [id]))[0].goals_instance_id as string;
const outboxTopics = async (topic: string) => (await q(`SELECT payload FROM outbox WHERE tenant_id = $1 AND topic = $2`, [T(), topic])).map((r) => r.payload);

let cycleId: string;
let empCard: string;
let emp2Card: string;
let ownItem: string;
let salesItem: string;
let lateItem: string;
let fileId: string;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "perfflow");
  P().register(W.outbox);
  // the notices: deliver only the performance.* events, to the notification service, as the worker does
  notices = new OutboxService(ctx.services.db, ctx.clock, { topicPrefix: "performance.", tenantId: T() });
  ctx.services.notifications.register(notices);
  // the attendance days the payroll world imported (one late day on 4 March for emp)
  await ctx.services.attendance.recompute(T(), W.hr, W.emp.empId, { from: "2025-03-01", to: "2025-03-31" });
  await P().createKpi(T(), W.hr, { code: "SALES", name: "Units sold", measureType: "higher_better", unit: "units" });
  await P().createKpi(T(), W.hr, { code: "LATE", name: "Days late", measureType: "system", systemSource: "attendance.late_days", direction: "lower_better", unit: "days" });
});
afterAll(() => ctx.close());

const kpi = async (code: string) => (await P().listKpis(T(), W.hr)).items.find((k) => k.code === code)!.id;
const card = async (employeeId: string) => (await P().listScorecards(T(), W.hr, { view: "all", cycleId })).items.find((s) => s.employeeId === employeeId)!;

describe("K2: cycle and goal setting", () => {
  it("HR creates a cycle where only chosen people self-evaluate, and opens goal setting: one scorecard per eligible person (AC-K01, AC-K11)", async () => {
    const c = await P().createCycle(T(), W.hr, {
      name: "March 2025 review (test)", periodStart: "2025-03-01", periodEnd: "2025-03-31", goalSettingOpen: "2025-03-01", goalSettingClose: "2025-03-10",
      assessmentOpen: "2025-03-20", assessmentClose: "2025-03-31", selfEval: { mode: "selected", employeeIds: [W.emp.empId] },
    });
    cycleId = c.id;
    expect(c).toMatchObject({ status: "draft", achievementCapPct: "120.00", selfEval: { mode: "selected", employeeIds: [W.emp.empId] } });
    await expect(P().createCycle(T(), W.hr, { ...c, name: "Bad", selfEval: { mode: "selected" }, id: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(P().createCycle(T(), W.emp.principal, { name: "x", periodStart: "2025-01-01", periodEnd: "2025-01-31", goalSettingOpen: "2025-01-01", goalSettingClose: "2025-01-02", assessmentOpen: "2025-01-03", assessmentClose: "2025-01-04" }))
      .rejects.toMatchObject({ status: 403 });
    const opened = await P().openGoalSetting(T(), W.hr, cycleId);
    expect(opened.status).toBe("goal_setting");
    expect(opened.created).toBeGreaterThanOrEqual(4); // manager, emp, emp2, emp3
    const e = await card(W.emp.empId);
    const e2 = await card(W.emp2.empId);
    empCard = e.id;
    emp2Card = e2.id;
    expect(e).toMatchObject({ status: "draft", selfEvalRequired: true, reviewerEmployeeId: W.mgr.empId });
    expect(e2).toMatchObject({ selfEvalRequired: false });
    expect((await outboxTopics("performance.goals_open")).some((p) => p.userIds.includes(W.emp.userId))).toBe(true);
  });

  it("the employee enters their own KPIs with details, % weights and a target date, and picks from the library (AC-K12)", async () => {
    let v = await P().addItem(T(), W.emp.principal, empCard, {
      title: "Finish the onboarding guide (test)", description: "Write and publish the guide for new staff", howMeasured: "Share of chapters published",
      measureType: "percent", weight: "40", targetDate: "2025-03-28",
    });
    ownItem = v.items[0]!.id;
    expect(v.items[0]).toMatchObject({ createdByRole: "employee", measureType: "percent", unit: "%", weight: "40.00", targetDate: "2025-03-28", description: "Write and publish the guide for new staff" });
    v = await P().addItem(T(), W.emp.principal, empCard, { kpiId: await kpi("SALES"), weight: "30", target: "100" });
    salesItem = v.items[1]!.id;
    v = await P().addItem(T(), W.emp.principal, empCard, { kpiId: await kpi("LATE"), weight: "20", target: "2" });
    lateItem = v.items[2]!.id;
    expect(v.items[2]).toMatchObject({ measureType: "system", systemSource: "attendance.late_days", title: "Days late" });
    expect(v.weightTotal).toBe("90.00");
    await expect(P().addItem(T(), W.emp.principal, empCard, { title: "No type", weight: "10" })).rejects.toMatchObject({ status: 400 });
    await expect(P().addItem(T(), W.emp.principal, empCard, { title: "No target", measureType: "higher_better", weight: "10" })).rejects.toMatchObject({ status: 400, code: "target_required" });
    await expect(P().addItem(T(), W.emp.principal, empCard, { title: "Typed system", measureType: "system", weight: "10", target: "1" })).rejects.toMatchObject({ status: 400 });
  });

  it("the employee attaches a file to their KPI; wrong or oversize files are refused; others cannot open it; HR's opening is logged (AC-K12)", async () => {
    const v = await P().attachFile(T(), W.emp.principal, ownItem, pdf("outline"));
    fileId = v.items.find((i) => i.id === ownItem)!.files[0]!.id;
    expect(v.items.find((i) => i.id === ownItem)!.files[0]).toMatchObject({ stage: "goal", fileName: "outline.pdf", contentType: "application/pdf" });
    await expect(P().attachFile(T(), W.emp.principal, ownItem, { ...pdf("x"), contentType: "image/png" })).rejects.toMatchObject({ status: 400, code: "content_mismatch" });
    await expect(P().attachFile(T(), W.emp.principal, ownItem, { filename: "a.exe", contentType: "application/x-msdownload", contentBase64: "TVqQ" })).rejects.toMatchObject({ status: 400, code: "unsupported_type" });
    await expect(P().attachFile(T(), W.emp.principal, ownItem, { ...pdf("big"), contentBase64: Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(5 * 1024 * 1024 + 1)]).toString("base64") }))
      .rejects.toMatchObject({ status: 413 });
    expect(Buffer.from((await P().downloadFile(T(), W.emp.principal, fileId)).bytes).toString()).toContain("outline");
    await expect(P().downloadFile(T(), W.emp2.principal, fileId)).rejects.toMatchObject({ status: 404 });
    await expect(P().getScorecard(T(), W.emp2.principal, empCard)).rejects.toMatchObject({ status: 404 });
    const before = (await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'perf_item_file' AND entity_id = $1`, [fileId]))[0].n;
    await P().downloadFile(T(), W.hr, fileId);
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'perf_item_file' AND entity_id = $1`, [fileId]))[0].n).toBe(before + 1);
  });

  it("weights must total exactly 100% to submit; the manager sees the goals (AC-K02)", async () => {
    await expect(P().submitGoals(T(), W.emp.principal, empCard)).rejects.toMatchObject({ status: 422, code: "weights_not_100" });
    await P().updateItem(T(), W.emp.principal, lateItem, { weight: "30", target: "2" });
    const mgrView = await P().getScorecard(T(), W.mgr.principal, empCard);
    expect(mgrView.weightTotal).toBe("100.00");
    const sent = await P().submitGoals(T(), W.emp.principal, empCard);
    expect(sent.status).toBe("goals_submitted");
    await expect(P().addItem(T(), W.emp.principal, empCard, { title: "Late add", measureType: "binary", weight: "1" })).rejects.toMatchObject({ status: 409 });
  });

  it("goals go through the performance_goals workflow: a rejection sends them back with the reason, an approval approves (AC-K03)", async () => {
    const inst = await goalsInstance(empCard);
    expect((await q(`SELECT d.key FROM workflow_instance i JOIN workflow_definition d ON d.id = i.definition_id WHERE i.id = $1`, [inst]))[0].key).toBe("performance_goals");
    await ctx.services.workflow.reject(T(), W.mgr.userId, inst, "Make the sales target 120 (test)");
    await W.dispatch();
    let v = await P().getScorecard(T(), W.emp.principal, empCard);
    expect(v).toMatchObject({ status: "draft", returnedReason: "Make the sales target 120 (test)" });
    await P().updateItem(T(), W.emp.principal, salesItem, { weight: "30", target: "120" });
    await P().submitGoals(T(), W.emp.principal, empCard);
    await ctx.services.workflow.approve(T(), W.mgr.userId, await goalsInstance(empCard));
    await W.dispatch();
    v = await P().getScorecard(T(), W.emp.principal, empCard);
    expect(v.status).toBe("goals_approved");

    // HR fills in emp2's goals; the manager approves them
    await P().addItem(T(), W.hr, emp2Card, { title: "Close the month on time (test)", measureType: "binary", weight: "100" });
    await P().submitGoals(T(), W.hr, emp2Card);
    await ctx.services.workflow.approve(T(), W.mgr.userId, await goalsInstance(emp2Card));
    await W.dispatch();
    expect((await P().getScorecard(T(), W.hr, emp2Card)).items[0]!.createdByRole).toBe("hr");

    // everyone else's scorecard is withdrawn for this test
    for (const s of (await P().listScorecards(T(), W.hr, { view: "all", cycleId })).items.filter((x) => ![empCard, emp2Card].includes(x.id))) {
      await expect(P().withdraw(T(), W.hr, s.id, {})).rejects.toMatchObject({ status: 400 });
      await P().withdraw(T(), W.hr, s.id, { reason: "Not in this test" });
    }
  });
});

describe("K3: self-evaluation -> HR -> manager -> HR (AC-K11)", () => {
  it("opening the assessment sends emp to the self-evaluation and emp2 straight to HR; attendance KPIs fill themselves (AC-K05)", async () => {
    await P().startCycle(T(), W.hr, cycleId);
    await P().openAssessment(T(), W.hr, cycleId);
    const v = await P().getScorecard(T(), W.emp.principal, empCard);
    expect(v.status).toBe("self_evaluation");
    expect((await P().getScorecard(T(), W.hr, emp2Card)).status).toBe("hr_screening");
    const expected = (await q(`SELECT count(*)::int AS n FROM attendance_day WHERE employee_id = $1 AND work_date BETWEEN '2025-03-01' AND '2025-03-31' AND late_minutes > 0`, [W.emp.empId]))[0].n;
    expect(expected).toBeGreaterThanOrEqual(1);
    const late = v.items.find((i) => i.id === lateItem)!;
    expect(late).toMatchObject({ actual: `${expected}.0000`, actualSource: "system" });
    expect(late.achievementPct).not.toBeNull();
    expect((await outboxTopics("performance.self_evaluation_open")).some((p) => p.userIds.includes(W.emp.userId))).toBe(true);
  });

  it("the manager cannot evaluate before HR sends it", async () => {
    await expect(P().saveManager(T(), W.mgr.principal, empCard, { items: [{ itemId: salesItem, managerScore: "4" }] })).rejects.toMatchObject({ status: 409, code: "not_sent" });
  });

  it("the employee enters the actual or the % accomplished, scores and comments; checks apply; files as evidence", async () => {
    await expect(P().saveSelf(T(), W.emp.principal, empCard, { items: [{ itemId: ownItem, actual: "150" }] })).rejects.toMatchObject({ status: 400, code: "percent_out_of_range" });
    await expect(P().saveSelf(T(), W.emp.principal, empCard, { items: [{ itemId: lateItem, actual: "0" }] })).rejects.toMatchObject({ status: 409, code: "system_actual" });
    await expect(P().saveSelf(T(), W.emp.principal, empCard, { items: [{ itemId: salesItem, selfScore: "9" }] })).rejects.toMatchObject({ status: 400, code: "score_out_of_range" });
    await expect(P().submitSelf(T(), W.emp.principal, empCard)).rejects.toMatchObject({ status: 422, code: "incomplete" });
    const v = await P().saveSelf(T(), W.emp.principal, empCard, {
      items: [
        { itemId: ownItem, actual: "90", selfScore: "4", selfComment: "9 of 10 chapters published" },
        { itemId: salesItem, actual: "108", selfScore: "3.5", selfComment: "Good quarter" },
        { itemId: lateItem, selfScore: "3" },
      ],
    });
    expect(v.items.find((i) => i.id === ownItem)).toMatchObject({ actual: "90.0000", achievementPct: "90.00" });
    expect(v.items.find((i) => i.id === salesItem)).toMatchObject({ achievementPct: "90.00" });
    const ev = await P().attachFile(T(), W.emp.principal, salesItem, pdf("sales-report"));
    expect(ev.items.find((i) => i.id === salesItem)!.files[0]!.stage).toBe("evidence");
    await expect(P().saveSelf(T(), W.emp2.principal, empCard, { items: [] })).rejects.toMatchObject({ status: 404 });
  });

  it("the self-evaluation goes to HR, not the manager; HR can send it back with a reason", async () => {
    const s = await P().submitSelf(T(), W.emp.principal, empCard);
    expect(s.status).toBe("hr_screening");
    expect((await outboxTopics("performance.to_hr")).some((p) => p.scorecardId === empCard && p.userIds.includes(W.S.hr.user.userId))).toBe(true);
    expect((await P().getScorecard(T(), W.mgr.principal, empCard)).can.managerEvaluate).toBe(false);
    await expect(P().returnToEmployee(T(), W.hr, empCard, { reason: "" })).rejects.toMatchObject({ status: 400 });
    await expect(P().returnToEmployee(T(), W.mgr.principal, empCard, { reason: "x" })).rejects.toMatchObject({ status: 403 });
    const back = await P().returnToEmployee(T(), W.hr, empCard, { reason: "Add a comment on days late (test)" });
    expect(back).toMatchObject({ status: "self_evaluation", returnedReason: "Add a comment on days late (test)" });
    await P().saveSelf(T(), W.emp.principal, empCard, { items: [{ itemId: lateItem, selfComment: "One late day" }] });
    await P().submitSelf(T(), W.emp.principal, empCard);
  });

  it("HR decides per person whether a self-evaluation is needed, and can waive a missed one with a reason", async () => {
    let v = await P().setSelfEvalRequired(T(), W.hr, emp2Card, { required: true });
    expect(v.status).toBe("self_evaluation");
    await expect(P().setSelfEvalRequired(T(), W.emp2.principal, emp2Card, { required: false })).rejects.toMatchObject({ status: 403 });
    await expect(P().waiveSelf(T(), W.hr, emp2Card, {})).rejects.toMatchObject({ status: 400 });
    v = await P().waiveSelf(T(), W.hr, emp2Card, { reason: "On leave during the window (test)" });
    expect(v).toMatchObject({ status: "hr_screening", selfEvalWaived: true, selfEvalWaiveReason: "On leave during the window (test)" });
  });

  it("HR sends both to the manager in one go; the manager is told", async () => {
    const r = await P().sendToManager(T(), W.hr, { ids: [empCard, emp2Card] });
    expect(r.sent.sort()).toEqual([empCard, emp2Card].sort());
    expect((await P().getScorecard(T(), W.mgr.principal, empCard)).status).toBe("manager_evaluation");
    expect((await outboxTopics("performance.to_manager")).filter((p) => p.userIds.includes(W.mgr.userId)).length).toBeGreaterThanOrEqual(2);
  });

  it("the manager sees the self-evaluation and scores; the employee does not see the manager's scores yet (AC-K07)", async () => {
    const mv = await P().getScorecard(T(), W.mgr.principal, empCard);
    expect(mv.items.find((i) => i.id === salesItem)!.selfScore).toBe("3.5000");
    await expect(P().saveManager(T(), W.mgr.principal, empCard, { items: [{ itemId: lateItem, actual: "0" }] })).rejects.toMatchObject({ status: 400, code: "reason_required" });
    await P().saveManager(T(), W.mgr.principal, empCard, {
      items: [
        { itemId: ownItem, managerScore: "4", managerComment: "Solid guide" },
        { itemId: salesItem, managerScore: "3", managerComment: "Close to target" },
        { itemId: lateItem, actual: "1", overrideReason: "One late day was an approved errand (test)", managerScore: "4" },
      ],
      overallComment: "Good period",
    });
    await expect(P().submitManager(T(), W.mgr.principal, emp2Card)).rejects.toMatchObject({ status: 422, code: "incomplete" });
    const ev = await P().getScorecard(T(), W.emp.principal, empCard);
    expect(ev.items.every((i) => i.managerScore === null)).toBe(true);
    expect(ev.managerComment).toBeNull();
    await expect(P().saveManager(T(), W.emp.principal, empCard, { items: [] })).rejects.toMatchObject({ status: 403 });
  });

  it("the manager submits; it goes back to HR, who can return it to the manager with a reason", async () => {
    expect((await P().submitManager(T(), W.mgr.principal, empCard)).status).toBe("hr_review");
    expect((await outboxTopics("performance.to_hr")).some((p) => p.scorecardId === empCard && p.stage === "review")).toBe(true);
    const back = await P().returnToManager(T(), W.hr, empCard, { reason: "Comment on the sales KPI (test)" });
    expect(back.status).toBe("manager_evaluation");
    await P().saveManager(T(), W.mgr.principal, empCard, { items: [{ itemId: salesItem, managerComment: "90% of a raised target" }] });
    await P().submitManager(T(), W.mgr.principal, empCard);
    await P().saveManager(T(), W.mgr.principal, emp2Card, { items: [{ itemId: (await P().getScorecard(T(), W.mgr.principal, emp2Card)).items[0]!.id, actual: "1", overrideReason: "Closed on time", managerScore: "5" }] });
    await P().submitManager(T(), W.mgr.principal, emp2Card);
  });

  it("closing the cycle is refused while scorecards are open", async () => {
    await expect(P().closeCycle(T(), W.hr, cycleId)).rejects.toMatchObject({ status: 409, code: "scorecards_open" });
  });

  it("HR finalizes: overall = weighted manager scores, rating from the scale; the employee now sees it (AC-K01, AC-K04)", async () => {
    const r = await P().finalize(T(), W.hr, { ids: [empCard, emp2Card] });
    expect(r.finalized.sort()).toEqual([empCard, emp2Card].sort());
    const v = await P().getScorecard(T(), W.emp.principal, empCard);
    // 4 x 40% + 3 x 30% + 4 x 30% = 3.7
    expect(v).toMatchObject({ status: "finalized", overallScore: "3.7000", ratingLabel: "Exceeds expectations" });
    expect(v.items.find((i) => i.id === salesItem)!.managerScore).toBe("3.0000");
    expect(v.can.acknowledge).toBe(true);
    expect((await outboxTopics("performance.finalized")).some((p) => p.userIds.includes(W.emp.userId))).toBe(true);
  });

  it("finalized ratings are private: payroll, an auditor without the grant, a colleague and another company cannot read them; HR's read is logged (AC-K07)", async () => {
    for (const p of [W.S.payroll.principal, W.S.auditor.principal, W.emp2.principal]) await expect(P().getScorecard(T(), p, empCard)).rejects.toMatchObject({ status: 404 });
    const other = await ctx.newTenant("perfflowb");
    const otherOwner = await principalOfOwner(ctx, other);
    await expect(P().getScorecard(other.tenantId, otherOwner, empCard)).rejects.toMatchObject({ status: 404 });
    await expect(P().getScorecard(T(), otherOwner, empCard)).rejects.toMatchObject({ status: 403 });
    const before = (await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'perf_scorecard' AND entity_id = $1`, [empCard]))[0].n;
    await P().getScorecard(T(), W.hr, empCard);
    await P().getScorecard(T(), W.emp.principal, empCard); // the person's own reads are not logged
    expect((await q(`SELECT count(*)::int AS n FROM access_log WHERE entity = 'perf_scorecard' AND entity_id = $1`, [empCard]))[0].n).toBe(before + 1);
  });
});

describe("K3: the lock, acknowledgement and reopen (AC-K06)", () => {
  it("a finalized scorecard cannot change through the API or directly in the database", async () => {
    await expect(P().saveManager(T(), W.mgr.principal, empCard, { items: [{ itemId: salesItem, managerScore: "5" }] })).rejects.toMatchObject({ status: 409 });
    await expect(P().addItem(T(), W.emp.principal, empCard, { title: "x", measureType: "binary", weight: "1" })).rejects.toMatchObject({ status: 409 });
    await expect(q(`UPDATE perf_scorecard SET overall_score = 5 WHERE id = $1`, [empCard])).rejects.toThrow(/finalized and locked/);
    await expect(q(`UPDATE perf_item SET manager_score = 5 WHERE id = $1`, [salesItem])).rejects.toThrow(/finalized and locked/);
    await expect(q(`DELETE FROM perf_scorecard WHERE id = $1`, [empCard])).rejects.toThrow(/never deleted/);
  });

  it("the employee acknowledges once, with a comment; after that even the acknowledgement is fixed", async () => {
    const v = await P().acknowledge(T(), W.emp.principal, empCard, { comment: "Thanks, agreed on most points" });
    expect(v.acknowledgedAt).not.toBeNull();
    await expect(P().acknowledge(T(), W.emp.principal, empCard, {})).rejects.toMatchObject({ status: 409 });
    await expect(P().acknowledge(T(), W.mgr.principal, empCard, {})).rejects.toMatchObject({ status: 403 });
    await expect(q(`UPDATE perf_scorecard SET employee_comment = 'changed' WHERE id = $1`, [empCard])).rejects.toThrow(/finalized and locked/);
  });

  it("reopening needs a reason and the owner's approval (performance_reopen); the old score is kept", async () => {
    await expect(P().requestReopen(T(), W.hr, empCard, {})).rejects.toMatchObject({ status: 400 });
    await expect(P().requestReopen(T(), W.mgr.principal, empCard, { reason: "x" })).rejects.toMatchObject({ status: 403 });
    await P().requestReopen(T(), W.hr, empCard, { reason: "Sales figures were corrected (test)" });
    await expect(P().requestReopen(T(), W.hr, empCard, { reason: "again" })).rejects.toMatchObject({ status: 409, code: "reopen_pending" });
    const [r] = await q(`SELECT * FROM perf_reopen WHERE scorecard_id = $1`, [empCard]);
    expect(r).toMatchObject({ status: "pending", previous_overall_score: "3.7000", previous_rating_label: "Exceeds expectations" });
    await expect(ctx.services.workflow.approve(T(), W.S.hr.user.userId, r.workflow_instance_id)).rejects.toThrow(); // HR asked: HR cannot approve
    await ctx.services.workflow.approve(T(), W.owner.userId, r.workflow_instance_id);
    await W.dispatch();
    const v = await P().getScorecard(T(), W.hr, empCard);
    expect(v).toMatchObject({ status: "hr_review", overallScore: null, acknowledgedAt: null, reopen: { status: "approved" } });
    expect((await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'perf_scorecard.reopened'`, [empCard])).length).toBe(1);
    // nothing else can slip through on the same connection afterwards
    await P().finalize(T(), W.hr, { ids: [empCard] });
    await expect(q(`UPDATE perf_scorecard SET overall_score = 1 WHERE id = $1`, [empCard])).rejects.toThrow(/finalized and locked/);
  });

  it("the cycle closes once every scorecard is finalized or withdrawn (AC-K01)", async () => {
    expect((await P().closeCycle(T(), W.hr, cycleId)).status).toBe("finalized");
  });

  it("each step wrote its audit entry", async () => {
    const actions = (await q(`SELECT DISTINCT action FROM audit_log WHERE tenant_id = $1 AND entity IN ('perf_scorecard','perf_item','perf_cycle')`, [T()])).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining([
      "perf_cycle.create", "perf_cycle.goal_setting", "perf_cycle.assessment", "perf_cycle.finalized", "perf_item.create", "perf_item.actual_override",
      "perf_scorecard.goals_submitted", "perf_scorecard.goals_rejected", "perf_scorecard.goals_approved", "perf_scorecard.self_submitted", "perf_scorecard.returned_to_employee",
      "perf_scorecard.self_waived", "perf_scorecard.sent_to_manager", "perf_scorecard.manager_submitted", "perf_scorecard.returned_to_manager", "perf_scorecard.finalized",
      "perf_scorecard.acknowledged", "perf_scorecard.reopened", "perf_scorecard.withdrawn",
    ]));
  });
});

describe("K3: notices reach people once, through the notification service (AC-K09)", () => {
  it("each event becomes one in-app notice per person, with no score in it", async () => {
    for (let i = 0; i < 3; i++) await notices.dispatchBatch(500);
    const rows = await q(`SELECT template_key, title, body FROM notification WHERE tenant_id = $1 AND user_id = $2 AND template_key LIKE 'performance.%' ORDER BY created_at`, [T(), W.emp.userId]);
    const keys = rows.map((r) => r.template_key);
    expect(keys).toEqual(expect.arrayContaining(["performance.goals_open", "performance.self_evaluation_open", "performance.returned", "performance.finalized"]));
    expect(keys.filter((k) => k === "performance.goals_open")).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/3\.7|Exceeds/);
    const hrRows = await q(`SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND template_key = 'performance.to_hr'`, [W.S.hr.user.userId]);
    expect(hrRows[0].n).toBeGreaterThanOrEqual(3);
    // a second delivery run adds nothing
    for (let i = 0; i < 2; i++) await notices.dispatchBatch(500);
    expect((await q(`SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND template_key = 'performance.to_hr'`, [W.S.hr.user.userId]))[0].n).toBe(hrRows[0].n);
  });
});

describe("K4 service: reports and export", () => {
  it("HR sees completion, the rating distribution and KPI achievement; the CSV export is logged; employees cannot", async () => {
    const r = await P().report(T(), W.hr, cycleId);
    expect(r.distribution.find((d) => d.label === "Exceeds expectations")!.count).toBe(1);
    expect(r.distribution.find((d) => d.label === "Outstanding")!.count).toBe(1);
    expect(r.byDepartment.reduce((a, d) => a + d.finalized, 0)).toBe(2);
    expect(r.kpis.map((k) => k.code)).toEqual(expect.arrayContaining(["SALES", "LATE", "(own KPI)"]));
    const csv = await P().exportCsv(T(), W.hr, cycleId);
    expect(csv.split("\r\n")[0]).toBe("Employee no,Employee,Department,Position,Reviewer,Status,Overall score,Rating,Acknowledged");
    expect(csv).toContain("3.7000");
    await expect(P().report(T(), W.emp.principal, cycleId)).rejects.toMatchObject({ status: 403 });
    await expect(P().exportCsv(T(), W.mgr.principal, cycleId)).rejects.toMatchObject({ status: 403 });
  });
});

describe("K3: mid-cycle changes and the daily sweep (AC-K08)", () => {
  let L: LeaveWorld;
  let c: string;

  beforeAll(async () => {
    L = await leaveWorld(ctx, "perfsweep");
    c = (await P().createCycle(L.T.tenantId, L.hr, {
      name: "2030 review (test)", periodStart: "2030-01-01", periodEnd: "2030-12-31", goalSettingOpen: "2030-01-01", goalSettingClose: "2030-01-31",
      assessmentOpen: "2030-12-01", assessmentClose: "2030-12-31",
    })).id;
    await P().openGoalSetting(L.T.tenantId, L.hr, c);
  });

  it("a manager change moves open scorecards to the new manager; a separated person's scorecard is withdrawn", async () => {
    const list = async () => (await P().listScorecards(L.T.tenantId, L.hr, { view: "all", cycleId: c })).items;
    const newMgr = await L.person("manager");
    const today = businessDate(ctx.clock.now());
    await ctx.services.employees.recordEvent(L.T.tenantId, L.hr, L.emp.empId, { eventType: "transfer", effectiveFrom: today, managerEmployeeId: newMgr.empId, reason: "New team (test)" });
    await ctx.services.employees.recordEvent(L.T.tenantId, L.hr, L.emp2.empId, { eventType: "separation", effectiveFrom: today, reason: "Resigned (test)" });
    const r = await P().sweep(L.T.tenantId);
    expect(r).toMatchObject({ reviewers: 1, withdrawn: 1, phases: 0 });
    const after = await list();
    expect(after.find((s) => s.employeeId === L.emp.empId)!.reviewerEmployeeId).toBe(newMgr.empId);
    expect(after.find((s) => s.employeeId === L.emp2.empId)!.status).toBe("withdrawn");
    // the new manager now sees it in their team list; the old one does not
    expect((await P().listScorecards(L.T.tenantId, newMgr.principal, { view: "team" })).items.map((s) => s.employeeId)).toContain(L.emp.empId);
    expect((await P().listScorecards(L.T.tenantId, L.mgr.principal, { view: "team" })).items.map((s) => s.employeeId)).not.toContain(L.emp.empId);
    // running it again changes nothing
    expect(await P().sweep(L.T.tenantId)).toMatchObject({ reviewers: 0, withdrawn: 0 });
  });

  it("the sweep runs every morning as a scheduled job", () => {
    expect(JOB_DEFINITIONS.find((j) => j.name === "performance.daily")).toEqual({ name: "performance.daily", cron: "45 6 * * *", tz: "Asia/Manila" });
  });
});
