import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { SensitiveReader } from "@northgate/platform-audit";
import { ensureManagerRoleIn, fieldVisible, type EmployeeAccountService, type Principal, type Resource } from "@northgate/platform-identity";
import type { FieldCipher, SeatService } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { accessLevel, businessDate, CURRENT_EMPLOYMENT, loadScope, type HrScope } from "./access.js";
import { EffectiveDatingError, planInsert, type Span } from "./effective.js";
import { applySeparation, HrSweeper } from "./separation.js";
import {
  GOV_FIELDS, GOV_KEYS, REF_COLUMNS, REF_KEYS, validateCompensation, validateEmployee, validateEvent, validateUpdate,
  type CompensationInput, type GovKey,
} from "./validation.js";
import type { OutboxService } from "@northgate/platform-jobs";

type Row = Record<string, any>;
export type Level = "full" | "limited";

const EMP_SQL = `e.*, to_char(e.birth_date,'YYYY-MM-DD') AS birth_s, to_char(e.date_hired,'YYYY-MM-DD') AS hired_s, to_char(e.separated_on,'YYYY-MM-DD') AS separated_s`;
const MASK = "********";
const STATUSES = ["pre_hire", "active", "on_leave", "separated"];

/** The person looks like someone already on file. Carries the candidates so HR can decide. */
export class PossibleDuplicateError extends DomainError {
  constructor(readonly matches: Array<{ id: string; employeeNo: string; name: string }>) {
    super(409, "possible_duplicate", "This looks like someone who is already on file. Check the matches, or confirm that they are a different person.", { matches });
  }
}

export interface EmployeeDeps {
  db: Db;
  clock: Clock;
  cipher: FieldCipher;
  outbox: OutboxService;
  seats: SeatService;
  sensitive: SensitiveReader;
  /** Sign-in accounts for new hires, when the company has turned them on (D239). Absent: no account is made. */
  accounts?: Pick<EmployeeAccountService, "provisionIn">;
}

export interface RevealResult {
  values: Record<string, string>;
  /** Requested fields that have no value on file. */
  missing?: string[];
}

const SENSITIVE_FIELDS = ["salary", "bank_account", "sss_no", "philhealth_no", "pagibig_no", "tin"] as const;

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);

export class EmployeeService {
  private readonly sweeper: HrSweeper;

  constructor(private readonly d: EmployeeDeps) {
    this.sweeper = new HrSweeper(d.db, d.clock, d.seats);
  }

  private today(): string {
    return businessDate(this.d.clock.now());
  }
  private now(): Date {
    return this.d.clock.now();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Authorisation helpers
  // ---------------------------------------------------------------------------------------------------------------

  private resource(r: Row): Resource {
    return { tenantId: r["tenant_id"], ...(r["user_id"] ? { ownerUserId: r["user_id"] } : {}), subjectId: r["id"], companyId: r["company_id"] };
  }

  /** Loads an employee under row-level security (another tenant's id is a 404) and says how the principal may see it. */
  private async load(tx: Tx, principal: Principal, id: string, permission: string, forUpdate = false): Promise<{ row: Row; level: Level | null; scope: HrScope }> {
    if (!isUuid(id)) throw notFound("Employee");
    const [row] = await tx.query(`SELECT ${EMP_SQL} FROM employee e WHERE e.id = $1 AND e.deleted_at IS NULL ${forUpdate ? "FOR UPDATE OF e" : ""}`, [id]);
    if (!row) throw notFound("Employee");
    const scope = await loadScope(tx, principal, this.today());
    return { row, level: accessLevel(principal, permission, this.resource(row), scope), scope };
  }

  private mustManage(level: Level | null): void {
    if (level !== "full") throw forbidden();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------------------------

  private employmentView(m: Row): Record<string, unknown> {
    return {
      id: m["id"], eventType: m["event_type"], effectiveFrom: m["ef"], effectiveTo: m["et"], positionId: m["position_id"], departmentId: m["department_id"],
      branchId: m["branch_id"], costCenterId: m["cost_center_id"], jobGradeId: m["job_grade_id"], managerEmployeeId: m["manager_employee_id"],
      employmentType: m["employment_type"], reason: m["reason"],
    };
  }

  private async currentEmployment(tx: Tx, employeeId: string, today: string): Promise<Record<string, unknown> | null> {
    const [m] = await tx.query(
      `SELECT m.*, to_char(m.effective_from,'YYYY-MM-DD') AS ef, to_char(m.effective_to,'YYYY-MM-DD') AS et FROM employment m
        WHERE m.employee_id = $1 AND m.deleted_at IS NULL
        ORDER BY (m.effective_from <= $2::date AND (m.effective_to IS NULL OR m.effective_to >= $2::date)) DESC, m.effective_from ASC LIMIT 1`,
      [employeeId, today],
    );
    return m ? this.employmentView(m) : null;
  }

  private async profile(tx: Tx, r: Row, level: Level): Promise<Record<string, any>> {
    const base = {
      id: r["id"], employeeNo: r["employee_no"], companyId: r["company_id"], userId: r["user_id"], firstName: r["first_name"], middleName: r["middle_name"],
      lastName: r["last_name"], emailWork: r["email_work"], mobile: r["mobile"], status: r["status"], dateHired: r["hired_s"], clocksInOut: r["clocks_in_out"] !== false,
      overtimeHandling: r["overtime_handling"] ?? "paid",
      employment: await this.currentEmployment(tx, r["id"], this.today()),
    };
    if (level === "limited") return base;
    return {
      ...base,
      birthDate: r["birth_s"], sex: r["sex"], civilStatus: r["civil_status"], separatedOn: r["separated_s"],
      govIds: {
        sssNo: r["sss_no_enc"] ? MASK : null, philhealthNo: r["philhealth_no_enc"] ? MASK : null,
        pagibigNo: r["pagibig_no_enc"] ? MASK : null, tin: r["tin_enc"] ? MASK : null,
      },
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------------------------------------------------

  async create(tenantId: string, principal: Principal, input: unknown, opts: { createLogin?: boolean } = {}): Promise<Record<string, any>> {
    return this.d.db.withTenant(tenantId, (tx) => this.createIn(tx, tenantId, principal, input, { createLogin: opts.createLogin !== false }));
  }

  /** Runs in the caller's transaction, so an import can wrap many hires in savepoints. */
  async createIn(tx: Tx, tenantId: string, principal: Principal, input: unknown, shared: { scope?: HrScope; createLogin?: boolean } = {}): Promise<Record<string, any>> {
    // someone with no grant to manage employees at all is refused before their input is looked at, so a refusal never doubles as a validator
    if (!principal.grants.some((g) => g.permission === "employee.manage")) throw forbidden();
    const today = this.today();
    const v = validateEmployee(input, today);
    const scope = shared.scope ?? (await loadScope(tx, principal, today));

    const companyId = await this.resolveCompany(tx, tenantId, v.companyId, scope.companyId);
    const res: Resource = { tenantId, companyId };
    if (accessLevel(principal, "employee.manage", res, scope) !== "full") throw forbidden();
    let comp: CompensationInput | null = null;
    if (v.compensation !== undefined) {
      if (accessLevel(principal, "compensation.manage", res, scope) !== "full") throw forbidden("You do not have permission to set compensation.");
      comp = validateCompensation(v.compensation);
      if (comp.effectiveFrom !== v.dateHired) throw fail(400, "first_row_must_start_at_hire", "The first compensation row must start on the hire date.");
    }

    if ((await tx.query(`SELECT 1 FROM employee WHERE lower(email_work) = $1 AND deleted_at IS NULL`, [v.emailWork])).length > 0) {
      throw fail(409, "duplicate_email", "Another employee already has that work email.");
    }
    if (v.employeeNo && (await tx.query(`SELECT 1 FROM employee WHERE employee_no = $1 AND deleted_at IS NULL`, [v.employeeNo])).length > 0) {
      throw fail(409, "duplicate_employee_no", "That employee number is already in use.");
    }

    const refs = { positionId: v.positionId, departmentId: v.departmentId, branchId: v.branchId, costCenterId: v.costCenterId, jobGradeId: v.jobGradeId, managerEmployeeId: v.managerEmployeeId };
    await this.checkRefs(tx, refs);
    if (v.positionId) await this.checkHeadcount(tx, v.positionId, today);
    if (v.userId) {
      const [u] = await tx.query(`SELECT status FROM app_user WHERE id = $1 AND deleted_at IS NULL`, [v.userId]);
      if (!u) throw fail(400, "unknown_reference", "Unknown user account.");
      if ((await tx.query(`SELECT 1 FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [v.userId])).length > 0) {
        throw fail(409, "user_already_linked", "That user account already belongs to another employee.");
      }
    }

    const fps: Partial<Record<GovKey, string>> = {};
    for (const k of GOV_KEYS) {
      const val = v.govIds[k];
      if (val) fps[k] = await this.d.cipher.blindIndex(tenantId, GOV_FIELDS[k].field, val, tx);
    }
    if (!v.allowDuplicate) await this.detectDuplicate(tx, v.firstName, v.lastName, v.birthDate, fps);

    if (v.status === "active") await this.d.seats.assertCanActivateIn(tx, tenantId);

    const id = newId();
    const employeeNo = v.employeeNo ?? (await this.nextEmployeeNo(tx, tenantId));
    const enc: Record<string, Uint8Array | null> = {};
    for (const k of GOV_KEYS) {
      const val = v.govIds[k];
      enc[k] = val ? await this.d.cipher.encrypt(tenantId, val, `employee.${GOV_FIELDS[k].column}_enc.${id}`, tx) : null;
    }
    await tx.query(
      `INSERT INTO employee (id, tenant_id, employee_no, company_id, user_id, first_name, middle_name, last_name, birth_date, sex, civil_status, email_work, mobile,
         sss_no_enc, philhealth_no_enc, pagibig_no_enc, tin_enc, sss_fp, philhealth_fp, pagibig_fp, tin_fp, status, date_hired, created_by, clocks_in_out)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [
        id, tenantId, employeeNo, companyId, v.userId ?? null, v.firstName, v.middleName ?? null, v.lastName, v.birthDate, v.sex, v.civilStatus ?? null, v.emailWork, v.mobile ?? null,
        enc["sssNo"] ? Buffer.from(enc["sssNo"]) : null, enc["philhealthNo"] ? Buffer.from(enc["philhealthNo"]) : null,
        enc["pagibigNo"] ? Buffer.from(enc["pagibigNo"]) : null, enc["tin"] ? Buffer.from(enc["tin"]) : null,
        fps.sssNo ?? null, fps.philhealthNo ?? null, fps.pagibigNo ?? null, fps.tin ?? null, v.status, v.dateHired, principal.userId, v.clocksInOut,
      ],
    );
    await tx.query(
      `INSERT INTO employment (id, tenant_id, employee_id, position_id, department_id, branch_id, cost_center_id, job_grade_id, manager_employee_id, employment_type, event_type, effective_from, reason, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'hire',$11,'Hired',$12)`,
      [newId(), tenantId, id, v.positionId ?? null, v.departmentId ?? null, v.branchId ?? null, v.costCenterId ?? null, v.jobGradeId ?? null, v.managerEmployeeId ?? null, v.employmentType, v.dateHired, principal.userId],
    );
    if (comp) await this.insertCompensation(tx, tenantId, principal, id, comp, comp.effectiveFrom, null);
    // the person this hire reports to gets the Manager role on their account (D240)
    if (v.managerEmployeeId && v.dateHired <= today) await ensureManagerRoleIn(tx, tenantId, v.managerEmployeeId, principal.userId, today, this.now());
    // a sign-in account with the company's starting password, when automatic accounts are on (D239); in this transaction, so both or neither
    const account = !v.userId && shared.createLogin !== false && this.d.accounts
      ? await this.d.accounts.provisionIn(tx, tenantId, principal.userId, { employeeId: id, email: v.emailWork, displayName: `${v.firstName} ${v.lastName}` }, true)
      : null;

    await recordAudit(tx, {
      tenantId, action: "employee.create", entity: "employee", entityId: id, actorUserId: principal.userId,
      after: { employeeNo, status: v.status, companyId, userLinked: Boolean(v.userId) || account?.outcome === "created" || account?.outcome === "linked", allowDuplicate: v.allowDuplicate, sensitiveFields: Object.keys(v.govIds), withCompensation: Boolean(comp), clocksInOut: v.clocksInOut },
      occurredAt: this.now(),
    });
    const [row] = await tx.query(`SELECT ${EMP_SQL} FROM employee e WHERE e.id = $1`, [id]);
    return this.profile(tx, row!, "full");
  }

  private async resolveCompany(tx: Tx, tenantId: string, companyId: string | undefined, principalCompany: string | null): Promise<string> {
    // unspecified: the creator's own company, else the tenant's only company, else it has to be said
    if (!companyId && principalCompany) return principalCompany;
    if (companyId) {
      if ((await tx.query(`SELECT 1 FROM company WHERE id = $1 AND deleted_at IS NULL`, [companyId])).length === 0) throw fail(400, "unknown_reference", "Unknown company.");
      return companyId;
    }
    const all = await tx.query(`SELECT id FROM company WHERE deleted_at IS NULL ORDER BY created_at LIMIT 2`);
    if (all.length === 1) return all[0]!["id"];
    if (all.length > 1) throw fail(400, "company_required", "This tenant has more than one company: say which one.");
    const [t] = await tx.query(`SELECT name FROM tenant WHERE id = $1`, [tenantId]);
    const id = newId();
    await tx.query(`INSERT INTO company (id, tenant_id, code, name) VALUES ($1,$2,'MAIN',$3) ON CONFLICT (tenant_id, code) DO NOTHING`, [id, tenantId, String(t?.["name"] ?? "Main").slice(0, 200)]);
    const [co] = await tx.query(`SELECT id FROM company WHERE code = 'MAIN'`);
    return co!["id"];
  }

  private async nextEmployeeNo(tx: Tx, tenantId: string): Promise<string> {
    await tx.query(`INSERT INTO employee_sequence (id, tenant_id) VALUES ($1,$2) ON CONFLICT (tenant_id) DO NOTHING`, [newId(), tenantId]);
    for (let i = 0; i < 1000; i++) {
      const [s] = await tx.query(`UPDATE employee_sequence SET next_value = next_value + 1 WHERE tenant_id = $1 RETURNING prefix, next_value - 1 AS n`, [tenantId]);
      const no = `${s!["prefix"]}-${String(s!["n"]).padStart(6, "0")}`;
      if ((await tx.query(`SELECT 1 FROM employee WHERE employee_no = $1`, [no])).length === 0) return no;
    }
    throw fail(500, "employee_no_exhausted", "Could not generate an employee number.");
  }

  private async checkRefs(tx: Tx, refs: Partial<Record<keyof typeof REF_COLUMNS, string | null | undefined>>): Promise<void> {
    const tables: Record<string, string> = { positionId: "position", departmentId: "department", branchId: "branch", costCenterId: "cost_center", jobGradeId: "job_grade", managerEmployeeId: "employee" };
    for (const [k, val] of Object.entries(refs)) {
      if (!val) continue;
      if (!isUuid(val) || (await tx.query(`SELECT 1 FROM ${tables[k]} WHERE id = $1 AND deleted_at IS NULL`, [val])).length === 0) {
        throw fail(400, "unknown_reference", `Unknown ${k.replace(/Id$/, "").replace(/([A-Z])/g, " $1").toLowerCase()}.`);
      }
    }
  }

  private async checkHeadcount(tx: Tx, positionId: string, today: string): Promise<void> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 6))`, [`position:${positionId}`]);
    const [p] = await tx.query(`SELECT headcount, status FROM position WHERE id = $1`, [positionId]);
    if (!p) throw fail(400, "unknown_reference", "Unknown position.");
    if (p["status"] === "closed") throw fail(409, "position_closed", "That position is closed.");
    if (p["headcount"] === null) return;
    const [c] = await tx.query(
      `SELECT count(DISTINCT m.employee_id)::int AS n FROM employment m JOIN employee e ON e.id = m.employee_id
        WHERE m.position_id = $1 AND m.deleted_at IS NULL AND (m.effective_to IS NULL OR m.effective_to >= $2::date) AND e.status <> 'separated' AND e.deleted_at IS NULL`,
      [positionId, today],
    );
    if (c!["n"] >= p["headcount"]) throw fail(409, "position_full", `That position already has its ${p["headcount"]} people.`);
  }

  private async detectDuplicate(tx: Tx, first: string, last: string, birth: string, fps: Partial<Record<GovKey, string>>): Promise<void> {
    const rows = await tx.query(
      `SELECT id, employee_no, first_name, last_name FROM employee
        WHERE deleted_at IS NULL AND ((regexp_replace(lower(btrim(first_name)), '\\s+', ' ', 'g') = regexp_replace(lower(btrim($1)), '\\s+', ' ', 'g')
            AND regexp_replace(lower(btrim(last_name)), '\\s+', ' ', 'g') = regexp_replace(lower(btrim($2)), '\\s+', ' ', 'g') AND birth_date = $3::date)
          OR ($4::text IS NOT NULL AND sss_fp = $4) OR ($5::text IS NOT NULL AND philhealth_fp = $5)
          OR ($6::text IS NOT NULL AND pagibig_fp = $6) OR ($7::text IS NOT NULL AND tin_fp = $7))
        ORDER BY employee_no LIMIT 5`,
      [first, last, birth, fps.sssNo ?? null, fps.philhealthNo ?? null, fps.pagibigNo ?? null, fps.tin ?? null],
    );
    if (rows.length > 0) throw new PossibleDuplicateError(rows.map((r) => ({ id: r["id"], employeeNo: r["employee_no"], name: `${r["first_name"]} ${r["last_name"]}` })));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Read
  // ---------------------------------------------------------------------------------------------------------------

  async get(tenantId: string, principal: Principal, id: string): Promise<Record<string, any>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { row, level } = await this.load(tx, principal, id, "employee.read");
      if (!level) throw forbidden();
      return this.profile(tx, row, level);
    });
  }

  async list(
    tenantId: string,
    principal: Principal,
    o: { q?: string | undefined; status?: string | undefined; limit?: number | undefined; offset?: number | undefined; team?: string | undefined } = {},
  ): Promise<{ items: Array<Record<string, any>>; total: number }> {
    if (o.team !== undefined && o.team !== "mine") throw fail(400, "validation_error", "team can only be mine.");
    const limit = o.limit ?? 50;
    const offset = o.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw fail(400, "validation_error", "limit must be between 1 and 200.");
    if (!Number.isInteger(offset) || offset < 0) throw fail(400, "validation_error", "offset must be 0 or more.");
    if (o.status !== undefined && !STATUSES.includes(o.status)) throw fail(400, "validation_error", "Unknown status.");
    const q = o.q?.trim() ? `%${o.q.trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%` : null;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const scope = await loadScope(tx, principal, this.today());
      // candidates are filtered by what the principal may see; fine at SME scale, capped for safety
      const rows = await tx.query(
        `SELECT ${EMP_SQL} FROM employee e WHERE e.deleted_at IS NULL AND ($1::text IS NULL OR e.status = $1)
           AND ($2::text IS NULL OR lower(e.first_name || ' ' || e.last_name) LIKE $2 ESCAPE '\\' OR lower(e.employee_no) LIKE $2 ESCAPE '\\' OR lower(e.email_work) LIKE $2 ESCAPE '\\')
         ORDER BY lower(e.last_name), lower(e.first_name), e.id LIMIT 5000`,
        [o.status ?? null, q],
      );
      // team=mine: only the people in the viewer's reporting line, whatever else they may see (D248)
      const line = o.team === "mine" ? await this.reportingLine(tx, principal) : null;
      const visible = rows.flatMap((r) => {
        if (line && !line.has(r["id"])) return [];
        const level = accessLevel(principal, "employee.read", this.resource(r), scope);
        return level ? [{ r, level }] : [];
      });
      const page = visible.slice(offset, offset + limit);
      const items = [];
      for (const { r, level } of page) items.push(await this.profile(tx, r, level));
      return { items, total: visible.length };
    });
  }

  /**
   * The viewer's reporting line today (D248): everyone who reports to them, directly or through others below them, following each person's
   * current manager. With `self`, the viewer too. Empty for someone with no employee record or no reports.
   */
  private async reportingLine(tx: Tx, principal: Principal, self = false): Promise<Set<string>> {
    const [me] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
    if (!me) return new Set();
    const rows = await tx.query(
      `WITH RECURSIVE line AS (
         SELECT m.employee_id FROM employment m WHERE m.manager_employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")}
         UNION
         SELECT m.employee_id FROM employment m JOIN line l ON m.manager_employee_id = l.employee_id WHERE ${CURRENT_EMPLOYMENT("m", "$2")}
       ) SELECT employee_id FROM line`,
      [me["id"], this.today()],
    );
    const ids = new Set(rows.map((r) => r["employee_id"] as string));
    if (self) ids.add(me["id"] as string);
    return ids;
  }

  async employmentHistory(tenantId: string, principal: Principal, id: string): Promise<Array<Record<string, unknown>>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { row, level } = await this.load(tx, principal, id, "employee.read");
      if (level !== "full") throw forbidden();
      const rows = await tx.query(
        `SELECT m.*, to_char(m.effective_from,'YYYY-MM-DD') AS ef, to_char(m.effective_to,'YYYY-MM-DD') AS et FROM employment m
          WHERE m.employee_id = $1 AND m.deleted_at IS NULL ORDER BY m.effective_from`, [row["id"]]);
      return rows.map((m) => this.employmentView(m));
    });
  }

  /** Who the principal may see, as a flat list with reporting lines (the org chart), limited to non-sensitive fields. */
  async orgChart(tenantId: string, principal: Principal, o: { team?: string | undefined } = {}): Promise<{ people: Array<Record<string, unknown>> }> {
    if (o.team !== undefined && o.team !== "mine") throw fail(400, "validation_error", "team can only be mine.");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const today = this.today();
      const scope = await loadScope(tx, principal, today);
      // team=mine: the viewer and their reporting line only (D248), for "My team" even when HR may see everyone
      const line = o.team === "mine" ? await this.reportingLine(tx, principal, true) : null;
      const rows = await tx.query(
        `SELECT ${EMP_SQL}, m.manager_employee_id, m.department_id, p.title AS position_title,
                g.name AS grade_name, g.rank AS grade_rank, g.category AS grade_category FROM employee e
           LEFT JOIN employment m ON m.employee_id = e.id AND ${CURRENT_EMPLOYMENT("m", "$1")}
           LEFT JOIN position p ON p.id = m.position_id
           -- the position's grade; the person's own grade when the position has none (D253)
           LEFT JOIN job_grade g ON g.id = COALESCE(p.job_grade_id, m.job_grade_id) AND g.deleted_at IS NULL
          WHERE e.deleted_at IS NULL AND e.status <> 'separated' ORDER BY lower(e.last_name), lower(e.first_name), e.id LIMIT 5000`,
        [today],
      );
      return {
        people: rows
          .filter((r) => (!line || line.has(r["id"])) && accessLevel(principal, "employee.read", this.resource(r), scope) !== null)
          .map((r) => ({
            employeeId: r["id"], employeeNo: r["employee_no"], name: `${r["first_name"]} ${r["last_name"]}`, managerEmployeeId: r["manager_employee_id"] ?? null,
            departmentId: r["department_id"] ?? null, positionTitle: r["position_title"] ?? null,
            // the position's level (D249): its job grade's level group and rank
            level: r["grade_name"] ? { grade: r["grade_name"], rank: r["grade_rank"], category: r["grade_category"] ?? null } : null,
          })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Update personal details
  // ---------------------------------------------------------------------------------------------------------------

  async update(tenantId: string, principal: Principal, id: string, patch: unknown): Promise<Record<string, any>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { row, level } = await this.load(tx, principal, id, "employee.manage", true);
      this.mustManage(level);
      const u = validateUpdate(patch, this.today());

      const cols: Record<string, string> = {
        firstName: "first_name", middleName: "middle_name", lastName: "last_name", birthDate: "birth_date", sex: "sex", civilStatus: "civil_status", emailWork: "email_work", mobile: "mobile",
      };
      const sets: string[] = [];
      const vals: unknown[] = [id];
      const add = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      for (const [k, v] of Object.entries(u.fields)) {
        if (k === "emailWork" && v !== null && (await tx.query(`SELECT 1 FROM employee WHERE lower(email_work) = $1 AND id <> $2 AND deleted_at IS NULL`, [v, id])).length > 0) {
          throw fail(409, "duplicate_email", "Another employee already has that work email.");
        }
        add(cols[k]!, v);
      }
      for (const [k, v] of Object.entries(u.govIds) as Array<[GovKey, string | null]>) {
        const g = GOV_FIELDS[k];
        add(`${g.column}_enc`, v === null ? null : Buffer.from(await this.d.cipher.encrypt(tenantId, v, `employee.${g.column}_enc.${id}`, tx)));
        add(`${g.column}_fp`, v === null ? null : await this.d.cipher.blindIndex(tenantId, g.field, v, tx));
      }
      if (u.clocksInOut !== undefined) add("clocks_in_out", u.clocksInOut);
      if (u.overtimeHandling !== undefined) add("overtime_handling", u.overtimeHandling);
      add("updated_by", principal.userId);
      await tx.query(`UPDATE employee SET ${sets.join(", ")} WHERE id = $1`, vals);
      await recordAudit(tx, {
        tenantId, action: "employee.update", entity: "employee", entityId: id, actorUserId: principal.userId,
        ...(u.overtimeHandling !== undefined ? { before: { overtimeHandling: row["overtime_handling"] } } : {}),
        after: {
          changed: [...Object.keys(u.fields), ...Object.keys(u.govIds), ...(u.clocksInOut !== undefined ? ["clocksInOut"] : []), ...(u.overtimeHandling !== undefined ? ["overtimeHandling"] : [])],
          ...(u.clocksInOut !== undefined ? { clocksInOut: u.clocksInOut } : {}), ...(u.overtimeHandling !== undefined ? { overtimeHandling: u.overtimeHandling } : {}),
        }, occurredAt: this.now(),
      });
      const [after] = await tx.query(`SELECT ${EMP_SQL} FROM employee e WHERE e.id = $1`, [row["id"]]);
      return this.profile(tx, after!, "full");
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Employment events (effective-dated)
  // ---------------------------------------------------------------------------------------------------------------

  async recordEvent(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ id: string; effectiveFrom: string; effectiveTo: string | null; backdated: boolean }> {
    return this.d.db.withTenant(tenantId, (tx) => this.recordEventIn(tx, tenantId, principal, id, input));
  }

  /** recordEvent inside a transaction the caller holds (the organization upload, D208, runs many in one, each in a savepoint). */
  async recordEventIn(tx: Tx, tenantId: string, principal: Principal, id: string, input: unknown, opts: { swap?: boolean } = {}): Promise<{ id: string; effectiveFrom: string; effectiveTo: string | null; backdated: boolean }> {
    {
      const { row, level } = await this.load(tx, principal, id, "employee.manage", true); // the row lock serialises events per employee
      this.mustManage(level);
      const ev = validateEvent(input);
      const today = this.today();
      if (ev.effectiveFrom < row["hired_s"]) throw fail(400, "before_hire", "The date is before the employee was hired.");

      const live = await tx.query(
        `SELECT m.*, to_char(m.effective_from,'YYYY-MM-DD') AS ef, to_char(m.effective_to,'YYYY-MM-DD') AS et FROM employment m
          WHERE m.employee_id = $1 AND m.deleted_at IS NULL ORDER BY m.effective_from`, [id]);
      const spans: Span[] = live.map((m) => ({ id: m["id"], from: m["ef"], to: m["et"] }));
      let plan;
      try {
        plan = planInsert(spans, ev.effectiveFrom);
      } catch (e) {
        if (e instanceof EffectiveDatingError && e.code === "before_start") throw fail(400, "before_hire", "The date is before the employee was hired.");
        throw e;
      }
      const baseId = "close" in plan ? plan.close.id : plan.supersede;
      const base = live.find((m) => m["id"] === baseId)!;
      if (ev.eventType === "separation" && plan.newTo !== null) throw fail(400, "later_changes_exist", "There are later changes on file; a separation must come after them.");
      if (base["event_type"] === "separation" && ev.eventType !== "correction") throw fail(400, "after_end", "The employee has already separated.");

      await this.checkRefs(tx, ev.changes);
      const refs = Object.fromEntries(REF_KEYS.map((k) => [k, k in ev.changes ? ev.changes[k] ?? null : base[REF_COLUMNS[k]] ?? null])) as Record<(typeof REF_KEYS)[number], string | null>;
      if (refs.managerEmployeeId) await this.checkManager(tx, id, refs.managerEmployeeId, today);
      // a swap (D247) leaves every position with the same number of people, so the headcount is not checked mid-way
      if (refs.positionId && refs.positionId !== (base["position_id"] ?? null) && ev.eventType !== "separation" && !opts.swap) await this.checkHeadcount(tx, refs.positionId, today);

      const newId_ = newId();
      const newTo = ev.eventType === "separation" ? plan.newFrom : plan.newTo;
      if ("close" in plan) await tx.query(`UPDATE employment SET effective_to = $2::date, updated_by = $3 WHERE id = $1`, [plan.close.id, plan.close.to, principal.userId]);
      else await tx.query(`UPDATE employment SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [plan.supersede, this.now(), principal.userId]);
      await tx.query(
        `INSERT INTO employment (id, tenant_id, employee_id, position_id, department_id, branch_id, cost_center_id, job_grade_id, manager_employee_id, employment_type,
           pay_group_id, leave_policy_id, shift_id, event_type, effective_from, effective_to, reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date,$16::date,$17,$18)`,
        [
          newId_, tenantId, id, refs.positionId, refs.departmentId, refs.branchId, refs.costCenterId, refs.jobGradeId, refs.managerEmployeeId,
          ev.employmentType ?? base["employment_type"], base["pay_group_id"], base["leave_policy_id"], base["shift_id"], ev.eventType, plan.newFrom, newTo, ev.reason, principal.userId,
        ],
      );
      if ("supersede" in plan) await tx.query(`UPDATE employment SET superseded_by = $2 WHERE id = $1`, [plan.supersede, newId_]);

      const backdated = ev.effectiveFrom < today;
      if (backdated) {
        await tx.query(
          `INSERT INTO attendance_recompute_request (id, tenant_id, employee_id, from_date, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)`,
          [newId(), tenantId, id, ev.effectiveFrom, `employment.${ev.eventType}`, principal.userId],
        );
      }
      if (ev.eventType === "separation" && ev.effectiveFrom <= today) await applySeparation(tx, tenantId, row, ev.effectiveFrom, principal.userId, this.now());
      // a new reporting line that starts today or earlier: their manager gets the Manager role now; a later one, on its day (D240)
      if (refs.managerEmployeeId && plan.newFrom <= today) await ensureManagerRoleIn(tx, tenantId, refs.managerEmployeeId, principal.userId, today, this.now());

      await recordAudit(tx, {
        tenantId, action: `employment.${ev.eventType}`, entity: "employee", entityId: id, actorUserId: principal.userId, reason: ev.reason,
        before: { positionId: base["position_id"], departmentId: base["department_id"], jobGradeId: base["job_grade_id"], managerEmployeeId: base["manager_employee_id"], employmentType: base["employment_type"] },
        after: { effectiveFrom: plan.newFrom, backdated, ...refs, employmentType: ev.employmentType ?? base["employment_type"], superseded: "supersede" in plan },
        occurredAt: this.now(),
      });
      return { id: newId_, effectiveFrom: plan.newFrom, effectiveTo: newTo, backdated };
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Fixing a separation that was entered wrong: change its date and reason, or cancel it (reinstate)
  // ---------------------------------------------------------------------------------------------------------------

  private reasonOf(v: unknown): string {
    const reason = typeof v === "string" ? v.trim() : "";
    if (reason.length < 1 || reason.length > 500) throw fail(400, "validation_error", "Invalid request: give a reason (up to 500 characters).");
    return reason;
  }

  /**
   * Takes the live separation back inside the caller's transaction: the entry is set aside, the entry it replaced is open again and, if the
   * separation had already taken effect, the person is active again (a seat is needed) and their sign-in account is switched back on, but only
   * if it was this separation that switched it off. `keepOff` is for a correction that will separate them again straight away.
   */
  private async cancelSeparationIn(tx: Tx, tenantId: string, principal: Principal, row: Row, reason: string, o: { keepOff: boolean; audit: boolean }): Promise<{ separatedOn: string; separationReason: string | null; wasSeparated: boolean }> {
    const id = row["id"] as string;
    if (row["erased_at"]) throw fail(409, "erased", "This person's record was erased, so their separation cannot be changed.");
    const [sep] = await tx.query(
      `SELECT m.id, m.reason, to_char(m.effective_from,'YYYY-MM-DD') AS ef FROM employment m
        WHERE m.employee_id = $1 AND m.event_type = 'separation' AND m.deleted_at IS NULL LIMIT 1`, [id]);
    if (!sep) throw fail(409, "no_separation", "There is no separation on file for this employee.");
    const [replaced] = await tx.query(`SELECT id FROM employment WHERE employee_id = $1 AND superseded_by = $2 AND deleted_at IS NOT NULL LIMIT 1`, [id, sep["id"]]);
    const [closed] = replaced
      ? []
      : await tx.query(`SELECT id FROM employment WHERE employee_id = $1 AND deleted_at IS NULL AND id <> $2 AND effective_to = ($3::date - 1) LIMIT 1`, [id, sep["id"], sep["ef"]]);
    const before = replaced ?? closed;
    if (!before) throw fail(409, "no_prior_employment", "The employment this separation ended could not be found.");

    // the separation goes first, so the two entries never overlap
    await tx.query(`UPDATE employment SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [sep["id"], this.now(), principal.userId]);
    if (replaced) await tx.query(`UPDATE employment SET deleted_at = NULL, superseded_by = NULL, updated_by = $2 WHERE id = $1`, [before["id"], principal.userId]);
    else await tx.query(`UPDATE employment SET effective_to = NULL, updated_by = $2 WHERE id = $1`, [before["id"], principal.userId]);

    const wasSeparated = row["status"] === "separated";
    let accountRestored = false;
    if (wasSeparated) {
      if (!o.keepOff) await this.d.seats.assertCanActivateIn(tx, tenantId);
      const status = (row["hired_s"] as string) > this.today() ? "pre_hire" : "active";
      await tx.query(`UPDATE employee SET status = $2, separated_on = NULL, updated_by = $3 WHERE id = $1`, [id, status, principal.userId]);
      if (!o.keepOff && row["user_id"]) {
        const [u] = await tx.query(`SELECT status, password_hash IS NOT NULL AS has_password FROM app_user WHERE id = $1`, [row["user_id"]]);
        const [last] = await tx.query(
          `SELECT action, reason FROM audit_log WHERE entity = 'app_user' AND entity_id = $1 AND action IN ('user.disabled', 'user.enabled')
            ORDER BY occurred_at DESC, created_at DESC LIMIT 1`, [row["user_id"]]);
        if (u && u["status"] === "disabled" && last?.["action"] === "user.disabled" && last["reason"] === "employee_separated") {
          const next = u["has_password"] ? "active" : "invited";
          await tx.query(`UPDATE app_user SET status = $2, failed_login_count = 0, locked_until = NULL, updated_by = $3 WHERE id = $1`, [row["user_id"], next, principal.userId]);
          await recordAudit(tx, { tenantId, action: "user.enabled", entity: "app_user", entityId: row["user_id"], actorUserId: principal.userId, reason: "separation_cancelled", after: { status: next }, occurredAt: this.now() });
          accountRestored = true;
        }
      }
    }
    if ((sep["ef"] as string) < this.today()) {
      await tx.query(
        `INSERT INTO attendance_recompute_request (id, tenant_id, employee_id, from_date, reason, created_by) VALUES ($1,$2,$3,$4::date,$5,$6)`,
        [newId(), tenantId, id, sep["ef"], "employment.separation_cancelled", principal.userId],
      );
    }
    if (o.audit) {
      await recordAudit(tx, {
        tenantId, action: "employment.separation_cancelled", entity: "employee", entityId: id, actorUserId: principal.userId, reason,
        before: { separatedOn: sep["ef"], separationReason: sep["reason"], status: row["status"] },
        after: { status: wasSeparated ? ((row["hired_s"] as string) > this.today() ? "pre_hire" : "active") : row["status"], accountRestored },
        occurredAt: this.now(),
      });
    }
    return { separatedOn: sep["ef"] as string, separationReason: (sep["reason"] as string | null) ?? null, wasSeparated };
  }

  /** Cancels a separation entered by mistake: { reason }. The person is active again and their account is back on. */
  async cancelSeparation(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ id: string; status: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      // who may change this person is decided before anything about the request is checked (AC-01: another tenant's id is a 404)
      const { row, level } = await this.load(tx, principal, id, "employee.manage", true);
      this.mustManage(level);
      const v = (input ?? {}) as Record<string, unknown>;
      const extra = Object.keys(v).filter((k) => k !== "reason");
      if (extra.length > 0) throw fail(400, "validation_error", `Invalid request: unknown field ${extra.join(", ")}.`);
      const reason = this.reasonOf(v["reason"]);
      await this.cancelSeparationIn(tx, tenantId, principal, row, reason, { keepOff: false, audit: true });
      const [e] = await tx.query(`SELECT status FROM employee WHERE id = $1`, [id]);
      return { id, status: e!["status"] as string };
    });
  }

  /**
   * Changes the date and reason of a separation: { effectiveFrom, reason }. The old entry is set aside and the new one recorded in the same
   * transaction, so a refusal (a date before the hire, later changes on file, a locked pay run) leaves everything as it was.
   */
  async correctSeparation(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ id: string; effectiveFrom: string; status: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      // who may change this person is decided before anything about the request is checked (AC-01: another tenant's id is a 404)
      const { row, level } = await this.load(tx, principal, id, "employee.manage", true);
      this.mustManage(level);
      const ev = validateEvent({ ...((input ?? {}) as Record<string, unknown>), eventType: "separation" });
      const today = this.today();
      const keepOff = row["status"] === "separated" && ev.effectiveFrom <= today;
      const old = await this.cancelSeparationIn(tx, tenantId, principal, row, ev.reason, { keepOff, audit: false });
      if (ev.effectiveFrom < old.separatedOn) {
        // a locked pay run that already covers days from the new last day on would have paid someone who was no longer employed
        const locked = await tx.query(
          `SELECT 1 FROM payroll_run_employee pe JOIN payroll_run r ON r.tenant_id = pe.tenant_id AND r.id = pe.run_id
            WHERE pe.employee_id = $1 AND pe.deleted_at IS NULL AND pe.status = 'computed' AND r.deleted_at IS NULL
              AND r.status IN ('locked', 'paid', 'posted') AND r.period_end >= $2::date LIMIT 1`, [id, ev.effectiveFrom]);
        if (locked.length > 0) throw fail(409, "payroll_locked", "A locked pay run already covers days on or after that date, so the separation cannot be moved earlier.");
      }
      const made = await this.recordEventIn(tx, tenantId, principal, id, { eventType: "separation", effectiveFrom: ev.effectiveFrom, reason: ev.reason });
      await recordAudit(tx, {
        tenantId, action: "employment.separation_corrected", entity: "employee", entityId: id, actorUserId: principal.userId, reason: ev.reason,
        before: { separatedOn: old.separatedOn, separationReason: old.separationReason },
        after: { separatedOn: made.effectiveFrom },
        occurredAt: this.now(),
      });
      const [e] = await tx.query(`SELECT status FROM employee WHERE id = $1`, [id]);
      return { id, effectiveFrom: made.effectiveFrom, status: e!["status"] as string };
    });
  }

  /**
   * A person and their manager change places (D247), in one transaction: the person reports to the manager's manager and takes on the
   * manager's other people; the manager reports to the person and takes on the person's people; with `swapPositions`, their positions
   * (job titles) are exchanged too. Every change is an ordinary employment event (history, audit, a backdated date queues a recompute).
   * Today or earlier only: reporting lines are checked as they stand today. Anything refused leaves nothing changed.
   */
  async swapWithManager(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ person: string; manager: string; moved: number }> {
    // the person must be someone this caller may manage before anything about the request is checked (AC-01: another tenant's id is a 404)
    await this.d.db.withTenant(tenantId, async (tx) => this.mustManage((await this.load(tx, principal, id, "employee.manage")).level));
    const v = (input ?? {}) as Record<string, unknown>;
    const extra = Object.keys(v).filter((k) => !["effectiveFrom", "reason", "eventType", "swapPositions"].includes(k));
    if (extra.length > 0) throw fail(400, "validation_error", `Invalid request: unknown field ${extra.join(", ")}.`);
    const eventType = v["eventType"] === undefined ? "promotion" : v["eventType"];
    if (typeof eventType !== "string" || !["promotion", "transfer", "correction"].includes(eventType)) throw fail(400, "validation_error", "Invalid request: eventType must be promotion, transfer or correction.");
    const reason = typeof v["reason"] === "string" ? v["reason"].trim() : "";
    if (reason.length < 3) throw fail(400, "validation_error", "Invalid request: give a reason.");
    const today = this.today();
    const effectiveFrom = typeof v["effectiveFrom"] === "string" && v["effectiveFrom"] ? v["effectiveFrom"] : today;
    if (effectiveFrom > today) throw fail(400, "future_swap", "A swap can be dated today or earlier. For a later date, move each person on that day.");
    const swapPositions = v["swapPositions"] !== false;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const lineOf = async (empId: string) => {
        const [m] = await tx.query(`SELECT manager_employee_id, position_id FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} LIMIT 1`, [empId, today]);
        return { manager: (m?.["manager_employee_id"] as string | null) ?? null, position: (m?.["position_id"] as string | null) ?? null };
      };
      const reportsOf = async (empId: string) =>
        (await tx.query(`SELECT m.employee_id FROM employment m JOIN employee e ON e.id = m.employee_id AND e.deleted_at IS NULL AND e.status <> 'separated' WHERE m.manager_employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")}`, [empId, today])).map((r) => r["employee_id"] as string);
      const me = await lineOf(id);
      if (!me.manager) throw fail(409, "no_manager", "This person has no manager to swap with.");
      const boss = await lineOf(me.manager);
      const theirs = (await reportsOf(me.manager)).filter((x) => x !== id);
      const mine = await reportsOf(id);
      const ev = (changes: Record<string, unknown>, type = eventType) => ({ eventType: type, effectiveFrom, reason, ...changes });
      const moveType = eventType === "correction" ? "correction" : "transfer";
      // 1. the person takes the manager's place (so nobody is ever their own manager on the way)
      await this.recordEventIn(tx, tenantId, principal, id, ev({ managerEmployeeId: boss.manager, ...(swapPositions && boss.position !== me.position ? { positionId: boss.position } : {}) }), { swap: true });
      // 2. the manager goes under the person
      await this.recordEventIn(tx, tenantId, principal, me.manager, ev({ managerEmployeeId: id, ...(swapPositions && boss.position !== me.position ? { positionId: me.position } : {}) }, moveType), { swap: true });
      // 3. the manager's other people now report to the person; the person's own people now report to the manager
      for (const r of theirs) await this.recordEventIn(tx, tenantId, principal, r, ev({ managerEmployeeId: id }, moveType));
      for (const r of mine) await this.recordEventIn(tx, tenantId, principal, r, ev({ managerEmployeeId: me.manager }, moveType));
      return { person: id, manager: me.manager, moved: theirs.length + mine.length };
    });
  }

  /** No manager loops: the manager may not be the employee or anyone who (today) reports up to the employee. */
  private async checkManager(tx: Tx, employeeId: string, managerId: string, today: string): Promise<void> {
    let cur: string | null = managerId;
    for (let i = 0; i < 60 && cur; i++) {
      if (cur === employeeId) throw fail(400, "manager_cycle", "That reporting line would make someone their own manager.");
      const rows: Row[] = await tx.query(`SELECT m.manager_employee_id FROM employment m WHERE m.employee_id = $1 AND ${CURRENT_EMPLOYMENT("m", "$2")} LIMIT 1`, [cur, today]);
      cur = (rows[0]?.["manager_employee_id"] as string | undefined) ?? null;
    }
  }

  /** Daily jobs live in HrSweeper so the worker can run them without any key material; these delegate to it. */
  sweepSeparations(tenantId: string): Promise<number> {
    return this.sweeper.sweepSeparations(tenantId);
  }
  activatePreHires(tenantId: string): Promise<{ activated: number; blocked: number }> {
    return this.sweeper.activatePreHires(tenantId);
  }
  sweepAll(): Promise<{ tenants: number; separated: number; activated: number; blocked: number }> {
    return this.sweeper.sweepAll();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Compensation (effective-dated, encrypted)
  // ---------------------------------------------------------------------------------------------------------------

  async setCompensation(tenantId: string, principal: Principal, id: string, input: unknown): Promise<{ id: string; effectiveFrom: string; effectiveTo: string | null }> {
    return this.d.db.withTenant(tenantId, (tx) => this.setCompensationIn(tx, tenantId, principal, id, input));
  }

  /**
   * The same as setCompensation, inside the caller's transaction (the bulk salary upload runs each row in a savepoint).
   * keepAllowances: a row that names no allowances keeps the ones already on file, as the bank account is kept; the bulk upload
   * uses it so a file with only new rates does not quietly drop everyone's allowances.
   */
  async setCompensationIn(tx: Tx, tenantId: string, principal: Principal, id: string, input: unknown, opts: { keepAllowances?: boolean } = {}): Promise<{ id: string; effectiveFrom: string; effectiveTo: string | null }> {
    {
      const { row, level } = await this.load(tx, principal, id, "compensation.manage", true);
      this.mustManage(level);
      const c = validateCompensation(input);
      if (c.effectiveFrom < row["hired_s"]) throw fail(400, "before_hire", "The date is before the employee was hired.");

      const live = await tx.query(
        `SELECT c.*, to_char(c.effective_from,'YYYY-MM-DD') AS ef, to_char(c.effective_to,'YYYY-MM-DD') AS et FROM employee_compensation c
          WHERE c.employee_id = $1 AND c.deleted_at IS NULL ORDER BY c.effective_from`, [id]);
      let closeId: string | null = null;
      let supersedeId: string | null = null;
      let newFrom = c.effectiveFrom;
      let newTo: string | null = null;
      let base: Row | undefined;
      if (live.length === 0) {
        if (c.effectiveFrom !== row["hired_s"]) throw fail(400, "first_row_must_start_at_hire", "The first compensation row must start on the hire date.");
      } else {
        let plan;
        try {
          plan = planInsert(live.map((m) => ({ id: m["id"], from: m["ef"], to: m["et"] })), c.effectiveFrom);
        } catch (e) {
          if (e instanceof EffectiveDatingError && e.code === "before_start") throw fail(400, "before_hire", "The date is before compensation starts.");
          throw e;
        }
        newFrom = plan.newFrom;
        newTo = plan.newTo;
        if ("close" in plan) closeId = plan.close.id;
        else supersedeId = plan.supersede;
        base = live.find((m) => m["id"] === (closeId ?? supersedeId))!;
        if (closeId) await tx.query(`UPDATE employee_compensation SET effective_to = $2::date, updated_by = $3 WHERE id = $1`, [closeId, (plan as { close: { to: string } }).close.to, principal.userId]);
        else await tx.query(`UPDATE employee_compensation SET deleted_at = $2, updated_by = $3 WHERE id = $1`, [supersedeId, this.now(), principal.userId]);
      }

      // a raise must not wipe the bank account: carry it forward, re-encrypted for the new row
      let carriedBank: string | undefined;
      if (!c.bankAccount && base?.["bank_account_enc"]) {
        carriedBank = await this.d.cipher.decryptString(tenantId, base["bank_account_enc"], `employee_compensation.bank_account_enc.${base["id"]}`, tx);
      }
      const carriedAllowances = opts.keepAllowances && !c.allowances && Array.isArray(base?.["allowances"]) && base["allowances"].length > 0 ? (base["allowances"] as Array<{ component: string; amount: string }>) : undefined;
      const newId_ = await this.insertCompensation(tx, tenantId, principal, id, { ...c, ...(carriedBank ? { bankAccount: carriedBank } : {}), ...(carriedAllowances ? { allowances: carriedAllowances } : {}) }, newFrom, newTo);
      if (supersedeId) await tx.query(`UPDATE employee_compensation SET superseded_by = $2 WHERE id = $1`, [supersedeId, newId_]);

      await recordAudit(tx, {
        tenantId, action: "employee_compensation.set", entity: "employee", entityId: id, actorUserId: principal.userId, reason: c.reason,
        after: {
          effectiveFrom: newFrom, payBasis: c.payBasis, dailyRateFactor: c.dailyRateFactor, isMinimumWageEarner: c.isMinimumWageEarner,
          hasBankAccount: Boolean(c.bankAccount ?? carriedBank), allowanceComponents: (c.allowances ?? carriedAllowances ?? []).map((a) => a.component), superseded: Boolean(supersedeId),
          ...(opts.keepAllowances ? { via: "bulk" } : {}),
        },
        occurredAt: this.now(),
      });
      return { id: newId_, effectiveFrom: newFrom, effectiveTo: newTo };
    }
  }

  private async insertCompensation(tx: Tx, tenantId: string, principal: Principal, employeeId: string, c: CompensationInput, from: string, to: string | null): Promise<string> {
    const id = newId();
    const rate = await this.d.cipher.encrypt(tenantId, c.basicRate, `employee_compensation.basic_rate_enc.${id}`, tx);
    const bank = c.bankAccount ? await this.d.cipher.encrypt(tenantId, c.bankAccount, `employee_compensation.bank_account_enc.${id}`, tx) : null;
    await tx.query(
      `INSERT INTO employee_compensation (id, tenant_id, employee_id, pay_basis, basic_rate_enc, daily_rate_factor, is_minimum_wage_earner, tax_status_flags, bank_account_enc, allowances, effective_from, effective_to, reason, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12::date,$13,$14)`,
      [
        id, tenantId, employeeId, c.payBasis, Buffer.from(rate), c.dailyRateFactor, c.isMinimumWageEarner, c.taxStatusFlags ? JSON.stringify(c.taxStatusFlags) : null,
        bank ? Buffer.from(bank) : null, c.allowances ? JSON.stringify(c.allowances) : null, from, to, c.reason, principal.userId,
      ],
    );
    return id;
  }

  async compensationHistory(tenantId: string, principal: Principal, id: string): Promise<Array<Record<string, unknown>>> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { row, level } = await this.load(tx, principal, id, "employee.read");
      if (level !== "full") throw forbidden();
      const rows = await tx.query(
        `SELECT c.*, to_char(c.effective_from,'YYYY-MM-DD') AS ef, to_char(c.effective_to,'YYYY-MM-DD') AS et FROM employee_compensation c
          WHERE c.employee_id = $1 AND c.deleted_at IS NULL ORDER BY c.effective_from`, [row["id"]]);
      const mayAllowances = fieldVisible(principal, "salary");
      return rows.map((c) => ({
        id: c["id"], payBasis: c["pay_basis"], dailyRateFactor: c["daily_rate_factor"], isMinimumWageEarner: c["is_minimum_wage_earner"],
        taxStatusFlags: c["tax_status_flags"], hasBankAccount: Boolean(c["bank_account_enc"]), effectiveFrom: c["ef"], effectiveTo: c["et"], reason: c["reason"],
        ...(mayAllowances ? { allowances: c["allowances"] } : {}),
      }));
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Reveal: the only way to read an ID, a bank account or a salary
  // ---------------------------------------------------------------------------------------------------------------

  async reveal(
    tenantId: string,
    principal: Principal,
    id: string,
    o: { fields: unknown; reason: string; ip?: string | null; requestId?: string | null },
  ): Promise<RevealResult> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const { row, level } = await this.load(tx, principal, id, "employee.read");
      if (level !== "full") throw forbidden();
      const fields = o.fields;
      if (!Array.isArray(fields) || fields.length === 0 || fields.length > SENSITIVE_FIELDS.length || fields.some((f) => !SENSITIVE_FIELDS.includes(f as never)) || new Set(fields).size !== fields.length) {
        throw fail(400, "validation_error", `Invalid request: fields must be a non-empty list of: ${SENSITIVE_FIELDS.join(", ")}.`);
      }
      const keys = fields as string[];
      const target = { entity: "employee", entityId: row["id"] as string };
      const ctx = { principal, reason: o.reason ?? "", ip: o.ip ?? null, requestId: o.requestId ?? null };

      // a field the caller may not see is refused (and audited) before anything is looked up or decrypted
      if (keys.some((k) => !fieldVisible(principal, k))) {
        return (await this.d.sensitive.read(tx, ctx, target, keys.map((k) => ({ key: k, blob: new Uint8Array(0), aad: "" })))) as never;
      }

      const [comp] = await tx.query(`SELECT id, basic_rate_enc, bank_account_enc FROM employee_compensation c WHERE c.employee_id = $1 AND ${CURRENT_EMPLOYMENT("c", "$2")} LIMIT 1`, [row["id"], this.today()]);
      const source: Record<string, { blob: Uint8Array | null; aad: string }> = {
        sss_no: { blob: row["sss_no_enc"], aad: `employee.sss_no_enc.${row["id"]}` },
        philhealth_no: { blob: row["philhealth_no_enc"], aad: `employee.philhealth_no_enc.${row["id"]}` },
        pagibig_no: { blob: row["pagibig_no_enc"], aad: `employee.pagibig_no_enc.${row["id"]}` },
        tin: { blob: row["tin_enc"], aad: `employee.tin_enc.${row["id"]}` },
        salary: { blob: comp?.["basic_rate_enc"] ?? null, aad: `employee_compensation.basic_rate_enc.${comp?.["id"]}` },
        bank_account: { blob: comp?.["bank_account_enc"] ?? null, aad: `employee_compensation.bank_account_enc.${comp?.["id"]}` },
      };
      const present = keys.filter((k) => source[k]!.blob);
      const missing = keys.filter((k) => !source[k]!.blob);
      if (present.length === 0) throw fail(404, "no_data", "Nothing is on file for the requested fields.");
      const values = await this.d.sensitive.read(tx, ctx, target, present.map((k) => ({ key: k, blob: source[k]!.blob!, aad: source[k]!.aad })));
      return { values, ...(missing.length > 0 ? { missing } : {}) };
    });
  }
}

