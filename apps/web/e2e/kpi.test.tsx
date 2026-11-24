import "./dom-install";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, PASSWORD, type TestContext } from "../../../tests/integration/harness";
import { payrollWorld, type PayrollWorld } from "../../../tests/integration/payroll-helpers";
import { expectAccessible, openApp, type Page } from "./driver";

// KPI Block K4 (AC-K10, web): the employee enters their own KPIs with weight %, sends them for approval and self-evaluates; HR screens
// and sends to the manager; the manager scores; HR finalizes. Every screen and dialog is checked with axe. Made-up company and people only.
let ctx: TestContext;
let W: PayrollWorld;
let cycleId: string;
const pages: Page[] = [];
const P = () => ctx.services.performance;
const T = () => W.T.tenantId;
const as = async (who: { email: string }, route: string) => {
  const p = await openApp(ctx, W.T, { email: who.email, password: PASSWORD }, route);
  pages.push(p);
  return p;
};
const ctl = (p: Page, name: string) => { const el = p.host.querySelector(`[aria-label="${name}"]`); if (!el) throw new Error(`No control "${name}"`); return el; };
const empCard = async () => (await P().listScorecards(T(), W.hr, { view: "all", cycleId })).items.find((s) => s.employeeId === W.emp.empId)!.id;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await payrollWorld(ctx, "e2e-kpi", { rules: false });
  P().register(W.outbox);
  await P().createKpi(T(), W.hr, { code: "SALES", name: "Units sold", measureType: "higher_better", unit: "units" });
  cycleId = (await P().createCycle(T(), W.hr, {
    name: "2030 review (test)", periodStart: "2030-01-01", periodEnd: "2030-12-31", goalSettingOpen: "2030-01-01", goalSettingClose: "2030-01-31",
    assessmentOpen: "2030-12-01", assessmentClose: "2030-12-31", selfEval: { mode: "selected", employeeIds: [W.emp.empId] },
  })).id;
  await P().openGoalSetting(T(), W.hr, cycleId);
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("KPI scorecards on the website (AC-K10)", () => {
  it("the employee enters their own KPI with details and weight %, and cannot send until the weights make 100%", async () => {
    const p = await as(W.emp, "#/kpi");
    await p.waitFor(() => p.text().includes("2030 review (test)"), "my scorecard");
    await expectAccessible(p, "My KPIs");
    await p.click(p.button("Add KPI"));
    await p.waitFor(() => p.host.querySelector("[role=dialog]"), "the KPI dialog");
    await p.type(p.field("KPI"), "Publish the onboarding guide (test)");
    await p.type(p.field("Details (optional)"), "All ten chapters, reviewed by HR");
    await p.type(p.field("How it is measured (optional)"), "Chapters published");
    await p.choose(p.field("How it is scored"), "percent");
    await p.type(p.field("Weight (%)"), "60");
    await p.waitFor(() => p.text().includes("All KPIs together: 60% of 100%"), "the running total");
    await p.attach(p.field("Attach a file (optional)"), new File(["%PDF-1.4 outline (test)"], "outline.pdf", { type: "application/pdf" }));
    expect(await p.axe()).toEqual([]);
    await p.click(p.host.querySelector("[role=dialog] button[type=submit]")!); // "Add KPI" in the dialog (the page's + button has the same name)
    await p.waitFor(() => p.text().includes("KPI added."), "the KPI saved");
    expect(p.text()).toContain("All ten chapters, reviewed by HR");
    expect(p.host.querySelector('button[aria-label="Download outline.pdf"]')).not.toBeNull();
    expect(p.text()).toContain("Weights: 60% of 100%");
    expect((p.button("Send goals for approval") as HTMLButtonElement).disabled).toBe(true);

    // a KPI from the company's list, with a target, for the other 40%
    await p.click(p.button("Add KPI"));
    await p.waitFor(() => p.host.querySelector("[role=dialog]"), "the KPI dialog");
    const lib = p.field("From the company's list (optional)") as HTMLSelectElement;
    await p.waitFor(() => lib.options.length > 1, "the library");
    await p.choose(lib, [...lib.options].find((o) => o.textContent?.includes("SALES"))!.value);
    await p.type(p.field("Weight (%)"), "40");
    await p.type(p.field("Target"), "120");
    await p.click([...p.host.querySelectorAll("[role=dialog] button[type=submit]")][0]!);
    await p.waitFor(() => p.text().includes("Weights: 100% of 100%"), "the weights at 100%");
    await p.click(p.button("Send goals for approval"));
    await p.waitFor(() => p.text().includes("Your goals were sent for approval."), "the goals sent");
    expect(p.text()).toContain("Goals waiting for approval");
  });

  it("after approval and the assessment opening, the employee enters the % accomplished and scores, and it goes to HR", async () => {
    const id = await empCard();
    const inst = (await ctx.admin.query(`SELECT goals_instance_id FROM perf_scorecard WHERE id = $1`, [id])).rows[0].goals_instance_id;
    await ctx.services.workflow.approve(T(), W.mgr.userId, inst);
    await W.dispatch();
    await P().openAssessment(T(), W.hr, cycleId);
    const p = await as(W.emp, "#/kpi");
    await p.waitFor(() => p.text().includes("Self-evaluation"), "the self-evaluation");
    await p.type(ctl(p, "% accomplished for Publish the onboarding guide (test)"), "90");
    await p.type(ctl(p, "Actual for Units sold"), "108");
    await p.type(ctl(p, "Your score for Publish the onboarding guide (test)"), "4");
    await p.type(ctl(p, "Your score for Units sold"), "3");
    await p.type(ctl(p, "Your comment on Units sold"), "Good quarter");
    await expectAccessible(p, "My KPIs");
    await p.click(p.button("Submit to HR"));
    await p.waitFor(() => p.text().includes("Your self-evaluation was sent to HR."), "sent to HR");
    expect(p.text()).toContain("With HR (after self-evaluation)");
  });

  it("HR sees it under To screen and sends it to the manager", async () => {
    const p = await as(W.S.hr.user, "#/kpi/review");
    await p.waitFor(() => p.text().includes("To screen (1)"), "the screening queue");
    await expectAccessible(p, "KPI scorecards");
    const row = [...p.host.querySelectorAll("input[type=checkbox]")].find((c) => c.getAttribute("aria-label")?.startsWith("Select ")) as HTMLInputElement;
    await p.check(row);
    await p.click(p.button("Send 1 to managers"));
    await p.waitFor(() => p.text().includes("1 sent to their managers."), "sent");
  });

  it("the manager scores each KPI on Team KPIs and submits; it goes back to HR", async () => {
    const p = await as(W.mgr, "#/kpi/team");
    await p.waitFor(() => p.text().includes("1 waiting for your evaluation"), "the waiting scorecard");
    await expectAccessible(p, "Team KPIs");
    await p.click([...p.host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("2030 review (test) scorecard"))!);
    await p.waitFor(() => p.text().includes("Good quarter"), "the self-evaluation shown to the manager");
    await p.type(ctl(p, "Score for Publish the onboarding guide (test)"), "4");
    await p.type(ctl(p, "Score for Units sold"), "3");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Submit to HR"));
    await p.waitFor(() => p.text().includes("Your evaluation was sent to HR."), "sent to HR");
  });

  it("HR finalizes from Final review; the result and the report show", async () => {
    const p = await as(W.S.hr.user, "#/kpi/review");
    await p.waitFor(() => p.text().includes("Final review (1)"), "the review queue");
    await p.click(p.button("Final review (1)"));
    await p.click([...p.host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("scorecard") && b.textContent === "Open")!);
    await p.waitFor(() => p.button("Finalize"), "the HR actions");
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Finalize"));
    await p.waitFor(() => p.text().includes("Finalized and locked."), "finalized");
    // 4 x 60% + 3 x 40% = 3.6, "Exceeds expectations" on the default scale
    expect(p.text()).toContain("3.6");
    expect(p.text()).toContain("Exceeds expectations");
    await p.waitFor(() => p.text().includes("Completion by department"), "the report");
  });

  it("the employee sees the final result and acknowledges it", async () => {
    const p = await as(W.emp, "#/kpi");
    await p.waitFor(() => p.text().includes("Acknowledge your result"), "the result");
    expect(p.text()).toContain("Exceeds expectations");
    await expectAccessible(p, "My KPIs");
    await p.click(p.button("Acknowledge"));
    await p.waitFor(() => p.text().includes("Thank you, acknowledged."), "acknowledged");
  });

  it("HR's setup screens and the new-review dialog are accessible", async () => {
    const p = await as(W.S.hr.user, "#/kpi/setup?tab=cycles");
    await p.waitFor(() => p.text().includes("2030 review (test)"), "the reviews");
    await expectAccessible(p, "KPI setup");
    await p.click(p.button("New review"));
    await p.waitFor(() => p.host.querySelector("[role=dialog]"), "the dialog");
    await p.choose(p.field("Who does a self-evaluation?"), "selected");
    await p.waitFor(() => p.text().includes("Departments"), "the selection");
    expect(await p.axe()).toEqual([]);
    for (const tab of ["library", "templates", "scale"]) {
      await p.go(`#/kpi/setup?tab=${tab}`);
      await p.waitFor(() => p.host.querySelector("table"), `the ${tab} tab`);
      expect(await p.axe(), tab).toEqual([]);
    }
  });
});
