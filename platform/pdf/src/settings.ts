import { z } from "zod";
import type { Tx } from "@northgate/platform-db";
import type { Branding } from "./render.js";

// A company's document settings (D180): its letterhead, and how its payslips, certificates of employment and report PDFs are laid out.
// Stored as data in document_settings (one row per company, RLS); anything not set falls back to the defaults below. The same schema
// validates what the settings screen saves, so a stored layout can always be drawn.

const text = (max: number) => z.string().max(max);
const paper = z.enum(["A4", "Letter"]);

export const payslipLayout = z
  .object({
    title: text(60).min(1).default("Payslip"),
    layout: z.enum(["detailed", "compact"]).default("detailed"), // detailed: earnings then deductions; compact: side by side
    showLogo: z.boolean().default(true),
    showRateDetails: z.boolean().default(true), // quantity and rate beside basic pay, absences, late, overtime
    showAttendance: z.boolean().default(true),
    showYearToDate: z.boolean().default(true),
    showEmployerContributions: z.boolean().default(true),
    showPayGroup: z.boolean().default(true),
    note: text(500).default(""),
    confidentialLine: text(200).default("This payslip is confidential. Please keep it in a safe place."),
    paper: paper.default("A4"),
  })
  .strict();
export type PayslipLayout = z.infer<typeof payslipLayout>;

/** The fill-in fields a certificate's wording may use. Anything else in {{ }} is refused when the wording is saved. */
export const COE_FIELDS = [
  "employee_name", "employee_no", "position", "department", "employment_type", "date_hired", "date_separated", "employment_period",
  "company_name", "company_address", "purpose", "issue_date", "reference_no", "salary_monthly",
] as const;
export type CoeField = (typeof COE_FIELDS)[number];

const DEFAULT_COE_BODY = [
  "This is to certify that {{employee_name}} has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}.",
  "This certification is issued upon the request of {{employee_name}} for {{purpose}}.",
].join("\n\n");

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]!);
const knownFields = (s: string) => placeholders(s).every((p) => (COE_FIELDS as readonly string[]).includes(p) || p === "department_phrase");

/**
 * A document an employee attaches when asking for a certificate (D284): a label they see, an optional hint, and whether it must be there.
 * The key ties an attached file to its line; when a new line has none, one is made from the label (see normalizeRequirements).
 */
export const certificateRequirement = z
  .object({
    key: z.string().regex(/^[a-z0-9_]{1,40}$/, "Use small letters, digits and underscores").optional(),
    label: z.string().trim().min(1).max(120),
    hint: z.string().trim().max(200).default(""),
    required: z.boolean().default(true),
  })
  .strict();
export type CertificateRequirementInput = z.input<typeof certificateRequirement>;
export interface CertificateRequirement {
  key: string;
  label: string;
  hint: string;
  required: boolean;
}
export const certificateRequirements = z
  .array(certificateRequirement)
  .max(10, "At most 10 documents")
  .refine((rs) => new Set(rs.filter((r) => r.key).map((r) => r.key)).size === rs.filter((r) => r.key).length, { message: "Two documents have the same key" });

/** Gives every requirement a key (kept when it has one; otherwise made from its label, unique within the list). */
export function normalizeRequirements(rs: ReadonlyArray<z.output<typeof certificateRequirement>>): CertificateRequirement[] {
  const used = new Set(rs.map((r) => r.key).filter((k): k is string => Boolean(k)));
  return rs.map((r) => {
    if (r.key) return { key: r.key, label: r.label, hint: r.hint, required: r.required };
    const base = r.label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34) || "document";
    let key = base;
    for (let i = 2; used.has(key); i++) key = `${base}_${i}`;
    used.add(key);
    return { key, label: r.label, hint: r.hint, required: r.required };
  });
}

export const coeLayout = z
  .object({
    title: text(80).min(1).default("Certificate of Employment"),
    body: text(4000).min(1).default(DEFAULT_COE_BODY).refine(knownFields, { message: `Unknown fill-in field. Allowed: ${COE_FIELDS.join(", ")}` }),
    salarySentence: text(500).default("{{employee_name}} receives a basic monthly salary of PHP {{salary_monthly}}.").refine(knownFields, { message: "Unknown fill-in field." }),
    closing: text(300).default("Issued on {{issue_date}}.").refine(knownFields, { message: "Unknown fill-in field." }),
    showLogo: z.boolean().default(true),
    allowSalary: z.boolean().default(true), // may an employee ask for their salary to be stated
    showDetails: z.boolean().default(true), // a box with employee no., position, department, status, date hired, length of service (D258)
    referencePrefix: z.string().regex(/^[A-Z0-9-]{1,12}$/).default("COE"),
    paper: paper.default("A4"),
    /** Documents the employee attaches when asking (D284); keys are filled in when the settings are saved. */
    requirements: certificateRequirements.default([]),
  })
  .strict();
export type CoeLayout = z.infer<typeof coeLayout>;

/** The wording of a certificate type the company defines (D284): the same fill-in fields as the certificate of employment. */
export const certificateTypeLayout = z
  .object({
    title: text(80).min(1).default("Certificate"),
    body: text(4000).min(1).default(DEFAULT_COE_BODY).refine(knownFields, { message: `Unknown fill-in field. Allowed: ${COE_FIELDS.join(", ")}` }),
    salarySentence: text(500).default("{{employee_name}} receives a basic monthly salary of PHP {{salary_monthly}}.").refine(knownFields, { message: "Unknown fill-in field." }),
    closing: text(300).default("Issued on {{issue_date}}.").refine(knownFields, { message: "Unknown fill-in field." }),
    allowSalary: z.boolean().default(false),
    showDetails: z.boolean().default(true),
    referencePrefix: z.string().regex(/^[A-Z0-9-]{1,12}$/).default("CERT"),
  })
  .strict();
export type CertificateTypeLayout = z.infer<typeof certificateTypeLayout>;

export const reportLayout = z
  .object({
    orientation: z.enum(["landscape", "portrait"]).default("landscape"),
    showLogo: z.boolean().default(true),
    showPreparedBy: z.boolean().default(true),
    showGeneratedOn: z.boolean().default(true),
    /** A dark cover page with the title, period and who prepared it (D263). */
    showCover: z.boolean().default(true),
    /** Number cards with the report's totals above the table (D263). */
    showSummary: z.boolean().default(true),
    paper: paper.default("A4"),
  })
  .strict();
export type ReportLayout = z.infer<typeof reportLayout>;

export interface DocumentSettings {
  legalName: string;
  address: string | null;
  registrationLine: string | null;
  primaryColor: string;
  footerText: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
  logo: { bytes: Uint8Array; type: "png" | "jpeg"; sha256: string } | null;
  payslip: PayslipLayout;
  coe: CoeLayout;
  report: ReportLayout;
  version: number;
  updatedAt: string | null;
}

/** Fills a stored layout with today's defaults (a setting added later gets its default; one removed is ignored). */
export function withDefaults<T extends z.ZodTypeAny>(schema: T, stored: unknown): z.infer<T> {
  const raw = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const shape = (schema as unknown as z.ZodObject<z.ZodRawShape>).shape;
  const known = Object.fromEntries(Object.entries(raw).filter(([k]) => k in shape));
  const parsed = schema.safeParse(known);
  return parsed.success ? parsed.data : schema.parse({});
}

/** The company's settings, inside its own tenant transaction (RLS). The legal name falls back to the company's name. */
export async function loadDocumentSettings(tx: Tx, tenantId: string): Promise<DocumentSettings> {
  const [row] = await tx.query(`SELECT * FROM document_settings WHERE deleted_at IS NULL LIMIT 1`);
  const [tenant] = await tx.query(`SELECT name FROM tenant WHERE id = $1`, [tenantId]);
  const r = row ?? {};
  return {
    legalName: (r["legal_name"] as string | null) ?? String(tenant?.["name"] ?? ""),
    address: (r["address"] as string | null) ?? null,
    registrationLine: (r["registration_line"] as string | null) ?? null,
    primaryColor: (r["primary_color"] as string | null) ?? "#0F1B33",
    footerText: (r["footer_text"] as string | null) ?? null,
    signatoryName: (r["signatory_name"] as string | null) ?? null,
    signatoryTitle: (r["signatory_title"] as string | null) ?? null,
    logo: r["logo"] ? { bytes: new Uint8Array(r["logo"] as Buffer), type: r["logo_type"] as "png" | "jpeg", sha256: String(r["logo_sha256"] ?? "") } : null,
    payslip: withDefaults(payslipLayout, r["payslip"]),
    coe: withDefaults(coeLayout, r["coe"]),
    report: withDefaults(reportLayout, r["report"]),
    version: (r["version"] as number | undefined) ?? 0,
    updatedAt: r["updated_at"] ? (r["updated_at"] as Date).toISOString() : null,
  };
}

export const brandingOf = (s: DocumentSettings): Branding => ({
  legalName: s.legalName,
  address: s.address,
  registrationLine: s.registrationLine,
  primaryColor: s.primaryColor,
  footerText: s.footerText,
  logo: s.logo ? { bytes: s.logo.bytes, type: s.logo.type } : null,
});

/** Puts the values into {{field}} places. A field with no value is left out cleanly rather than printed as braces. */
export function fillTemplate(template: string, values: Partial<Record<CoeField | "department_phrase", string>>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => values[k as CoeField] ?? "").replace(/[ \t]+([.,;:])/g, "$1").replace(/[ \t]{2,}/g, " ");
}

/** Recognises a PNG or JPEG by its first bytes (the uploaded type is not trusted). */
export function imageTypeOf(bytes: Uint8Array): "png" | "jpeg" | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  return null;
}
