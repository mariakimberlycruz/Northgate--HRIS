import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate, CURRENT_EMPLOYMENT, loadScope } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { decideRequirement } from "./types201.js";

// The 201 file's per-employee checklist (decision D269, Slice 2): for each type the person must have, what is on file and whether HR
// has verified it; completion; HR's requests for documents; and the list HR uses to find incomplete files.

type Row = Record<string, any>;
export type ChecklistStatus = "missing" | "uploaded" | "verified" | "expiring" | "expired";
/** A verified document expiring within this many days is 'expiring' (it still counts as complete until the day it expires). */
export const EXPIRING_DAYS = 30;
const MANAGE = "file201.manage";

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export interface ChecklistItem {
  documentTypeId: string;
  code: string;
  name: string;
  category: string;
  required: boolean;
  sensitive: boolean;
  hasExpiry: boolean;
  status: ChecklistStatus;
  documentId: string | null;
  title: string | null;
  currentVersion: number | null;
  expiresOn: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  /** An open request HR made for this type, if any. */
  requestId: string | null;
}
export interface Checklist {
  employeeId: string;
  required: number;
  complete: number;
  percent: number;
  items: ChecklistItem[];
}

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** One document's place on the checklist. Expired wins; then unverified; then expiring; otherwise verified. */
export function documentStatus(d: { expiresOn: string | null; verified: boolean }, today: string): ChecklistStatus {
  if (d.expiresOn !== null && d.expiresOn < today) return "expired";
  if (!d.verified) return "uploaded";
  if (d.expiresOn !== null && d.expiresOn <= addDays(today, EXPIRING_DAYS)) return "expiring";
  return "verified";
}
const counts = (s: ChecklistStatus) => s === "verified" || s === "expiring";

/** Whether the principal manages the 201 file of this employee (their company). */
export async function manages201(tx: Tx, principal: Principal, emp: Row, today: string): Promise<boolean> {
  const scope = await loadScope(tx, principal, today);
  return authorize(principal, MANAGE, { tenantId: emp["tenant_id"], companyId: emp["company_id"], subjectId: emp["id"] }, { isInCompany: scope.isInCompany! }).allowed;
}

/** Builds the checklists of several employees at once, inside the caller's tenant transaction. */
export async function buildChecklists(tx: Tx, emps: Row[], today: string): Promise<Map<string, Checklist>> {
  const out = new Map<string, Checklist>();
  if (emps.length === 0) return out;
  const ids = emps.map((e) => e["id"] as string);
  const types = await tx.query(`SELECT * FROM document_type WHERE active AND in_checklist AND deleted_at IS NULL ORDER BY sort_order, name, id`);
  const rules = await tx.query(`SELECT * FROM document_requirement_rule WHERE deleted_at IS NULL`);
  const jobs = await tx.query(
    `SELECT DISTINCT ON (employee_id) employee_id, employment_type, position_id FROM employment WHERE employee_id = ANY($1) AND deleted_at IS NULL
      ORDER BY employee_id, (effective_from <= $2::date) DESC, CASE WHEN effective_from <= $2::date THEN effective_from END DESC NULLS LAST, effective_from ASC`,
    [ids, today],
  );
  // the most recent active document of each type, per person
  const docs = await tx.query(
    `SELECT DISTINCT ON (d.employee_id, d.doc_type) d.id, d.employee_id, d.doc_type, d.title, d.current_version, d.verified_version, d.verified_at,
            to_char(d.expires_on,'YYYY-MM-DD') AS exp_s, u.display_name AS verifier
       FROM document d LEFT JOIN app_user u ON u.id = d.verified_by
      WHERE d.employee_id = ANY($1) AND d.deleted_at IS NULL AND d.status = 'active'
      ORDER BY d.employee_id, d.doc_type, d.created_at DESC, d.id DESC`,
    [ids],
  );
  const requests = await tx.query(`SELECT id, employee_id, document_type_id FROM document_request WHERE employee_id = ANY($1) AND status = 'open' AND deleted_at IS NULL`, [ids]);

  const rulesByType = new Map<string, Array<{ id: string; companyId: string | null; employmentType: string | null; positionId: string | null; requirement: "required" | "not_required" }>>();
  for (const r of rules) {
    const l = rulesByType.get(r["document_type_id"]) ?? [];
    l.push({ id: r["id"], companyId: r["company_id"], employmentType: r["employment_type"], positionId: r["position_id"], requirement: r["requirement"] });
    rulesByType.set(r["document_type_id"], l);
  }
  const jobOf = new Map(jobs.map((j) => [j["employee_id"] as string, j]));
  const docOf = new Map(docs.map((d) => [`${d["employee_id"]}:${d["doc_type"]}`, d]));
  const reqOf = new Map(requests.map((r) => [`${r["employee_id"]}:${r["document_type_id"]}`, r["id"] as string]));

  for (const e of emps) {
    const job = jobOf.get(e["id"]);
    const person = { companyId: e["company_id"] ?? null, employmentType: job?.["employment_type"] ?? null, positionId: job?.["position_id"] ?? null };
    const items: ChecklistItem[] = [];
    for (const t of types) {
      const required = decideRequirement(t["required_level"], rulesByType.get(t["id"]) ?? [], person).required;
      const d = docOf.get(`${e["id"]}:${t["code"]}`);
      const requestId = reqOf.get(`${e["id"]}:${t["id"]}`) ?? null;
      if (!required && !d && !requestId) continue;
      const status: ChecklistStatus = d ? documentStatus({ expiresOn: d["exp_s"], verified: d["verified_version"] !== null && d["verified_version"] === d["current_version"] }, today) : "missing";
      items.push({
        documentTypeId: t["id"], code: t["code"], name: t["name"], category: t["category"], required, sensitive: t["sensitive"], hasExpiry: t["has_expiry"], status,
        documentId: d?.["id"] ?? null, title: d?.["title"] ?? null, currentVersion: d?.["current_version"] ?? null, expiresOn: d?.["exp_s"] ?? null,
        verifiedAt: d?.["verified_at"] ? (d["verified_at"] as Date).toISOString() : null, verifiedByName: d?.["verifier"] ?? null, requestId,
      });
    }
    const req = items.filter((i) => i.required);
    const complete = req.filter((i) => counts(i.status)).length;
    out.set(e["id"], { employeeId: e["id"], required: req.length, complete, percent: req.length === 0 ? 100 : Math.floor((complete * 100) / req.length), items });
  }
  return out;
}

const requestInput = z
  .object({
    documentTypeId: z.string().refine(isUuid, "must be an id"),
    note: z.string().trim().max(500).optional(),
    dueOn: z.string().refine(isDate, "a date like 2027-01-31").optional(),
  })
  .strict();

// -------------------------------------------------------------------------------------------------------------------------------
// Settings and reminders (Slice 4)
// -------------------------------------------------------------------------------------------------------------------------------

export interface File201Settings {
  reminderDays: number[];
  remindEmployee: boolean;
  warnOnRegularization: boolean;
}
export const DEFAULT_201_SETTINGS: File201Settings = { reminderDays: [7, 30], remindEmployee: true, warnOnRegularization: true };

export async function loadSettings201(tx: Tx): Promise<File201Settings> {
  const [s] = await tx.query(`SELECT reminder_days, remind_employee, warn_on_regularization FROM file201_settings WHERE deleted_at IS NULL`);
  if (!s) return { ...DEFAULT_201_SETTINGS, reminderDays: [...DEFAULT_201_SETTINGS.reminderDays] };
  return { reminderDays: (s["reminder_days"] as number[]).map(Number), remindEmployee: s["remind_employee"], warnOnRegularization: s["warn_on_regularization"] };
}

/**
 * The daily reminder (run with the document expiry sweep): on each reminder day after a person's hire date, an incomplete file
 * raises one notice to HR and, if the company wants it, one to the employee. Counts only, never document details. Once per day.
 */
export async function sweepReminders201(tx: Tx, tenantId: string, today: string, enqueue: (e: { tenantId: string; topic: string; dedupeKey: string; payload: Record<string, unknown> }) => Promise<void>): Promise<number> {
  const s = await loadSettings201(tx);
  if (s.reminderDays.length === 0) return 0;
  const emps = await tx.query(
    `SELECT id, tenant_id, user_id, company_id, (($1::date) - date_hired) AS days FROM employee
      WHERE deleted_at IS NULL AND status IN ('pre_hire', 'active', 'on_leave') AND (($1::date) - date_hired) = ANY($2::int[])`,
    [today, s.reminderDays],
  );
  if (emps.length === 0) return 0;
  const lists = await buildChecklists(tx, emps, today);
  let raised = 0;
  for (const e of emps) {
    const c = lists.get(e["id"])!;
    if (c.complete >= c.required) continue;
    const req = c.items.filter((i) => i.required);
    const payload = {
      employeeId: e["id"], daysSinceHire: Number(e["days"]), required: c.required, complete: c.complete,
      missing: req.filter((i) => i.status === "missing" || i.status === "expired").length, awaitingVerification: req.filter((i) => i.status === "uploaded").length,
    };
    const targets: Array<{ topic: string; extra: Record<string, unknown> }> = [{ topic: "file201.missing", extra: {} }];
    if (s.remindEmployee && e["user_id"]) targets.push({ topic: "file201.missing_self", extra: { userId: e["user_id"] } });
    for (const t of targets) {
      const dedupeKey = `${t.topic}:${e["id"]}:${today}`;
      if ((await tx.query(`SELECT 1 FROM outbox WHERE dedupe_key = $1`, [dedupeKey])).length > 0) continue;
      await enqueue({ tenantId, topic: t.topic, dedupeKey, payload: { ...payload, ...t.extra } });
      raised++;
    }
  }
  return raised;
}

const settingsInput = z
  .object({
    reminderDays: z.array(z.number().int().min(1).max(365)).max(10).optional(),
    remindEmployee: z.boolean().optional(),
    warnOnRegularization: z.boolean().optional(),
  })
  .strict();

export const CATEGORIES_201 =["hiring", "identity", "government_tax", "education", "medical", "family", "employment", "discipline", "separation", "other"] as const;

export class File201Service {
  constructor(private readonly d: { db: Db; clock: Clock }) {}

  async settings(tenantId: string, principal: Principal): Promise<File201Settings> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    return this.d.db.withTenant(tenantId, (tx) => loadSettings201(tx));
  }

  async setSettings(tenantId: string, principal: Principal, input: unknown): Promise<File201Settings> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    const r = settingsInput.safeParse(input ?? {});
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const before = await loadSettings201(tx);
      const after: File201Settings = {
        reminderDays: r.data.reminderDays ? [...new Set(r.data.reminderDays)].sort((a, b) => a - b) : before.reminderDays,
        remindEmployee: r.data.remindEmployee ?? before.remindEmployee,
        warnOnRegularization: r.data.warnOnRegularization ?? before.warnOnRegularization,
      };
      await tx.query(
        `INSERT INTO file201_settings (id, tenant_id, reminder_days, remind_employee, warn_on_regularization, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$6)
         ON CONFLICT (tenant_id) DO UPDATE SET reminder_days = EXCLUDED.reminder_days, remind_employee = EXCLUDED.remind_employee,
           warn_on_regularization = EXCLUDED.warn_on_regularization, updated_by = EXCLUDED.updated_by, version = file201_settings.version + 1`,
        [newId(), tenantId, after.reminderDays, after.remindEmployee, after.warnOnRegularization, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "file201.settings", entity: "file201_settings", entityId: null, actorUserId: principal.userId, before: { ...before }, after: { ...after }, occurredAt: this.d.clock.now() });
      return after;
    });
  }

  /**
   * The warning shown when HR regularizes someone whose 201 file is incomplete (Part B: a warning, not a block). Empty when the file
   * is complete, the company switched the warning off, or the caller may not see the file.
   */
  async regularizationWarnings(tenantId: string, principal: Principal, employeeId: string): Promise<Array<Record<string, unknown>>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!(await loadSettings201(tx)).warnOnRegularization) return [];
      const emp = await this.employee(tx, employeeId);
      if (!(await manages201(tx, principal, emp, this.today()))) return [];
      const c = (await buildChecklists(tx, [emp], this.today())).get(emp["id"])!;
      if (c.complete >= c.required) return [];
      return [{ code: "file201_incomplete", required: c.required, complete: c.complete, percent: c.percent, message: `The 201 file is ${c.percent}% complete (${c.complete} of ${c.required} required documents verified). The regularization was recorded.` }];
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Category access (Slice 3): which roles open which category. Seen by those who manage the 201 file; changed by the owner only.
  // -------------------------------------------------------------------------------------------------------------------------------

  async categoryAccess(tenantId: string, principal: Principal): Promise<{ categories: Array<{ category: string; roles: string[] }> }> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`SELECT category, role_key FROM document_category_access ORDER BY category, role_key`);
      return { categories: CATEGORIES_201.map((c) => ({ category: c, roles: rows.filter((r) => r["category"] === c).map((r) => r["role_key"] as string) })) };
    });
  }

  async setCategoryAccess(tenantId: string, principal: Principal, input: unknown): Promise<{ category: string; roles: string[] }> {
    // who opens medical and discipline files is the owner's call: a tenant-wide grant, not HR's company-wide one
    if (principal.tenantId !== tenantId || !principal.grants.some((g) => g.permission === MANAGE && g.scope === "tenant")) throw forbidden();
    const r = z.object({ category: z.enum(CATEGORIES_201), roles: z.array(z.string().regex(/^[a-z0-9_]{1,64}$/)).max(50) }).strict().safeParse(input ?? {});
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const roles = [...new Set(r.data.roles)].sort();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const known = new Set((await tx.query(`SELECT key FROM role WHERE deleted_at IS NULL`)).map((x) => x["key"] as string));
      const unknown = roles.filter((k) => !known.has(k));
      if (unknown.length > 0) throw fail(400, "validation_error", `Invalid request: unknown role ${unknown.join(", ")}.`);
      const before = (await tx.query(`SELECT role_key FROM document_category_access WHERE category = $1 ORDER BY role_key`, [r.data.category])).map((x) => x["role_key"] as string);
      await tx.query(`DELETE FROM document_category_access WHERE category = $1`, [r.data.category]);
      for (const k of roles) {
        await tx.query(`INSERT INTO document_category_access (id, tenant_id, category, role_key, created_by) VALUES ($1,$2,$3,$4,$5)`, [newId(), tenantId, r.data.category, k, principal.userId]);
      }
      await recordAudit(tx, {
        tenantId, action: "file201.category_access", entity: "document_category_access", entityId: null, actorUserId: principal.userId,
        before: { category: r.data.category, roles: before }, after: { category: r.data.category, roles }, occurredAt: this.d.clock.now(),
      });
      return { category: r.data.category, roles };
    });
  }

  private today(): string {
    return businessDate(this.d.clock.now());
  }

  private async employee(tx: Tx, id: string): Promise<Row> {
    if (!isUuid(id)) throw notFound("Employee");
    const [e] = await tx.query(`SELECT id, tenant_id, user_id, company_id, employee_no, first_name, last_name, status, to_char(date_hired,'YYYY-MM-DD') AS hired FROM employee WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!e) throw notFound("Employee");
    return e;
  }

  /** The person themself, or someone who manages their 201 file. Anyone else (their manager included) is refused. */
  private async selfOrManager(tx: Tx, principal: Principal, emp: Row): Promise<"self" | "manage"> {
    if (await manages201(tx, principal, emp, this.today())) return "manage";
    if (emp["user_id"] !== null && emp["user_id"] === principal.userId) return "self";
    throw forbidden();
  }

  async checklist(tenantId: string, principal: Principal, employeeId: string): Promise<Checklist> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.employee(tx, employeeId);
      await this.selfOrManager(tx, principal, emp);
      return (await buildChecklists(tx, [emp], this.today())).get(emp["id"])!;
    });
  }

  /** Every current employee HR manages, with their completion; `incomplete` keeps only files below 100%. */
  async employees(tenantId: string, principal: Principal, o: { incomplete?: boolean } = {}): Promise<{ items: Array<Record<string, unknown>> }> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const today = this.today();
      const scope = await loadScope(tx, principal, today);
      const all = await tx.query(
        `SELECT id, tenant_id, user_id, company_id, employee_no, first_name, last_name, status, to_char(date_hired,'YYYY-MM-DD') AS hired FROM employee
          WHERE deleted_at IS NULL AND status <> 'separated' ORDER BY last_name, first_name, id`,
      );
      const emps = all.filter((e) => authorize(principal, MANAGE, { tenantId, companyId: e["company_id"], subjectId: e["id"] }, { isInCompany: scope.isInCompany! }).allowed);
      const lists = await buildChecklists(tx, emps, today);
      const items = emps
        .map((e) => {
          const c = lists.get(e["id"])!;
          return { employeeId: e["id"], employeeNo: e["employee_no"], firstName: e["first_name"], lastName: e["last_name"], companyId: e["company_id"], dateHired: e["hired"], required: c.required, complete: c.complete, percent: c.percent };
        })
        .filter((x) => !o.incomplete || x.percent < 100);
      return { items };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Reports (Slice 6): for those who manage the 201 file, over the current employees they reach
  // -------------------------------------------------------------------------------------------------------------------------------

  private async reachable(tx: Tx, principal: Principal, tenantId: string): Promise<{ emps: Row[]; lists: Map<string, Checklist> }> {
    const today = this.today();
    const scope = await loadScope(tx, principal, today);
    const all = await tx.query(
      `SELECT e.id, e.tenant_id, e.user_id, e.company_id, e.employee_no, e.first_name, e.last_name, c.name AS company_name,
              m.branch_id, b.name AS branch_name, m.department_id, d.name AS department_name
         FROM employee e
         LEFT JOIN company c ON c.id = e.company_id
         LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$1")}
         LEFT JOIN branch b ON b.id = m.branch_id
         LEFT JOIN department d ON d.id = m.department_id
        WHERE e.deleted_at IS NULL AND e.status <> 'separated' ORDER BY e.last_name, e.first_name, e.id`,
      [today],
    );
    const seen = new Set<string>();
    const emps = all.filter((e) => {
      if (seen.has(e["id"])) return false; // one row per person, even with overlapping employment rows
      seen.add(e["id"]);
      return authorize(principal, MANAGE, { tenantId, companyId: e["company_id"], subjectId: e["id"] }, { isInCompany: scope.isInCompany! }).allowed;
    });
    return { emps, lists: await buildChecklists(tx, emps, today) };
  }

  async completenessReport(tenantId: string, principal: Principal, groupBy: unknown): Promise<{ groupBy: string; rows: Array<Record<string, unknown>> }> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    if (groupBy !== "company" && groupBy !== "branch" && groupBy !== "department") throw fail(400, "validation_error", "Invalid request: groupBy must be company, branch or department.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { emps, lists } = await this.reachable(tx, principal, tenantId);
      const groups = new Map<string, { groupId: string | null; groupName: string; percents: number[]; complete: number; required: number; verified: number }>();
      for (const e of emps) {
        const gid = (groupBy === "company" ? e["company_id"] : groupBy === "branch" ? e["branch_id"] : e["department_id"]) as string | null;
        const gname = (groupBy === "company" ? e["company_name"] : groupBy === "branch" ? e["branch_name"] : e["department_name"]) as string | null;
        const key = gid ?? "";
        const g = groups.get(key) ?? { groupId: gid, groupName: gname ?? (groupBy === "branch" ? "No branch" : groupBy === "department" ? "No department" : "No company"), percents: [], complete: 0, required: 0, verified: 0 };
        const c = lists.get(e["id"])!;
        g.percents.push(c.percent);
        if (c.complete >= c.required) g.complete++;
        g.required += c.required;
        g.verified += c.complete;
        groups.set(key, g);
      }
      const rows = [...groups.values()]
        .map((g) => ({
          groupId: g.groupId, groupName: g.groupName, employees: g.percents.length, completeFiles: g.complete,
          averagePercent: Math.floor(g.percents.reduce((a, b) => a + b, 0) / g.percents.length), requiredDocuments: g.required, verifiedDocuments: g.verified,
        }))
        .sort((a, b) => a.groupName.localeCompare(b.groupName));
      return { groupBy, rows };
    });
  }

  async gapsReport(tenantId: string, principal: Principal, status: unknown): Promise<{ rows: Array<Record<string, unknown>> }> {
    if (!authorize(principal, MANAGE, { tenantId }).allowed) throw forbidden();
    const allowed = ["missing", "expired", "expiring"] as const;
    const wanted = status === undefined || status === "" ? [...allowed] : String(status).split(",").map((s) => s.trim());
    if (wanted.some((s) => !(allowed as readonly string[]).includes(s))) throw fail(400, "validation_error", "Invalid request: status is missing, expired or expiring (comma-separated).");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { emps, lists } = await this.reachable(tx, principal, tenantId);
      const rows: Array<Record<string, unknown>> = [];
      for (const e of emps) {
        for (const it of lists.get(e["id"])!.items) {
          // a missing document matters only when required; an expired or expiring one always does
          const gap = (it.status === "missing" && it.required) || it.status === "expired" || it.status === "expiring";
          if (!gap || !wanted.includes(it.status)) continue;
          rows.push({
            employeeId: e["id"], employeeNo: e["employee_no"], firstName: e["first_name"], lastName: e["last_name"], departmentName: e["department_name"] ?? null,
            code: it.code, documentTypeName: it.name, category: it.category, required: it.required, status: it.status, expiresOn: it.expiresOn, requested: it.requestId !== null,
          });
        }
      }
      return { rows };
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Requests
  // -------------------------------------------------------------------------------------------------------------------------------

  async createRequest(tenantId: string, principal: Principal, employeeId: string, input: unknown): Promise<{ id: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.employee(tx, employeeId);
      if (!(await manages201(tx, principal, emp, this.today()))) throw forbidden();
      const r = requestInput.safeParse(input ?? {});
      if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
      const v = r.data;
      const [t] = await tx.query(`SELECT id, code FROM document_type WHERE id = $1 AND active AND deleted_at IS NULL`, [v.documentTypeId]);
      if (!t) throw notFound("Document type");
      if ((await tx.query(`SELECT 1 FROM document_request WHERE employee_id = $1 AND document_type_id = $2 AND status = 'open' AND deleted_at IS NULL`, [emp["id"], t["id"]])).length > 0) {
        throw fail(409, "already_requested", "There is already an open request for this document.");
      }
      const id = newId();
      await tx.query(
        `INSERT INTO document_request (id, tenant_id, employee_id, document_type_id, note, due_on, requested_by, created_by) VALUES ($1,$2,$3,$4,$5,$6::date,$7,$7)`,
        [id, tenantId, emp["id"], t["id"], v.note ?? null, v.dueOn ?? null, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "document_request.create", entity: "document_request", entityId: id, actorUserId: principal.userId, after: { employeeId: emp["id"], docType: t["code"], due: v.dueOn ?? null }, occurredAt: this.d.clock.now() });
      return { id };
    });
  }

  async listRequests(tenantId: string, principal: Principal, employeeId: string): Promise<{ requests: Array<Record<string, unknown>> }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const emp = await this.employee(tx, employeeId);
      await this.selfOrManager(tx, principal, emp);
      const rows = await tx.query(
        `SELECT r.*, to_char(r.due_on,'YYYY-MM-DD') AS due_s, t.code, t.name FROM document_request r JOIN document_type t ON t.id = r.document_type_id
          WHERE r.employee_id = $1 AND r.deleted_at IS NULL ORDER BY (r.status = 'open') DESC, r.created_at DESC, r.id`,
        [emp["id"]],
      );
      return {
        requests: rows.map((r) => ({
          id: r["id"], documentTypeId: r["document_type_id"], documentTypeCode: r["code"], documentTypeName: r["name"], note: r["note"], dueOn: r["due_s"], status: r["status"],
          documentId: r["document_id"], createdAt: (r["created_at"] as Date).toISOString(),
        })),
      };
    });
  }

  async cancelRequest(tenantId: string, principal: Principal, requestId: string): Promise<{ id: string; status: string }> {
    if (!isUuid(requestId)) throw notFound("Request");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.query(`SELECT * FROM document_request WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [requestId]);
      if (!r) throw notFound("Request");
      const emp = await this.employee(tx, r["employee_id"]);
      if (!(await manages201(tx, principal, emp, this.today()))) throw forbidden();
      if (r["status"] !== "open") throw fail(409, "request_closed", "This request is no longer open.");
      await tx.query(`UPDATE document_request SET status = 'cancelled', closed_at = $2, updated_by = $3 WHERE id = $1`, [requestId, this.d.clock.now(), principal.userId]);
      await recordAudit(tx, { tenantId, action: "document_request.cancel", entity: "document_request", entityId: requestId, actorUserId: principal.userId, after: { employeeId: emp["id"] }, occurredAt: this.d.clock.now() });
      return { id: requestId, status: "cancelled" };
    });
  }
}
