import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate, loadScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";

// The 201 file's document types and requirement rules (decision D269, Slice 1).
// A company's catalogue of document types is its own data (seeded from Ron's Part A checklist, unconfirmed by counsel). Rules make
// a type required, or not, for a company, an employment type or a position. Who must have what for one employee is worked out here.

type Row = Record<string, any>;

export const DOCUMENT_CATEGORIES = ["hiring", "identity", "government_tax", "education", "medical", "family", "employment", "discipline", "separation", "other"] as const;
export const REQUIRED_LEVELS = ["required", "if_applicable", "optional"] as const;
const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual"] as const;
const MANAGE = "file201.manage";

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const parseWith = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
  return r.data;
};

const editable = {
  name: z.string().trim().min(1).max(120),
  category: z.enum(DOCUMENT_CATEGORIES),
  requiredLevel: z.enum(REQUIRED_LEVELS),
  hasExpiry: z.boolean(),
  sensitive: z.boolean(),
  suppliedBy: z.string().trim().max(80).nullable(),
  retentionMonths: z.number().int().min(0).max(1200).nullable(),
  sortOrder: z.number().int().min(0).max(100000),
};
// counsel's confirmation and the code itself are not editable: .strict() refuses them
const createInput = z
  .object({
    code: z.string().regex(/^[a-z0-9_]{2,40}$/, "lower-case letters, digits and underscore, 2 to 40"),
    name: editable.name,
    category: editable.category,
    requiredLevel: editable.requiredLevel,
    hasExpiry: editable.hasExpiry.optional(),
    sensitive: editable.sensitive.optional(),
    suppliedBy: editable.suppliedBy.optional(),
    retentionMonths: editable.retentionMonths.optional(),
    sortOrder: editable.sortOrder.optional(),
  })
  .strict();
const updateInput = z
  .object({
    name: editable.name.optional(),
    category: editable.category.optional(),
    requiredLevel: editable.requiredLevel.optional(),
    hasExpiry: editable.hasExpiry.optional(),
    sensitive: editable.sensitive.optional(),
    suppliedBy: editable.suppliedBy.optional(),
    retentionMonths: editable.retentionMonths.optional(),
    sortOrder: editable.sortOrder.optional(),
    active: z.boolean().optional(),
  })
  .strict();
const uuid = z.string().refine(isUuid, "must be an id");
const ruleInput = z
  .object({
    documentTypeId: uuid,
    companyId: uuid.nullable().optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
    positionId: uuid.nullable().optional(),
    requirement: z.enum(["required", "not_required"]),
  })
  .strict()
  .refine((v) => Boolean(v.companyId || v.employmentType || v.positionId), "a rule needs at least one of companyId, employmentType, positionId");

export interface DocumentTypeView {
  id: string;
  code: string;
  name: string;
  category: string;
  requiredLevel: string;
  hasExpiry: boolean;
  sensitive: boolean;
  suppliedBy: string | null;
  retentionMonths: number | null;
  counselConfirmed: boolean;
  inChecklist: boolean;
  sortOrder: number;
  active: boolean;
}

export interface RequirementLine {
  documentTypeId: string;
  code: string;
  name: string;
  category: string;
  requiredLevel: string;
  sensitive: boolean;
  hasExpiry: boolean;
  required: boolean;
  /** 'rule' when a requirement rule decided it, 'default' when the type's own level did. */
  source: "rule" | "default";
  ruleId?: string;
}

const typeView = (r: Row): DocumentTypeView => ({
  id: r["id"], code: r["code"], name: r["name"], category: r["category"], requiredLevel: r["required_level"], hasExpiry: r["has_expiry"], sensitive: r["sensitive"],
  suppliedBy: r["supplied_by"], retentionMonths: r["retention_months"], counselConfirmed: r["counsel_confirmed"], inChecklist: r["in_checklist"], sortOrder: r["sort_order"], active: r["active"],
});
/** What the audit log keeps of a type: its settings, nothing else. */
const auditShape = (v: DocumentTypeView) => ({ code: v.code, name: v.name, category: v.category, requiredLevel: v.requiredLevel, hasExpiry: v.hasExpiry, sensitive: v.sensitive, retentionMonths: v.retentionMonths, active: v.active });

const COLS: Record<string, string> = {
  name: "name", category: "category", requiredLevel: "required_level", hasExpiry: "has_expiry", sensitive: "sensitive",
  suppliedBy: "supplied_by", retentionMonths: "retention_months", sortOrder: "sort_order", active: "active",
};

interface Rule {
  id: string;
  companyId: string | null;
  employmentType: string | null;
  positionId: string | null;
  requirement: "required" | "not_required";
}

/**
 * Whether one type is required for one person: the most specific matching rule wins (most conditions met); between equally specific
 * rules that disagree, "required" wins. No matching rule: required when the type's level is 'required'.
 */
export function decideRequirement(level: string, rules: Rule[], person: { companyId: string | null; employmentType: string | null; positionId: string | null }): { required: boolean; rule?: Rule } {
  let best: Rule | undefined;
  let bestWeight = -1;
  for (const r of rules) {
    if (r.companyId !== null && r.companyId !== person.companyId) continue;
    if (r.employmentType !== null && r.employmentType !== person.employmentType) continue;
    if (r.positionId !== null && r.positionId !== person.positionId) continue;
    const weight = (r.companyId ? 1 : 0) + (r.employmentType ? 1 : 0) + (r.positionId ? 1 : 0);
    if (weight > bestWeight || (weight === bestWeight && r.requirement === "required" && best?.requirement !== "required")) {
      best = r;
      bestWeight = weight;
    }
  }
  if (best) return { required: best.requirement === "required", rule: best };
  return { required: level === "required" };
}

export class DocumentTypeService {
  constructor(private readonly d: { db: Db; clock: Clock }) {}

  private manager(p: Principal, tenantId: string): void {
    if (!authorize(p, MANAGE, { tenantId }).allowed) throw forbidden();
  }

  /** The company's types, ordered as Part A lists them. Anyone signed in may read the active ones (an employee needs them to upload). */
  async list(tenantId: string, principal: Principal, o: { includeInactive?: boolean } = {}): Promise<DocumentTypeView[]> {
    if (principal.tenantId !== tenantId) throw forbidden();
    const all = o.includeInactive === true && authorize(principal, MANAGE, { tenantId }).allowed;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT * FROM document_type WHERE deleted_at IS NULL ${all ? "" : "AND active"} ORDER BY sort_order, name, id`);
      return rows.map(typeView);
    });
  }

  async create(tenantId: string, principal: Principal, input: unknown): Promise<DocumentTypeView> {
    this.manager(principal, tenantId);
    const v = parseWith(createInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM document_type WHERE code = $1`, [v.code])).length > 0) throw fail(409, "duplicate_code", "A document type with that code already exists.");
      const [row] = await tx.query(
        `INSERT INTO document_type (id, tenant_id, code, name, category, required_level, has_expiry, sensitive, supplied_by, retention_months, sort_order, in_checklist, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [newId(), tenantId, v.code, v.name, v.category, v.requiredLevel, v.hasExpiry ?? false, v.sensitive ?? false, v.suppliedBy ?? null, v.retentionMonths ?? null, v.sortOrder ?? 1000, v.category !== "other", principal.userId],
      );
      const view = typeView(row!);
      await recordAudit(tx, { tenantId, action: "document_type.create", entity: "document_type", entityId: view.id, actorUserId: principal.userId, after: auditShape(view), occurredAt: this.d.clock.now() });
      return view;
    });
  }

  async update(tenantId: string, principal: Principal, id: string, input: unknown): Promise<DocumentTypeView> {
    this.manager(principal, tenantId);
    if (!isUuid(id)) throw notFound("Document type");
    return this.d.db.withTenant(tenantId, async (tx) => {
      // the record first, then the body: another company's id is a 404 whatever the body says (as D267)
      const [cur] = await tx.query(`SELECT * FROM document_type WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!cur) throw notFound("Document type");
      const v = parseWith(updateInput, input);
      const sets: string[] = [];
      const args: unknown[] = [id];
      for (const [k, col] of Object.entries(COLS)) {
        const val = (v as Record<string, unknown>)[k];
        if (val === undefined) continue;
        args.push(val);
        sets.push(`${col} = $${args.length}`);
      }
      if (sets.length === 0) return typeView(cur);
      args.push(principal.userId);
      const [row] = await tx.query(`UPDATE document_type SET ${sets.join(", ")}, updated_by = $${args.length}, version = version + 1 WHERE id = $1 RETURNING *`, args);
      const before = typeView(cur);
      const after = typeView(row!);
      await recordAudit(tx, { tenantId, action: "document_type.update", entity: "document_type", entityId: id, actorUserId: principal.userId, before: auditShape(before), after: auditShape(after), occurredAt: this.d.clock.now() });
      return after;
    });
  }

  /** Finds an active type by code for an upload; null when the company has no such active type. */
  static async activeCode(tx: Tx, code: unknown): Promise<string | null> {
    if (typeof code !== "string" || !/^[a-z0-9_]{2,40}$/.test(code)) return null;
    const [r] = await tx.query(`SELECT code FROM document_type WHERE code = $1 AND active AND deleted_at IS NULL`, [code]);
    return r ? (r["code"] as string) : null;
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Requirement rules
  // -------------------------------------------------------------------------------------------------------------------------------

  async listRules(tenantId: string, principal: Principal): Promise<Array<Record<string, unknown>>> {
    this.manager(principal, tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `SELECT r.*, t.code AS type_code FROM document_requirement_rule r JOIN document_type t ON t.id = r.document_type_id
          WHERE r.deleted_at IS NULL ORDER BY t.sort_order, t.code, r.created_at, r.id`,
      );
      return rows.map((r) => ({
        id: r["id"], documentTypeId: r["document_type_id"], documentTypeCode: r["type_code"], companyId: r["company_id"], employmentType: r["employment_type"],
        positionId: r["position_id"], requirement: r["requirement"],
      }));
    });
  }

  async createRule(tenantId: string, principal: Principal, input: unknown): Promise<{ id: string }> {
    this.manager(principal, tenantId);
    const v = parseWith(ruleInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      // every id must be this company's own; another company's is simply not found (RLS)
      if ((await tx.query(`SELECT 1 FROM document_type WHERE id = $1 AND deleted_at IS NULL`, [v.documentTypeId])).length === 0) throw notFound("Document type");
      if (v.companyId) {
        if ((await tx.query(`SELECT 1 FROM company WHERE id = $1 AND deleted_at IS NULL`, [v.companyId])).length === 0) throw notFound("Company");
        const scope = await loadScope(tx, principal, businessDate(this.d.clock.now()));
        if (!authorize(principal, MANAGE, { tenantId, companyId: v.companyId }, { isInCompany: scope.isInCompany! }).allowed) throw forbidden();
      }
      if (v.positionId && (await tx.query(`SELECT 1 FROM position WHERE id = $1 AND deleted_at IS NULL`, [v.positionId])).length === 0) throw notFound("Position");
      const dup = await tx.query(
        `SELECT 1 FROM document_requirement_rule WHERE document_type_id = $1 AND company_id IS NOT DISTINCT FROM $2 AND employment_type IS NOT DISTINCT FROM $3
            AND position_id IS NOT DISTINCT FROM $4 AND deleted_at IS NULL`,
        [v.documentTypeId, v.companyId ?? null, v.employmentType ?? null, v.positionId ?? null],
      );
      if (dup.length > 0) throw fail(409, "duplicate_rule", "A rule for this type with the same conditions already exists. Remove it first.");
      const id = newId();
      await tx.query(
        `INSERT INTO document_requirement_rule (id, tenant_id, document_type_id, company_id, employment_type, position_id, requirement, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, tenantId, v.documentTypeId, v.companyId ?? null, v.employmentType ?? null, v.positionId ?? null, v.requirement, principal.userId],
      );
      await recordAudit(tx, {
        tenantId, action: "document_rule.create", entity: "document_requirement_rule", entityId: id, actorUserId: principal.userId,
        after: { documentTypeId: v.documentTypeId, companyId: v.companyId ?? null, employmentType: v.employmentType ?? null, positionId: v.positionId ?? null, requirement: v.requirement },
        occurredAt: this.d.clock.now(),
      });
      return { id };
    });
  }

  async deleteRule(tenantId: string, principal: Principal, id: string): Promise<void> {
    this.manager(principal, tenantId);
    if (!isUuid(id)) throw notFound("Rule");
    await this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT * FROM document_requirement_rule WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!r) throw notFound("Rule");
      await tx.query(`UPDATE document_requirement_rule SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [id, this.d.clock.now(), principal.userId]);
      await recordAudit(tx, {
        tenantId, action: "document_rule.delete", entity: "document_requirement_rule", entityId: id, actorUserId: principal.userId,
        before: { documentTypeId: r["document_type_id"], requirement: r["requirement"] }, occurredAt: this.d.clock.now(),
      });
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // One employee's requirements
  // -------------------------------------------------------------------------------------------------------------------------------

  /**
   * Every active checklist type with whether this person must have it. Seen by the person themself and by those who manage the 201
   * file for their company; not by their manager (Part B: managers see no 201 documents by default) or other staff.
   */
  async requirementsFor(tenantId: string, principal: Principal, employeeId: string): Promise<{ employeeId: string; requirements: RequirementLine[] }> {
    if (!isUuid(employeeId)) throw notFound("Employee");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [emp] = await tx.query(`SELECT id, user_id, company_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [employeeId]);
      if (!emp) throw notFound("Employee");
      const today = businessDate(this.d.clock.now());
      const self = emp["user_id"] !== null && emp["user_id"] === principal.userId;
      if (!self) {
        const scope = await loadScope(tx, principal, today);
        if (!authorize(principal, MANAGE, { tenantId, companyId: emp["company_id"], subjectId: emp["id"] }, { isInCompany: scope.isInCompany! }).allowed) throw forbidden();
      }
      // today's employment; for someone not yet started or already gone, the nearest one
      const [job] = await tx.query(
        `SELECT employment_type, position_id FROM employment WHERE employee_id = $1 AND deleted_at IS NULL
          ORDER BY (effective_from <= $2::date) DESC, CASE WHEN effective_from <= $2::date THEN effective_from END DESC NULLS LAST, effective_from ASC LIMIT 1`,
        [employeeId, today],
      );
      const person = { companyId: emp["company_id"] as string | null, employmentType: (job?.["employment_type"] ?? null) as string | null, positionId: (job?.["position_id"] ?? null) as string | null };
      const typesRows = await tx.query(`SELECT * FROM document_type WHERE active AND in_checklist AND deleted_at IS NULL ORDER BY sort_order, name, id`);
      const ruleRows = await tx.query(`SELECT * FROM document_requirement_rule WHERE deleted_at IS NULL`);
      const byType = new Map<string, Rule[]>();
      for (const r of ruleRows) {
        const list = byType.get(r["document_type_id"]) ?? [];
        list.push({ id: r["id"], companyId: r["company_id"], employmentType: r["employment_type"], positionId: r["position_id"], requirement: r["requirement"] });
        byType.set(r["document_type_id"], list);
      }
      const requirements = typesRows.map((t): RequirementLine => {
        const d = decideRequirement(t["required_level"], byType.get(t["id"]) ?? [], person);
        return {
          documentTypeId: t["id"], code: t["code"], name: t["name"], category: t["category"], requiredLevel: t["required_level"], sensitive: t["sensitive"], hasExpiry: t["has_expiry"],
          required: d.required, source: d.rule ? "rule" : "default", ...(d.rule ? { ruleId: d.rule.id } : {}),
        };
      });
      return { employeeId, requirements };
    });
  }
}
