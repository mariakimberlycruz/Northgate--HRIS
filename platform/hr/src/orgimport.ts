import { recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { DomainError, forbidden } from "@northgate/validation";
import { businessDate, CURRENT_EMPLOYMENT } from "./access.js";
import { CsvError, parseCsv } from "./csv.js";
import type { EmployeeService } from "./employees.js";
import { LEVEL_WORDS, levelGroupOf, type JobLevel, type OrgKind, type OrgService } from "./org.js";
import { EMPLOYMENT_TYPES } from "./validation.js";

/**
 * THE ORGANIZATION UPLOAD (D208). One CSV for the whole organization: companies, branches, departments (with parents and heads), cost centres,
 * job grades, positions, AND the people already on file placed into it (department, position, branch, cost centre, job grade, who they report
 * to, employment type). Rows are handled structure first, people last, so one file can create a department and fill it; a department whose
 * parent is further down the file waits for it.
 *
 * A code already on file is updated where it differs (names, parents, heads, ranks, headcounts, a position's department and grade), otherwise
 * left as is. A person's row records an ordinary employment change (transfer by default) only for the columns that differ from today's record,
 * through the same code as "Record a change", so every rule applies (no manager loops, headcount, hire date) and it is in their history.
 * Like the other uploads: each row in its own savepoint (one bad row never stops the file), a dry run does everything and rolls back, and the
 * audit log gets each change plus a count summary. New hires still come through the employee import (it takes the same codes).
 */

export type OrgRowKind = OrgKind | "employee";

export interface OrgImportRow {
  line: number;
  kind?: string;
  code?: string;
  errors: string[];
}

export interface OrgImportReport {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  /** People whose placement changed (an employment change each). */
  placed: number;
  rejected: number;
  rows: OrgImportRow[];
}

const MAX_BYTES = 5 * 1024 * 1024;
export const ORG_IMPORT_COLUMNS = [
  "kind", "code", "name", "company_code", "parent_code", "head_employee_no", "rank", "level", "department_code", "job_grade_code", "headcount",
  "position_code", "branch_code", "cost_center_code", "reports_to", "employment_type", "event_type", "effective_from", "reason",
] as const;
const ORDER: Record<OrgRowKind, number> = { company: 0, cost_center: 1, job_grade: 2, branch: 3, department: 4, position: 5, employee: 6 };
const KIND_ALIASES: Record<string, OrgRowKind> = {
  company: "company", branch: "branch", department: "department", dept: "department", cost_center: "cost_center", cost_centre: "cost_center",
  job_grade: "job_grade", grade: "job_grade", position: "position", employee: "employee", person: "employee", people: "employee",
};
const TABLE: Record<OrgKind, string> = { company: "company", branch: "branch", department: "department", cost_center: "cost_center", job_grade: "job_grade", position: "position" };
const LABEL: Record<OrgRowKind, string> = { company: "company", branch: "branch", department: "department", cost_center: "cost centre", job_grade: "job grade", position: "position", employee: "employee" };
const EVENT_TYPES = ["transfer", "promotion", "regularization", "correction"];
const NO_MANAGER = new Set(["none", "-", "no one", "nobody"]);
const DEFAULT_REASON = "Organization upload";

class DryRunDone extends Error {
  constructor() {
    super("dry run");
  }
}

type Rec = Record<string, string>;
const colOf: Record<string, string> = { companyId: "company_code", parentId: "parent_code", headEmployeeId: "head_employee_no", departmentId: "department_code", jobGradeId: "job_grade_code", title: "name" };
/** A refusal in the language of the file's columns. */
function describe(err: unknown): string[] {
  if (!(err instanceof DomainError)) return [`could not be saved: ${err instanceof Error ? err.message : String(err)}`];
  if (err.code === "validation_error") return err.message.replace(/^Invalid request:\s*/, "").split("; ").map((m) => m.replace(/^(\w+):/, (_, k: string) => `${colOf[k] ?? k}:`));
  if (err.code === "manager_cycle") return ["reports_to: that would make someone their own manager (check the people under this person)"];
  if (err.code === "before_hire") return ["effective_from: the date is before this person was hired"];
  if (err.code === "position_full" || err.code === "position_closed") return [`position_code: ${err.message}`];
  return [err.message];
}

export class OrgImportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly org: OrgService,
    private readonly employees: EmployeeService,
  ) {}

  async run(tenantId: string, principal: Principal, body: { csv?: unknown; dryRun?: unknown; reason?: unknown } | undefined): Promise<OrgImportReport> {
    const bad = (m: string) => new DomainError(400, "bad_file", m);
    if (!principal.grants.some((g) => g.permission === "org.manage")) throw forbidden(); // before the file is looked at
    const csv = body?.csv;
    const dryRun = body?.dryRun === true;
    const fileReason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : DEFAULT_REASON;
    if (typeof csv !== "string") throw bad("The file content must be text.");
    if (Buffer.byteLength(csv) > MAX_BYTES) throw bad("The file is larger than 5 MB.");
    let parsed;
    try {
      parsed = parseCsv(csv);
    } catch (e) {
      if (e instanceof CsvError) throw bad(e.message);
      throw e;
    }
    const header = parsed.header.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/^cost_centre_code$/, "cost_center_code"));
    const unknown = header.filter((h) => !(ORG_IMPORT_COLUMNS as readonly string[]).includes(h));
    if (unknown.length > 0) throw bad(`Unknown column(s): ${unknown.join(", ")}. Allowed: ${ORG_IMPORT_COLUMNS.join(", ")}.`);
    const missing = ["kind", "code"].filter((c) => !header.includes(c));
    if (missing.length > 0) throw bad(`Missing required column(s): ${missing.join(", ")}.`);
    if (new Set(header).size !== header.length) throw bad("A column appears more than once.");

    const report: OrgImportReport = { dryRun, total: parsed.rows.length, created: 0, updated: 0, unchanged: 0, placed: 0, rejected: 0, rows: [] };
    const reject = (line: number, rec: Rec, errors: string[]) => {
      report.rejected++;
      report.rows.push({ line, ...(rec["kind"] ? { kind: rec["kind"] } : {}), ...(rec["code"] ? { code: rec["code"] } : {}), errors });
    };

    // read every row; sort structure first (in dependency order), people last
    const items: Array<{ line: number; kind: OrgRowKind; rec: Rec }> = [];
    const seen = new Set<string>();
    for (const [i, cells] of parsed.rows.entries()) {
      const line = parsed.lines[i]!;
      const rec: Rec = {};
      header.forEach((h, k) => {
        const v = (cells[k] ?? "").trim();
        if (v !== "") rec[h] = v;
      });
      if (cells.length !== header.length) { reject(line, rec, [`the row has ${cells.length} columns, the header has ${header.length}`]); continue; }
      const kind = KIND_ALIASES[(rec["kind"] ?? "").toLowerCase().replace(/[\s-]+/g, "_")];
      if (!kind) { reject(line, rec, [`kind: write one of company, branch, department, cost_center, job_grade, position, employee`]); continue; }
      if (!rec["code"]) { reject(line, rec, [kind === "employee" ? "code: the employee number is missing" : "code: missing"]); continue; }
      const key = `${kind}:${rec["code"].toLowerCase()}`;
      if (seen.has(key)) { reject(line, rec, [`code: this ${LABEL[kind]} appears more than once in the file`]); continue; }
      seen.add(key);
      items.push({ line, kind, rec });
    }
    items.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.line - b.line);

    try {
      await this.db.withTenant(tenantId, async (tx) => {
        await this.org.assertManage(tx, principal);
        const today = businessDate(this.clock.now());
        const ctx = { tx, tenantId, principal, today, fileReason };
        const runRow = async (it: { line: number; kind: OrgRowKind; rec: Rec }, retryCycles: boolean): Promise<"cycle" | void> => {
          await tx.query("SAVEPOINT org_row");
          try {
            const outcome = it.kind === "employee" ? await this.person(ctx, it.rec) : await this.structure(ctx, it.kind, it.rec);
            await tx.query("RELEASE SAVEPOINT org_row");
            report[outcome]++;
          } catch (err) {
            await tx.query("ROLLBACK TO SAVEPOINT org_row");
            if (err instanceof DomainError && err.status === 403 && it.kind !== "employee") throw err; // not allowed at all: stop
            if (retryCycles && err instanceof DomainError && err.code === "manager_cycle") return "cycle"; // may work once the others moved
            reject(it.line, it.rec, err instanceof DomainError && err.status === 403 ? ["code: you may not change this person"] : describe(err));
          }
        };

        // structure, departments in rounds so a parent further down the file is made first
        const depts = items.filter((x) => x.kind === "department");
        const pending = new Set(depts);
        for (const it of items.filter((x) => ORDER[x.kind] < ORDER.department)) await runRow(it, false);
        for (let progress = true; pending.size > 0 && progress; ) {
          progress = false;
          for (const it of [...pending]) {
            const parent = it.rec["parent_code"]?.toLowerCase();
            const waits = parent && [...pending].some((o) => o !== it && o.rec["code"]!.toLowerCase() === parent);
            if (waits) continue;
            pending.delete(it);
            progress = true;
            await runRow(it, false);
          }
        }
        for (const it of pending) reject(it.line, it.rec, ["parent_code: the departments' parents in this file go round in a circle"]);
        for (const it of items.filter((x) => x.kind === "position")) await runRow(it, false);

        // people; a reporting line refused as a loop is tried once more after everyone else has moved (swaps in one file work)
        const later: typeof items = [];
        for (const it of items.filter((x) => x.kind === "employee")) if ((await runRow(it, true)) === "cycle") later.push(it);
        for (const it of later) await runRow(it, false);

        report.rows.sort((a, b) => a.line - b.line);
        if (dryRun) throw new DryRunDone();
        await recordAudit(tx, { tenantId, action: "org.import", entity: "org_import", actorUserId: principal.userId, after: this.summary(report), occurredAt: this.clock.now() });
      });
    } catch (e) {
      if (!(e instanceof DryRunDone)) throw e;
      await this.db.withTenant(tenantId, (tx) => recordAudit(tx, { tenantId, action: "org.import", entity: "org_import", actorUserId: principal.userId, after: this.summary(report), occurredAt: this.clock.now() }));
    }
    return report;
  }

  /** The whole organization as it stands, in the upload's own format: edit it and upload it back. Codes and employee numbers only. */
  async export(tenantId: string, principal: Principal): Promise<{ csv: string }> {
    if (!principal.grants.some((g) => g.permission === "org.manage")) throw forbidden();
    return this.db.withTenant(tenantId, async (tx) => {
      await this.org.assertManage(tx, principal);
      const today = businessDate(this.clock.now());
      const cell = (v: unknown) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines: string[] = [ORG_IMPORT_COLUMNS.join(",")];
      const put = (r: Partial<Record<(typeof ORG_IMPORT_COLUMNS)[number], unknown>>) => lines.push(ORG_IMPORT_COLUMNS.map((c) => cell(r[c])).join(","));
      const q = (sql: string) => tx.query(sql);
      for (const r of await q(`SELECT code, name FROM company WHERE deleted_at IS NULL ORDER BY code`)) put({ kind: "company", code: r["code"], name: r["name"] });
      for (const r of await q(`SELECT code, name FROM cost_center WHERE deleted_at IS NULL ORDER BY code`)) put({ kind: "cost_center", code: r["code"], name: r["name"] });
      for (const r of await q(`SELECT code, name, rank, category FROM job_grade WHERE deleted_at IS NULL ORDER BY rank, code`)) {
        put({ kind: "job_grade", code: r["code"], name: r["name"], rank: r["rank"], level: r["category"] ? LEVEL_WORDS[r["category"] as JobLevel] : "" });
      }
      for (const r of await q(`SELECT b.code, b.name, c.code AS company_code FROM branch b LEFT JOIN company c ON c.id = b.company_id WHERE b.deleted_at IS NULL ORDER BY b.code`)) put({ kind: "branch", ...r });
      for (const r of await q(
        `SELECT d.code, d.name, c.code AS company_code, p.code AS parent_code, h.employee_no AS head_employee_no FROM department d
           LEFT JOIN company c ON c.id = d.company_id LEFT JOIN department p ON p.id = d.parent_id LEFT JOIN employee h ON h.id = d.head_employee_id
          WHERE d.deleted_at IS NULL ORDER BY d.code`)) put({ kind: "department", ...r });
      for (const r of await q(
        `SELECT p.code, p.title AS name, d.code AS department_code, g.code AS job_grade_code, p.headcount FROM position p
           LEFT JOIN department d ON d.id = p.department_id LEFT JOIN job_grade g ON g.id = p.job_grade_id WHERE p.deleted_at IS NULL ORDER BY p.code`)) put({ kind: "position", ...r });
      const people = await tx.query(
        `SELECT e.employee_no, e.first_name || ' ' || e.last_name AS name, d.code AS department_code, p.code AS position_code, b.code AS branch_code,
                cc.code AS cost_center_code, g.code AS job_grade_code, mgr.employee_no AS reports_to, m.employment_type
           FROM employee e JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$1")}
           LEFT JOIN department d ON d.id = m.department_id LEFT JOIN position p ON p.id = m.position_id LEFT JOIN branch b ON b.id = m.branch_id
           LEFT JOIN cost_center cc ON cc.id = m.cost_center_id LEFT JOIN job_grade g ON g.id = m.job_grade_id LEFT JOIN employee mgr ON mgr.id = m.manager_employee_id
          WHERE e.deleted_at IS NULL AND e.status <> 'separated' ORDER BY e.employee_no`, [today]);
      for (const r of people) put({ kind: "employee", code: r["employee_no"], ...r });
      await recordAudit(tx, { tenantId, action: "org.export", entity: "org_import", actorUserId: principal.userId, after: { people: people.length }, occurredAt: this.clock.now() });
      return { csv: lines.join("\n") + "\n" };
    });
  }

  private summary(r: OrgImportReport) {
    return { total: r.total, created: r.created, updated: r.updated, unchanged: r.unchanged, placed: r.placed, rejected: r.rejected, dryRun: r.dryRun };
  }

  /** One id by code (case-insensitive) in a table, or a column-worded error. */
  private async idOf(tx: Tx, kind: OrgKind, code: string, col: string): Promise<string> {
    const rows = await tx.query(`SELECT id FROM ${TABLE[kind]} WHERE lower(code) = lower($1) AND deleted_at IS NULL`, [code]);
    if (rows.length === 0) throw new DomainError(400, "unknown_reference", `${col}: no ${LABEL[kind]} has the code "${code}"`);
    if (rows.length > 1) throw new DomainError(400, "unknown_reference", `${col}: "${code}" matches more than one ${LABEL[kind]}`);
    return rows[0]!["id"] as string;
  }
  private async employeeId(tx: Tx, no: string, col: string): Promise<string> {
    const [r] = await tx.query(`SELECT id FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [no]);
    if (!r) throw new DomainError(400, "unknown_reference", `${col}: no employee has the number "${no}"`);
    return r["id"] as string;
  }
  private int(v: string | undefined, col: string, min: number, max: number): number | undefined {
    if (v === undefined) return undefined;
    if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) throw new DomainError(400, "validation_error", `Invalid request: ${col}: a whole number from ${min} to ${max}`);
    return Number(v);
  }

  /** A company, branch, department, cost centre, job grade or position: created when new, updated where it differs. */
  private async structure(c: { tx: Tx; tenantId: string; principal: Principal }, kind: OrgKind, r: Rec): Promise<"created" | "updated" | "unchanged"> {
    const { tx } = c;
    if (kind === "company") {
      try {
        await this.org.assertManage(tx, c.principal, true);
      } catch {
        throw new DomainError(400, "not_allowed", "kind: only someone who manages every company (the owner) may add or change a company");
      }
    }
    const name = r["name"];
    const companyId = r["company_code"] ? await this.idOf(tx, "company", r["company_code"], "company_code") : undefined;
    const parentId = r["parent_code"] ? await this.idOf(tx, "department", r["parent_code"], "parent_code") : undefined;
    const headId = r["head_employee_no"] ? await this.employeeId(tx, r["head_employee_no"], "head_employee_no") : undefined;
    const departmentId = r["department_code"] ? await this.idOf(tx, "department", r["department_code"], "department_code") : undefined;
    const jobGradeId = r["job_grade_code"] ? await this.idOf(tx, "job_grade", r["job_grade_code"], "job_grade_code") : undefined;
    const rank = this.int(r["rank"], "rank", 0, 1000);
    let level: JobLevel | undefined;
    if (kind === "job_grade" && r["level"]) {
      level = levelGroupOf(r["level"]);
      if (!level) throw new DomainError(400, "validation_error", "Invalid request: level: write one of Rank and file, Supervisory, Managerial, Executive");
    }
    const headcount = this.int(r["headcount"], "headcount", 1, 100000);

    const [cur] = await tx.query(`SELECT * FROM ${TABLE[kind]} WHERE lower(code) = lower($1) AND deleted_at IS NULL`, [r["code"]]);
    if (!cur) {
      if (!name) throw new DomainError(400, "validation_error", `Invalid request: name: needed for a new ${LABEL[kind]}`);
      if (kind === "branch" && !companyId) throw new DomainError(400, "validation_error", "Invalid request: company_code: a new branch needs its company");
      const input: Record<string, unknown> = { code: r["code"], ...(kind === "position" ? { title: name } : { name }) };
      if (companyId && (kind === "branch" || kind === "department")) input["companyId"] = companyId;
      if (kind === "department") Object.assign(input, parentId ? { parentId } : {}, headId ? { headEmployeeId: headId } : {});
      if (kind === "job_grade") Object.assign(input, { rank: rank ?? 0 }, level ? { category: level } : {});
      if (kind === "position") Object.assign(input, departmentId ? { departmentId } : {}, jobGradeId ? { jobGradeId } : {}, headcount !== undefined ? { headcount } : {});
      await this.org.createIn(tx, c.tenantId, c.principal, kind, input);
      return "created";
    }

    // on file: change what differs (an empty cell keeps what is there)
    const want: Record<string, unknown> = {};
    const nameCol = kind === "position" ? "title" : "name";
    if (name !== undefined && name !== cur[nameCol]) want[nameCol] = name;
    if (companyId !== undefined && (kind === "branch" || kind === "department") && companyId !== cur["company_id"]) want["company_id"] = companyId;
    if (kind === "department") {
      if (parentId !== undefined && parentId !== cur["parent_id"]) {
        if (parentId === cur["id"]) throw new DomainError(400, "validation_error", "Invalid request: parent_code: a department cannot be its own parent");
        const [loop] = await tx.query(
          `WITH RECURSIVE sub(id) AS (SELECT id FROM department WHERE id = $1 UNION SELECT d.id FROM department d JOIN sub s ON d.parent_id = s.id) SELECT 1 FROM sub WHERE id = $2`,
          [cur["id"], parentId]);
        if (loop) throw new DomainError(400, "validation_error", "Invalid request: parent_code: that would make the department its own ancestor");
        want["parent_id"] = parentId;
      }
      if (headId !== undefined && headId !== cur["head_employee_id"]) want["head_employee_id"] = headId;
    }
    if (kind === "job_grade" && rank !== undefined && rank !== cur["rank"]) want["rank"] = rank;
    if (kind === "job_grade" && level !== undefined && level !== cur["category"]) want["category"] = level;
    if (kind === "position") {
      if (departmentId !== undefined && departmentId !== cur["department_id"]) want["department_id"] = departmentId;
      if (jobGradeId !== undefined && jobGradeId !== cur["job_grade_id"]) want["job_grade_id"] = jobGradeId;
      if (headcount !== undefined && headcount !== cur["headcount"]) want["headcount"] = headcount;
    }
    const cols = Object.keys(want);
    if (cols.length === 0) return "unchanged";
    await tx.query(
      `UPDATE ${TABLE[kind]} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_by = $${cols.length + 2} WHERE id = $1`,
      [cur["id"], ...cols.map((k) => want[k]), c.principal.userId]);
    await recordAudit(tx, { tenantId: c.tenantId, action: `org.${kind}.update`, entity: kind, entityId: cur["id"], actorUserId: c.principal.userId, after: { changed: cols, via: "upload" }, occurredAt: this.clock.now() });
    return "updated";
  }

  /** A person already on file placed into the organization: an employment change for the columns that differ from today's record. */
  private async person(c: { tx: Tx; tenantId: string; principal: Principal; today: string; fileReason: string }, r: Rec): Promise<"placed" | "unchanged"> {
    const { tx } = c;
    const id = await this.employeeId(tx, r["code"]!, "code");
    const [now] = await tx.query(`SELECT * FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} ORDER BY m.effective_from DESC LIMIT 1`, [id, c.today]);
    const changes: Record<string, unknown> = {};
    const ref = async (col: string, kind: OrgKind, key: string, column: string) => {
      if (!r[col]) return;
      const v = await this.idOf(tx, kind, r[col]!, col);
      if (v !== (now?.[column] ?? null)) changes[key] = v;
    };
    await ref("department_code", "department", "departmentId", "department_id");
    await ref("position_code", "position", "positionId", "position_id");
    await ref("branch_code", "branch", "branchId", "branch_id");
    await ref("cost_center_code", "cost_center", "costCenterId", "cost_center_id");
    await ref("job_grade_code", "job_grade", "jobGradeId", "job_grade_id");
    if (r["reports_to"]) {
      const m = NO_MANAGER.has(r["reports_to"].toLowerCase()) ? null : await this.employeeId(tx, r["reports_to"], "reports_to");
      if (m === id) throw new DomainError(400, "validation_error", "Invalid request: reports_to: a person cannot report to themselves");
      if (m !== (now?.["manager_employee_id"] ?? null)) changes["managerEmployeeId"] = m;
    }
    if (r["employment_type"]) {
      const t = r["employment_type"].toLowerCase();
      if (!(EMPLOYMENT_TYPES as readonly string[]).includes(t)) throw new DomainError(400, "validation_error", `Invalid request: employment_type: write one of ${EMPLOYMENT_TYPES.join(", ")}`);
      if (t !== now?.["employment_type"]) changes["employmentType"] = t;
    }
    if (Object.keys(changes).length === 0) return "unchanged";
    const eventType = (r["event_type"] ?? "transfer").toLowerCase();
    if (!EVENT_TYPES.includes(eventType)) throw new DomainError(400, "validation_error", `Invalid request: event_type: write one of ${EVENT_TYPES.join(", ")}`);
    const effectiveFrom = r["effective_from"] ?? c.today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) throw new DomainError(400, "validation_error", "Invalid request: effective_from: write the date like 2026-12-01");
    await this.employees.recordEventIn(tx, c.tenantId, c.principal, id, { eventType, effectiveFrom, reason: r["reason"] ?? c.fileReason, ...changes });
    return "placed";
  }
}
