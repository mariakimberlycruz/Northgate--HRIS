import { newId, recordAudit, type Tx } from "@northgate/platform-db";
import type { Principal } from "@northgate/platform-identity";
import { notFound, parse } from "@northgate/validation";
import { z } from "zod";
import { iso, need, todayOf, type PrivacyDeps, type Row } from "./common.js";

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
const queryEmployee = z.object({ employeeId: z.string().uuid() }).strict();
const queryHistory = z.object({ employeeId: z.string().uuid(), purpose: z.enum(KEYS).optional() }).strict();

const SQL = `SELECT c.*, to_char(c.effective_on,'YYYY-MM-DD') AS eff_s FROM consent_record c`;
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
      return view((await tx.query(`${SQL} WHERE c.id = $1`, [id]))[0]!);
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
}
