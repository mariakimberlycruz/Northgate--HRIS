import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { businessDate, loadScope } from "./access.js";

type Row = Record<string, any>;

export type OrgKind = "company" | "branch" | "department" | "cost_center" | "job_grade" | "position";
export const ORG_KINDS: readonly OrgKind[] = ["company", "branch", "department", "cost_center", "job_grade", "position"];

const code = z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/, "letters, digits, hyphen and underscore, up to 32");
const nm = z.string().trim().min(1).max(200);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "not a UUID");

const SCHEMAS: Record<OrgKind, z.ZodType<Record<string, any>>> = {
  company: z.object({ code, name: nm }).strict(),
  branch: z.object({ companyId: uuid, code, name: nm }).strict(),
  department: z.object({ companyId: uuid.optional(), parentId: uuid.optional(), code, name: nm, headEmployeeId: uuid.optional() }).strict(),
  cost_center: z.object({ code, name: nm }).strict(),
  job_grade: z.object({ code, name: nm, rank: z.number().int().min(0).max(1000) }).strict(),
  position: z.object({ code, title: nm, departmentId: uuid.optional(), jobGradeId: uuid.optional(), headcount: z.number().int().min(1).max(100000).nullable().optional() }).strict(),
};

const PATCHES: Partial<Record<OrgKind, z.ZodType<Record<string, any>>>> = {
  department: z.object({ name: nm.optional(), parentId: uuid.nullable().optional(), headEmployeeId: uuid.nullable().optional() }).strict(),
  position: z.object({ title: nm.optional(), headcount: z.number().int().min(1).max(100000).nullable().optional(), status: z.enum(["active", "closed"]).optional() }).strict(),
};

const TABLE: Record<OrgKind, string> = {
  company: "company", branch: "branch", department: "department", cost_center: "cost_center", job_grade: "job_grade", position: "position",
};

const view = (kind: OrgKind, r: Row): Record<string, unknown> => {
  const base = { id: r["id"], code: r["code"] };
  switch (kind) {
    case "company": case "cost_center": return { ...base, name: r["name"] };
    case "branch": return { ...base, name: r["name"], companyId: r["company_id"] };
    case "department": return { ...base, name: r["name"], companyId: r["company_id"], parentId: r["parent_id"], headEmployeeId: r["head_employee_id"] };
    case "job_grade": return { ...base, name: r["name"], rank: r["rank"] };
    case "position": return { ...base, title: r["title"], departmentId: r["department_id"], jobGradeId: r["job_grade_id"], headcount: r["headcount"], status: r["status"] };
  }
};

const parse = (schema: z.ZodType<Record<string, any>>, input: unknown): Record<string, any> => {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw new DomainError(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
  return r.data;
};

/** Companies, branches, departments, cost centres, job grades and positions. */
export class OrgService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  private async can(tx: Tx, p: Principal, permission: "org.read" | "org.manage", companyId: string | undefined, tenantWide = false): Promise<void> {
    const scope = await loadScope(tx, p, businessDate(this.clock.now()));
    // creating a company is a tenant-wide act: a company-scoped grant is not enough
    const resolver = tenantWide ? { isInCompany: () => false } : scope;
    if (!authorize(p, permission, { tenantId: p.tenantId, ...(companyId ? { companyId } : {}) }, resolver).allowed) throw forbidden();
  }

  async list(tenantId: string, principal: Principal, kind: OrgKind): Promise<Array<Record<string, unknown>>> {
    if (!ORG_KINDS.includes(kind)) throw notFound("Org kind");
    return this.db.withTenant(tenantId, async (tx) => {
      await this.can(tx, principal, "org.read", undefined);
      const rows = await tx.query(`SELECT * FROM ${TABLE[kind]} WHERE deleted_at IS NULL ORDER BY code`);
      return rows.map((r) => view(kind, r));
    });
  }

  async create(tenantId: string, principal: Principal, kind: OrgKind, input: unknown): Promise<Record<string, any>> {
    if (!ORG_KINDS.includes(kind)) throw notFound("Org kind");
    const data = parse(SCHEMAS[kind], input);
    return this.db.withTenant(tenantId, async (tx) => {
      await this.can(tx, principal, "org.manage", data["companyId"], kind === "company");
      const dup = await tx.query(`SELECT 1 FROM ${TABLE[kind]} WHERE code = $1 AND deleted_at IS NULL`, [data["code"]]);
      if (dup.length > 0) throw new DomainError(409, "duplicate_code", `A ${kind.replace("_", " ")} with code ${data["code"]} already exists.`);
      const id = newId();
      const created = await this.insert(tx, kind, id, tenantId, principal.userId, data);
      await recordAudit(tx, {
        tenantId, action: `org.${kind}.create`, entity: kind, entityId: id, actorUserId: principal.userId,
        after: { code: data["code"] }, occurredAt: this.clock.now(),
      });
      return created;
    });
  }

  private async insert(tx: Tx, kind: OrgKind, id: string, tenantId: string, by: string, d: Record<string, any>): Promise<Record<string, any>> {
    const refCheck = async (table: string, ref: string | undefined, what: string) => {
      if (ref && (await tx.query(`SELECT 1 FROM ${table} WHERE id = $1 AND deleted_at IS NULL`, [ref])).length === 0) {
        throw new DomainError(400, "unknown_reference", `Unknown ${what}.`);
      }
    };
    let rows: Row[];
    switch (kind) {
      case "company":
        rows = await tx.query(`INSERT INTO company (id, tenant_id, code, name, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [id, tenantId, d["code"], d["name"], by]);
        break;
      case "branch":
        await refCheck("company", d["companyId"], "company");
        rows = await tx.query(`INSERT INTO branch (id, tenant_id, company_id, code, name, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [id, tenantId, d["companyId"], d["code"], d["name"], by]);
        break;
      case "department":
        await refCheck("company", d["companyId"], "company");
        await refCheck("department", d["parentId"], "parent department");
        await refCheck("employee", d["headEmployeeId"], "department head");
        rows = await tx.query(
          `INSERT INTO department (id, tenant_id, company_id, parent_id, code, name, head_employee_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [id, tenantId, d["companyId"] ?? null, d["parentId"] ?? null, d["code"], d["name"], d["headEmployeeId"] ?? null, by],
        );
        break;
      case "cost_center":
        rows = await tx.query(`INSERT INTO cost_center (id, tenant_id, code, name, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [id, tenantId, d["code"], d["name"], by]);
        break;
      case "job_grade":
        rows = await tx.query(`INSERT INTO job_grade (id, tenant_id, code, name, rank, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [id, tenantId, d["code"], d["name"], d["rank"], by]);
        break;
      case "position":
        await refCheck("department", d["departmentId"], "department");
        await refCheck("job_grade", d["jobGradeId"], "job grade");
        rows = await tx.query(
          `INSERT INTO position (id, tenant_id, code, title, department_id, job_grade_id, headcount, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [id, tenantId, d["code"], d["title"], d["departmentId"] ?? null, d["jobGradeId"] ?? null, d["headcount"] ?? null, by],
        );
        break;
    }
    return view(kind, rows[0]!);
  }

  /** Departments (name, parent, head) and positions (title, headcount, status). Looked up first, so another tenant's id is a 404. */
  async update(tenantId: string, principal: Principal, kind: OrgKind, id: string, patch: unknown): Promise<Record<string, any>> {
    const schema = PATCHES[kind];
    if (!schema) throw new DomainError(400, "not_editable", `A ${kind.replace("_", " ")} cannot be edited this way.`);
    if (!isUuid(id)) throw notFound("Item");
    return this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query(`SELECT * FROM ${TABLE[kind]} WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!row) throw notFound("Item");
      await this.can(tx, principal, "org.manage", row["company_id"] ?? undefined);
      const d = parse(schema, patch);
      if (Object.keys(d).length === 0) throw new DomainError(400, "validation_error", "Invalid request: nothing to change");
      if (kind === "department") {
        if (d["parentId"] === id) throw new DomainError(400, "validation_error", "A department cannot be its own parent.");
        if (d["headEmployeeId"] && (await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND deleted_at IS NULL`, [d["headEmployeeId"]])).length === 0) {
          throw new DomainError(400, "unknown_reference", "Unknown department head.");
        }
        if (d["parentId"]) {
          // refuse a loop: the new parent must not be this department or one of its descendants
          const [loop] = await tx.query(
            `WITH RECURSIVE sub(id) AS (SELECT id FROM department WHERE id = $1 UNION SELECT d.id FROM department d JOIN sub s ON d.parent_id = s.id)
             SELECT 1 FROM sub WHERE id = $2`, [id, d["parentId"]]);
          if (loop) throw new DomainError(400, "validation_error", "That would make the department its own ancestor.");
        }
        const sets: string[] = [];
        const vals: unknown[] = [id];
        for (const [k, col] of [["name", "name"], ["parentId", "parent_id"], ["headEmployeeId", "head_employee_id"]] as const) {
          if (k in d) {
            vals.push(d[k]);
            sets.push(`${col} = $${vals.length}`);
          }
        }
        await tx.query(`UPDATE department SET ${sets.join(", ")}, updated_by = $${vals.length + 1} WHERE id = $1`, [...vals, principal.userId]);
      } else {
        const sets: string[] = [];
        const vals: unknown[] = [id];
        for (const [k, col] of [["title", "title"], ["headcount", "headcount"], ["status", "status"]] as const) {
          if (k in d) {
            vals.push(d[k]);
            sets.push(`${col} = $${vals.length}`);
          }
        }
        await tx.query(`UPDATE position SET ${sets.join(", ")}, updated_by = $${vals.length + 1} WHERE id = $1`, [...vals, principal.userId]);
      }
      await recordAudit(tx, { tenantId, action: `org.${kind}.update`, entity: kind, entityId: id, actorUserId: principal.userId, after: { changed: Object.keys(d) }, occurredAt: this.clock.now() });
      const [after] = await tx.query(`SELECT * FROM ${TABLE[kind]} WHERE id = $1`, [id]);
      return view(kind, after!);
    });
  }
}
