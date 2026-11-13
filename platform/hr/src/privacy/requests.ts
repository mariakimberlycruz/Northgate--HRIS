import { newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { DomainError, notFound, parse } from "@northgate/validation";
import { z } from "zod";
import { anonymiseEmployee, fail, holdPeriods, iso, need, nameRun, todayOf, uuidOr404, type PrivacyDeps, type Row } from "./common.js";
import type { FileRemovalService } from "./files.js";
import { ErasureLedger } from "./ledger.js";
import { addPeriod, evaluateHolds, type HoldResult } from "./holds.js";

const DEFAULT_DUE_DAYS = 30; // the customer's policy and the law decide; the DPO confirms (docs/privacy/data-subject-requests.md)
const OPEN = ["received", "in_progress"];
const TYPES = ["access", "correction", "erasure"] as const;
const CHANNELS = ["self_service", "email", "in_person", "other"] as const;
const STATUSES = ["received", "in_progress", "completed", "refused", "withdrawn"] as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date like 2026-05-01").refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "must be a real date");
const createSchema = z.object({
  employeeId: z.string().uuid(),
  requestType: z.enum(TYPES),
  channel: z.enum(CHANNELS),
  details: z.string().trim().min(3).max(2000),
  receivedOn: date.optional(),
  dueOn: date.optional(),
}).strict();
const selfSchema = z.object({ requestType: z.enum(TYPES), details: z.string().trim().min(3).max(2000) }).strict();
const noteSchema = z.object({ note: z.string().trim().min(1).max(2000) }).strict();
const assignSchema = z.object({ handlerUserId: z.string().uuid().optional() }).strict();
const decisionSchema = z.object({ decision: z.enum(["fulfilled", "fulfilled_in_part", "refused"]), reason: z.string().trim().min(3).max(1000) }).strict();
const withdrawSchema = z.object({ reason: z.string().trim().min(3).max(1000) }).strict();
const eraseSchema = z.object({ confirmEmployeeNo: z.string().trim().min(1).max(40) }).strict();
const listSchema = z.object({
  status: z.enum(STATUSES).optional(),
  type: z.enum(TYPES).optional(),
  overdue: z.enum(["true", "false"]).optional(),
  employeeId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict();

const SQL = `SELECT r.*, to_char(r.received_on,'YYYY-MM-DD') AS recv_s, to_char(r.due_on,'YYYY-MM-DD') AS due_s, e.employee_no, e.first_name, e.last_name, e.erased_at
               FROM privacy_request r JOIN employee e ON e.id = r.employee_id AND e.tenant_id = r.tenant_id`;

export class RequestService {
  constructor(private readonly d: PrivacyDeps & { files: FileRemovalService; ledger: ErasureLedger }) {}

  private view(r: Row, today: string) {
    return {
      id: r["id"],
      employeeId: r["employee_id"],
      employeeNo: r["employee_no"],
      employeeName: r["erased_at"] ? "[erased]" : `${r["first_name"]} ${r["last_name"]}`,
      requestType: r["request_type"],
      status: r["status"],
      channel: r["channel"],
      receivedOn: r["recv_s"],
      dueOn: r["due_s"],
      overdue: OPEN.includes(r["status"]) && r["due_s"] < today,
      details: r["details"],
      handlerUserId: r["handler_user_id"],
      identityVerifiedAt: iso(r["identity_verified_at"]),
      identityVerifiedBy: r["identity_verified_by"],
      holds: r["holds"] ? { ...r["holds"], checkedAt: iso(r["holds_checked_at"]) } : null,
      decision: r["decision"],
      decisionReason: r["decision_reason"],
      decidedBy: r["decided_by"],
      decidedAt: iso(r["decided_at"]),
    };
  }

  /** What a person sees of their own request: no handler, no identity checks, no details of the register. */
  private ownView(r: Row, today: string) {
    const v = this.view(r, today);
    return { id: v.id, employeeId: v.employeeId, requestType: v.requestType, status: v.status, channel: v.channel, receivedOn: v.receivedOn, dueOn: v.dueOn, overdue: v.overdue, decision: v.decision, decisionReason: v.decisionReason };
  }

  private async event(tx: Tx, tenantId: string, requestId: string, type: string, actor: string | null, note: string | null, data: Record<string, unknown> = {}): Promise<void> {
    await tx.query(
      `INSERT INTO privacy_request_event (id, tenant_id, request_id, event_type, note, data, actor_user_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [newId(), tenantId, requestId, type, note, JSON.stringify(data), actor, this.d.clock.now()],
    );
  }

  private async load(tx: Tx, id: string, forUpdate = false): Promise<Row> {
    uuidOr404(id, "Request");
    const [r] = await tx.query(`${SQL} WHERE r.id = $1 ${forUpdate ? "FOR UPDATE OF r" : ""}`, [id]);
    if (!r) throw notFound("Request");
    return r;
  }
  private open(r: Row): void {
    if (!OPEN.includes(r["status"])) throw fail(409, "request_closed", "This request is closed. It can be read but not changed.");
  }
  private async touchOpen(tx: Tx, r: Row, actor: string): Promise<void> {
    if (r["status"] === "received") await tx.query(`UPDATE privacy_request SET status = 'in_progress', updated_by = $2 WHERE id = $1`, [r["id"], actor]);
  }

  private async insert(tx: Tx, tenantId: string, actor: string, employeeId: string, v: { requestType: string; channel: string; details: string; receivedOn?: string | undefined; dueOn?: string | undefined }, role: string): Promise<string> {
    const today = todayOf(this.d.clock);
    const received = v.receivedOn ?? today;
    if (received > today) throw fail(400, "validation_error", "Invalid request: receivedOn cannot be in the future.");
    const due = v.dueOn ?? addPeriod(received, { value: DEFAULT_DUE_DAYS, unit: "days" });
    if (due < received) throw fail(400, "validation_error", "Invalid request: dueOn cannot be before the day it was received.");
    const id = newId();
    await tx.query(
      `INSERT INTO privacy_request (id, tenant_id, employee_id, request_type, channel, received_on, due_on, details, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$9)`,
      [id, tenantId, employeeId, v.requestType, v.channel, received, due, v.details, actor],
    );
    await this.event(tx, tenantId, id, "received", actor, null, { channel: v.channel, requestType: v.requestType });
    await recordAudit(tx, { tenantId, action: "privacy.request_opened", entity: "privacy_request", entityId: id, actorUserId: actor, actorRole: role, after: { requestType: v.requestType, channel: v.channel, employeeId }, occurredAt: this.d.clock.now() });
    return id;
  }

  /** Finds people by employee number or name, separated ones included (the staff directory hides them), to pick the person a request or a consent statement is about. */
  async findPeople(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(z.object({ q: z.string().trim().min(2).max(60) }).strict(), query);
    const like = `%${q.q.toLowerCase().replace(/[\%_]/g, "\$&")}%`;
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `SELECT id, employee_no, first_name, last_name, status, erased_at FROM employee
          WHERE deleted_at IS NULL AND erased_at IS NULL AND (lower(employee_no) LIKE $1 ESCAPE '\' OR lower(first_name || ' ' || last_name) LIKE $1 ESCAPE '\')
          ORDER BY lower(last_name), lower(first_name), id LIMIT 20`,
        [like],
      );
      return { items: rows.map((r) => ({ id: r["id"], employeeNo: r["employee_no"], name: `${r["first_name"]} ${r["last_name"]}`, status: r["status"] })) };
    });
  }

  async create(tenantId: string, principal: Principal, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    const v = parse(createSchema, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1`, [v.employeeId])).length === 0) throw notFound("Employee");
      const id = await this.insert(tx, tenantId, principal.userId, v.employeeId, v, principal.roles.join(","));
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async list(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(listSchema, query);
    const today = todayOf(this.d.clock);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, p: unknown) => {
        params.push(p);
        where.push(sql.replace("?", `$${params.length}`));
      };
      if (q.status) add("r.status = ?", q.status);
      if (q.type) add("r.request_type = ?", q.type);
      if (q.employeeId) add("r.employee_id = ?", q.employeeId);
      if (q.overdue === "true") {
        params.push(today);
        where.push(`r.status IN ('received','in_progress') AND r.due_on < $${params.length}::date`);
      }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = await tx.query(`${SQL} ${w} ORDER BY r.due_on, r.created_at, r.id LIMIT ${q.limit} OFFSET ${q.offset}`, params);
      const [n] = await tx.query(`SELECT count(*)::int AS n FROM privacy_request r ${w}`, params);
      return { items: rows.map((r) => this.view(r, today)), total: n!["n"] };
    });
  }

  async get(tenantId: string, principal: Principal, id: string) {
    need(principal, "privacy.read", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id);
      const events = await tx.query(`SELECT * FROM privacy_request_event WHERE request_id = $1 ORDER BY occurred_at, id`, [id]);
      return {
        ...this.view(r, todayOf(this.d.clock)),
        events: events.map((e) => ({ id: e["id"], eventType: e["event_type"], note: e["note"], data: e["data"], actorUserId: e["actor_user_id"], occurredAt: iso(e["occurred_at"]) })),
      };
    });
  }

  async assign(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(assignSchema, input);
      this.open(r);
      const handler = v.handlerUserId ?? principal.userId;
      if ((await tx.query(`SELECT 1 FROM app_user WHERE id = $1 AND deleted_at IS NULL AND status <> 'disabled'`, [handler])).length === 0) throw notFound("User");
      await tx.query(`UPDATE privacy_request SET handler_user_id = $2, updated_by = $3 WHERE id = $1`, [id, handler, principal.userId]);
      await this.touchOpen(tx, r, principal.userId);
      await this.event(tx, tenantId, id, "assigned", principal.userId, null, { handlerUserId: handler });
      await recordAudit(tx, { tenantId, action: "privacy.request_assigned", entity: "privacy_request", entityId: id, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { handlerUserId: handler }, occurredAt: this.d.clock.now() });
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async verifyIdentity(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(noteSchema, input);
      this.open(r);
      await tx.query(`UPDATE privacy_request SET identity_verified_at = $2, identity_verified_by = $3, updated_by = $3 WHERE id = $1`, [id, this.d.clock.now(), principal.userId]);
      await this.touchOpen(tx, r, principal.userId);
      await this.event(tx, tenantId, id, "identity_verified", principal.userId, v.note);
      await recordAudit(tx, { tenantId, action: "privacy.identity_verified", entity: "privacy_request", entityId: id, actorUserId: principal.userId, actorRole: principal.roles.join(","), occurredAt: this.d.clock.now() });
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async addNote(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(noteSchema, input);
      this.open(r);
      await this.touchOpen(tx, r, principal.userId);
      await this.event(tx, tenantId, id, "note", principal.userId, v.note);
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async recordCorrection(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(noteSchema, input);
      this.open(r);
      if (r["request_type"] !== "correction") throw fail(409, "not_a_correction_request", "This is not a correction request.");
      await this.touchOpen(tx, r, principal.userId);
      await this.event(tx, tenantId, id, "correction_recorded", principal.userId, v.note);
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  /** What legal retention requires to be kept about this person today. Stored on the request, so the decision can be explained later. */
  private async evaluate(tx: Tx, employeeId: string): Promise<HoldResult> {
    const [e] = await tx.query(`SELECT status, to_char(separated_on,'YYYY-MM-DD') AS sep FROM employee WHERE id = $1`, [employeeId]);
    const [pay] = await tx.query(
      `SELECT to_char(max(r.period_end),'YYYY-MM-DD') AS d FROM payroll_run_employee x JOIN payroll_run r ON r.id = x.run_id WHERE x.employee_id = $1 AND r.status IN ('locked','paid','posted')`,
      [employeeId],
    );
    const [att] = await tx.query(
      `SELECT to_char(greatest((SELECT max(work_date) FROM attendance_day WHERE employee_id = $1), (SELECT max(punched_at)::date FROM time_log WHERE employee_id = $1)),'YYYY-MM-DD') AS d`,
      [employeeId],
    );
    const [aud] = await tx.query(`SELECT EXISTS (SELECT 1 FROM audit_log WHERE entity IN ('employee','employee_compensation') AND entity_id = $1) AS has`, [employeeId]);
    return evaluateHolds(
      { status: e!["status"], separatedOn: e!["sep"], lastPayrollPeriodEnd: pay?.["d"] ?? null, lastAttendanceDate: att?.["d"] ?? null, hasAuditHistory: Boolean(aud?.["has"]) },
      await holdPeriods(tx),
      todayOf(this.d.clock),
    );
  }

  private async checkHolds(tx: Tx, tenantId: string, r: Row, actor: string): Promise<HoldResult> {
    const result = await this.evaluate(tx, r["employee_id"]);
    await tx.query(`UPDATE privacy_request SET holds = $2, holds_checked_at = $3, updated_by = $4 WHERE id = $1`, [r["id"], JSON.stringify(result), this.d.clock.now(), actor]);
    await this.event(tx, tenantId, r["id"], "holds_checked", actor, null, { blocking: result.blocking, kinds: result.holds.map((h) => h.kind) });
    return result;
  }

  async holds(tenantId: string, principal: Principal, id: string) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      this.open(r);
      const result = await this.checkHolds(tx, tenantId, r, principal.userId);
      return { ...result, eligibleForErasure: !result.blocking };
    });
  }

  async decide(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(decisionSchema, input);
      this.open(r);
      if (r["request_type"] === "erasure" && v.decision === "fulfilled") throw fail(409, "use_erase", "An erasure is fulfilled by carrying it out (Erase), after the retention check. Use 'refused' or 'fulfilled in part' to record what is kept by law.");
      if (r["request_type"] === "access" && v.decision === "fulfilled") {
        if ((await tx.query(`SELECT 1 FROM privacy_request_event WHERE request_id = $1 AND event_type = 'export_produced'`, [id])).length === 0) {
          throw fail(409, "export_first", "Produce the person's data export for this request before marking it fulfilled.");
        }
      }
      const status = v.decision === "refused" ? "refused" : "completed";
      await tx.query(`UPDATE privacy_request SET status = $2, decision = $3, decision_reason = $4, decided_by = $5, decided_at = $6, updated_by = $5 WHERE id = $1`, [id, status, v.decision, v.reason, principal.userId, this.d.clock.now()]);
      await this.event(tx, tenantId, id, "decided", principal.userId, v.reason, { decision: v.decision });
      await recordAudit(tx, { tenantId, action: "privacy.request_decided", entity: "privacy_request", entityId: id, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { decision: v.decision }, reason: v.reason, occurredAt: this.d.clock.now() });
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async withdraw(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(withdrawSchema, input);
      this.open(r);
      await tx.query(`UPDATE privacy_request SET status = 'withdrawn', updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await this.event(tx, tenantId, id, "withdrawn", principal.userId, v.reason);
      await recordAudit(tx, { tenantId, action: "privacy.request_withdrawn", entity: "privacy_request", entityId: id, actorUserId: principal.userId, actorRole: principal.roles.join(","), reason: v.reason, occurredAt: this.d.clock.now() });
      return this.view(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  /** Erasure by anonymisation, after the retention check finds nothing that blocks it, the identity is verified and the officer confirms the employee number. */
  async erase(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.purge", tenantId);
    const outcome = await this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(eraseSchema, input);
      this.open(r);
      if (r["request_type"] !== "erasure") throw fail(409, "not_an_erasure_request", "This is not an erasure request.");
      if (r["employee_no"].toLowerCase() !== v.confirmEmployeeNo.toLowerCase()) throw fail(400, "validation_error", "Invalid request: confirmEmployeeNo does not match the person's employee number.");
      const holds = await this.checkHolds(tx, tenantId, r, principal.userId);
      // a refused attempt still commits what was found: the check is on the request's timeline, and the refusal is raised after the commit
      if (holds.blocking) return { blocked: holds, runId: "", queued: 0, done: undefined };
      if (!r["identity_verified_at"]) throw fail(409, "identity_not_verified", "Verify the person's identity on this request before erasing anything.");
      const now = this.d.clock.now();
      const runId = newId();
      await tx.query(
        `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, eligible_count, purged_count, sample_ids, reason, requested_by, approved_by, request_id, policy_confirmed, run_at)
         VALUES ($1,$2,'employee_anonymisation','execute',NULL,'by data subject request',false,1,1,$3,'Data subject erasure request, after the retention check',$4,$4,$5,false,$6)`,
        [runId, tenantId, JSON.stringify([r["employee_id"]]), principal.userId, id, now],
      );
      await nameRun(tx, runId);
      const done = await anonymiseEmployee(tx, r["employee_id"], now, runId);
      const why = "Erased by anonymisation after the retention check found nothing that blocks it.";
      await tx.query(`UPDATE privacy_request SET status = 'completed', decision = 'fulfilled', decision_reason = $2, decided_by = $3, decided_at = $4, updated_by = $3 WHERE id = $1`, [id, why, principal.userId, now]);
      await ErasureLedger.queue(tx, tenantId, { kind: "anonymise", dataClass: "employee_anonymisation", ids: [r["employee_id"]], extraIds: [], requestId: id, purgeRunId: runId }, now);
      await this.event(tx, tenantId, id, "erasure_executed", principal.userId, null, { purgeRunId: runId, documentsArchived: done.documents, filesQueued: done.files });
      await this.event(tx, tenantId, id, "decided", principal.userId, why, { decision: "fulfilled" });
      await recordAudit(tx, { tenantId, action: "privacy.erasure", entity: "employee", entityId: r["employee_id"], actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { requestId: id, purgeRunId: runId }, occurredAt: now });
      await recordAudit(tx, { tenantId, action: "privacy.purge", entity: "purge_run", entityId: runId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { dataClass: "employee_anonymisation", purged: 1, requestId: id }, occurredAt: now });
      return { blocked: undefined, runId, queued: done.files, done: this.view(await this.load(tx, id), todayOf(this.d.clock)) };
    });
    if (outcome.blocked) {
      const kinds = outcome.blocked.holds.filter((h) => h.blocking).map((h) => h.kind).join(", ");
      throw new DomainError(409, "retention_hold", `Erasure is refused: legal retention applies (${kinds}). Record the decision as refused, or fulfilled in part.`, { holds: outcome.blocked.holds });
    }
    // the ledger entry goes to object storage after the commit; if storage is down it stays queued and the worker writes it
    await this.d.ledger.flush(tenantId).catch(() => undefined);
    // the stored files go after the erasure has committed; a failure is kept and retried, never a reason to undo the erasure
    if (outcome.queued > 0) {
      const counts = await this.d.files.process(tenantId, { runId: outcome.runId, requestId: id, actorUserId: principal.userId });
      await this.d.db.withTenant(tenantId, (tx) => this.event(tx, tenantId, id, "files_removed", principal.userId, null, { ...counts }));
    }
    return outcome.done!;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The person's own side
  // ---------------------------------------------------------------------------------------------------------------

  async ownEmployee(tx: Tx, principal: Principal): Promise<Row> {
    const [e] = await tx.query(`SELECT * FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [principal.userId]);
    if (!e) throw fail(404, "no_employee_record", "There is no employee record linked to your sign-in.");
    return e;
  }

  async createOwn(tenantId: string, principal: Principal, input: unknown) {
    const v = parse(selfSchema, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.ownEmployee(tx, principal);
      const id = await this.insert(tx, tenantId, principal.userId, e["id"], { ...v, channel: "self_service" }, principal.roles.join(","));
      return this.ownView(await this.load(tx, id), todayOf(this.d.clock));
    });
  }

  async listOwn(tenantId: string, principal: Principal) {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.ownEmployee(tx, principal);
      const rows = await tx.query(`${SQL} WHERE r.employee_id = $1 ORDER BY r.created_at DESC, r.id`, [e["id"]]);
      const today = todayOf(this.d.clock);
      return { items: rows.map((r) => this.ownView(r, today)) };
    });
  }
}

