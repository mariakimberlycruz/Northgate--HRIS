import { Decimal } from "decimal.js";
import { z } from "zod";
import type { SensitiveReader } from "@northgate/platform-audit";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import { brandingOf, fillTemplate, loadDocumentSettings, renderPdf, type Block, type DocSpec, type DocumentSettings } from "@northgate/platform-pdf";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";

// Certificates of employment (D182). An employee asks for one (coe.request, own) with a purpose and, if the company allows it, their salary
// stated. HR (coe.manage) issues or declines it. Issuing freezes what is certified (the filled-in wording, job, dates) in the request; the
// PDF is drawn from that snapshot on the company's current letterhead each time it is downloaded, so nothing extra is stored as a file.
// A stated salary is read through the sensitive reader by the issuer (so only someone allowed to see salaries can certify one), kept
// encrypted on the request, and read through the sensitive reader again on each download (logged).

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const requestInput = z.object({ purpose: z.string().trim().min(1).max(200), includeSalary: z.boolean().optional() }).strict();
const decideInput = z.object({ note: z.string().trim().max(500).optional() }).strict();
const rejectInput = z.object({ note: z.string().trim().min(1).max(500) }).strict();

export interface CoeView {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
  decidedAt: string | null;
}
const view = (r: Record<string, any>): CoeView => ({
  id: r["id"], employeeId: r["employee_id"], employeeName: [r["first_name"], r["last_name"]].filter(Boolean).join(" "), employeeNo: r["employee_no"], purpose: r["purpose"],
  includeSalary: r["include_salary"], status: r["status"], referenceNo: r["reference_no"] ?? null, decisionNote: r["decision_note"] ?? null,
  requestedAt: (r["created_at"] as Date).toISOString(), decidedAt: r["decided_at"] ? (r["decided_at"] as Date).toISOString() : null,
});
const SELECT = `SELECT c.*, e.first_name, e.last_name, e.employee_no FROM coe_request c JOIN employee e ON e.id = c.employee_id`;

const longDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-PH", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
/** "4 yrs, 8 mos" from one ISO date to another (whole months; under a month is "less than a month"). */
export const serviceLength = (from: string | null | undefined, to: string): string => {
  if (!from) return "";
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = to.split("-").map(Number) as [number, number, number];
  let months = (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
  if (!Number.isFinite(months) || months < 0) return "";
  if (months === 0) return "Less than a month";
  const y = Math.floor(months / 12);
  months %= 12;
  return [y ? `${y} ${y === 1 ? "yr" : "yrs"}` : "", months ? `${months} ${months === 1 ? "mo" : "mos"}` : ""].filter(Boolean).join(", ");
};
const TYPE_LABEL: Record<string, string> = { regular: "Regular", probationary: "Probationary", project: "Project-based", casual: "Casual", contractual: "Contractual" };

const money = (v: Decimal.Value) => {
  const [i, f] = new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2).split(".");
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
};

export interface CoeContent {
  title: string;
  body: string; // filled in, except {{salary_monthly}} which is filled at download
  salarySentence: string | null;
  closing: string;
  referenceNo: string;
  date: Date;
  /** Label and value pairs for the details box (D258), frozen when the certificate was issued; older certificates have none. */
  details?: Array<[string, string]>;
  /** The filled-in values (name, company, position, dates, purpose) printed in bold in the wording (D262), frozen at issue; older certificates have none. */
  emphasis?: string[];
}

/** The filled-in values that are printed in bold inside the certificate's wording, as in the owner's template (D262). */
export function coeEmphasis(v: Record<string, string | null | undefined>): string[] {
  return [v["employee_name"], v["company_name"], v["position"] === "employee" ? null : v["position"], v["department"], v["date_hired"], v["date_separated"], v["purpose"]]
    .map((x) => (x ?? "").trim())
    .filter(Boolean);
}

/** The certificate as data for the shared renderer. */
export function coeSpec(s: DocumentSettings, c: CoeContent): DocSpec {
  const blocks: Block[] = [
    { type: "title", text: c.title, eyebrow: "Human Resources" },
    // the issue date above the salutation, as in the owner's template (D261)
    { type: "paragraph", text: longDate(businessDate(c.date)), size: 10.5, muted: true },
    { type: "paragraph", text: "TO WHOM IT MAY CONCERN", size: 9.5, bold: true, spaced: true },
  ];
  // the details box sits after the first paragraph of the wording, as in the owner's template
  const [first, ...rest] = c.body.split(/\n{2,}/);
  const em = c.emphasis?.length ? { emphasis: c.emphasis } : {};
  blocks.push({ type: "paragraph", text: first ?? "", size: 11, ...em });
  if (s.coe.showDetails && c.details && c.details.length > 0) blocks.push({ type: "spacer", height: 4 }, { type: "fields", rows: c.details, columns: 3, card: true });
  const after = [rest.join("\n\n"), c.salarySentence ?? ""].filter((t) => t.trim()).join("\n\n");
  if (after) blocks.push({ type: "paragraph", text: after, size: 11, ...em });
  blocks.push({ type: "paragraph", text: c.closing, size: 11, ...em });
  if (s.signatoryName) blocks.push({ type: "signature", name: s.signatoryName, ...(s.signatoryTitle ? { title: s.signatoryTitle } : {}), seal: true });
  else blocks.push({ type: "note", text: "No signatory is set for certificates. HR can add one in Settings > Documents and branding." });
  return { branding: brandingOf(s), showLogo: s.coe.showLogo, paper: s.coe.paper, title: `${c.title} ${c.referenceNo}`, date: c.date, reference: c.referenceNo, footerNote: "Not valid without an authorized signature and the company seal. To verify, contact HR quoting the reference number.", blocks };
}

export interface CoeDeps {
  db: Db;
  clock: Clock;
  cipher: FieldCipher | null;
  sensitive: SensitiveReader | null;
}

export class CoeService {
  constructor(private readonly d: CoeDeps) {}

  private can(p: Principal, tenantId: string, perm: string) {
    // coe.request is granted with own scope: the resource is the caller themselves
    return p.tenantId === tenantId && authorize(p, perm, { tenantId, ownerUserId: p.userId }).allowed;
  }
  private today() {
    return businessDate(this.d.clock.now());
  }
  private async me(tx: Tx, principal: Principal): Promise<Record<string, any>> {
    const [e] = await tx.query(`SELECT * FROM employee WHERE user_id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [principal.userId]);
    if (!e) throw fail(409, "no_employee_record", "Your account has no employee record, so a certificate cannot be requested.");
    return e;
  }

  async request(tenantId: string, principal: Principal, input: unknown): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    const v = parse(requestInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.me(tx, principal);
      const settings = await loadDocumentSettings(tx, tenantId);
      if (v.includeSalary && !settings.coe.allowSalary) throw fail(409, "salary_not_allowed", "Your company does not state salaries on certificates. Ask HR if you need a separate salary certificate.");
      const open = await tx.query(`SELECT 1 FROM coe_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL`, [e["id"]]);
      if (open.length >= 3) throw fail(409, "too_many_pending", "You already have three certificate requests waiting. Wait for HR, or cancel one.");
      const id = newId();
      await tx.query(`INSERT INTO coe_request (id, tenant_id, employee_id, requested_by, purpose, include_salary, created_by) VALUES ($1,$2,$3,$4,$5,$6,$4)`, [id, tenantId, e["id"], principal.userId, v.purpose, Boolean(v.includeSalary)]);
      await recordAudit(tx, { tenantId, action: "coe.request", entity: "coe_request", entityId: id, actorUserId: principal.userId, after: { employeeId: e["id"], includeSalary: Boolean(v.includeSalary) }, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${SELECT} WHERE c.id = $1`, [id]))[0]!);
    });
  }

  async listMine(tenantId: string, principal: Principal): Promise<{ items: CoeView[] }> {
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      if (!e) return { items: [] };
      return { items: (await tx.query(`${SELECT} WHERE c.employee_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at DESC LIMIT 100`, [e["id"]])).map(view) };
    });
  }

  async list(tenantId: string, principal: Principal, o: { status?: unknown }): Promise<{ items: CoeView[] }> {
    if (!this.can(principal, tenantId, "coe.manage")) throw forbidden();
    if (o.status !== undefined && !["pending", "issued", "rejected", "cancelled"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    return this.d.db.withTenant(tenantId, async (tx) => ({
      items: (await tx.query(`${SELECT} WHERE c.deleted_at IS NULL AND ($1::text IS NULL OR c.status = $1) ORDER BY (c.status = 'pending') DESC, c.created_at DESC LIMIT 500`, [o.status ?? null])).map(view),
    }));
  }

  async cancel(tenantId: string, principal: Principal, id: string): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      // the request first: another company's id, or someone else's request, is simply not found
      const r = await this.load(tx, id, true);
      const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      if (!e || r["employee_id"] !== e["id"]) throw notFound("Certificate request");
      if (r["status"] !== "pending") throw fail(409, "not_pending", `This request is ${r["status"]}.`);
      await tx.query(`UPDATE coe_request SET status = 'cancelled', updated_by = $2 WHERE id = $1`, [id, principal.userId]);
      await recordAudit(tx, { tenantId, action: "coe.cancel", entity: "coe_request", entityId: id, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${SELECT} WHERE c.id = $1`, [id]))[0]!);
    });
  }

  async reject(tenantId: string, principal: Principal, id: string, input: unknown): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.manage")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      // the object is looked up before the body is judged (D124)
      const r = await this.load(tx, id, true);
      const v = parse(rejectInput, input);
      if (r["status"] !== "pending") throw fail(409, "not_pending", `This request is ${r["status"]}.`);
      await this.notOwn(tx, principal, r);
      await tx.query(`UPDATE coe_request SET status = 'rejected', decided_by = $2, decided_at = $3, decision_note = $4, updated_by = $2 WHERE id = $1`, [id, principal.userId, this.d.clock.now(), v.note]);
      await recordAudit(tx, { tenantId, action: "coe.reject", entity: "coe_request", entityId: id, actorUserId: principal.userId, reason: v.note, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${SELECT} WHERE c.id = $1`, [id]))[0]!);
    });
  }

  /** Freezes what is certified and marks the request issued. A stated salary is read now, as the issuer, through the sensitive reader. */
  async issue(tenantId: string, principal: Principal, id: string, input: unknown): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.manage")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      const v = parse(decideInput, input ?? {});
      if (r["status"] !== "pending") throw fail(409, "not_pending", `This request is ${r["status"]}.`);
      await this.notOwn(tx, principal, r);
      const settings = await loadDocumentSettings(tx, tenantId);
      const today = this.today();
      const [e] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [r["employee_id"]]);
      if (!e) throw notFound("Employee");
      const [job] = await tx.query(
        `SELECT m.employment_type, p.title AS position, d.name AS department FROM employment m LEFT JOIN position p ON p.id = m.position_id LEFT JOIN department d ON d.id = m.department_id
          WHERE m.employee_id = $1 AND m.deleted_at IS NULL AND m.superseded_by IS NULL AND m.effective_from <= $2::date ORDER BY m.effective_from DESC LIMIT 1`,
        [r["employee_id"], e["sep_s"] && e["sep_s"] < today ? e["sep_s"] : today],
      );
      const name = [e["first_name"], e["middle_name"], e["last_name"]].filter(Boolean).join(" ");
      const separated = e["sep_s"] && e["sep_s"] <= today ? e["sep_s"] : null;
      const referenceNo = `${settings.coe.referencePrefix}-${today.replace(/-/g, "")}-${String(id).replace(/-/g, "").slice(-6).toUpperCase()}`;
      const values = {
        employee_name: name, employee_no: e["employee_no"], position: job?.["position"] ?? "employee", department: job?.["department"] ?? "",
        department_phrase: job?.["department"] ? ` in the ${job["department"]} department` : "", employment_type: job?.["employment_type"] ?? "",
        date_hired: longDate(e["hired_s"]), date_separated: longDate(separated),
        employment_period: separated ? `from ${longDate(e["hired_s"])} to ${longDate(separated)}` : `from ${longDate(e["hired_s"])} to the present`,
        company_name: settings.legalName, company_address: settings.address ?? "", purpose: r["purpose"], issue_date: longDate(today), reference_no: referenceNo,
      };
      let salaryEnc: Uint8Array | null = null;
      if (r["include_salary"]) {
        if (!this.d.sensitive || !this.d.cipher) throw fail(503, "unavailable", "Salary cannot be read on this service.");
        const [comp] = await tx.query(
          `SELECT id, pay_basis, daily_rate_factor, basic_rate_enc FROM employee_compensation WHERE employee_id = $1 AND deleted_at IS NULL AND superseded_by IS NULL AND effective_from <= $2::date
            AND (effective_to IS NULL OR effective_to >= $2::date) ORDER BY effective_from DESC LIMIT 1`,
          [r["employee_id"], separated ?? today],
        );
        if (!comp?.["basic_rate_enc"]) throw fail(409, "no_salary_on_file", "No salary is on file for this person, so it cannot be stated. Decline the salary part or add the compensation first.");
        if (comp["pay_basis"] === "hourly") throw fail(409, "hourly_pay", "This person is paid by the hour, so a monthly salary cannot be stated. Ask them to request the certificate without salary.");
        // the issuer must be allowed to see salaries: the reader checks it, refuses otherwise, and logs the read
        const secret = await this.d.sensitive.read(tx, { principal, reason: `certificate of employment ${referenceNo}` }, { entity: "employee", entityId: r["employee_id"] }, [
          { key: "salary", blob: comp["basic_rate_enc"], aad: `employee_compensation.basic_rate_enc.${comp["id"]}` },
        ]);
        const rate = new Decimal(secret["salary"]!);
        const monthly = comp["pay_basis"] === "monthly" ? rate : rate.times(comp["daily_rate_factor"]).div(12);
        salaryEnc = await this.d.cipher.encrypt(tenantId, money(monthly), `coe_request.salary_enc.${id}`, tx);
      }
      const snapshot = {
        title: settings.coe.title,
        body: fillTemplate(settings.coe.body, values),
        salarySentence: r["include_salary"] ? fillTemplate(settings.coe.salarySentence.replace(/\{\{\s*salary_monthly\s*\}\}/g, "[[salary]]"), values) : null,
        closing: fillTemplate(settings.coe.closing, values),
        referenceNo, issuedOn: today,
        details: [
          ["Employee no.", String(e["employee_no"] ?? "")], ["Position", job?.["position"] ?? ""], ["Department", job?.["department"] ?? ""],
          ["Employment status", separated ? `Separated (${longDate(separated)})` : TYPE_LABEL[String(job?.["employment_type"] ?? "")] ?? ""],
          ["Date hired", longDate(e["hired_s"])], ["Length of service", serviceLength(e["hired_s"], separated ?? today)],
        ].filter(([, v]) => v) as Array<[string, string]>,
        emphasis: coeEmphasis(values),
      };
      await tx.query(
        `UPDATE coe_request SET status = 'issued', decided_by = $2, decided_at = $3, decision_note = $4, snapshot = $5, salary_enc = $6, reference_no = $7, updated_by = $2 WHERE id = $1`,
        [id, principal.userId, this.d.clock.now(), v.note ?? null, JSON.stringify(snapshot), salaryEnc ? Buffer.from(salaryEnc) : null, referenceNo],
      );
      await recordAudit(tx, { tenantId, action: "coe.issue", entity: "coe_request", entityId: id, actorUserId: principal.userId, after: { referenceNo, employeeId: r["employee_id"], salaryStated: Boolean(salaryEnc) }, occurredAt: this.d.clock.now() });
      return view((await tx.query(`${SELECT} WHERE c.id = $1`, [id]))[0]!);
    });
  }

  /** The PDF of an issued certificate, for the person it certifies or for HR. Every download is logged. */
  async download(tenantId: string, principal: Principal, id: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, false);
      const manager = this.can(principal, tenantId, "coe.manage");
      if (!manager) {
        if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
        const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
        if (!e || e["id"] !== r["employee_id"]) throw notFound("Certificate request");
      }
      if (r["status"] !== "issued" || !r["snapshot"]) throw fail(409, "not_issued", "This certificate has not been issued.");
      const snap = r["snapshot"] as { title: string; body: string; salarySentence: string | null; closing: string; referenceNo: string; issuedOn: string; details?: Array<[string, string]>; emphasis?: string[] };
      let salarySentence = snap.salarySentence;
      if (salarySentence !== null && r["salary_enc"]) {
        if (!this.d.sensitive) throw fail(503, "unavailable", "Salary cannot be read on this service.");
        const secret = await this.d.sensitive.read(tx, { principal, reason: `download of certificate ${snap.referenceNo}` }, { entity: "employee", entityId: r["employee_id"] }, [
          { key: "salary", blob: r["salary_enc"] as Uint8Array, aad: `coe_request.salary_enc.${id}` },
        ]);
        salarySentence = salarySentence.replace(/\[\[salary\]\]/g, secret["salary"]!);
      } else {
        await tx.query(
          `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [newId(), tenantId, principal.userId, principal.roles.join(","), "coe_request", id, ["certificate"], `download of certificate ${snap.referenceNo}`, this.d.clock.now()],
        );
      }
      const settings = await loadDocumentSettings(tx, tenantId);
      const bytes = await renderPdf(coeSpec(settings, { title: snap.title, body: snap.body, salarySentence, closing: snap.closing, referenceNo: snap.referenceNo, date: new Date(`${snap.issuedOn}T00:00:00Z`), ...(snap.details ? { details: snap.details } : {}), ...(snap.emphasis ? { emphasis: snap.emphasis } : {}) }));
      return { bytes, fileName: `${snap.referenceNo}.pdf` };
    });
  }

  private async load(tx: Tx, id: string, lock: boolean): Promise<Record<string, any>> {
    if (!isUuid(id)) throw notFound("Certificate request");
    const [r] = await tx.query(`SELECT * FROM coe_request WHERE id = $1 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`, [id]);
    if (!r) throw notFound("Certificate request");
    return r;
  }
  /** HR does not certify themselves: their own request goes to someone else. */
  private async notOwn(tx: Tx, principal: Principal, r: Record<string, any>) {
    const [e] = await tx.query(`SELECT 1 FROM employee WHERE id = $1 AND user_id = $2`, [r["employee_id"], principal.userId]);
    if (e) throw fail(409, "own_request", "You cannot decide your own certificate request. Another HR person must.");
  }
}

function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new DomainError(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`, r.error.issues);
  return r.data;
}
