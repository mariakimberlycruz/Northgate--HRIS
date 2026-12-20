import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { z } from "zod";
import type { ScanAdapter, StorageAdapter } from "@northgate/platform-adapters";
import type { SensitiveReader } from "@northgate/platform-audit";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { businessDate } from "@northgate/platform-hr";
import { authorize, type Principal } from "@northgate/platform-identity";
import {
  brandingOf, certificateRequirements, certificateTypeLayout, COE_FIELDS, fillTemplate, loadDocumentSettings, normalizeRequirements, renderPdf, withDefaults,
  type Block, type CertificateRequirement, type CertificateTypeLayout, type DocSpec, type DocumentSettings,
} from "@northgate/platform-pdf";
import type { FieldCipher } from "@northgate/platform-tenant";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { DOCX_TYPE, fillTemplateDocx, inspectTemplate, sampleTemplateDocx } from "./docx.js";
import { checkUploadedFile, extensionOf } from "./service.js";
import { SAMPLE_COE, SAMPLE_COE_DETAILS } from "./settings-service.js";

// Certificates employees ask HR for (D182, D284). The certificate of employment is built in (its wording in Documents and branding); the
// company adds its own types (certificate_type), each either 'generated' (drawn from the company's wording on its letterhead, like the
// certificate of employment) or 'uploaded' (HR attaches the finished file, e.g. a form signed elsewhere). Every type may list documents the
// employee attaches when asking; they are checked by type and content, scanned, encrypted and kept in object storage like employee
// documents, and every opening of one is logged. A type may also be 'template' (D286): the company's own Word certificate with fill-in
// fields, filled in from the person's record when issued; the filled file is kept encrypted and is what the person downloads.
//
// An employee asks (coe.request, own) with a purpose and, if the type allows it, their salary stated. HR (coe.manage) issues or declines.
// Issuing a generated type freezes what is certified (the filled-in wording, job, dates) in the request; the PDF is drawn from that snapshot
// on the company's current letterhead each time it is downloaded. A stated salary is read through the sensitive reader by the issuer (so
// only someone allowed to see salaries can certify one), kept encrypted on the request, and read through the reader again on each download.

const fail = (status: number, code: string, message: string) => new DomainError(status, code, message);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** One attached document, and all of them together, stay well inside the API's 16 MB body limit once sent as base64. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENTS_TOTAL = 10 * 1024 * 1024;
const MAX_ISSUED_BYTES = 10 * 1024 * 1024;
const MAX_PENDING = 5;
const COE_ID = "coe";
const COE_NAME = "Certificate of employment";

const fileInput = z.object({ filename: z.string().max(255).optional(), contentType: z.string().max(200), contentBase64: z.string().min(1) }).strict();
const attachmentInput = z.object({ requirementKey: z.string().max(40), filename: z.string().max(255).optional(), contentType: z.string().max(200), contentBase64: z.string().min(1) }).strict();
const requestInput = z
  .object({
    certificateTypeId: z.string().max(40).optional(),
    purpose: z.string().trim().min(1).max(200),
    includeSalary: z.boolean().optional(),
    attachments: z.array(attachmentInput).max(10).optional(),
  })
  .strict();
const decideInput = z.object({ note: z.string().trim().max(500).optional(), file: fileInput.optional() }).strict();
const rejectInput = z.object({ note: z.string().trim().min(1).max(500) }).strict();
/** The fields a Word template may use: the certificate's fill-in fields, and the department phrase. */
const TEMPLATE_FIELDS = [...COE_FIELDS, "department_phrase"] as const;
const templateInput = z.object({ filename: z.string().max(255).optional(), contentBase64: z.string().min(1).max(3_000_000) }).strict();
const typeInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(300).nullable().optional(),
    delivery: z.enum(["generated", "uploaded", "template"]),
    /** The Word template (template types): needed when the type is created as one; left out to keep the one already saved. */
    template: templateInput.optional(),
    layout: certificateTypeLayout.optional(),
    requirements: certificateRequirements.default([]),
    active: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(9999).default(100),
  })
  .strict();

export type Delivery = "generated" | "uploaded" | "template";
/** The columns of a type without the template's bytes, for lists. */
const TYPE_COLS = `id, tenant_id, name, description, delivery, layout, requirements, active, sort_order, updated_at, template_name, template_fields, octet_length(template) AS template_size`;

export interface CertificateTypeView {
  /** "coe" for the built-in certificate of employment, otherwise the type's id. */
  id: string;
  builtin: boolean;
  name: string;
  description: string | null;
  delivery: Delivery;
  /** The wording (generated types); null for the certificate of employment, whose wording is in Documents and branding. */
  layout: CertificateTypeLayout | null;
  requirements: CertificateRequirement[];
  allowSalary: boolean;
  /** A template that has {{salary_monthly}} in it always states the salary (D286). */
  statesSalary: boolean;
  /** The Word template of a template type: its file name, size and the fields found in it. */
  template: { fileName: string; sizeBytes: number; fields: string[] } | null;
  active: boolean;
  sortOrder: number;
  updatedAt: string | null;
}

export interface CoeAttachmentView {
  id: string;
  requirementKey: string;
  label: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface CoeView {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  certificateTypeId: string;
  certificateName: string;
  delivery: Delivery;
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
  decidedAt: string | null;
  attachments: CoeAttachmentView[];
  /** The name to save the issued certificate under (its reference number and the file's type); null until it is issued. */
  downloadName: string | null;
}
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
const TYPE_LABEL: Record<string, string> = { regular: "Regular", probationary: "Probationary", project: "Project-based", casual: "Casual", contractual: "Contractual", ojt: "On-the-job trainee" };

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

/** The settings with one type's own choice of details box, for drawing that type. */
const withShowDetails = (s: DocumentSettings, showDetails: boolean | undefined): DocumentSettings => (showDetails === undefined ? s : { ...s, coe: { ...s.coe, showDetails } });

/** What a request is for, worked out from the built-in certificate of employment or a company type. */
interface Resolved {
  typeId: string | null;
  name: string;
  delivery: Delivery;
  layout: CertificateTypeLayout;
  requirements: CertificateRequirement[];
  active: boolean;
  /** A Word template with {{salary_monthly}} in it: every certificate of this type states the salary. */
  statesSalary: boolean;
}

const storedRequirements = (raw: unknown): CertificateRequirement[] => {
  const r = certificateRequirements.safeParse(raw);
  return r.success ? normalizeRequirements(r.data) : [];
};
const coeResolved = (s: DocumentSettings): Resolved => ({
  typeId: null, name: s.coe.title || COE_NAME, delivery: "generated", active: true, requirements: normalizeRequirements(s.coe.requirements), statesSalary: false,
  layout: { title: s.coe.title, body: s.coe.body, salarySentence: s.coe.salarySentence, closing: s.coe.closing, allowSalary: s.coe.allowSalary, showDetails: s.coe.showDetails, referencePrefix: s.coe.referencePrefix },
});
const typeResolved = (r: Record<string, any>): Resolved => ({
  typeId: r["id"], name: r["name"], delivery: r["delivery"], active: r["active"], layout: withDefaults(certificateTypeLayout, r["layout"]), requirements: storedRequirements(r["requirements"]),
  statesSalary: r["delivery"] === "template" && ((r["template_fields"] as string[] | null) ?? []).includes("salary_monthly"),
});
const typeView = (r: Record<string, any>): CertificateTypeView => {
  const t = typeResolved(r);
  return {
    id: r["id"], builtin: false, name: t.name, description: r["description"] ?? null, delivery: t.delivery, layout: t.layout, requirements: t.requirements,
    allowSalary: t.delivery === "generated" && t.layout.allowSalary, statesSalary: t.statesSalary,
    template: r["template_name"] && r["template_size"] ? { fileName: r["template_name"], sizeBytes: Number(r["template_size"]), fields: r["template_fields"] ?? [] } : null,
    active: t.active, sortOrder: r["sort_order"], updatedAt: r["updated_at"] ? (r["updated_at"] as Date).toISOString() : null,
  };
};
const coeTypeView = (s: DocumentSettings): CertificateTypeView => ({
  id: COE_ID, builtin: true, name: s.coe.title || COE_NAME, description: "Confirms that the person works, or worked, at the company. Its wording is set under Documents and branding.",
  delivery: "generated", layout: null, requirements: normalizeRequirements(s.coe.requirements), allowSalary: s.coe.allowSalary, statesSalary: false, template: null, active: true, sortOrder: 0, updatedAt: s.updatedAt,
});

/** A checked Word template from a request body. */
function readTemplate(t: z.infer<typeof templateInput>): { bytes: Buffer; name: string; fields: string[] } {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t.contentBase64)) throw fail(400, "validation_error", "Invalid request: template.contentBase64 must be the file as base64 text.");
  const bytes = Buffer.from(t.contentBase64, "base64");
  const { fields } = inspectTemplate(bytes, TEMPLATE_FIELDS);
  const name = (t.filename ?? "template.docx").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 120) || "template.docx";
  return { bytes, name, fields };
}

/** Values for a filled-in Word template: the fill-in fields, with the salary when it is stated. */
const templateValues = (values: Record<string, string>, salary: string | null) => ({ ...values, salary_monthly: salary ?? "" });

interface CheckedFile {
  contentType: string;
  filename: string;
  bytes: Buffer;
}

export interface CoeDeps {
  db: Db;
  clock: Clock;
  cipher: FieldCipher | null;
  sensitive: SensitiveReader | null;
  /** Object storage and scanner for attached documents and uploaded certificates; without storage, those are refused. */
  storage?: StorageAdapter | null;
  scanner?: ScanAdapter | null;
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

  // -------------------------------------------------------------------------------------------------------------------------------
  // Certificate types (D284)
  // -------------------------------------------------------------------------------------------------------------------------------

  /** The certificates on offer: the certificate of employment first, then the company's own. People who manage them also see switched-off ones. */
  async listTypes(tenantId: string, principal: Principal): Promise<{ items: CertificateTypeView[] }> {
    const manager = this.can(principal, tenantId, "document.manage") || this.can(principal, tenantId, "coe.manage");
    if (!manager && !this.can(principal, tenantId, "coe.request")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const settings = await loadDocumentSettings(tx, tenantId);
      const rows = await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE deleted_at IS NULL ${manager ? "" : "AND active"} ORDER BY sort_order, lower(name), id`);
      return { items: [coeTypeView(settings), ...rows.map(typeView)] };
    });
  }

  async createType(tenantId: string, principal: Principal, input: unknown): Promise<CertificateTypeView> {
    if (!this.can(principal, tenantId, "document.manage")) throw forbidden();
    const v = parse(typeInput, input);
    const tpl = v.template ? readTemplate(v.template) : null;
    if (v.delivery === "template" && !tpl) throw fail(400, "template_required", "Upload your Word template (.docx) for this certificate.");
    if (tpl) await this.scan(tenantId, principal, null, tpl.bytes, "certificate_type");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.uniqueName(tx, tenantId, v.name, null);
      const id = newId();
      await tx.query(
        `INSERT INTO certificate_type (id, tenant_id, name, description, delivery, layout, requirements, active, sort_order, created_by, template, template_name, template_sha256, template_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id, tenantId, v.name, v.description || null, v.delivery, JSON.stringify(v.layout ?? certificateTypeLayout.parse({})), JSON.stringify(normalizeRequirements(v.requirements)), v.active, v.sortOrder, principal.userId,
          tpl?.bytes ?? null, tpl?.name ?? null, tpl ? sha256(tpl.bytes) : null, tpl?.fields ?? []],
      );
      await recordAudit(tx, {
        tenantId, action: "certificate_type.create", entity: "certificate_type", entityId: id, actorUserId: principal.userId,
        after: { name: v.name, delivery: v.delivery, requirements: v.requirements.length, active: v.active, ...(tpl ? { template: { sha256: sha256(tpl.bytes), fields: tpl.fields } } : {}) }, occurredAt: this.d.clock.now(),
      });
      return typeView((await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE id = $1`, [id]))[0]!);
    });
  }

  /** Replaces a type's name, wording, documents, template and whether it is offered. Requests already made keep the name they were made under. */
  async updateType(tenantId: string, principal: Principal, id: string, input: unknown): Promise<CertificateTypeView> {
    if (!this.can(principal, tenantId, "document.manage")) throw forbidden();
    // the object is looked up before the body is judged (D124); a new template is checked and scanned outside the transaction
    const exists = async (tx: Tx, lock: boolean) => {
      if (!isUuid(id)) throw notFound("Certificate type");
      const [row] = await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE id = $1 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`, [id]);
      if (!row) throw notFound("Certificate type");
      return row;
    };
    await this.d.db.withTenant(tenantId, (tx) => exists(tx, false));
    const v = parse(typeInput, input);
    const tpl = v.template ? readTemplate(v.template) : null;
    if (tpl) await this.scan(tenantId, principal, id, tpl.bytes, "certificate_type");
    return this.d.db.withTenant(tenantId, async (tx) => {
      const row = await exists(tx, true);
      if (v.delivery === "template" && !tpl && !row["template_size"]) throw fail(400, "template_required", "Upload your Word template (.docx) for this certificate.");
      await this.uniqueName(tx, tenantId, v.name, id);
      await tx.query(
        `UPDATE certificate_type SET name = $2, description = $3, delivery = $4, layout = $5, requirements = $6, active = $7, sort_order = $8, updated_by = $9 WHERE id = $1`,
        [id, v.name, v.description || null, v.delivery, JSON.stringify(v.layout ?? withDefaults(certificateTypeLayout, row["layout"])), JSON.stringify(normalizeRequirements(v.requirements)), v.active, v.sortOrder, principal.userId],
      );
      if (tpl) await tx.query(`UPDATE certificate_type SET template = $2, template_name = $3, template_sha256 = $4, template_fields = $5 WHERE id = $1`, [id, tpl.bytes, tpl.name, sha256(tpl.bytes), tpl.fields]);
      await recordAudit(tx, {
        tenantId, action: "certificate_type.update", entity: "certificate_type", entityId: id, actorUserId: principal.userId,
        before: { name: row["name"], delivery: row["delivery"], active: row["active"] },
        after: { name: v.name, delivery: v.delivery, requirements: v.requirements.length, active: v.active, ...(tpl ? { template: { sha256: sha256(tpl.bytes), fields: tpl.fields } } : {}) }, occurredAt: this.d.clock.now(),
      });
      return typeView((await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE id = $1`, [id]))[0]!);
    });
  }

  /**
   * A sample of a type from a draft on the screen, with made-up people: a PDF for a type drawn from wording, the filled Word file for a
   * template type (the draft's template, or the saved one of `typeId`). Nothing is stored.
   */
  async previewType(tenantId: string, principal: Principal, input: unknown): Promise<{ bytes: Uint8Array; contentType: string; fileName: string }> {
    if (!this.can(principal, tenantId, "document.manage") && !this.can(principal, tenantId, "coe.manage")) throw forbidden();
    const { typeId, ...rest } = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const v = parse(typeInput, rest);
    if (v.delivery === "uploaded") throw fail(400, "not_generated", "A certificate HR uploads has no preview: it is the file HR attaches.");
    const L = v.layout ?? certificateTypeLayout.parse({});
    const { settings, saved } = await this.d.db.withTenant(tenantId, async (tx) => ({
      settings: await loadDocumentSettings(tx, tenantId),
      saved:
        v.delivery === "template" && !v.template && typeof typeId === "string" && isUuid(typeId)
          ? ((await tx.query(`SELECT template FROM certificate_type WHERE id = $1 AND deleted_at IS NULL`, [typeId]))[0]?.["template"] as Buffer | undefined)
          : undefined,
    }));
    const values = { ...SAMPLE_COE, company_name: settings.legalName, company_address: settings.address ?? "", reference_no: `${L.referencePrefix}-SAMPLE` };
    if (v.delivery === "template") {
      const bytes = v.template ? readTemplate(v.template).bytes : saved;
      if (!bytes) throw fail(400, "template_required", "Upload your Word template (.docx) first.");
      return { bytes: fillTemplateDocx(Buffer.from(bytes), templateValues(values, SAMPLE_COE.salary_monthly)), contentType: DOCX_TYPE, fileName: "certificate-preview.docx" };
    }
    const bytes = await renderPdf(
      coeSpec(withShowDetails(settings, L.showDetails), {
        title: L.title, body: fillTemplate(L.body, values), salarySentence: L.allowSalary ? fillTemplate(L.salarySentence, values) : null, closing: fillTemplate(L.closing, values),
        referenceNo: values.reference_no, date: this.d.clock.now(), details: SAMPLE_COE_DETAILS, emphasis: coeEmphasis(values),
      }),
    );
    return { bytes, contentType: "application/pdf", fileName: "certificate-preview.pdf" };
  }

  /** The saved Word template of a type, for HR to download and change. */
  async templateFile(tenantId: string, principal: Principal, id: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    if (!this.can(principal, tenantId, "document.manage") && !this.can(principal, tenantId, "coe.manage")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!isUuid(id)) throw notFound("Certificate type");
      const [row] = await tx.query(`SELECT template, template_name FROM certificate_type WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!row) throw notFound("Certificate type");
      if (!row["template"]) throw notFound("Template");
      return { bytes: row["template"] as Buffer, fileName: row["template_name"] ?? "template.docx", contentType: DOCX_TYPE };
    });
  }

  /** A plain Word certificate with the fill-in fields in place, to start a template from. */
  sampleTemplate(tenantId: string, principal: Principal, o: { salary?: unknown }): { bytes: Uint8Array; fileName: string; contentType: string } {
    if (!this.can(principal, tenantId, "document.manage") && !this.can(principal, tenantId, "coe.manage")) throw forbidden();
    const salary = o.salary === "true" || o.salary === true;
    return { bytes: sampleTemplateDocx({ title: "Certificate of Employment", salary }), fileName: salary ? "certificate-template-with-salary.docx" : "certificate-template.docx", contentType: DOCX_TYPE };
  }

  private async uniqueName(tx: Tx, tenantId: string, name: string, exceptId: string | null) {
    const settings = await loadDocumentSettings(tx, tenantId);
    const clash = name.trim().toLowerCase() === (settings.coe.title || COE_NAME).trim().toLowerCase() || name.trim().toLowerCase() === COE_NAME.toLowerCase();
    const [dupe] = await tx.query(`SELECT 1 FROM certificate_type WHERE lower(btrim(name)) = lower(btrim($1)) AND deleted_at IS NULL AND ($2::uuid IS NULL OR id <> $2)`, [name, exceptId]);
    if (clash || dupe) throw fail(409, "duplicate_name", "There is already a certificate with that name.");
  }

  /** The type a request asks for: the certificate of employment when none is named. A switched-off or unknown type is not found. */
  private async resolveForAsking(tx: Tx, tenantId: string, id: string | undefined): Promise<Resolved> {
    if (id === undefined || id === COE_ID) return coeResolved(await loadDocumentSettings(tx, tenantId));
    if (!isUuid(id)) throw notFound("Certificate type");
    const [row] = await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE id = $1 AND deleted_at IS NULL AND active`, [id]);
    if (!row) throw notFound("Certificate type");
    return typeResolved(row);
  }
  /** The type of a request already made (switched off since or not). */
  private async resolveForRequest(tx: Tx, tenantId: string, r: Record<string, any>): Promise<Resolved> {
    if (!r["certificate_type_id"]) return coeResolved(await loadDocumentSettings(tx, tenantId));
    const [row] = await tx.query(`SELECT ${TYPE_COLS} FROM certificate_type WHERE id = $1`, [r["certificate_type_id"]]);
    if (!row) throw notFound("Certificate type");
    return typeResolved(row);
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Asking
  // -------------------------------------------------------------------------------------------------------------------------------

  async request(tenantId: string, principal: Principal, input: unknown): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    const v = parse(requestInput, input);
    // first who is asking, for what, and whether the documents are right; then the scan, outside any transaction; then the save
    const plan = await this.d.db.withTenant(tenantId, async (tx) => {
      const e = await this.me(tx, principal);
      const type = await this.resolveForAsking(tx, tenantId, v.certificateTypeId);
      await this.checkPending(tx, e["id"]);
      if (v.includeSalary && !type.statesSalary && !(type.delivery === "generated" && type.layout.allowSalary)) {
        throw fail(409, "salary_not_allowed", type.typeId ? `Your company does not state salaries on a ${type.name}.` : "Your company does not state salaries on certificates. Ask HR if you need a separate salary certificate.");
      }
      return { employeeId: e["id"] as string, type, files: this.checkAttachments(type.requirements, v.attachments ?? []) };
    });
    if (plan.files.length > 0) this.needStorage();
    const scans: string[] = [];
    for (const f of plan.files) scans.push(await this.scan(tenantId, principal, plan.employeeId, f.file.bytes));

    return this.d.db.withTenant(tenantId, async (tx) => {
      const type = await this.resolveForAsking(tx, tenantId, v.certificateTypeId); // still offered
      await this.checkPending(tx, plan.employeeId);
      const id = newId();
      // a Word template with the salary in it always states it (D286)
      const includeSalary = type.statesSalary || Boolean(v.includeSalary);
      await tx.query(
        `INSERT INTO coe_request (id, tenant_id, employee_id, requested_by, purpose, include_salary, certificate_type_id, certificate_name, delivery, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$4)`,
        [id, tenantId, plan.employeeId, principal.userId, v.purpose, includeSalary, type.typeId, type.name.slice(0, 80), type.delivery],
      );
      for (const [i, f] of plan.files.entries()) await this.store(tx, tenantId, principal, id, { role: "requirement", key: f.req.key, label: f.req.label, position: f.position }, f.file, scans[i]!);
      await recordAudit(tx, {
        tenantId, action: "coe.request", entity: "coe_request", entityId: id, actorUserId: principal.userId,
        after: { employeeId: plan.employeeId, includeSalary, certificateTypeId: type.typeId, attachments: plan.files.length }, occurredAt: this.d.clock.now(),
      });
      return this.one(tx, id);
    });
  }

  private async checkPending(tx: Tx, employeeId: string) {
    const open = await tx.query(`SELECT 1 FROM coe_request WHERE employee_id = $1 AND status = 'pending' AND deleted_at IS NULL`, [employeeId]);
    if (open.length >= MAX_PENDING) throw fail(409, "too_many_pending", `You already have ${MAX_PENDING} certificate requests waiting. Wait for HR, or cancel one.`);
  }

  /** Matches each attached file to a document line of the type, checks each file, and makes sure nothing required is missing. */
  private checkAttachments(reqs: CertificateRequirement[], atts: Array<z.infer<typeof attachmentInput>>): Array<{ req: CertificateRequirement; position: number; file: CheckedFile }> {
    const seen = new Set<string>();
    const out: Array<{ req: CertificateRequirement; position: number; file: CheckedFile }> = [];
    for (const a of atts) {
      const position = reqs.findIndex((r) => r.key === a.requirementKey);
      if (position < 0) throw fail(400, "unknown_requirement", "A file was attached to a document this certificate does not ask for.");
      if (seen.has(a.requirementKey)) throw fail(400, "duplicate_requirement", `Attach one file for "${reqs[position]!.label}". Put several pages into one PDF.`);
      seen.add(a.requirementKey);
      out.push({ req: reqs[position]!, position, file: checkUploadedFile(a, MAX_ATTACHMENT_BYTES) });
    }
    const missing = reqs.filter((r) => r.required && !seen.has(r.key));
    if (missing.length > 0) throw fail(400, "missing_requirement", `Please attach: ${missing.map((r) => r.label).join(", ")}.`);
    if (out.reduce((n, f) => n + f.file.bytes.length, 0) > MAX_ATTACHMENTS_TOTAL) throw fail(413, "too_large", `The files together are larger than ${MAX_ATTACHMENTS_TOTAL / 1024 / 1024} MB.`);
    return out.sort((a, b) => a.position - b.position);
  }

  async listMine(tenantId: string, principal: Principal): Promise<{ items: CoeView[] }> {
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    return this.d.db.withTenant(tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
      if (!e) return { items: [] };
      return { items: await this.views(tx, await tx.query(`${SELECT} WHERE c.employee_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at DESC LIMIT 100`, [e["id"]])) };
    });
  }

  async list(tenantId: string, principal: Principal, o: { status?: unknown }): Promise<{ items: CoeView[] }> {
    if (!this.can(principal, tenantId, "coe.manage")) throw forbidden();
    if (o.status !== undefined && !["pending", "issued", "rejected", "cancelled"].includes(String(o.status))) throw fail(400, "validation_error", "Unknown status.");
    return this.d.db.withTenant(tenantId, async (tx) => ({
      items: await this.views(tx, await tx.query(`${SELECT} WHERE c.deleted_at IS NULL AND ($1::text IS NULL OR c.status = $1) ORDER BY (c.status = 'pending') DESC, c.created_at DESC LIMIT 500`, [o.status ?? null])),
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
      return this.one(tx, id);
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Deciding
  // -------------------------------------------------------------------------------------------------------------------------------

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
      return this.one(tx, id);
    });
  }

  /**
   * Issues a request. A generated certificate freezes what is certified (a stated salary is read now, as the issuer, through the sensitive
   * reader); an uploaded one takes HR's file, checked and scanned like any attached document; a template one is the company's Word
   * template filled in from the person's record (D286), kept encrypted like an uploaded certificate.
   */
  async issue(tenantId: string, principal: Principal, id: string, input: unknown): Promise<CoeView> {
    if (!this.can(principal, tenantId, "coe.manage")) throw forbidden();
    const pre = await this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, false);
      if (r["status"] !== "pending") throw fail(409, "not_pending", `This request is ${r["status"]}.`);
      await this.notOwn(tx, principal, r);
      return r;
    });
    const v = parse(decideInput, input ?? {});
    let upload: { file: CheckedFile; scan: string } | null = null;
    if (pre["delivery"] === "uploaded") {
      if (!v.file) throw fail(400, "file_required", "This certificate is issued as a file: attach the finished certificate to issue it.");
      this.needStorage();
      const file = checkUploadedFile(v.file, MAX_ISSUED_BYTES);
      upload = { file, scan: await this.scan(tenantId, principal, pre["employee_id"], file.bytes) };
    } else if (v.file) {
      throw fail(400, "file_not_expected", "This certificate is made by the system; no file is needed.");
    }

    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, true);
      if (r["status"] !== "pending") throw fail(409, "not_pending", `This request is ${r["status"]}.`);
      const type = await this.resolveForRequest(tx, tenantId, r);
      const L = type.layout;
      const today = this.today();
      const referenceNo = `${L.referencePrefix}-${today.replace(/-/g, "")}-${String(id).replace(/-/g, "").slice(-6).toUpperCase()}`;
      const name = r["certificate_name"] ?? type.name;

      if (upload) {
        await this.store(tx, tenantId, principal, id, { role: "issued", key: null, label: name, position: 0 }, upload.file, upload.scan);
        const snapshot = { title: name, certificateName: name, referenceNo, issuedOn: today, file: true };
        await tx.query(
          `UPDATE coe_request SET status = 'issued', decided_by = $2, decided_at = $3, decision_note = $4, snapshot = $5, reference_no = $6, updated_by = $2 WHERE id = $1`,
          [id, principal.userId, this.d.clock.now(), v.note ?? null, JSON.stringify(snapshot), referenceNo],
        );
        await recordAudit(tx, { tenantId, action: "coe.issue", entity: "coe_request", entityId: id, actorUserId: principal.userId, after: { referenceNo, employeeId: r["employee_id"], uploaded: true, sizeBytes: upload.file.bytes.length, scanStatus: upload.scan }, occurredAt: this.d.clock.now() });
        return this.one(tx, id);
      }

      const settings = await loadDocumentSettings(tx, tenantId);
      const [e] = await tx.query(`SELECT *, to_char(date_hired,'YYYY-MM-DD') AS hired_s, to_char(separated_on,'YYYY-MM-DD') AS sep_s FROM employee WHERE id = $1`, [r["employee_id"]]);
      if (!e) throw notFound("Employee");
      const [job] = await tx.query(
        `SELECT m.employment_type, p.title AS position, d.name AS department FROM employment m LEFT JOIN position p ON p.id = m.position_id LEFT JOIN department d ON d.id = m.department_id
          WHERE m.employee_id = $1 AND m.deleted_at IS NULL AND m.superseded_by IS NULL AND m.effective_from <= $2::date ORDER BY m.effective_from DESC LIMIT 1`,
        [r["employee_id"], e["sep_s"] && e["sep_s"] < today ? e["sep_s"] : today],
      );
      const fullName = [e["first_name"], e["middle_name"], e["last_name"]].filter(Boolean).join(" ");
      const separated = e["sep_s"] && e["sep_s"] <= today ? e["sep_s"] : null;
      const values = {
        employee_name: fullName, employee_no: e["employee_no"], position: job?.["position"] ?? "employee", department: job?.["department"] ?? "",
        department_phrase: job?.["department"] ? ` in the ${job["department"]} department` : "", employment_type: job?.["employment_type"] ?? "",
        date_hired: longDate(e["hired_s"]), date_separated: longDate(separated),
        employment_period: separated ? `from ${longDate(e["hired_s"])} to ${longDate(separated)}` : `from ${longDate(e["hired_s"])} to the present`,
        company_name: settings.legalName, company_address: settings.address ?? "", purpose: r["purpose"], issue_date: longDate(today), reference_no: referenceNo,
      };
      let salaryEnc: Uint8Array | null = null;
      let salaryText: string | null = null;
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
        const secret = await this.d.sensitive.read(tx, { principal, reason: `certificate ${referenceNo}` }, { entity: "employee", entityId: r["employee_id"] }, [
          { key: "salary", blob: comp["basic_rate_enc"], aad: `employee_compensation.basic_rate_enc.${comp["id"]}` },
        ]);
        const rate = new Decimal(secret["salary"]!);
        const monthly = comp["pay_basis"] === "monthly" ? rate : rate.times(comp["daily_rate_factor"]).div(12);
        salaryText = money(monthly);
        // a filled Word template carries the salary inside its encrypted file; nothing else keeps it
        if (r["delivery"] !== "template") salaryEnc = await this.d.cipher.encrypt(tenantId, salaryText, `coe_request.salary_enc.${id}`, tx);
      }
      if (r["delivery"] === "template") {
        const [t] = await tx.query(`SELECT template FROM certificate_type WHERE id = $1`, [r["certificate_type_id"]]);
        if (!t?.["template"]) throw fail(409, "template_missing", "This certificate has no Word template any more. Upload one under Documents and branding > Other certificates.");
        const filled = fillTemplateDocx(Buffer.from(t["template"] as Buffer), templateValues(values, salaryText));
        // made here from the company's template (scanned when it was uploaded) and the person's record, so there is nothing new to scan
        await this.store(tx, tenantId, principal, id, { role: "issued", key: null, label: name, position: 0 }, { contentType: DOCX_TYPE, filename: `${referenceNo}.docx`, bytes: filled }, "skipped");
        const snapshot = { title: name, certificateName: name, referenceNo, issuedOn: today, file: true, template: true };
        await tx.query(
          `UPDATE coe_request SET status = 'issued', decided_by = $2, decided_at = $3, decision_note = $4, snapshot = $5, reference_no = $6, updated_by = $2 WHERE id = $1`,
          [id, principal.userId, this.d.clock.now(), v.note ?? null, JSON.stringify(snapshot), referenceNo],
        );
        await recordAudit(tx, { tenantId, action: "coe.issue", entity: "coe_request", entityId: id, actorUserId: principal.userId, after: { referenceNo, employeeId: r["employee_id"], template: true, salaryStated: salaryText !== null }, occurredAt: this.d.clock.now() });
        return this.one(tx, id);
      }
      const snapshot = {
        title: L.title,
        certificateName: name,
        body: fillTemplate(L.body, values),
        salarySentence: r["include_salary"] ? fillTemplate(L.salarySentence.replace(/\{\{\s*salary_monthly\s*\}\}/g, "[[salary]]"), values) : null,
        closing: fillTemplate(L.closing, values),
        referenceNo, issuedOn: today,
        details: [
          ["Employee no.", String(e["employee_no"] ?? "")], ["Position", job?.["position"] ?? ""], ["Department", job?.["department"] ?? ""],
          ["Employment status", separated ? `Separated (${longDate(separated)})` : TYPE_LABEL[String(job?.["employment_type"] ?? "")] ?? ""],
          ["Date hired", longDate(e["hired_s"])], ["Length of service", serviceLength(e["hired_s"], separated ?? today)],
        ].filter(([, x]) => x) as Array<[string, string]>,
        emphasis: coeEmphasis(values),
        // a company type keeps its own choice of details box; the certificate of employment follows Documents and branding, as before
        ...(type.typeId ? { showDetails: L.showDetails } : {}),
      };
      await tx.query(
        `UPDATE coe_request SET status = 'issued', decided_by = $2, decided_at = $3, decision_note = $4, snapshot = $5, salary_enc = $6, reference_no = $7, updated_by = $2 WHERE id = $1`,
        [id, principal.userId, this.d.clock.now(), v.note ?? null, JSON.stringify(snapshot), salaryEnc ? Buffer.from(salaryEnc) : null, referenceNo],
      );
      await recordAudit(tx, { tenantId, action: "coe.issue", entity: "coe_request", entityId: id, actorUserId: principal.userId, after: { referenceNo, employeeId: r["employee_id"], salaryStated: Boolean(salaryEnc) }, occurredAt: this.d.clock.now() });
      return this.one(tx, id);
    });
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Downloads
  // -------------------------------------------------------------------------------------------------------------------------------

  /** The issued certificate, for the person it certifies or for HR: a PDF drawn from what was frozen, or HR's file. Every download is logged. */
  async download(tenantId: string, principal: Principal, id: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      const r = await this.load(tx, id, false);
      await this.mayOpen(tx, principal, tenantId, r);
      if (r["status"] !== "issued" || !r["snapshot"]) throw fail(409, "not_issued", "This certificate has not been issued.");
      const snap = r["snapshot"] as { title: string; body: string; salarySentence: string | null; closing: string; referenceNo: string; issuedOn: string; details?: Array<[string, string]>; emphasis?: string[]; showDetails?: boolean; file?: boolean };
      const logDownload = (fields = ["certificate"]) =>
        tx.query(
          `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [newId(), tenantId, principal.userId, principal.roles.join(","), "coe_request", id, fields, `download of certificate ${snap.referenceNo}`, this.d.clock.now()],
        );
      if (r["delivery"] === "uploaded" || r["delivery"] === "template") {
        const [a] = await tx.query(`SELECT * FROM certificate_attachment WHERE request_id = $1 AND role = 'issued' AND deleted_at IS NULL`, [id]);
        if (!a) throw fail(409, "not_issued", "The issued file is no longer available.");
        const bytes = await this.readStored(tx, tenantId, a);
        // a filled template that states the salary is a read of the salary, and is logged as one
        await logDownload(r["delivery"] === "template" && r["include_salary"] ? ["certificate", "salary"] : ["certificate"]);
        return { bytes, fileName: `${snap.referenceNo}.${extensionOf(a["content_type"])}`, contentType: a["content_type"] };
      }
      let salarySentence = snap.salarySentence;
      if (salarySentence !== null && r["salary_enc"]) {
        if (!this.d.sensitive) throw fail(503, "unavailable", "Salary cannot be read on this service.");
        const secret = await this.d.sensitive.read(tx, { principal, reason: `download of certificate ${snap.referenceNo}` }, { entity: "employee", entityId: r["employee_id"] }, [
          { key: "salary", blob: r["salary_enc"] as Uint8Array, aad: `coe_request.salary_enc.${id}` },
        ]);
        salarySentence = salarySentence.replace(/\[\[salary\]\]/g, secret["salary"]!);
      } else {
        await logDownload();
      }
      const settings = withShowDetails(await loadDocumentSettings(tx, tenantId), snap.showDetails);
      const bytes = await renderPdf(coeSpec(settings, { title: snap.title, body: snap.body, salarySentence, closing: snap.closing, referenceNo: snap.referenceNo, date: new Date(`${snap.issuedOn}T00:00:00Z`), ...(snap.details ? { details: snap.details } : {}), ...(snap.emphasis ? { emphasis: snap.emphasis } : {}) }));
      return { bytes, fileName: `${snap.referenceNo}.pdf`, contentType: "application/pdf" };
    });
  }

  /** A document attached to a request, for HR or the person who attached it. Every opening is logged. */
  async downloadAttachment(tenantId: string, principal: Principal, attachmentId: string): Promise<{ bytes: Uint8Array; fileName: string; contentType: string }> {
    return this.d.db.withTenant(tenantId, async (tx) => {
      if (!isUuid(attachmentId)) throw notFound("Attached document");
      const [a] = await tx.query(`SELECT * FROM certificate_attachment WHERE id = $1 AND deleted_at IS NULL`, [attachmentId]);
      if (!a) throw notFound("Attached document");
      const r = await this.load(tx, a["request_id"], false);
      try {
        await this.mayOpen(tx, principal, tenantId, r);
      } catch (e) {
        if (e instanceof DomainError && e.status === 404) throw notFound("Attached document");
        throw e;
      }
      const bytes = await this.readStored(tx, tenantId, a);
      await tx.query(
        `INSERT INTO access_log (id, tenant_id, actor_user_id, actor_role, entity, entity_id, fields, reason, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [newId(), tenantId, principal.userId, principal.roles.join(","), "certificate_attachment", attachmentId, ["document"], `certificate request document: ${a["label"]}`.slice(0, 500), this.d.clock.now()],
      );
      return { bytes, fileName: a["original_name"], contentType: a["content_type"] };
    });
  }

  /** HR may open any request; anyone else only their own (someone else's is simply not found). */
  private async mayOpen(tx: Tx, principal: Principal, tenantId: string, r: Record<string, any>) {
    if (this.can(principal, tenantId, "coe.manage")) return;
    if (!this.can(principal, tenantId, "coe.request")) throw forbidden();
    const [e] = await tx.query(`SELECT id FROM employee WHERE user_id = $1 AND deleted_at IS NULL`, [principal.userId]);
    if (!e || e["id"] !== r["employee_id"]) throw notFound("Certificate request");
  }

  // -------------------------------------------------------------------------------------------------------------------------------
  // Stored files: encrypted with the company's key (bound to the attachment), kept in object storage, checked on the way out
  // -------------------------------------------------------------------------------------------------------------------------------

  private needStorage() {
    if (!this.d.storage || !this.d.cipher) throw fail(503, "storage_unavailable", "File storage is not available on this service, so files cannot be attached right now.");
  }

  /** Scans outside any transaction. A scan that could not run refuses the file; malware is audited and refused. */
  private async scan(tenantId: string, principal: Principal, entityId: string | null, bytes: Buffer, entity = "employee"): Promise<"clean" | "skipped"> {
    if (!this.d.scanner) return "skipped";
    let result;
    try {
      result = await this.d.scanner.scan(bytes);
    } catch {
      throw fail(503, "scan_unavailable", "The file could not be scanned right now, so it was not accepted. Try again shortly.");
    }
    if (!result.clean) {
      await this.d.db.withTenant(tenantId, (tx) =>
        recordAudit(tx, { tenantId, action: "coe.rejected_malware", entity, entityId, actorUserId: principal.userId, after: { signature: result.signature ?? "unknown", sizeBytes: bytes.length }, occurredAt: this.d.clock.now() }),
      );
      throw fail(422, "malware_detected", "The file was rejected because it appears to contain malware.");
    }
    return result.skipped ? "skipped" : "clean";
  }

  private async store(tx: Tx, tenantId: string, principal: Principal, requestId: string, at: { role: "requirement" | "issued"; key: string | null; label: string; position: number }, f: CheckedFile, scanStatus: string) {
    this.needStorage();
    const attId = newId();
    const sealed = await this.d.cipher!.encrypt(tenantId, f.bytes, `certificate_attachment.${attId}`, tx);
    const storageKey = `tenants/${tenantId}/certificates/${requestId}/${attId}`;
    await this.d.storage!.put(storageKey, sealed, "application/octet-stream");
    await tx.query(
      `INSERT INTO certificate_attachment (id, tenant_id, request_id, role, requirement_key, label, position, storage_key, size_bytes, sha256, content_type, original_name, scan_status, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [attId, tenantId, requestId, at.role, at.key, at.label.slice(0, 120), at.position, storageKey, f.bytes.length, createHash("sha256").update(f.bytes).digest("hex"), f.contentType, f.filename, scanStatus, principal.userId],
    );
  }

  private async readStored(tx: Tx, tenantId: string, a: Record<string, any>): Promise<Uint8Array> {
    this.needStorage();
    const sealed = await this.d.storage!.get(a["storage_key"]);
    const bytes = Buffer.from(await this.d.cipher!.decrypt(tenantId, sealed, `certificate_attachment.${a["id"]}`, tx));
    if (createHash("sha256").update(bytes).digest("hex") !== a["sha256"]) throw fail(500, "integrity_failure", "The stored file failed its integrity check.");
    return bytes;
  }

  // -------------------------------------------------------------------------------------------------------------------------------

  private async one(tx: Tx, id: string): Promise<CoeView> {
    return (await this.views(tx, await tx.query(`${SELECT} WHERE c.id = $1`, [id])))[0]!;
  }

  private async views(tx: Tx, rows: Array<Record<string, any>>): Promise<CoeView[]> {
    const ids = rows.map((r) => r["id"] as string);
    const atts = ids.length
      ? await tx.query(
          `SELECT id, request_id, role, requirement_key, label, original_name, content_type, size_bytes FROM certificate_attachment
            WHERE request_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY position, created_at, id`,
          [ids],
        )
      : [];
    const byRequest = new Map<string, CoeAttachmentView[]>();
    const issuedType = new Map<string, string>();
    for (const a of atts) {
      if (a["role"] === "issued") {
        issuedType.set(a["request_id"], a["content_type"]);
        continue;
      }
      const list = byRequest.get(a["request_id"]) ?? [];
      list.push({ id: a["id"], requirementKey: a["requirement_key"], label: a["label"], fileName: a["original_name"], contentType: a["content_type"], sizeBytes: Number(a["size_bytes"]) });
      byRequest.set(a["request_id"], list);
    }
    return rows.map((r) => ({
      id: r["id"], employeeId: r["employee_id"], employeeName: [r["first_name"], r["last_name"]].filter(Boolean).join(" "), employeeNo: r["employee_no"],
      certificateTypeId: r["certificate_type_id"] ?? COE_ID, certificateName: r["certificate_name"] ?? COE_NAME, delivery: r["delivery"] ?? "generated",
      purpose: r["purpose"], includeSalary: r["include_salary"], status: r["status"], referenceNo: r["reference_no"] ?? null, decisionNote: r["decision_note"] ?? null,
      requestedAt: (r["created_at"] as Date).toISOString(), decidedAt: r["decided_at"] ? (r["decided_at"] as Date).toISOString() : null,
      attachments: byRequest.get(r["id"]) ?? [],
      downloadName: r["status"] === "issued" && r["reference_no"] ? `${r["reference_no"]}.${r["delivery"] !== "generated" ? extensionOf(issuedType.get(r["id"]) ?? "") : "pdf"}` : null,
    }));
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
