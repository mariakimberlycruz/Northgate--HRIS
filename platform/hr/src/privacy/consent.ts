import { newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { notFound, parse } from "@northgate/validation";
import { z } from "zod";
import { fail, iso, need, todayOf, uuidOr404, type PrivacyDeps, type Row } from "./common.js";

/**
 * The purposes the product itself processes personal data for. A suggested basis is a starting point for the DPO and the customer, not a
 * legal finding: the customer, as the controller, decides and documents the basis (docs/privacy/consent-and-legal-basis.md).
 */
export const PURPOSES: Array<{ key: string; label: string; suggestedBasis: string }> = [
  { key: "hr_records", label: "Keeping the employee record", suggestedBasis: "contract" },
  { key: "payroll_processing", label: "Paying the employee", suggestedBasis: "contract" },
  { key: "statutory_remittances", label: "Statutory reports and contributions", suggestedBasis: "legal_obligation" },
  { key: "time_attendance", label: "Recording working time", suggestedBasis: "contract" },
  { key: "benefits_administration", label: "Administering benefits", suggestedBasis: "contract" },
  { key: "directory_listing", label: "Listing in the staff directory", suggestedBasis: "legitimate_interest" },
  { key: "emergency_contact", label: "Holding an emergency contact", suggestedBasis: "consent" },
  { key: "health_information", label: "Health information and medical documents", suggestedBasis: "consent" },
  { key: "marketing_communications", label: "Optional communications and surveys", suggestedBasis: "consent" },
];
const KEYS = PURPOSES.map((p) => p.key) as [string, ...string[]];

/**
 * The rule that follows a consent WITHDRAWAL (docs/privacy/consent-and-legal-basis.md). Always: the withdrawal is recorded. Then, per purpose:
 *  - "enforced": the product itself processes for this purpose and can stop without losing anything, so it stops by itself;
 *  - "staff": a follow-up is raised for staff with an instruction, and stays open until a person records that they did it.
 * Nothing here deletes data. Whether to delete anything on a withdrawal is a decision for the owner and counsel, not part of the rule.
 * "restsOnConsentByDefault" is the suggested basis; a company may record consent as the basis for any purpose, and then the rule applies to it.
 */
export interface PurposeRule {
  restsOnConsentByDefault: boolean;
  onWithdrawal: "enforced" | "staff";
  instruction: string;
}
const NOT_BY_DEFAULT = "This purpose does not rest on consent by default, so withdrawing a consent recorded for it does not by itself stop the processing. Confirm the real legal basis with the data protection officer, and record what was decided.";
export const PURPOSE_RULES: Record<string, PurposeRule> = {
  hr_records: { restsOnConsentByDefault: false, onWithdrawal: "staff", instruction: NOT_BY_DEFAULT },
  payroll_processing: { restsOnConsentByDefault: false, onWithdrawal: "staff", instruction: NOT_BY_DEFAULT },
  statutory_remittances: { restsOnConsentByDefault: false, onWithdrawal: "staff", instruction: NOT_BY_DEFAULT },
  time_attendance: { restsOnConsentByDefault: false, onWithdrawal: "staff", instruction: NOT_BY_DEFAULT },
  benefits_administration: { restsOnConsentByDefault: false, onWithdrawal: "staff", instruction: NOT_BY_DEFAULT },
  directory_listing: { restsOnConsentByDefault: false, onWithdrawal: "enforced", instruction: "The person is hidden from the staff directory automatically, from the moment consent is withdrawn, until consent is given again. Nothing is deleted." },
  emergency_contact: { restsOnConsentByDefault: true, onWithdrawal: "staff", instruction: "Stop using this person's emergency contact: do not call it, and take it off any call list. The product holds no emergency contact; check the HR file. Deleting it is a separate decision for the data protection officer." },
  health_information: { restsOnConsentByDefault: true, onWithdrawal: "staff", instruction: "Stop using this person's health information and medical documents except where the law requires it, and restrict who can see them. Deleting them is a separate decision for the data protection officer and counsel, not part of this follow-up." },
  marketing_communications: { restsOnConsentByDefault: true, onWithdrawal: "staff", instruction: "Take this person off optional communications and surveys. The product sends none; check any tool used outside it." },
};
const rule = (purpose: string): PurposeRule => PURPOSE_RULES[purpose]!;
const label = (k: string) => PURPOSES.find((p) => p.key === k)?.label ?? k;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "must be a real date");
const recordSchema = z
  .object({
    employeeId: z.string().uuid(),
    purpose: z.enum(KEYS),
    legalBasis: z.enum(["consent", "contract", "legal_obligation", "vital_interest", "public_function", "legitimate_interest"]),
    status: z.enum(["given", "withdrawn", "not_required"]),
    source: z.enum(["signed_form", "in_product", "verbal_noted", "contract", "other"]),
    evidenceRef: z.string().trim().max(200).optional(),
    note: z.string().trim().max(500).optional(),
    effectiveOn: date.optional(),
  })
  .strict()
  .refine((v) => (v.legalBasis === "consent") === (v.status !== "not_required"), { message: "consent is given or withdrawn; any other basis is 'not_required' (no consent needed)" });
const resolveSchema = z.object({ note: z.string().trim().min(3).max(500) }).strict();
const actionListSchema = z.object({ status: z.enum(["open", "done"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).strict();
const queryEmployee = z.object({ employeeId: z.string().uuid() }).strict();
const queryHistory = z.object({ employeeId: z.string().uuid(), purpose: z.enum(KEYS).optional() }).strict();

const SQL = `SELECT c.*, to_char(c.effective_on,'YYYY-MM-DD') AS eff_s FROM consent_record c`;
const ACTION_SQL = `SELECT a.*, e.employee_no, e.first_name, e.last_name, e.erased_at FROM consent_action a JOIN employee e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id`;
const actionView = (r: Row) => ({
  id: r["id"],
  employeeId: r["employee_id"],
  employeeNo: r["employee_no"],
  employeeName: r["erased_at"] ? "[erased]" : `${r["first_name"]} ${r["last_name"]}`,
  purpose: r["purpose"],
  purposeLabel: label(r["purpose"]),
  handling: r["handling"],
  instruction: r["instruction"],
  status: r["status"],
  createdAt: iso(r["created_at"]),
  resolvedBy: r["resolved_by"],
  resolvedAt: iso(r["resolved_at"]),
  resolvedNote: r["resolved_note"],
});
const view = (r: Row) => ({
  id: r["id"],
  employeeId: r["employee_id"],
  purpose: r["purpose"],
  purposeLabel: label(r["purpose"]),
  legalBasis: r["legal_basis"],
  status: r["status"],
  source: r["source"],
  evidenceRef: r["evidence_ref"],
  note: r["note"],
  effectiveOn: r["eff_s"],
  recordedAt: iso(r["recorded_at"]),
  recordedBy: r["recorded_by"],
});

export class ConsentService {
  constructor(private readonly d: PrivacyDeps) {}

  purposes(tenantId: string, principal: Principal) {
    need(principal, "privacy.read", tenantId);
    return { purposes: PURPOSES };
  }

  /** The withdrawal rule, per purpose, as the screens and the documents show it. */
  rules(tenantId: string, principal: Principal) {
    need(principal, "privacy.read", tenantId);
    return { purposes: PURPOSES.map((p) => ({ ...p, ...rule(p.key) })), deletes: false };
  }

  /** The latest statement per purpose for one person, and the purposes with none. */
  static async current(tx: Tx, employeeId: string): Promise<{ current: ReturnType<typeof view>[]; missing: string[] }> {
    const rows = await tx.query(`${SQL} WHERE c.employee_id = $1 ORDER BY c.recorded_at DESC, c.id DESC`, [employeeId]);
    const seen = new Set<string>();
    const current = [];
    for (const r of rows) {
      if (seen.has(r["purpose"])) continue;
      seen.add(r["purpose"]);
      current.push(view(r));
    }
    return { current, missing: PURPOSES.map((p) => p.key).filter((k) => !seen.has(k)) };
  }

  static async history(tx: Tx, employeeId: string, purpose?: string) {
    const rows = await tx.query(`${SQL} WHERE c.employee_id = $1 ${purpose ? "AND c.purpose = $2" : ""} ORDER BY c.recorded_at DESC, c.id DESC`, purpose ? [employeeId, purpose] : [employeeId]);
    return rows.map(view);
  }

  async forEmployee(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(queryEmployee, query);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1`, [q.employeeId])).length === 0) throw notFound("Employee");
      return ConsentService.current(tx, q.employeeId);
    });
  }

  async historyFor(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(queryHistory, query);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1`, [q.employeeId])).length === 0) throw notFound("Employee");
      return { items: await ConsentService.history(tx, q.employeeId, q.purpose) };
    });
  }

  async record(tenantId: string, principal: Principal, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    const v = parse(recordSchema, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM employee WHERE id = $1`, [v.employeeId])).length === 0) throw notFound("Employee");
      const id = newId();
      const now = this.d.clock.now();
      await tx.query(
        `INSERT INTO consent_record (id, tenant_id, employee_id, purpose, legal_basis, status, source, evidence_ref, note, effective_on, recorded_at, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12)`,
        [id, tenantId, v.employeeId, v.purpose, v.legalBasis, v.status, v.source, v.evidenceRef ?? null, v.note ?? null, v.effectiveOn ?? todayOf(this.d.clock), now, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "privacy.consent_recorded", entity: "employee", entityId: v.employeeId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { purpose: v.purpose, legalBasis: v.legalBasis, status: v.status }, occurredAt: now });
      let action: ReturnType<typeof actionView> | null = null;
      if (v.status === "withdrawn") {
        // the rule: record (done above), then either the product applies it by itself or a person is asked to
        const r = rule(v.purpose);
        const enforced = r.onWithdrawal === "enforced";
        const actionId = newId();
        await tx.query(
          `INSERT INTO consent_action (id, tenant_id, employee_id, purpose, consent_record_id, handling, instruction, status, created_at, resolved_at, resolved_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [actionId, tenantId, v.employeeId, v.purpose, id, enforced ? "enforced" : "staff", r.instruction, enforced ? "done" : "open", now, enforced ? now : null, enforced ? "Applied automatically: hidden from the staff directory." : null],
        );
        await recordAudit(tx, { tenantId, action: "privacy.consent_withdrawn", entity: "employee", entityId: v.employeeId, actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { purpose: v.purpose, handling: enforced ? "enforced" : "staff" }, occurredAt: now });
        action = actionView((await tx.query(`${ACTION_SQL} WHERE a.id = $1`, [actionId]))[0]!);
      } else if (v.status === "given") {
        // consent given again ends the follow-ups that its withdrawal raised
        await tx.query(`UPDATE consent_action SET status = 'done', resolved_by = $3, resolved_at = $4, resolved_note = 'Consent given again.' WHERE employee_id = $1 AND purpose = $2 AND status = 'open'`, [v.employeeId, v.purpose, principal.userId, now]);
      }
      return { ...view((await tx.query(`${SQL} WHERE c.id = $1`, [id]))[0]!), action };
    });
  }

  /** A person's own statements and history. */
  async own(tenantId: string, principal: Principal) {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [principal.userId]);
      if (!e) return { current: [], missing: PURPOSES.map((p) => p.key), history: [] };
      const cur = await ConsentService.current(tx, e["id"]);
      return { ...cur, history: await ConsentService.history(tx, e["id"]) };
    });
  }

  async actions(tenantId: string, principal: Principal, query: Record<string, unknown>) {
    need(principal, "privacy.read", tenantId);
    const q = parse(actionListSchema, query);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(`${ACTION_SQL} ${q.status ? "WHERE a.status = $1" : ""} ORDER BY a.created_at DESC, a.id LIMIT ${q.limit}`, q.status ? [q.status] : []);
      return { items: rows.map(actionView) };
    });
  }

  /** A person records that they did what the follow-up asked. */
  async resolve(tenantId: string, principal: Principal, id: string, input: unknown) {
    need(principal, "privacy.manage", tenantId);
    uuidOr404(id, "Follow-up");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [a] = await tx.query(`${ACTION_SQL} WHERE a.id = $1 FOR UPDATE OF a`, [id]);
      if (!a) throw notFound("Follow-up");
      const v = parse(resolveSchema, input);
      if (a["status"] === "done") throw fail(409, "already_done", "This follow-up is already closed.");
      const now = this.d.clock.now();
      await tx.query(`UPDATE consent_action SET status = 'done', resolved_by = $2, resolved_at = $3, resolved_note = $4 WHERE id = $1`, [id, principal.userId, now, v.note]);
      await recordAudit(tx, { tenantId, action: "privacy.consent_action_done", entity: "employee", entityId: a["employee_id"], actorUserId: principal.userId, actorRole: principal.roles.join(","), after: { purpose: a["purpose"] }, occurredAt: now });
      return actionView((await tx.query(`${ACTION_SQL} WHERE a.id = $1`, [id]))[0]!);
    });
  }
}
