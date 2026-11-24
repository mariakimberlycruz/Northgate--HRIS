import { z } from "zod";
import { isUuid, newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { notFound } from "@northgate/validation";
import { checkBands, weightsTotal } from "./scoring.js";
import { dec, decimal, fail, isHr, MEASURE_TYPES, needAnyPerf, needHr, parseWith, SYSTEM_SOURCES, weight, type PerformanceDeps, type Row } from "./common.js";

// The rating scale, the KPI library and templates (Block K1). Only HR (performance.manage) changes them; everyone with a KPI permission reads
// the active ones, to pick KPIs and see what the labels mean.

export interface BandView { minScore: string; maxScore: string; label: string }
export interface ScaleView { id: string; name: string; minScore: string; maxScore: string; isDefault: boolean; active: boolean; bands: BandView[] }
export interface KpiView {
  id: string; code: string; name: string; description: string | null; howMeasured: string | null; measureType: string; unit: string | null;
  systemSource: string | null; direction: string | null; active: boolean;
}
export interface TemplateView { id: string; name: string; positionId: string | null; active: boolean; items: Array<{ kpiId: string; kpiCode: string; kpiName: string; weight: string; defaultTarget: string | null }> }

/** The default scale every company starts with (AK5, D306). Company data from then on: HR may change or replace it. */
export const DEFAULT_SCALE = {
  name: "Standard 1 to 5",
  minScore: "1",
  maxScore: "5",
  bands: [
    { minScore: "1", maxScore: "1.8", label: "Unsatisfactory" },
    { minScore: "1.8", maxScore: "2.6", label: "Needs improvement" },
    { minScore: "2.6", maxScore: "3.4", label: "Meets expectations" },
    { minScore: "3.4", maxScore: "4.2", label: "Exceeds expectations" },
    { minScore: "4.2", maxScore: "5", label: "Outstanding" },
  ],
};

const scaleInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    minScore: decimal,
    maxScore: decimal,
    bands: z.array(z.object({ minScore: decimal, maxScore: decimal, label: z.string().trim().min(1).max(60) }).strict()).min(1).max(10),
    isDefault: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();

const kpiInput = z
  .object({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_-]{0,31}$/, "capital letters, digits, - and _, starting with a letter"),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).nullish(),
    howMeasured: z.string().trim().max(500).nullish(),
    measureType: z.enum(MEASURE_TYPES),
    unit: z.string().trim().max(20).nullish(),
    systemSource: z.enum(SYSTEM_SOURCES).nullish(),
    direction: z.enum(["higher_better", "lower_better"]).nullish(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => (v.measureType === "system") === Boolean(v.systemSource && v.direction), {
    message: "a system KPI needs systemSource and direction, and only a system KPI may have them",
  });

const templateInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    positionId: z.string().uuid().nullish(),
    active: z.boolean().optional(),
    items: z.array(z.object({ kpiId: z.string().uuid(), weight, defaultTarget: decimal.nullish() }).strict()).max(15),
  })
  .strict();

const scaleView = (s: Row, bands: Row[]): ScaleView => ({
  id: s["id"], name: s["name"], minScore: dec(s["min_score"], 4)!, maxScore: dec(s["max_score"], 4)!, isDefault: s["is_default"], active: s["active"],
  bands: bands.filter((b) => b["scale_id"] === s["id"]).sort((a, b) => a["sort"] - b["sort"]).map((b) => ({ minScore: dec(b["min_score"], 4)!, maxScore: dec(b["max_score"], 4)!, label: b["label"] })),
});
const kpiView = (k: Row): KpiView => ({
  id: k["id"], code: k["code"], name: k["name"], description: k["description"] ?? null, howMeasured: k["how_measured"] ?? null, measureType: k["measure_type"],
  unit: k["unit"] ?? null, systemSource: k["system_source"] ?? null, direction: k["direction"] ?? null, active: k["active"],
});

export class PerformanceLibrary {
  constructor(private readonly d: PerformanceDeps) {}

  private audit(tx: Tx, tenantId: string, p: Principal, action: string, entity: string, entityId: string, after?: Record<string, unknown>) {
    return recordAudit(tx, { tenantId, action, entity, entityId, actorUserId: p.userId, ...(after ? { after } : {}), occurredAt: this.d.clock.now() });
  }

  // -- rating scales ------------------------------------------------------------------------------------------------------------------

  /** Creates the default scale when the company has none yet. Called before anything that needs a scale. */
  async ensureDefaultScale(tx: Tx, tenantId: string, actorUserId: string | null): Promise<string> {
    const [have] = await tx.query(`SELECT id FROM perf_rating_scale WHERE is_default AND deleted_at IS NULL`);
    if (have) return have["id"];
    const id = newId();
    await tx.query(`INSERT INTO perf_rating_scale (id, tenant_id, name, min_score, max_score, is_default, created_by) VALUES ($1,$2,$3,$4,$5,true,$6)`,
      [id, tenantId, DEFAULT_SCALE.name, DEFAULT_SCALE.minScore, DEFAULT_SCALE.maxScore, actorUserId]);
    await this.writeBands(tx, tenantId, id, DEFAULT_SCALE.bands);
    await recordAudit(tx, { tenantId, action: "perf_rating_scale.seed_default", entity: "perf_rating_scale", entityId: id, actorUserId, occurredAt: this.d.clock.now() });
    return id;
  }

  private async writeBands(tx: Tx, tenantId: string, scaleId: string, bands: BandView[]) {
    await tx.query(`DELETE FROM perf_rating_band WHERE scale_id = $1`, [scaleId]);
    const sorted = [...bands].sort((a, b) => Number(a.minScore) - Number(b.minScore));
    for (let i = 0; i < sorted.length; i++) {
      const b = sorted[i]!;
      await tx.query(`INSERT INTO perf_rating_band (id, tenant_id, scale_id, min_score, max_score, label, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [newId(), tenantId, scaleId, b.minScore, b.maxScore, b.label, i]);
    }
  }

  async scaleById(tx: Tx, id: string): Promise<ScaleView | null> {
    const [s] = await tx.query(`SELECT * FROM perf_rating_scale WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!s) return null;
    return scaleView(s, await tx.query(`SELECT * FROM perf_rating_band WHERE scale_id = $1`, [id]));
  }

  async listScales(tenantId: string, p: Principal): Promise<{ items: ScaleView[] }> {
    needAnyPerf(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensureDefaultScale(tx, tenantId, p.userId);
      const scales = await tx.query(`SELECT * FROM perf_rating_scale WHERE deleted_at IS NULL ${isHr(p, tenantId) ? "" : "AND active"} ORDER BY is_default DESC, lower(name)`);
      const bands = await tx.query(`SELECT * FROM perf_rating_band`);
      return { items: scales.map((s) => scaleView(s, bands)) };
    });
  }

  private checkScale(v: z.infer<typeof scaleInput>) {
    if (Number(v.maxScore) <= Number(v.minScore) || Number(v.minScore) < 0 || Number(v.maxScore) > 100) throw fail(400, "invalid_scale", "The highest score must be above the lowest, between 0 and 100.");
    const bad = checkBands({ min: v.minScore, max: v.maxScore }, v.bands);
    if (bad) throw fail(400, "invalid_bands", bad);
  }

  async createScale(tenantId: string, p: Principal, input: unknown): Promise<ScaleView> {
    needHr(p, tenantId);
    const v = parseWith(scaleInput, input);
    this.checkScale(v);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensureDefaultScale(tx, tenantId, p.userId);
      if (v.isDefault) await tx.query(`UPDATE perf_rating_scale SET is_default = false WHERE is_default AND deleted_at IS NULL`);
      const id = newId();
      await tx.query(`INSERT INTO perf_rating_scale (id, tenant_id, name, min_score, max_score, is_default, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, tenantId, v.name, v.minScore, v.maxScore, v.isDefault ?? false, v.active ?? true, p.userId]);
      await this.writeBands(tx, tenantId, id, v.bands);
      await this.audit(tx, tenantId, p, "perf_rating_scale.create", "perf_rating_scale", id, { name: v.name, minScore: v.minScore, maxScore: v.maxScore, bands: v.bands.length });
      return (await this.scaleById(tx, id))!;
    });
  }

  /** A scale used by a cycle that has started keeps its numbers; only its name and labels may change then. */
  async updateScale(tenantId: string, p: Principal, id: string, input: unknown): Promise<ScaleView> {
    needHr(p, tenantId);
    if (!isUuid(id)) throw notFound("Rating scale");
    return this.d.db.withTenant(tenantId, async (tx) => {
      // the record first, then the body: another company's id is always a 404 (D267)
      const before = await this.scaleById(tx, id);
      if (!before) throw notFound("Rating scale");
      const v = parseWith(scaleInput, input);
      this.checkScale(v);
      const [used] = await tx.query(`SELECT 1 FROM perf_cycle WHERE rating_scale_id = $1 AND status NOT IN ('draft','cancelled') AND deleted_at IS NULL LIMIT 1`, [id]);
      const sameNumbers = before.minScore === dec(v.minScore, 4) && before.maxScore === dec(v.maxScore, 4) && before.bands.length === v.bands.length
        && v.bands.every((b, i) => dec(b.minScore, 4) === before.bands[i]?.minScore && dec(b.maxScore, 4) === before.bands[i]?.maxScore);
      if (used && !sameNumbers) throw fail(409, "scale_in_use", "This scale is used by a cycle that has started: only its name and band labels can change. Make a new scale instead.");
      if (v.isDefault) await tx.query(`UPDATE perf_rating_scale SET is_default = false WHERE is_default AND id <> $1 AND deleted_at IS NULL`, [id]);
      if (before.isDefault && v.isDefault === false) throw fail(409, "default_needed", "Choose another default scale first.");
      await tx.query(`UPDATE perf_rating_scale SET name = $2, min_score = $3, max_score = $4, is_default = $5, active = $6, updated_by = $7 WHERE id = $1`,
        [id, v.name, v.minScore, v.maxScore, v.isDefault ?? before.isDefault, v.active ?? before.active, p.userId]);
      await this.writeBands(tx, tenantId, id, v.bands);
      await this.audit(tx, tenantId, p, "perf_rating_scale.update", "perf_rating_scale", id, { name: v.name, minScore: v.minScore, maxScore: v.maxScore, bands: v.bands.length });
      return (await this.scaleById(tx, id))!;
    });
  }

  // -- KPI library ----------------------------------------------------------------------------------------------------------------------

  async listKpis(tenantId: string, p: Principal): Promise<{ items: KpiView[] }> {
    needAnyPerf(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => ({
      items: (await tx.query(`SELECT * FROM perf_kpi WHERE deleted_at IS NULL ${isHr(p, tenantId) ? "" : "AND active"} ORDER BY code`)).map(kpiView),
    }));
  }

  async createKpi(tenantId: string, p: Principal, input: unknown): Promise<KpiView> {
    needHr(p, tenantId);
    const v = parseWith(kpiInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM perf_kpi WHERE code = $1 AND deleted_at IS NULL`, [v.code])).length) throw fail(409, "duplicate_code", "A KPI with that code already exists.");
      const id = newId();
      await tx.query(
        `INSERT INTO perf_kpi (id, tenant_id, code, name, description, how_measured, measure_type, unit, system_source, direction, active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, tenantId, v.code, v.name, v.description || null, v.howMeasured || null, v.measureType, v.unit || null, v.systemSource ?? null, v.direction ?? null, v.active ?? true, p.userId],
      );
      await this.audit(tx, tenantId, p, "perf_kpi.create", "perf_kpi", id, { code: v.code, measureType: v.measureType });
      return kpiView((await tx.query(`SELECT * FROM perf_kpi WHERE id = $1`, [id]))[0]!);
    });
  }

  /** Changing a library KPI never changes scorecards already made from it: they hold their own copy. */
  async updateKpi(tenantId: string, p: Principal, id: string, input: unknown): Promise<KpiView> {
    needHr(p, tenantId);
    if (!isUuid(id)) throw notFound("KPI");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [k] = await tx.query(`SELECT * FROM perf_kpi WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!k) throw notFound("KPI");
      const v = parseWith(kpiInput, input);
      if ((await tx.query(`SELECT 1 FROM perf_kpi WHERE code = $1 AND id <> $2 AND deleted_at IS NULL`, [v.code, id])).length) throw fail(409, "duplicate_code", "A KPI with that code already exists.");
      await tx.query(
        `UPDATE perf_kpi SET code = $2, name = $3, description = $4, how_measured = $5, measure_type = $6, unit = $7, system_source = $8, direction = $9, active = $10, updated_by = $11 WHERE id = $1`,
        [id, v.code, v.name, v.description || null, v.howMeasured || null, v.measureType, v.unit || null, v.systemSource ?? null, v.direction ?? null, v.active ?? k["active"], p.userId],
      );
      await this.audit(tx, tenantId, p, "perf_kpi.update", "perf_kpi", id, { code: v.code, measureType: v.measureType, active: v.active ?? k["active"] });
      return kpiView((await tx.query(`SELECT * FROM perf_kpi WHERE id = $1`, [id]))[0]!);
    });
  }

  // -- templates ------------------------------------------------------------------------------------------------------------------------

  private async templateViews(tx: Tx, where: string, args: unknown[]): Promise<TemplateView[]> {
    const ts = await tx.query(`SELECT * FROM perf_template t WHERE t.deleted_at IS NULL ${where} ORDER BY lower(t.name)`, args);
    if (!ts.length) return [];
    const items = await tx.query(
      `SELECT i.*, k.code, k.name AS kname FROM perf_template_item i JOIN perf_kpi k ON k.id = i.kpi_id WHERE i.template_id = ANY($1::uuid[]) ORDER BY i.sort`,
      [ts.map((t) => t["id"])],
    );
    return ts.map((t) => ({
      id: t["id"], name: t["name"], positionId: t["position_id"] ?? null, active: t["active"],
      items: items.filter((i) => i["template_id"] === t["id"]).map((i) => ({ kpiId: i["kpi_id"], kpiCode: i["code"], kpiName: i["kname"], weight: dec(i["weight"], 2)!, defaultTarget: dec(i["default_target"], 4) })),
    }));
  }

  async listTemplates(tenantId: string, p: Principal): Promise<{ items: TemplateView[] }> {
    needHr(p, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => ({ items: await this.templateViews(tx, "", []) }));
  }

  private async checkTemplate(tx: Tx, v: z.infer<typeof templateInput>) {
    if (v.items.length > 0 && weightsTotal(v.items.map((i) => i.weight)) !== "100.00") {
      throw fail(422, "weights_not_100", `The weights add up to ${weightsTotal(v.items.map((i) => i.weight))}%; they must add up to exactly 100%.`);
    }
    const kpis = await tx.query(`SELECT id, code, measure_type FROM perf_kpi WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [v.items.map((i) => i.kpiId)]);
    for (const i of v.items) {
      const k = kpis.find((x) => x["id"] === i.kpiId);
      if (!k) throw fail(400, "unknown_kpi", "A KPI in the template is not in the library.");
      if (["higher_better", "lower_better", "system"].includes(k["measure_type"]) && (!i.defaultTarget || Number(i.defaultTarget) <= 0)) {
        throw fail(400, "target_required", `KPI ${k["code"]} needs a target above 0.`);
      }
    }
    if (v.positionId && !(await tx.query(`SELECT 1 FROM position WHERE id = $1 AND deleted_at IS NULL`, [v.positionId])).length) throw notFound("Position");
  }

  private async writeTemplateItems(tx: Tx, tenantId: string, id: string, v: z.infer<typeof templateInput>) {
    await tx.query(`DELETE FROM perf_template_item WHERE template_id = $1`, [id]);
    let n = 0;
    for (const i of v.items) {
      await tx.query(`INSERT INTO perf_template_item (id, tenant_id, template_id, kpi_id, weight, default_target, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [newId(), tenantId, id, i.kpiId, i.weight, i.defaultTarget ?? null, n++]);
    }
  }

  async createTemplate(tenantId: string, p: Principal, input: unknown): Promise<TemplateView> {
    needHr(p, tenantId);
    const v = parseWith(templateInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.checkTemplate(tx, v);
      if (v.positionId && (await tx.query(`SELECT 1 FROM perf_template WHERE position_id = $1 AND active AND deleted_at IS NULL`, [v.positionId])).length) {
        throw fail(409, "position_has_template", "That position already has an active template.");
      }
      const id = newId();
      await tx.query(`INSERT INTO perf_template (id, tenant_id, name, position_id, active, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, tenantId, v.name, v.positionId ?? null, v.active ?? true, p.userId]);
      await this.writeTemplateItems(tx, tenantId, id, v);
      await this.audit(tx, tenantId, p, "perf_template.create", "perf_template", id, { name: v.name, items: v.items.length });
      return (await this.templateViews(tx, "AND t.id = $1", [id]))[0]!;
    });
  }

  async updateTemplate(tenantId: string, p: Principal, id: string, input: unknown): Promise<TemplateView> {
    needHr(p, tenantId);
    if (!isUuid(id)) throw notFound("Template");
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!(await tx.query(`SELECT 1 FROM perf_template WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id])).length) throw notFound("Template");
      const v = parseWith(templateInput, input);
      await this.checkTemplate(tx, v);
      if (v.positionId && (v.active ?? true) && (await tx.query(`SELECT 1 FROM perf_template WHERE position_id = $1 AND active AND id <> $2 AND deleted_at IS NULL`, [v.positionId, id])).length) {
        throw fail(409, "position_has_template", "That position already has an active template.");
      }
      await tx.query(`UPDATE perf_template SET name = $2, position_id = $3, active = $4, updated_by = $5 WHERE id = $1`, [id, v.name, v.positionId ?? null, v.active ?? true, p.userId]);
      await this.writeTemplateItems(tx, tenantId, id, v);
      await this.audit(tx, tenantId, p, "perf_template.update", "perf_template", id, { name: v.name, items: v.items.length });
      return (await this.templateViews(tx, "AND t.id = $1", [id]))[0]!;
    });
  }
}
