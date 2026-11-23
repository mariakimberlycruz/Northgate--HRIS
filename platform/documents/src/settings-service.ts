import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { payslipSpec } from "@northgate/platform-payroll";
import {
  brandingOf, coeLayout, fillTemplate, imageTypeOf, loadDocumentSettings, normalizeRequirements, payslipLayout, renderPdf, reportLayout, type DocumentSettings,
} from "@northgate/platform-pdf";
import { DomainError, forbidden } from "@northgate/validation";
import { coeEmphasis, coeSpec } from "./coe.js";

// A company's document settings (D180): letterhead, logo, and the layout of payslips, certificates and report PDFs. Read by anyone who
// makes those documents; changed only with document.manage (owner, HR admin). Every change is audited. A preview draws any of the three
// documents from made-up sample data with the saved settings, or with a draft the screen has not saved yet.

const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const blank = (max: number) => z.string().trim().max(max).nullable().optional();

const settingsInput = z
  .object({
    legalName: blank(150),
    address: blank(300),
    registrationLine: blank(200),
    primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    footerText: blank(300),
    signatoryName: blank(120),
    signatoryTitle: blank(120),
    payslip: payslipLayout.optional(),
    coe: coeLayout.optional(),
    report: reportLayout.optional(),
  })
  .strict();
const logoInput = z.object({ contentBase64: z.string().min(8).max(720_000) }).strict();
const previewInput = z.object({ kind: z.enum(["payslip", "coe", "report"]), draft: settingsInput.optional() }).strict();

export interface DocumentSettingsView {
  legalName: string;
  address: string | null;
  registrationLine: string | null;
  primaryColor: string;
  footerText: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
  logo: { type: "png" | "jpeg"; sha256: string; dataUrl: string } | null;
  payslip: DocumentSettings["payslip"];
  coe: DocumentSettings["coe"];
  report: DocumentSettings["report"];
  version: number;
  updatedAt: string | null;
}

const view = (s: DocumentSettings): DocumentSettingsView => ({
  legalName: s.legalName, address: s.address, registrationLine: s.registrationLine, primaryColor: s.primaryColor, footerText: s.footerText,
  signatoryName: s.signatoryName, signatoryTitle: s.signatoryTitle,
  logo: s.logo ? { type: s.logo.type, sha256: s.logo.sha256, dataUrl: `data:image/${s.logo.type};base64,${Buffer.from(s.logo.bytes).toString("base64")}` } : null,
  payslip: s.payslip, coe: s.coe, report: s.report, version: s.version, updatedAt: s.updatedAt,
});

export interface DocumentSettingsDeps {
  db: Db;
  clock: Clock;
}

export class DocumentSettingsService {
  constructor(private readonly d: DocumentSettingsDeps) {}

  private need(p: Principal, tenantId: string, ...perms: string[]) {
    if (p.tenantId !== tenantId || !perms.some((x) => authorize(p, x, { tenantId }).allowed)) throw forbidden();
  }

  /** Staff who make documents may read the settings (to see what a payslip will look like); only document.manage may change them. */
  async get(tenantId: string, principal: Principal): Promise<DocumentSettingsView> {
    this.need(principal, tenantId, "document.manage", "payroll.read", "coe.manage", "report.manage");
    return this.d.db.withTenant(tenantId, async (tx) => view(await loadDocumentSettings(tx, tenantId)));
  }

  async update(tenantId: string, principal: Principal, input: unknown): Promise<DocumentSettingsView> {
    this.need(principal, tenantId, "document.manage");
    const v = parse(settingsInput, input);
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensureRow(tx, tenantId, principal.userId);
      const sets: string[] = [];
      const args: unknown[] = [];
      const put = (col: string, value: unknown) => {
        args.push(value);
        sets.push(`${col} = $${args.length}`);
      };
      const str = (x: string | null | undefined) => (x === undefined ? undefined : x === null || x.trim() === "" ? null : x.trim());
      const plain: Array<[keyof typeof v, string]> = [["legalName", "legal_name"], ["address", "address"], ["registrationLine", "registration_line"], ["footerText", "footer_text"], ["signatoryName", "signatory_name"], ["signatoryTitle", "signatory_title"]];
      for (const [k, col] of plain) {
        const val = str(v[k] as string | null | undefined);
        if (val !== undefined) put(col, val);
      }
      if (v.primaryColor) put("primary_color", v.primaryColor.toUpperCase());
      // a document line added without a key gets one from its label, so files attached to it can be told apart (D284)
      if (v.coe) v.coe = { ...v.coe, requirements: normalizeRequirements(v.coe.requirements) };
      for (const k of ["payslip", "coe", "report"] as const) if (v[k]) put(k, JSON.stringify(v[k]));
      if (sets.length > 0) {
        put("updated_by", principal.userId);
        await tx.query(`UPDATE document_settings SET ${sets.join(", ")}, version = version + 1 WHERE deleted_at IS NULL`, args);
        await recordAudit(tx, { tenantId, action: "document_settings.update", entity: "document_settings", entityId: tenantId, actorUserId: principal.userId, after: { changed: Object.keys(v) }, occurredAt: this.d.clock.now() });
      }
      return view(await loadDocumentSettings(tx, tenantId));
    });
  }

  /** A PNG or JPEG up to 512 KB, recognised by its bytes and checked to open as an image before it is kept. */
  async setLogo(tenantId: string, principal: Principal, input: unknown): Promise<DocumentSettingsView> {
    this.need(principal, tenantId, "document.manage");
    const v = parse(logoInput, input);
    const bytes = new Uint8Array(Buffer.from(v.contentBase64.replace(/^data:[^,]*,/, ""), "base64"));
    if (bytes.length === 0 || bytes.length > 524_288) throw fail(400, "logo_too_large", "The logo must be a PNG or JPEG of at most 512 KB.");
    const type = imageTypeOf(bytes);
    if (!type) throw fail(400, "logo_type", "The logo must be a PNG or JPEG image.");
    try {
      const probe = await PDFDocument.create();
      if (type === "png") await probe.embedPng(bytes);
      else await probe.embedJpg(bytes);
    } catch {
      throw fail(400, "logo_unreadable", "That image could not be read. Save it again as PNG or JPEG and try once more.");
    }
    return this.d.db.withTenant(tenantId, async (tx) => {
      await this.ensureRow(tx, tenantId, principal.userId);
      await tx.query(`UPDATE document_settings SET logo = $1, logo_type = $2, logo_sha256 = $3, updated_by = $4, version = version + 1 WHERE deleted_at IS NULL`, [Buffer.from(bytes), type, sha(bytes), principal.userId]);
      await recordAudit(tx, { tenantId, action: "document_settings.logo", entity: "document_settings", entityId: tenantId, actorUserId: principal.userId, after: { type, size: bytes.length, sha256: sha(bytes) }, occurredAt: this.d.clock.now() });
      return view(await loadDocumentSettings(tx, tenantId));
    });
  }

  async removeLogo(tenantId: string, principal: Principal): Promise<DocumentSettingsView> {
    this.need(principal, tenantId, "document.manage");
    return this.d.db.withTenant(tenantId, async (tx) => {
      await tx.query(`UPDATE document_settings SET logo = NULL, logo_type = NULL, logo_sha256 = NULL, updated_by = $1, version = version + 1 WHERE deleted_at IS NULL AND logo IS NOT NULL`, [principal.userId]);
      await recordAudit(tx, { tenantId, action: "document_settings.logo_removed", entity: "document_settings", entityId: tenantId, actorUserId: principal.userId, occurredAt: this.d.clock.now() });
      return view(await loadDocumentSettings(tx, tenantId));
    });
  }

  /** A sample document with made-up people and amounts, drawn with the saved settings or a draft over them. Nothing is stored. */
  async preview(tenantId: string, principal: Principal, input: unknown): Promise<Uint8Array> {
    this.need(principal, tenantId, "document.manage", "payroll.read", "coe.manage", "report.manage");
    const v = parse(previewInput, input);
    const saved = await this.d.db.withTenant(tenantId, (tx) => loadDocumentSettings(tx, tenantId));
    const d = v.draft ?? {};
    const pick = <T>(draft: T | null | undefined, current: T): T => (draft === undefined ? current : (draft as T));
    const s: DocumentSettings = {
      ...saved,
      legalName: pick(d.legalName, saved.legalName) || saved.legalName,
      address: pick(d.address, saved.address), registrationLine: pick(d.registrationLine, saved.registrationLine), footerText: pick(d.footerText, saved.footerText),
      signatoryName: pick(d.signatoryName, saved.signatoryName), signatoryTitle: pick(d.signatoryTitle, saved.signatoryTitle),
      primaryColor: d.primaryColor ?? saved.primaryColor,
      payslip: d.payslip ?? saved.payslip, coe: d.coe ?? saved.coe, report: d.report ?? saved.report,
    };
    const date = this.d.clock.now();
    if (v.kind === "payslip") return renderPdf(payslipSpec(s, SAMPLE_PAYSLIP));
    if (v.kind === "coe") {
      const body = fillTemplate(s.coe.body, { ...SAMPLE_COE, company_name: s.legalName, company_address: s.address ?? "" });
      return renderPdf(coeSpec(s, { title: s.coe.title, body, salarySentence: fillTemplate(s.coe.salarySentence, { ...SAMPLE_COE, company_name: s.legalName }), closing: fillTemplate(s.coe.closing, SAMPLE_COE), referenceNo: SAMPLE_COE.reference_no, date, details: SAMPLE_COE_DETAILS, emphasis: coeEmphasis({ ...SAMPLE_COE, company_name: s.legalName }) }));
    }
    const L = s.report;
    return renderPdf({
      branding: brandingOf(s), showLogo: L.showLogo, paper: L.paper, orientation: L.orientation, title: "Sample report", date, footerNote: "Headcount by department (sample)",
      ...(L.showCover
        ? { cover: { category: "People", title: "Headcount by department (sample)", subtitle: "People employed on a date, grouped by department.", meta: [...(L.showPreparedBy ? [["Prepared by", "You"] as [string, string]] : []), ["Period", "As of today"] as [string, string], ...(L.showGeneratedOn ? [["Date", "Today"] as [string, string]] : []), ["Rows", "3"] as [string, string]] } }
        : {}),
      blocks: [
        { type: "title", text: "Headcount by department (sample)", eyebrow: "People", subtitle: [L.showGeneratedOn ? "Generated today" : null, L.showPreparedBy ? "Prepared by you" : null, "3 rows"].filter(Boolean).join(" · ") },
        ...(L.showSummary ? [{ type: "cards" as const, items: [{ label: "People", value: "14" }, { label: "Groups", value: "3" }, { label: "New hires", value: "3" }] }] : []),
        { type: "table", columns: [{ label: "Department", width: 2 }, { label: "Headcount", align: "right" }, { label: "New hires", align: "right" }], rows: [["Operations", "6", "1"], ["Finance", "3", "0"], ["Sales", "5", "2"]], totals: ["Total", "14", "3"] },
      ],
    });
  }

  private async ensureRow(tx: Tx, tenantId: string, userId: string) {
    await tx.query(`INSERT INTO document_settings (id, tenant_id, created_by) VALUES ($1,$2,$3) ON CONFLICT (tenant_id) DO NOTHING`, [newId(), tenantId, userId]);
  }
}

function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`, r.error.issues);
  return r.data;
}


// Made-up sample data for previews only: no real person, no statutory figures.
const SAMPLE_PAYSLIP = {
  employeeName: "Dela Cruz, Juan (sample)", employeeNo: "E-0000", position: "Operations Associate", department: "Operations", payGroup: "SEMI",
  periodStart: "2026-10-01", periodEnd: "2026-10-15", payDate: "2026-10-20", gross: "15250.00", totalDeductions: "1350.00", net: "13900.00",
  lines: [
    { code: "BASIC", description: "Basic pay", kind: "earning", amount: "14000.00" },
    { code: "LATE", description: "Late", kind: "earning", amount: "-150.00", quantity: "30", rate: "5.00" },
    { code: "TRANSPO", description: "Transportation allowance", kind: "earning", amount: "1000.00" },
    { code: "BONUS", description: "Sales incentive", kind: "adjustment", amount: "400.00" },
    { code: "SAMPLE_A", description: "Sample contribution (illustration only)", kind: "deduction", amount: "500.00" },
    { code: "SAMPLE_TAX", description: "Sample withholding (illustration only)", kind: "tax", amount: "600.00" },
    { code: "CANTEEN", description: "Canteen", kind: "deduction", amount: "250.00" },
    { code: "SAMPLE_ER", description: "Sample employer share (illustration only)", kind: "employer_contribution", amount: "900.00" },
  ],
  deferred: [], ytd: { gross: "290000.00", tax: "11400.00", net: "258000.00" }, unverified: true,
};
export const SAMPLE_COE_DETAILS: Array<[string, string]> = [
  ["Employee no.", "E-0000"], ["Position", "Operations Associate"], ["Department", "Operations"], ["Employment status", "Regular"], ["Date hired", "6 January 2023"], ["Length of service", "3 yrs, 9 mos"],
];
export const SAMPLE_COE = {
  employee_name: "Juan Dela Cruz (sample)", employee_no: "E-0000", position: "Operations Associate", department: "Operations", department_phrase: " in the Operations department",
  employment_type: "regular", date_hired: "6 January 2023", date_separated: "", employment_period: "from 6 January 2023 to the present", purpose: "a visa application",
  issue_date: "20 October 2026", reference_no: "COE-SAMPLE", salary_monthly: "28,000.00",
};
