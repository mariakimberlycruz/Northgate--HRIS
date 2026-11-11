import { DomainError, notFound } from "@northgate/validation";

export interface TemplateDef {
  key: string;
  category: "workflow" | "hr";
  /** Urgent notices ignore quiet hours and digests. */
  urgent: boolean;
  subject: string;
  body: string;
  variables: readonly string[];
}

const VARS = ["requesterName", "entityType", "stepKey", "reasonLine"] as const;

const t = (key: string, urgent: boolean, subject: string, body: string): TemplateDef => ({
  key, category: "workflow", urgent, subject, body, variables: VARS,
});

const DOC_VARS = ["employeeName", "docType", "expiresOn", "whenLine"] as const;

/** Built-in wording. A tenant may override subject and body per template; the variables cannot change. */
export const TEMPLATES: Record<string, TemplateDef> = Object.fromEntries(
  [
    t("workflow.task_assigned", false, "Approval needed: {{requesterName}}'s {{entityType}}",
      "{{requesterName}} submitted a {{entityType}} that is waiting for your decision (step: {{stepKey}}).\nOpen Northgate to approve or reject it."),
    t("workflow.reminder", false, "Reminder: {{requesterName}}'s {{entityType}} is still waiting",
      "The {{entityType}} from {{requesterName}} is waiting for your decision (step: {{stepKey}}) and its deadline is getting close.\nOpen Northgate to approve or reject it."),
    t("workflow.escalated", true, "Escalated to you: {{requesterName}}'s {{entityType}}",
      "The {{entityType}} from {{requesterName}} was not decided in time and has been escalated to you (step: {{stepKey}}).\nOpen Northgate to approve or reject it."),
    t("workflow.approved", false, "Your {{entityType}} was approved", "Your {{entityType}} has been approved.\n{{reasonLine}}"),
    t("workflow.rejected", false, "Your {{entityType}} was rejected", "Your {{entityType}} has been rejected.\n{{reasonLine}}"),
    t("workflow.cancelled", false, "Your {{entityType}} was cancelled", "Your {{entityType}} has been cancelled.\n{{reasonLine}}"),
    t("workflow.expired", false, "Your {{entityType}} expired without a decision",
      "Your {{entityType}} expired because nobody was able to decide it in time. Please submit it again or contact HR.\n{{reasonLine}}"),
    { key: "document.expiring", category: "hr" as const, urgent: false, subject: "Document expiring: {{docType}} for {{employeeName}}",
      body: "A {{docType}} document for {{employeeName}} {{whenLine}}.\nOpen Northgate to review or replace it.", variables: DOC_VARS },
  ].map((d) => [d.key, d]),
);

const PLACEHOLDER = /\{\{([^}]*)\}\}/g;

/** Replaces `{{name}}` in one pass, so a substituted value is never read as template text. A missing variable is an error. */
export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) throw new Error(`Template variable "${name}" was not supplied`);
    return vars[name]!;
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Anything that becomes a header must be one line. */
export function stripLineBreaks(s: string): string {
  return s.replace(/[\r\n]+/g, " ");
}

export interface Brand {
  displayName: string;
  primaryColor: string;
  footerText: string | null;
}

/** A simple branded HTML email. Every value is escaped, and the colour is re-checked here as a last line of defence. */
export function buildEmailHtml(o: { brand: Brand; title: string; body: string }): string {
  const color = /^#[0-9a-fA-F]{6}$/.test(o.brand.primaryColor) ? o.brand.primaryColor : "#1F4E79";
  const bodyHtml = escapeHtml(o.body).replace(/\r?\n/g, "<br>");
  const footer = o.brand.footerText ? `<tr><td style="padding:12px 24px;color:#6b7280;font-size:12px">${escapeHtml(o.brand.footerText)}</td></tr>` : "";
  return [
    `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#111827">`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px">`,
    `<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:6px">`,
    `<tr><td style="background:${color};color:#ffffff;padding:16px 24px;font-size:18px">${escapeHtml(o.brand.displayName)}</td></tr>`,
    `<tr><td style="padding:24px"><h1 style="font-size:18px;margin:0 0 12px">${escapeHtml(o.title)}</h1>`,
    `<p style="font-size:14px;line-height:1.5;margin:0">${bodyHtml}</p></td></tr>`,
    footer,
    `</table></td></tr></table></body></html>`,
  ].join("");
}

const bad = (message: string) => new DomainError(400, "invalid_template", `Invalid template: ${message}`);

/** Checks a tenant's replacement wording: known template, plain placeholders from the allowed set, sane lengths, one-line subject. */
export function validateOverride(key: string, input: { subject: string; body: string }): { subject: string; body: string } {
  const def = TEMPLATES[key];
  if (!def) throw notFound("Template");
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (subject.length === 0 || subject.length > 200) throw bad("the subject must be 1 to 200 characters");
  if (body.length === 0 || body.length > 5000) throw bad("the body must be 1 to 5000 characters");
  if (/[\r\n]/.test(subject)) throw bad("the subject must be a single line");
  for (const text of [subject, body]) {
    for (const m of text.matchAll(PLACEHOLDER)) {
      const name = m[1]!;
      if (!/^\w+$/.test(name)) throw bad(`"{{${name}}}" is not a valid placeholder`);
      if (!def.variables.includes(name)) throw bad(`unknown variable "${name}" (allowed: ${def.variables.join(", ")})`);
    }
  }
  return { subject, body };
}
