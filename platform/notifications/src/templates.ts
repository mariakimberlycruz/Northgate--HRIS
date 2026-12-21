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

const STEP_VARS = ["requesterName", "entityType", "approverName", "nextNames"] as const;
const DOC_VARS =["employeeName", "docType", "expiresOn", "whenLine"] as const;
const PROBATION_VARS = ["employeeName", "endsOn", "whenLine"] as const;
const MIN_USE_VARS = ["employeeName", "leaveType", "shortfall", "unitWord", "deadline", "whenLine"] as const;
const SUPPORT_VARS = ["requesterName", "ticketRef", "levelText", "minutes"] as const;
const ANNOUNCEMENT_VARS = ["title", "body", "posterName"] as const;
const PAYSLIP_VARS = ["periodLabel", "payDate"] as const;
const PERF_VARS = ["employeeName", "cycleName", "closes", "stageText", "stepText", "reasonLine", "whenText"] as const;

/** Built-in wording. A tenant may override subject and body per template; the variables cannot change. */
export const TEMPLATES: Record<string, TemplateDef> = Object.fromEntries(
  [
    t("workflow.task_assigned", false, "Approval needed: {{requesterName}}'s {{entityType}}",
      "Hello,\n\n{{requesterName}} has submitted a {{entityType}} that needs your approval. Please review the details below and approve or decline it in Northgate HRIS."),
    t("workflow.reminder", false, "Reminder: {{requesterName}}'s {{entityType}} is still waiting",
      "Hello,\n\nThis is a reminder that the {{entityType}} from {{requesterName}} is still waiting for your decision, and its deadline is getting close. Please review it in Northgate HRIS."),
    t("workflow.escalated", true, "Escalated to you: {{requesterName}}'s {{entityType}}",
      "Hello,\n\nThe {{entityType}} from {{requesterName}} was not decided in time and has been escalated to you. Please review it in Northgate HRIS as soon as you can."),
    t("workflow.approved", false, "Your {{entityType}} was approved", "Hello,\n\nGood news: your {{entityType}} has been approved. The details are below.\n{{reasonLine}}"),
    // D264: one of several approvers approved; the request still waits for the next one
    { key: "workflow.step_approved", category: "workflow" as const, urgent: false, subject: "{{approverName}} approved your {{entityType}}",
      body: "Hello,\n\n{{approverName}} approved your {{entityType}}. It is not final yet: it now waits for {{nextNames}}. You will get another message when it is decided.",
      variables: STEP_VARS },
    t("workflow.rejected", false, "Your {{entityType}} was rejected", "Hello,\n\nYour {{entityType}} was not approved. The details are below. If you have questions, please talk to your manager or HR.\n{{reasonLine}}"),
    t("workflow.cancelled", false, "Your {{entityType}} was cancelled", "Hello,\n\nYour {{entityType}} has been cancelled. The details are below.\n{{reasonLine}}"),
    t("workflow.expired", false, "Your {{entityType}} expired without a decision",
      "Your {{entityType}} expired because nobody was able to decide it in time. Please submit it again or contact HR.\n{{reasonLine}}"),
    { key: "document.expiring", category: "hr" as const, urgent: false, subject: "Document expiring: {{docType}} for {{employeeName}}",
      body: "A {{docType}} document for {{employeeName}} {{whenLine}}.\nOpen Northgate to review or replace it.", variables: DOC_VARS },
    // D338: probation is about to end; decide on regularization
    { key: "employee.probation_ending", category: "hr" as const, urgent: false, subject: "Probation ending: {{employeeName}}",
      body: "{{employeeName}}'s probation {{whenLine}}.\nDecide on regularization before then: open the person in Northgate and record a regularization, or the decision your policy calls for.", variables: PROBATION_VARS },
    // D340: days of leave the policy requires to be used are still unused near the end of the year
    { key: "leave.min_use_reminder", category: "hr" as const, urgent: false, subject: "Leave to use before the year ends: {{leaveType}}",
      body: "{{employeeName}} still has {{shortfall}} {{unitWord}} of {{leaveType}} to use; the year's leave must be used by {{deadline}} ({{whenLine}}).\nFile the leave in Northgate before then; unused required days may be forfeited under your company's leave policy.", variables: MIN_USE_VARS },
    // D345: a vendor support engineer asks the Owner for time-boxed, read-only access; nothing opens until the Owner approves
    { key: "support.access_requested", category: "hr" as const, urgent: false, subject: "Support access requested: ticket {{ticketRef}}",
      body: "{{requesterName}} from platform support asks for read-only access to your company ({{levelText}}) for up to {{minutes}} minutes, for ticket {{ticketRef}}.\nNothing is opened until you approve it. In Northgate go to Settings > Support access to read the reason, approve (you may give less time or less access) or decline.", variables: SUPPORT_VARS },
    // a company announcement, sent to everyone it is for when it goes live (D198)
    { key: "announcement.published", category: "hr" as const, urgent: false, subject: "Announcement: {{title}}",
      body: "{{body}}\n\nPosted by {{posterName}}.", variables: ANNOUNCEMENT_VARS },
    // a payslip is out (D285, D317): no figure in the text; the password-protected PDF is attached; how the password is made (D201), never the person's own password
    { key: "payslip.released", category: "hr" as const, urgent: false, subject: "Your payslip for {{periodLabel}} is ready",
      body: "Hello,\n\nYour payslip for {{periodLabel}} (pay date {{payDate}}) is ready. It is attached to this e-mail as a PDF, and you can always view or download it in Northgate under My payslips.\n\nHOW TO OPEN THE PDF\nThe file is password-protected. Your password is your employee number, a dash, then your birth month and day as four digits (MMDD).\nFor example, employee number EMP-000123 born on 14 July: EMP-000123-0714\n\nType it exactly like that: capital letters, the dash, no spaces. The password is not in this e-mail. Please do not share it or forward this e-mail.\n\nIf the file will not open, or no file is attached, open My payslips in Northgate or ask HR.",
      variables: PAYSLIP_VARS },
    // the same, for a person with no sign-in account (D319): sent to their work e-mail, so there is no My payslips to point to
    { key: "payslip.email_direct", category: "hr" as const, urgent: false, subject: "Your payslip for {{periodLabel}} is ready",
      body: "Hello,\n\nYour payslip for {{periodLabel}} (pay date {{payDate}}) is ready. It is attached to this e-mail as a PDF.\n\nHOW TO OPEN THE PDF\nThe file is password-protected. Your password is your employee number, a dash, then your birth month and day as four digits (MMDD).\nFor example, employee number EMP-000123 born on 14 July: EMP-000123-0714\n\nType it exactly like that: capital letters, the dash, no spaces. The password is not in this e-mail. Please do not share it or forward this e-mail.\n\nIf the file will not open, or no file is attached, please ask HR.",
      variables: PAYSLIP_VARS },
    // KPI scorecards (D310): who has the scorecard now, and what to do. No score or rating is in any of these.
    ...[
      ["performance.goals_open", "Set your KPIs for {{cycleName}}", "Hello,\n\nGoal setting for {{cycleName}} is open. Sign in to Northgate, open My KPIs and enter your KPIs: what each one is, how it is measured, the target and its weight (all weights together make 100%). Then send them to your manager for approval."],
      ["performance.self_evaluation_open", "Your self-evaluation for {{cycleName}} is open", "Hello,\n\nYour self-evaluation for {{cycleName}} is open until {{closes}}. Open My KPIs, enter the actual result or the % accomplished for each KPI, your own score and a comment, then submit it. It goes to HR."],
      ["performance.to_hr", "KPI scorecard for HR: {{employeeName}} ({{stageText}})", "Hello,\n\n{{employeeName}}'s scorecard for {{cycleName}} is waiting for HR: {{stageText}}. Open KPI scorecards in Northgate to check it and send it on."],
      ["performance.to_manager", "Please evaluate {{employeeName}}'s KPIs", "Hello,\n\nHR has sent you {{employeeName}}'s scorecard for {{cycleName}}. Open Team KPIs in Northgate, give a score and a comment for each KPI, then submit it. It goes back to HR."],
      ["performance.returned", "Your KPI {{stepText}} was sent back", "Hello,\n\nHR sent {{employeeName}}'s {{stepText}} for {{cycleName}} back to you.\n{{reasonLine}}\nPlease open it in Northgate, make the changes and submit it again."],
      ["performance.finalized", "Your KPI scorecard for {{cycleName}} is final", "Hello,\n\nYour scorecard for {{cycleName}} has been finalized. Sign in to Northgate and open My KPIs to see the result and acknowledge it. You can add a comment when you acknowledge."],
      ["performance.reopened", "{{employeeName}}'s KPI scorecard was reopened", "Hello,\n\nThe finalized scorecard of {{employeeName}} for {{cycleName}} was reopened for HR to review again.\n{{reasonLine}}"],
      ["performance.reminder", "Reminder: your self-evaluation for {{cycleName}}", "Hello,\n\nYour self-evaluation for {{cycleName}} {{whenText}}. Open My KPIs in Northgate to finish and submit it."],
    ].map(([key, subject, body]) => ({ key: key!, category: "hr" as const, urgent: false, subject: subject!, body: body!, variables: PERF_VARS })),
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
  /** The company logo from Documents and branding, sent inside the e-mail (content id `logo`) rather than linked (D194). */
  logo?: { bytes: Uint8Array; type: "png" | "jpeg" } | null;
}

export interface EmailExtras {
  /** Labelled facts about the request: who, what, when, how long, their reason. */
  facts?: Array<[string, string]>;
  /** On a decision: who decided, when, their comment. */
  decision?: Array<[string, string]>;
  /** D268: every approver in order, with what they did and when. */
  approvers?: Array<[string, string]>;
  /** One button; the URL is built by the caller from the web app's address and is checked to be http(s) here. */
  action?: { label: string; url: string } | null;
  /** Shown under the footer: why the person got this e-mail. */
  reason?: string;
}

/**
 * The branded HTML e-mail (D194): letterhead (logo and company name on the brand colour), title, message, a details panel, the
 * decision, one button with the plain link under it (for mail apps that hide buttons), and a footer. Table layout and inline styles,
 * because mail apps ignore style sheets. Every value is escaped; the colour and the button URL are re-checked here as a last defence.
 */
export function buildEmailHtml(o: { brand: Brand; title: string; body: string } & EmailExtras): string {
  const color = /^#[0-9a-fA-F]{6}$/.test(o.brand.primaryColor) ? o.brand.primaryColor : "#1F4E79";
  const bodyHtml = escapeHtml(o.body).replace(/\r?\n/g, "<br>");
  const url = o.action && /^https?:\/\/[^\s"'<>]+$/i.test(o.action.url) ? o.action.url : null;
  const rows = (title: string, list: Array<[string, string]> | undefined) =>
    list && list.length > 0
      ? [
          `<tr><td style="padding:0 32px 20px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e5e7eb;border-radius:8px;border-collapse:separate">`,
          `<tr><td colspan="2" style="padding:10px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;border-radius:8px 8px 0 0;font-size:12px;font-weight:bold;letter-spacing:.04em;text-transform:uppercase;color:#6b7280">${escapeHtml(title)}</td></tr>`,
          ...list.map(([k, v], i) => `<tr><td style="padding:9px 16px;font-size:13px;color:#6b7280;width:38%;vertical-align:top${i ? ";border-top:1px solid #f3f4f6" : ""}">${escapeHtml(k)}</td><td style="padding:9px 16px;font-size:14px;color:#111827;vertical-align:top${i ? ";border-top:1px solid #f3f4f6" : ""}">${escapeHtml(v)}</td></tr>`),
          `</table></td></tr>`,
        ].join("")
      : "";
  const head = o.brand.logo
    ? `<img src="cid:logo" alt="${escapeHtml(o.brand.displayName)}" height="40" style="display:block;height:40px;max-width:200px;border:0">`
    : `<span style="font-size:18px;font-weight:bold;color:#111827">${escapeHtml(o.brand.displayName)}</span>`;
  return [
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(o.title)}</title></head>`,
    `<body style="margin:0;padding:0;background:#f4f5f7;font-family:Segoe UI,Arial,Helvetica,sans-serif;color:#111827">`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:28px 12px">`,
    `<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:10px;border-top:4px solid ${color}">`,
    `<tr><td style="padding:22px 32px 18px;border-bottom:1px solid #f3f4f6">${head}</td></tr>`,
    `<tr><td style="padding:26px 32px 8px"><h1 style="font-size:20px;line-height:1.3;margin:0 0 14px;color:#111827">${escapeHtml(o.title)}</h1>`,
    `<p style="font-size:15px;line-height:1.6;margin:0 0 18px;color:#374151">${bodyHtml}</p></td></tr>`,
    rows("Request details", o.facts),
    rows("Decision", o.decision),
    rows("Approvers", o.approvers),
    url
      ? `<tr><td style="padding:4px 32px 26px"><table role="presentation" cellspacing="0" cellpadding="0"><tr><td style="border-radius:6px;background:${color}"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(o.action!.label)}</a></td></tr></table>` +
        `<p style="font-size:12px;line-height:1.5;color:#6b7280;margin:12px 0 0">Or copy this link into your browser:<br><a href="${escapeHtml(url)}" style="color:${color};word-break:break-all">${escapeHtml(url)}</a></p></td></tr>`
      : "",
    `<tr><td style="padding:18px 32px 24px;border-top:1px solid #f3f4f6;font-size:12px;line-height:1.5;color:#6b7280">`,
    o.brand.footerText ? `${escapeHtml(o.brand.footerText)}<br>` : `${escapeHtml(o.brand.displayName)}<br>`,
    escapeHtml(o.reason ?? "You received this e-mail because you use Northgate HRIS. You can choose which e-mails you get under Notifications in Northgate."),
    `</td></tr></table></td></tr></table></body></html>`,
  ].join("");
}

/** The same content as plain text, for mail apps that show text only. */
export function buildEmailText(o: { body: string } & EmailExtras, footer: string): string {
  const block = (title: string, list?: Array<[string, string]>) => (list && list.length > 0 ? `\n\n${title}\n${list.map(([k, v]) => `  ${k}: ${v}`).join("\n")}` : "");
  const link = o.action && /^https?:\/\//i.test(o.action.url) ? `\n\n${o.action.label}: ${o.action.url}` : "";
  return `${o.body}${block("Request details", o.facts)}${block("Decision", o.decision)}${block("Approvers", o.approvers)}${link}\n\n${footer}`;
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
