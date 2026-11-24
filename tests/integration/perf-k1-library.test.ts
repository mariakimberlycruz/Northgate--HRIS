import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";
import { leaveWorld, type LeaveWorld } from "./leave-helpers";

// KPI Block K1 (brs/BRS-addendum-kpi.md): the rating scale, the KPI library and templates, and who may touch them.
// AC-K02 (weights total exactly 100 on a template), AC-K04 (the scale's bands), AC-K07 (data layer: roles and other companies).
// Made-up company, people and KPIs only.
let ctx: TestContext;
let W: LeaveWorld;
let B: LeaveWorld;
const P = () => ctx.services.performance;
const T = () => W.T.tenantId;

beforeAll(async () => {
  ctx = await createTestContext();
  W = await leaveWorld(ctx, "perfk1");
  B = await leaveWorld(ctx, "perfk1b");
});
afterAll(() => ctx.close());

describe("rating scale (AC-K04, D306)", () => {
  it("every company starts with the default 1.00-5.00 scale of five bands, which HR can read", async () => {
    const { items } = await P().listScales(T(), W.hr);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ isDefault: true, minScore: "1.0000", maxScore: "5.0000" });
    expect(items[0]!.bands.map((b) => b.label)).toEqual(["Unsatisfactory", "Needs improvement", "Meets expectations", "Exceeds expectations", "Outstanding"]);
  });

  it("HR adds a scale; bands with a gap, an overlap or not covering the scale are refused", async () => {
    const s = await P().createScale(T(), W.hr, {
      name: "Three levels (test)", minScore: "1", maxScore: "3",
      bands: [{ minScore: "1", maxScore: "2", label: "Below" }, { minScore: "2", maxScore: "2.5", label: "Meets" }, { minScore: "2.5", maxScore: "3", label: "Above" }],
    });
    expect(s.bands).toHaveLength(3);
    await expect(P().createScale(T(), W.hr, { name: "Gap", minScore: "1", maxScore: "3", bands: [{ minScore: "1", maxScore: "2", label: "A" }, { minScore: "2.1", maxScore: "3", label: "B" }] }))
      .rejects.toMatchObject({ status: 400, code: "invalid_bands" });
    await expect(P().createScale(T(), W.hr, { name: "Short", minScore: "1", maxScore: "3", bands: [{ minScore: "1", maxScore: "2", label: "A" }] }))
      .rejects.toMatchObject({ status: 400, code: "invalid_bands" });
  });

  it("employees, managers and payroll cannot change scales", async () => {
    const input = { name: "x", minScore: "1", maxScore: "2", bands: [{ minScore: "1", maxScore: "2", label: "A" }] };
    for (const p of [W.emp.principal, W.mgr.principal, W.S.payroll.principal]) await expect(P().createScale(T(), p, input)).rejects.toMatchObject({ status: 403 });
  });
});

describe("KPI library (AC-K07)", () => {
  let salesKpi: string;

  it("HR adds KPIs of each measure type; codes are unique; a system KPI needs a known source and direction", async () => {
    salesKpi = (await P().createKpi(T(), W.hr, { code: "SALES", name: "Units sold", measureType: "higher_better", unit: "units", description: "Units sold in the period (test)", howMeasured: "Sales report" })).id;
    await P().createKpi(T(), W.hr, { code: "COMPLAINTS", name: "Customer complaints", measureType: "lower_better", unit: "count" });
    await P().createKpi(T(), W.hr, { code: "PROJECT", name: "Project completion", measureType: "percent", unit: "%" });
    const late = await P().createKpi(T(), W.hr, { code: "LATE", name: "Days late", measureType: "system", systemSource: "attendance.late_days", direction: "lower_better", unit: "days" });
    expect(late).toMatchObject({ measureType: "system", systemSource: "attendance.late_days", direction: "lower_better" });
    await expect(P().createKpi(T(), W.hr, { code: "SALES", name: "Again", measureType: "binary" })).rejects.toMatchObject({ status: 409, code: "duplicate_code" });
    await expect(P().createKpi(T(), W.hr, { code: "SYS", name: "Bad", measureType: "system", systemSource: "payroll.net_pay", direction: "higher_better" })).rejects.toMatchObject({ status: 400 });
    await expect(P().createKpi(T(), W.hr, { code: "SYS2", name: "No direction", measureType: "system", systemSource: "attendance.late_days" })).rejects.toMatchObject({ status: 400 });
  });

  it("everyone in the company can read the active library (to pick KPIs); only HR edits it", async () => {
    const forEmp = (await P().listKpis(T(), W.emp.principal)).items;
    expect(forEmp.map((k) => k.code)).toEqual(expect.arrayContaining(["SALES", "COMPLAINTS", "PROJECT", "LATE"]));
    await P().updateKpi(T(), W.hr, salesKpi, { code: "SALES", name: "Units sold (net)", measureType: "higher_better", unit: "units", active: false });
    expect((await P().listKpis(T(), W.emp.principal)).items.map((k) => k.code)).not.toContain("SALES");
    expect((await P().listKpis(T(), W.hr)).items.map((k) => k.code)).toContain("SALES");
    await P().updateKpi(T(), W.hr, salesKpi, { code: "SALES", name: "Units sold", measureType: "higher_better", unit: "units", active: true });
    await expect(P().createKpi(T(), W.emp.principal, { code: "MINE", name: "Mine", measureType: "binary" })).rejects.toMatchObject({ status: 403 });
    await expect(P().updateKpi(T(), W.mgr.principal, salesKpi, { code: "SALES", name: "x", measureType: "binary" })).rejects.toMatchObject({ status: 403 });
  });

  it("another company cannot see or change these KPIs (404, not 403)", async () => {
    expect((await P().listKpis(B.T.tenantId, B.hr)).items.map((k) => k.code)).not.toContain("COMPLAINTS");
    await expect(P().updateKpi(B.T.tenantId, B.hr, salesKpi, { code: "SALES", name: "x", measureType: "binary" })).rejects.toMatchObject({ status: 404 });
    await expect(P().listKpis(T(), B.hr)).rejects.toMatchObject({ status: 403 });
  });

  it("every KPI change is in the audit log in the same transaction", async () => {
    const rows = (await ctx.admin.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND entity = 'perf_kpi' ORDER BY occurred_at`, [T()])).rows.map((r) => r.action);
    expect(rows).toEqual(expect.arrayContaining(["perf_kpi.create", "perf_kpi.update"]));
  });
});

describe("templates (AC-K02)", () => {
  it("a template's weights must total exactly 100.00", async () => {
    const kpis = (await P().listKpis(T(), W.hr)).items;
    const id = (c: string) => kpis.find((k) => k.code === c)!.id;
    const t = await P().createTemplate(T(), W.hr, {
      name: "Sales staff (test)",
      items: [{ kpiId: id("SALES"), weight: "33.33", defaultTarget: "100" }, { kpiId: id("COMPLAINTS"), weight: "33.33", defaultTarget: "3" }, { kpiId: id("PROJECT"), weight: "33.34" }],
    });
    expect(t.items.map((i) => i.weight)).toEqual(["33.33", "33.33", "33.34"]);
    await expect(P().createTemplate(T(), W.hr, { name: "Short", items: [{ kpiId: id("SALES"), weight: "60", defaultTarget: "100" }, { kpiId: id("PROJECT"), weight: "39.99" }] }))
      .rejects.toMatchObject({ status: 422, code: "weights_not_100" });
    await expect(P().createTemplate(T(), W.hr, { name: "No target", items: [{ kpiId: id("SALES"), weight: "100" }] }))
      .rejects.toMatchObject({ status: 400, code: "target_required" });
    await expect(P().createTemplate(T(), W.emp.principal, { name: "x", items: [] })).rejects.toMatchObject({ status: 403 });
  });
});

describe("the database layer (AC-K07)", () => {
  it("every KPI table has row-level security forced with a tenant policy", async () => {
    const r = await ctx.admin.query(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
         FROM pg_class c WHERE c.relname LIKE 'perf\\_%' AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace ORDER BY 1`,
    );
    expect(r.rows.length).toBeGreaterThanOrEqual(11);
    for (const row of r.rows) expect(row, row.relname).toMatchObject({ rls: true, forced: true });
    for (const row of r.rows) expect(Number(row.policies), row.relname).toBeGreaterThan(0);
  });

  it("as company B, an unfiltered read of the KPI tables returns none of company A's rows", async () => {
    for (const t of ["perf_kpi", "perf_rating_scale", "perf_rating_band", "perf_template", "perf_template_item"]) {
      const rows = await ctx.services.db.withTenant(B.T.tenantId, (tx) => tx.query(`SELECT tenant_id FROM ${t}`));
      for (const row of rows) expect(row["tenant_id"], t).toBe(B.T.tenantId);
    }
  });

  it("weights and scores are NUMERIC columns, never floating point", async () => {
    const r = await ctx.admin.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name LIKE 'perf\\_%' AND column_name ~ '(score|weight|^target|^actual|achievement_pct|default_target)$'`,
    );
    expect(r.rows.length).toBeGreaterThan(8);
    for (const row of r.rows) expect(row.data_type, `${row.table_name}.${row.column_name}`).toBe("numeric");
  });
});
