import type { EmailAdapter } from "@northgate/platform-adapters";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import type { OutboxMessage, OutboxService } from "@northgate/platform-jobs";
import { DomainError, notFound } from "@northgate/validation";
import { noticeDetails, type NoticeDetails } from "./details.js";
import { buildEmailHtml, buildEmailText, renderTemplate, stripLineBreaks, TEMPLATES, validateOverride, type Brand } from "./templates.js";
import { isValidHm, isValidTimeZone, nextAllowed, nextLocalTime, type QuietHours } from "./time.js";

type Row = Record<string, any>;

const DIGEST_HOUR = "08:00";
const CATEGORIES = ["workflow", "hr"] as const;
const DEFAULT_COLOR = "#1F4E79";

export interface NotificationView {
  id: string;
  category: string;
  templateKey: string;
  title: string;
  body: string;
  urgent: boolean;
  data: Record<string, any>;
  readAt: string | null;
  createdAt: string;
}
export interface SettingsView {
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
  digest: "off" | "daily";
  preferences: Array<{ category: string; channel: string; enabled: boolean }>;
}
export interface SettingsInput {
  quietStart?: string | null | undefined;
  quietEnd?: string | null | undefined;
  timezone?: string | undefined;
  digest?: string | undefined;
}
export interface BrandingView {
  displayName: string;
  primaryColor: string;
  footerText: string | null;
}
export interface TemplateView {
  key: string;
  category: string;
  urgent: boolean;
  subject: string;
  body: string;
  overridden: boolean;
  variables: readonly string[];
}

const iso = (d: unknown): string | null => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const humanize = (v: unknown): string => String(v ?? "request").replace(/_/g, " ");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

interface EventSpec {
  recipients(p: Row, tx: Tx, now: Date): string[] | Promise<string[]>;
  /** Extra template variables derived from the event (and the database). */
  vars?(p: Row, tx: Tx): Promise<Record<string, string>>;
  /** What the e-mail shows under the message, and its button. */
  details?(p: Row, tx: Tx): Promise<NoticeDetails | null>;
}
const toRequester = (p: Row): string[] => strings([p["requesterUserId"]]);

/** Users who hold a role in this tenant (active ones only are notified later). */
async function holdersOf(tx: Tx, roleKey: string): Promise<string[]> {
  const rows = await tx.query(
    `SELECT DISTINCT ur.user_id FROM user_role ur JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
      WHERE r.key = $1 AND ur.deleted_at IS NULL AND r.deleted_at IS NULL`,
    [roleKey],
  );
  return rows.map((r) => r["user_id"] as string);
}
/** Workflow events (D33) and who each one is for. The template key equals the topic. */
const EVENTS: Record<string, EventSpec> = {
  "workflow.task_assigned": { recipients: (p) => strings(p["assignees"]) },
  "workflow.reminder": { recipients: (p) => strings(p["assignees"]) },
  "workflow.escalated": { recipients: (p) => strings(p["to"]) },
  "workflow.approved": { recipients: toRequester },
  // D264: one approver approved and the request still needs another; the employee hears who approved and who it waits for
  "workflow.step_approved": {
    recipients: toRequester,
    vars: async (p, tx) => {
      const ids = [p["decidedBy"], ...strings(p["nextApprovers"])].filter(isUuid);
      const rows = ids.length
        ? await tx.query(
            `SELECT u.id, COALESCE(e.first_name || ' ' || e.last_name, u.display_name, u.email) AS n FROM app_user u
               LEFT JOIN employee e ON e.user_id = u.id AND e.deleted_at IS NULL WHERE u.id = ANY($1::uuid[])`,
            [ids],
          )
        : [];
      const name = new Map(rows.map((r) => [r["id"] as string, String(r["n"])]));
      const [req] = isUuid(p["requesterUserId"]) ? await tx.query(`SELECT display_name FROM app_user WHERE id = $1`, [p["requesterUserId"]]) : [];
      const next = strings(p["nextApprovers"]).map((u) => name.get(u)).filter((n): n is string => !!n);
      return {
        requesterName: stripLineBreaks(String(req?.["display_name"] ?? "Someone")),
        entityType: humanize(p["entityType"]),
        approverName: stripLineBreaks(name.get(String(p["decidedBy"])) ?? "An approver"),
        nextNames: stripLineBreaks(next.length === 0 ? "the next approver" : next.length === 1 ? next[0]! : `${next.slice(0, -1).join(", ")} and ${next.at(-1)}`),
      };
    },
  },
  "workflow.rejected": { recipients: toRequester },
  "workflow.cancelled": { recipients: toRequester },
  "workflow.expired": { recipients: toRequester },
  // D345: the company's Owners are told a support engineer asked for access; the request is on their Support access page
  "support.access_requested": {
    recipients: (_p, tx) => holdersOf(tx, "owner"),
    vars: async (p) => ({
      requesterName: stripLineBreaks(String(p["requesterName"] ?? "A support engineer")),
      ticketRef: stripLineBreaks(String(p["ticketRef"] ?? "")),
      levelText: p["level"] === "records" ? "settings, people, roles, employee records, leave and attendance; never pay or salary" : "settings, people accounts, roles and rules; no employee records",
      minutes: String(p["minutes"] ?? ""),
    }),
  },
  // D338: HR Admins and the person's manager are told before probation ends (the company sets how early), and on the last day
  "employee.probation_ending": {
    recipients: async (p, tx) => {
      const hr = await holdersOf(tx, "hr_admin");
      const [m] = isUuid(p["managerEmployeeId"]) ? await tx.query(`SELECT user_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [p["managerEmployeeId"]]) : [];
      return [...hr, ...(m?.["user_id"] ? [m["user_id"] as string] : [])];
    },
    vars: async (p, tx) => {
      const [e] = isUuid(p["employeeId"]) ? await tx.query(`SELECT first_name, last_name FROM employee WHERE id = $1`, [p["employeeId"]]) : [];
      const days = Number(p["daysLeft"]);
      return {
        employeeName: stripLineBreaks(e ? `${e["first_name"]} ${e["last_name"]}` : "an employee"),
        endsOn: String(p["endsOn"] ?? ""),
        whenLine: days > 0 ? `ends on ${p["endsOn"]} (in ${days} day${days === 1 ? "" : "s"})` : days === 0 ? `ends today (${p["endsOn"]})` : `ended on ${p["endsOn"]}`,
      };
    },
  },
  // D340: the person and HR Admins are told that leave the policy requires to be used is still unused near the year end
  "leave.min_use_reminder": {
    recipients: async (p, tx) => {
      const hr = await holdersOf(tx, "hr_admin");
      const [e] = isUuid(p["employeeId"]) ? await tx.query(`SELECT user_id FROM employee WHERE id = $1 AND deleted_at IS NULL`, [p["employeeId"]]) : [];
      return [...new Set([...hr, ...(e?.["user_id"] ? [e["user_id"] as string] : [])])];
    },
    vars: async (p, tx) => {
      const [e] = isUuid(p["employeeId"]) ? await tx.query(`SELECT first_name, last_name FROM employee WHERE id = $1`, [p["employeeId"]]) : [];
      const [t] = isUuid(p["leaveTypeId"]) ? await tx.query(`SELECT name FROM leave_type WHERE id = $1`, [p["leaveTypeId"]]) : [];
      const days = Number(p["daysLeft"]);
      return {
        employeeName: stripLineBreaks(e ? `${e["first_name"]} ${e["last_name"]}` : "an employee"),
        leaveType: stripLineBreaks(String(t?.["name"] ?? "leave")),
        shortfall: String(p["shortfall"] ?? ""),
        unitWord: p["unit"] === "hours" ? "hours" : "days",
        deadline: String(p["deadline"] ?? ""),
        whenLine: days > 0 ? `in ${days} day${days === 1 ? "" : "s"}` : "today",
      };
    },
  },
  // HR Admins are told when an employee's document is about to expire (or has)
  "document.expiring": {
    recipients: (_p, tx) => holdersOf(tx, "hr_admin"),
    vars: async (p, tx) => {
      const [e] = isUuid(p["employeeId"]) ? await tx.query(`SELECT first_name, last_name FROM employee WHERE id = $1`, [p["employeeId"]]) : [];
      const days = Number(p["daysLeft"]);
      return {
        employeeName: stripLineBreaks(e ? `${e["first_name"]} ${e["last_name"]}` : "an employee"),
        docType: String(p["docType"] ?? "document").replace(/_/g, " "),
        expiresOn: String(p["expiresOn"] ?? ""),
        whenLine: days > 0 ? `expires on ${p["expiresOn"]} (in ${days} day${days === 1 ? "" : "s"})` : days === 0 ? `expires today (${p["expiresOn"]})` : `expired on ${p["expiresOn"]}`,
      };
    },
  },
};
/** The calendar date in Manila, for "current" employment rows. */
const manilaDate = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
/** An announcement as it is now, with who posted it; null when it was deleted, has not gone live yet, or has expired. */
async function liveAnnouncement(tx: Tx, id: unknown, now: Date): Promise<Row | null> {
  if (!isUuid(id)) return null;
  const [a] = await tx.query(
    `SELECT a.*, e.first_name, e.last_name, pos.title AS position, u.display_name
       FROM announcement a
       LEFT JOIN app_user u ON u.id = a.created_by
       LEFT JOIN employee e ON e.user_id = a.created_by AND e.deleted_at IS NULL
       LEFT JOIN employment m ON m.employee_id = e.id AND m.deleted_at IS NULL AND m.effective_from <= $3::date AND (m.effective_to IS NULL OR m.effective_to >= $3::date)
       LEFT JOIN position pos ON pos.id = m.position_id
      WHERE a.id = $1 AND a.deleted_at IS NULL AND a.publish_at <= $2::timestamptz AND (a.expires_at IS NULL OR a.expires_at > $2::timestamptz)`,
    [id, now, manilaDate(now)],
  );
  return a ?? null;
}
const posterOf = (a: Row): string => {
  const name = a["first_name"] ? `${a["first_name"]} ${a["last_name"]}` : (a["display_name"] ?? "HR");
  return stripLineBreaks(a["position"] ? `${name}, ${a["position"]}` : String(name));
};

// D198: announcements reach people by e-mail too. Everyone with an active account (or, for managers' notices, people who manage
// someone and those who write announcements), except the poster and anyone already told about this one. A scheduled announcement
// is routed when it goes live; one deleted or expired by then reaches nobody.
EVENTS["announcement.published"] = {
  recipients: async (p, tx, now) => {
    const a = await liveAnnouncement(tx, p["announcementId"], now);
    if (!a) return [];
    const rows = await tx.query(
      `SELECT u.id FROM app_user u
        WHERE u.status = 'active' AND u.deleted_at IS NULL AND u.id IS DISTINCT FROM $1
          AND EXISTS (SELECT 1 FROM user_role ur JOIN role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
                       WHERE ur.user_id = u.id AND ur.deleted_at IS NULL AND r.deleted_at IS NULL AND r.key <> 'integration_client')
          AND (NOT $2::boolean
               OR EXISTS (SELECT 1 FROM employee e JOIN employment m ON m.manager_employee_id = e.id AND m.deleted_at IS NULL
                                 AND m.effective_from <= $4::date AND (m.effective_to IS NULL OR m.effective_to >= $4::date)
                           WHERE e.user_id = u.id AND e.deleted_at IS NULL)
               OR EXISTS (SELECT 1 FROM user_role ur JOIN role_permission rp ON rp.role_id = ur.role_id AND rp.deleted_at IS NULL
                           WHERE ur.user_id = u.id AND ur.deleted_at IS NULL AND rp.permission = 'announcement.manage'))
          AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.user_id = u.id AND n.template_key = 'announcement.published' AND n.data->>'announcementId' = $3)`,
      [a["created_by"], a["audience"] === "managers", String(a["id"]), manilaDate(now)],
    );
    return rows.map((r) => r["id"] as string);
  },
  vars: async (p, tx) => {
    const [a] = isUuid(p["announcementId"]) ? await tx.query(`SELECT id, title, body, publish_at FROM announcement WHERE id = $1`, [p["announcementId"]]) : [];
    const full = a ? await liveAnnouncement(tx, a["id"], a["publish_at"] as Date) : null;
    return { title: stripLineBreaks(String(a?.["title"] ?? "Announcement")), body: String(a?.["body"] ?? ""), posterName: full ? posterOf(full) : "HR" };
  },
  details: async (p, tx) => {
    const [a] = isUuid(p["announcementId"]) ? await tx.query(`SELECT audience FROM announcement WHERE id = $1`, [p["announcementId"]]) : [];
    return { facts: [["For", a?.["audience"] === "managers" ? "Managers" : "Everyone"]], decision: [], action: { label: "Open Northgate", path: "/" } };
  },
};
// D285: a payslip is released (run paid or posted, pay date come). The person paid is told; the notice carries the period and pay date only.
const longDate = (iso: string): { month: string; day: number; year: number } => {
  const d = new Date(`${iso}T00:00:00Z`);
  return { month: d.toLocaleString("en-US", { month: "long", timeZone: "UTC" }), day: d.getUTCDate(), year: d.getUTCFullYear() };
};
/** "March 1 to 15, 2025", "October 16 to November 1, 2026", "December 16, 2025 to January 1, 2026". */
export function periodLabel(start: string, end: string): string {
  const a = longDate(start);
  const b = longDate(end);
  if (a.year !== b.year) return `${a.month} ${a.day}, ${a.year} to ${b.month} ${b.day}, ${b.year}`;
  if (a.month !== b.month) return `${a.month} ${a.day} to ${b.month} ${b.day}, ${b.year}`;
  return `${a.month} ${a.day} to ${b.day}, ${b.year}`;
}
const payslipRun = async (p: Row, tx: Tx): Promise<Row | undefined> =>
  isUuid(p["runId"])
    ? (await tx.query(`SELECT to_char(period_start,'YYYY-MM-DD') AS ps, to_char(period_end,'YYYY-MM-DD') AS pe, to_char(pay_date,'YYYY-MM-DD') AS pd FROM payroll_run WHERE id = $1`, [p["runId"]]))[0]
    : undefined;
EVENTS["payslip.released"] = {
  recipients: (p) => strings([p["userId"]]),
  vars: async (p, tx) => {
    const r = await payslipRun(p, tx);
    if (!r) return { periodLabel: "your last pay period", payDate: "not known" };
    const d = longDate(String(r["pd"]));
    return { periodLabel: periodLabel(String(r["ps"]), String(r["pe"])), payDate: `${d.month} ${d.day}, ${d.year}` };
  },
  details: async (p, tx) => {
    const r = await payslipRun(p, tx);
    const facts: Array<[string, string]> = r ? [["Pay period", periodLabel(String(r["ps"]), String(r["pe"]))], ["Pay date", String(r["pd"])]] : [];
    return { facts, decision: [], action: { label: "Open My payslips", path: "/payslips" } };
  },
};
// KPI scorecards (D310): the module names the people in the event (userIds); the notice carries names and the cycle, never a score
const perfPath = (topic: string, p: Row): string =>
  ["performance.to_hr", "performance.reopened"].includes(topic) ? `/kpi/review?scorecard=${p["scorecardId"]}`
    : topic === "performance.to_manager" || (topic === "performance.returned" && p["to"] === "manager") ? `/kpi/team?scorecard=${p["scorecardId"]}`
      : "/kpi";
for (const topic of ["performance.goals_open", "performance.self_evaluation_open", "performance.to_hr", "performance.to_manager", "performance.returned", "performance.finalized", "performance.reopened", "performance.reminder"]) {
  EVENTS[topic] = {
    recipients: (p) => strings(p["userIds"]),
    vars: async (p) => ({
      employeeName: stripLineBreaks(String(p["employeeName"] ?? "")), cycleName: stripLineBreaks(String(p["cycleName"] ?? "the review")),
      closes: String(p["closes"] ?? ""), stageText: p["stage"] === "review" ? "final review after the manager's evaluation" : "check the self-evaluation and send it to the manager",
      stepText: p["to"] === "manager" ? "evaluation" : "self-evaluation",
      reasonLine: typeof p["reason"] === "string" && p["reason"] ? `Reason: ${p["reason"]}` : "",
      whenText: p["when"] === "overdue" ? `closed on ${String(p["closes"] ?? "")} and is not submitted yet` : `closes on ${String(p["closes"] ?? "")}`,
    }),
    details: async (p) => ({ facts: [["Review", String(p["cycleName"] ?? "")], ["Employee", String(p["employeeName"] ?? "")]], decision: [], action: { label: "Open KPI scorecards", path: perfPath(topic, p) } }),
  };
}
export const NOTIFICATION_TOPICS = Object.keys(EVENTS);

export interface NotificationOptions {
  /** Attempts after which a delivery is marked failed. Must match the outbox's maxAttempts. */
  maxAttempts?: number;
  /** The company's own mail server when it has one switched on (D188), else null: the system's server (`email`) is used. */
  /** The web app's address, for the button in an e-mail (APP_BASE_URL). Without it, e-mails have no button. */
  appBaseUrl?: string;
  mailFor?: (tenantId: string) => Promise<{ send(m: Parameters<EmailAdapter["send"]>[0]): Promise<void> } | null>;
  /** The password-protected payslip PDF to attach to a `payslip.released` e-mail (D317), or null to send the e-mail without a file. */
  payslipFile?: (tenantId: string, runId: string, employeeId: string, userId: string | null) => Promise<{ filename: string; content: Uint8Array; contentType: string } | null>;
}

/**
 * Notification service (BRS C5). Domain events arrive through the outbox; routing them creates the in-app notice at
 * once (never delayed, never lost to a provider outage) and queues an email delivery that honours the person's
 * preferences, quiet hours and digest setting. Email goes out through the EmailAdapter with the outbox's retry,
 * backoff and dead-lettering. Everything is idempotent: the outbox is at-least-once.
 */
export class NotificationService {
  private readonly maxAttempts: number;
  private readonly mailFor: NotificationOptions["mailFor"];
  private readonly appBaseUrl: string | undefined;
  private readonly payslipFile: NotificationOptions["payslipFile"];

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: OutboxService,
    /** null = no email provider: in-app notices only. */
    private readonly email: EmailAdapter | null,
    opts: NotificationOptions = {},
  ) {
    this.maxAttempts = opts.maxAttempts ?? 8;
    this.mailFor = opts.mailFor;
    this.appBaseUrl = opts.appBaseUrl;
    this.payslipFile = opts.payslipFile;
  }

  /** Subscribes this service to the events it understands. */
  register(target: OutboxService = this.outbox): void {
    for (const topic of NOTIFICATION_TOPICS) target.register(topic, (m) => this.routeEvent(m));
    target.register("notification.deliver", (m) => this.deliver(m));
    target.register("payslip.email_direct", (m) => this.deliverPayslipDirect(m));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Routing: event -> in-app notice (+ email delivery)
  // ---------------------------------------------------------------------------------------------------------------

  async routeEvent(m: OutboxMessage): Promise<void> {
    const spec = EVENTS[m.topic];
    const template = TEMPLATES[m.topic];
    if (!spec || !template) throw new Error(`No notification mapping for topic "${m.topic}"`);
    const p = m.payload as Row;
    const now = this.clock.now();

    await this.db.withTenant(m.tenantId, async (tx) => {
      const recipients = [...new Set(await spec.recipients(p, tx, now))].filter(isUuid);
      if (recipients.length === 0) return;
      const users = await tx.query(`SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active' AND deleted_at IS NULL`, [recipients]);
      if (users.length === 0) return;
      const requester = isUuid(p["requesterUserId"])
        ? (await tx.query(`SELECT display_name FROM app_user WHERE id = $1`, [p["requesterUserId"]]))[0]?.["display_name"]
        : undefined;
      const text = await this.effectiveTemplate(tx, m.topic);
      const vars: Record<string, string> = spec.vars
        ? await spec.vars(p, tx)
        : {
            requesterName: stripLineBreaks(String(requester ?? "Someone")),
            entityType: humanize(p["entityType"]),
            stepKey: String(p["stepKey"] ?? ""),
            reasonLine: typeof p["reason"] === "string" && p["reason"] ? `Reason: ${p["reason"]}` : "",
          };
      const title = stripLineBreaks(renderTemplate(text.subject, vars));
      const body = renderTemplate(text.body, vars).trim();
      // the request and decision as they are now, kept with the notice so the e-mail sent later shows them (D194)
      const details = m.topic.startsWith("workflow.") ? await noticeDetails(tx, m.topic, p) : spec.details ? await spec.details(p, tx) : null;
      if (details && typeof p["reason"] === "string") details.decision = details.decision.filter(([k, v]) => !(k === "Comment" && v === p["reason"])); // already in the message
      const data = {
        instanceId: p["instanceId"] ?? null, entityType: p["entityType"] ?? null, entityId: p["entityId"] ?? null, stepKey: p["stepKey"] ?? null,
        documentId: p["documentId"] ?? null, employeeId: p["employeeId"] ?? null, announcementId: p["announcementId"] ?? null,
        ...(p["runId"] ? { runId: p["runId"] } : {}),
        ...(isUuid(p["scorecardId"]) ? { scorecardId: p["scorecardId"] } : {}),
        ...(details ? { details } : {}),
      };

      for (const u of users) {
        const id = newId();
        const inserted = await tx.query(
          `INSERT INTO notification (id, tenant_id, user_id, category, template_key, title, body, data, urgent, source_message_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (tenant_id, source_message_id, user_id) WHERE source_message_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [id, m.tenantId, u["id"], template.category, template.key, title, body, JSON.stringify(data), template.urgent, m.id],
        );
        if (inserted.length === 0) continue; // this event was already routed
        await this.queueEmail(tx, m.tenantId, u["id"], id, template.category, template.urgent, now);
      }
    });
  }

  /** Decides if, when and how a person gets an email for a notice. */
  private async queueEmail(tx: Tx, tenantId: string, userId: string, notificationId: string, category: string, urgent: boolean, now: Date): Promise<void> {
    if (!this.email && !this.mailFor) return;
    const [pref] = await tx.query(`SELECT enabled FROM notification_preference WHERE user_id = $1 AND category = $2 AND channel = 'email' AND deleted_at IS NULL`, [userId, category]);
    if (pref && pref["enabled"] === false) return;
    const s = await this.settingsRow(tx, userId);
    const quiet = quietOf(s);

    let status: "pending" | "digest_pending" = "pending";
    let deliverAfter = now;
    if (!urgent) {
      if (s.digest === "daily") {
        status = "digest_pending";
        deliverAfter = nextAllowed(nextLocalTime(now, DIGEST_HOUR, s.timezone), quiet, s.timezone);
      } else {
        deliverAfter = nextAllowed(now, quiet, s.timezone);
      }
    }
    const id = newId();
    await tx.query(
      `INSERT INTO notification_delivery (id, tenant_id, user_id, notification_id, kind, channel, status, deliver_after) VALUES ($1,$2,$3,$4,'single','email',$5,$6)`,
      [id, tenantId, userId, notificationId, status, deliverAfter],
    );
    if (status === "pending") {
      await this.outbox.enqueue(tx, { tenantId, topic: "notification.deliver", payload: { deliveryId: id }, dedupeKey: `deliver:${id}`, availableAt: deliverAfter });
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Delivery: one email (or one digest), sent outside any database transaction
  // ---------------------------------------------------------------------------------------------------------------

  async deliver(m: OutboxMessage): Promise<void> {
    const deliveryId = (m.payload as Row)["deliveryId"];
    if (!isUuid(deliveryId)) throw new Error("notification.deliver needs a deliveryId");

    const loaded = await this.db.withTenant(m.tenantId, async (tx) => {
      const [d] = await tx.query(`SELECT * FROM notification_delivery WHERE id = $1`, [deliveryId]);
      if (!d || (d["status"] !== "pending" && d["status"] !== "failed")) return null; // already sent, skipped or never existed
      // where notices go (D188): the work e-mail HR set on the person's employee record, else the sign-in e-mail. Invitations and password
      // resets never use this: they always go to the sign-in e-mail (InvitationMailer), so editing a work e-mail cannot take over an account.
      const [u] = await tx.query(
        `SELECT COALESCE(NULLIF(btrim(e.email_work), ''), a.email) AS email, a.status, a.deleted_at
           FROM app_user a LEFT JOIN LATERAL (SELECT email_work FROM employee WHERE user_id = a.id AND deleted_at IS NULL AND erased_at IS NULL ORDER BY created_at DESC LIMIT 1) e ON true
          WHERE a.id = $1`,
        [d["user_id"]],
      );
      const items =
        d["kind"] === "digest"
          ? await tx.query(
              `SELECT n.title, n.body FROM notification_delivery x JOIN notification n ON n.id = x.notification_id WHERE x.digest_id = $1 ORDER BY n.id`,
              [deliveryId],
            )
          : await tx.query(`SELECT title, body, data, template_key, user_id FROM notification WHERE id = $1`, [d["notification_id"]]);
      return { d, u, items, brand: await this.emailBrandIn(tx) };
    });
    if (!loaded) return;
    const { d, u, items, brand } = loaded;

    if (!u || u["status"] !== "active" || u["deleted_at"]) {
      await this.db.withTenant(m.tenantId, (tx) =>
        tx.query(`UPDATE notification_delivery SET status = 'skipped', last_error = 'user_inactive' WHERE id = $1`, [deliveryId]),
      );
      return;
    }

    let subject: string;
    let text: string;
    let htmlBody: string;
    if (d["kind"] === "digest") {
      subject = `Your daily digest: ${items.length} notification${items.length === 1 ? "" : "s"}`;
      text = items.map((i) => `- ${i["title"]}\n  ${String(i["body"]).replace(/\n+/g, " ")}`).join("\n\n");
      htmlBody = items.map((i) => `${i["title"]}\n${i["body"]}`).join("\n\n");
    } else {
      subject = items[0]!["title"];
      text = items[0]!["body"];
      htmlBody = items[0]!["body"];
    }
    const footer = brand.footerText ? `\n\n${brand.footerText}` : `\n\n${brand.displayName}`;
    // a single notice carries its request, decision and button (D194); a digest is a list of titles
    const stored = d["kind"] === "digest" ? null : ((items[0]!["data"] as Row | null)?.["details"] as NoticeDetails | undefined) ?? null;
    const extras = {
      facts: stored?.facts ?? [],
      decision: stored?.decision ?? [],
      approvers: stored?.approvers ?? [],
      action: stored?.action && this.appBaseUrl ? { label: stored.action.label, url: `${this.appBaseUrl.replace(/\/+$/, "")}/#${stored.action.path}` } : null,
    };

    try {
      // the company's own mail server when it has one switched on, else the system's
      const sender = (this.mailFor ? await this.mailFor(m.tenantId) : null) ?? this.email;
      if (!sender) throw new Error("Email is not configured.");
      // a payslip release carries the person's own password-protected payslip PDF (D317); the password itself is never in the e-mail
      const first = d["kind"] === "digest" ? null : items[0]!;
      const slip = first && first["template_key"] === "payslip.released" && this.payslipFile && isUuid(first["data"]?.runId) && isUuid(first["data"]?.employeeId)
        ? await this.payslipFile(m.tenantId, first["data"].runId, first["data"].employeeId, String(first["user_id"]))
        : null;
      await sender.send({
        to: u["email"],
        subject,
        text: d["kind"] === "digest" ? text + footer : buildEmailText({ body: text, ...extras }, footer.trim()),
        html: buildEmailHtml({ brand, title: subject, body: htmlBody, ...extras }),
        fromName: brand.displayName,
        ...(brand.logo || slip
          ? {
              attachments: [
                ...(brand.logo ? [{ filename: `logo.${brand.logo.type === "png" ? "png" : "jpg"}`, content: brand.logo.bytes, contentType: `image/${brand.logo.type}`, cid: "logo" }] : []),
                ...(slip ? [{ filename: slip.filename, content: slip.content, contentType: slip.contentType }] : []),
              ],
            }
          : {}),
      });
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      const exhausted = m.attempts >= this.maxAttempts;
      await this.db.withTenant(m.tenantId, (tx) =>
        tx.query(
          `UPDATE notification_delivery SET attempts = attempts + 1, last_error = $2, status = CASE WHEN $3::boolean THEN 'failed' ELSE status END WHERE id = $1`,
          [deliveryId, message, exhausted],
        ),
      );
      throw err; // the outbox retries with backoff, then dead-letters
    }
    await this.db.withTenant(m.tenantId, (tx) =>
      tx.query(`UPDATE notification_delivery SET status = 'sent', sent_at = $2, attempts = attempts + 1, last_error = NULL WHERE id = $1`, [deliveryId, this.clock.now()]),
    );
  }

  /**
   * The payslip release e-mail for a person with no active sign-in account (D319): sent straight to the work e-mail on their employee
   * record, with their password-protected payslip attached. No in-app notice and no preferences (there is no account to hold them), so no
   * button either: they cannot sign in. A fault is thrown so the outbox retries; a person with no e-mail on file is left alone.
   */
  async deliverPayslipDirect(m: OutboxMessage): Promise<void> {
    const p = m.payload as Row;
    if (!isUuid(p["runId"]) || !isUuid(p["employeeId"])) throw new Error("payslip.email_direct needs a runId and an employeeId");
    const loaded = await this.db.withTenant(m.tenantId, async (tx) => {
      const [e] = await tx.query(`SELECT NULLIF(btrim(email_work), '') AS email FROM employee WHERE id = $1 AND deleted_at IS NULL AND erased_at IS NULL`, [p["employeeId"]]);
      if (!e?.["email"]) return null;
      const spec = EVENTS["payslip.released"]!;
      const text = await this.effectiveTemplate(tx, "payslip.email_direct");
      const vars = await spec.vars!(p, tx);
      const details = await spec.details!(p, tx);
      return { to: e["email"] as string, subject: stripLineBreaks(renderTemplate(text.subject, vars)), body: renderTemplate(text.body, vars).trim(), facts: details?.facts ?? [], brand: await this.emailBrandIn(tx) };
    });
    if (!loaded) return;
    const sender = (this.mailFor ? await this.mailFor(m.tenantId) : null) ?? this.email;
    if (!sender) throw new Error("Email is not configured.");
    const slip = this.payslipFile ? await this.payslipFile(m.tenantId, p["runId"], p["employeeId"], null) : null;
    const { brand } = loaded;
    const footer = brand.footerText ? brand.footerText : brand.displayName;
    const extras = { facts: loaded.facts, decision: [], approvers: [], action: null };
    await sender.send({
      to: loaded.to,
      subject: loaded.subject,
      text: buildEmailText({ body: loaded.body, ...extras }, footer),
      html: buildEmailHtml({ brand, title: loaded.subject, body: loaded.body, ...extras }),
      fromName: brand.displayName,
      ...(brand.logo || slip
        ? {
            attachments: [
              ...(brand.logo ? [{ filename: `logo.${brand.logo.type === "png" ? "png" : "jpg"}`, content: brand.logo.bytes, contentType: `image/${brand.logo.type}`, cid: "logo" }] : []),
              ...(slip ? [{ filename: slip.filename, content: slip.content, contentType: slip.contentType }] : []),
            ],
          }
        : {}),
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Digests
  // ---------------------------------------------------------------------------------------------------------------

  /** Folds each person's due digest items into one email delivery. Returns how many digests were queued. */
  async sweepDigests(tenantId: string): Promise<number> {
    const now = this.clock.now();
    return this.db.withTenant(tenantId, async (tx) => {
      const due = await tx.query(
        `SELECT user_id FROM notification_delivery WHERE status = 'digest_pending' GROUP BY user_id HAVING min(deliver_after) <= $1 ORDER BY user_id`,
        [now],
      );
      let queued = 0;
      for (const u of due) {
        const items = await tx.query(
          `SELECT id FROM notification_delivery WHERE user_id = $1 AND status = 'digest_pending' AND deliver_after <= $2 ORDER BY id FOR UPDATE`,
          [u["user_id"], now],
        );
        if (items.length === 0) continue;
        const digestId = newId();
        await tx.query(
          `INSERT INTO notification_delivery (id, tenant_id, user_id, notification_id, kind, channel, status, deliver_after) VALUES ($1,$2,$3,NULL,'digest','email','pending',$4)`,
          [digestId, tenantId, u["user_id"], now],
        );
        await tx.query(`UPDATE notification_delivery SET status = 'digested', digest_id = $2 WHERE id = ANY($1::uuid[])`, [items.map((i) => i["id"]), digestId]);
        await this.outbox.enqueue(tx, { tenantId, topic: "notification.deliver", payload: { deliveryId: digestId }, dedupeKey: `deliver:${digestId}`, availableAt: now });
        queued++;
      }
      return queued;
    });
  }

  async sweepDigestsAll(): Promise<{ tenants: number; digests: number }> {
    const tenants = await this.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    let digests = 0;
    const failures: string[] = [];
    for (const t of tenants) {
      try {
        digests += await this.sweepDigests(t["id"]);
      } catch (e) {
        failures.push(`${t["id"]}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`digest sweep failed for ${failures.length} tenant(s): ${failures.join("; ")}`);
    return { tenants: tenants.length, digests };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The notification centre
  // ---------------------------------------------------------------------------------------------------------------

  async list(tenantId: string, userId: string, o: { unreadOnly?: boolean | undefined; limit?: number | undefined }): Promise<{ notifications: NotificationView[]; unread: number }> {
    const limit = o.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new DomainError(400, "validation_error", "limit must be between 1 and 200.");
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query(
        `SELECT * FROM notification WHERE user_id = $1 AND deleted_at IS NULL ${o.unreadOnly ? "AND read_at IS NULL" : ""} ORDER BY id DESC LIMIT $2`,
        [userId, limit],
      );
      const [c] = await tx.query(`SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND read_at IS NULL AND deleted_at IS NULL`, [userId]);
      return {
        unread: c!["n"],
        notifications: rows.map((r) => ({
          id: r["id"], category: r["category"], templateKey: r["template_key"], title: r["title"], body: r["body"], urgent: r["urgent"],
          data: r["data"], readAt: iso(r["read_at"]), createdAt: iso(r["created_at"])!,
        })),
      };
    });
  }

  async markRead(tenantId: string, userId: string, id: string): Promise<{ id: string; readAt: string }> {
    if (!isUuid(id)) throw notFound("Notification");
    const now = this.clock.now();
    const [r] = await this.db.withTenant(tenantId, (tx) =>
      tx.query(`UPDATE notification SET read_at = COALESCE(read_at, $3) WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id, read_at`, [id, userId, now]),
    );
    if (!r) throw notFound("Notification");
    return { id: r["id"], readAt: iso(r["read_at"])! };
  }

  async markAllRead(tenantId: string, userId: string): Promise<{ updated: number }> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(`UPDATE notification SET read_at = $2 WHERE user_id = $1 AND read_at IS NULL AND deleted_at IS NULL RETURNING id`, [userId, this.clock.now()]),
    );
    return { updated: rows.length };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Settings, preferences
  // ---------------------------------------------------------------------------------------------------------------

  private async settingsRow(tx: Tx, userId: string): Promise<{ quiet_start: string | null; quiet_end: string | null; timezone: string; digest: "off" | "daily" }> {
    const [s] = await tx.query(`SELECT quiet_start, quiet_end, timezone, digest FROM notification_settings WHERE user_id = $1 AND deleted_at IS NULL`, [userId]);
    return s ? (s as never) : { quiet_start: null, quiet_end: null, timezone: "Asia/Manila", digest: "off" };
  }

  async getSettings(tenantId: string, userId: string): Promise<SettingsView> {
    return this.db.withTenant(tenantId, async (tx) => this.settingsIn(tx, userId));
  }

  private async settingsIn(tx: Tx, userId: string): Promise<SettingsView> {
    const s = await this.settingsRow(tx, userId);
    const prefs = await tx.query(`SELECT category, channel, enabled FROM notification_preference WHERE user_id = $1 AND deleted_at IS NULL ORDER BY category, channel`, [userId]);
    return {
      quietStart: s.quiet_start, quietEnd: s.quiet_end, timezone: s.timezone, digest: s.digest,
      preferences: prefs.map((p) => ({ category: p["category"], channel: p["channel"], enabled: p["enabled"] })),
    };
  }

  async updateSettings(tenantId: string, userId: string, input: SettingsInput): Promise<SettingsView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const cur = await this.settingsRow(tx, userId);
      const start = input.quietStart !== undefined ? input.quietStart : cur.quiet_start;
      const end = input.quietEnd !== undefined ? input.quietEnd : cur.quiet_end;
      const timezone = input.timezone !== undefined ? input.timezone : cur.timezone;
      const digest = input.digest !== undefined ? input.digest : cur.digest;
      const bad = (m: string) => new DomainError(400, "validation_error", m);
      if ((start === null) !== (end === null)) throw bad("Quiet hours need both a start and an end, or neither.");
      if (start !== null && end !== null) {
        if (!isValidHm(start) || !isValidHm(end)) throw bad("Quiet hours must be times like 22:00.");
        if (start === end) throw bad("Quiet hours cannot start and end at the same time.");
      }
      if (!isValidTimeZone(timezone)) throw bad("Unknown time zone.");
      if (digest !== "off" && digest !== "daily") throw bad('digest must be "off" or "daily".');
      await tx.query(
        `INSERT INTO notification_settings (id, tenant_id, user_id, quiet_start, quiet_end, timezone, digest, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end, timezone = EXCLUDED.timezone, digest = EXCLUDED.digest, updated_by = $3`,
        [newId(), tenantId, userId, start, end, timezone, digest],
      );
      return this.settingsIn(tx, userId);
    });
  }

  async setPreference(tenantId: string, userId: string, p: { category: string; channel: string; enabled: boolean }): Promise<void> {
    if (p.channel === "sms" || p.channel === "push") {
      throw new DomainError(400, "channel_unavailable", `The ${p.channel} channel is not available yet. Only email and in-app notices exist.`);
    }
    if (p.channel !== "email") throw new DomainError(400, "validation_error", "Unknown channel.");
    if (!(CATEGORIES as readonly string[]).includes(p.category)) throw new DomainError(400, "validation_error", "Unknown notification category.");
    await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `INSERT INTO notification_preference (id, tenant_id, user_id, category, channel, enabled, created_by) VALUES ($1,$2,$3,$4,$5,$6,$3)
         ON CONFLICT (tenant_id, user_id, category, channel) DO UPDATE SET enabled = EXCLUDED.enabled, deleted_at = NULL, updated_by = $3`,
        [newId(), tenantId, userId, p.category, p.channel, p.enabled],
      ),
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Branding and templates
  // ---------------------------------------------------------------------------------------------------------------

  async getBranding(tenantId: string): Promise<BrandingView> {
    return this.db.withTenant(tenantId, (tx) => this.brandIn(tx));
  }

  /**
   * The letterhead of an e-mail (D194): the notification branding when the company set one, otherwise its Documents and branding
   * (legal name, colour, footer), and the logo from Documents and branding either way.
   */
  private async emailBrandIn(tx: Tx): Promise<Brand> {
    const [b] = await tx.query(`SELECT display_name, primary_color, footer_text FROM tenant_branding WHERE deleted_at IS NULL`);
    const [d] = await tx.query(`SELECT legal_name, primary_color, footer_text, logo, logo_type FROM document_settings WHERE deleted_at IS NULL LIMIT 1`);
    const base = b ? await this.brandIn(tx) : d ? { displayName: d["legal_name"] ?? (await this.brandIn(tx)).displayName, primaryColor: d["primary_color"] ?? DEFAULT_COLOR, footerText: d["footer_text"] ?? null } : await this.brandIn(tx);
    return { ...base, logo: d?.["logo"] ? { bytes: new Uint8Array(d["logo"] as Buffer), type: d["logo_type"] as "png" | "jpeg" } : null };
  }

  private async brandIn(tx: Tx): Promise<Brand> {
    const [b] = await tx.query(`SELECT display_name, primary_color, footer_text FROM tenant_branding WHERE deleted_at IS NULL`);
    if (b) return { displayName: b["display_name"], primaryColor: b["primary_color"], footerText: b["footer_text"] };
    const [t] = await tx.query(`SELECT name FROM tenant WHERE id = app_tenant_id()`);
    return { displayName: t?.["name"] ?? "Northgate", primaryColor: DEFAULT_COLOR, footerText: null };
  }

  async setBranding(tenantId: string, actorUserId: string, input: { displayName?: string | undefined; primaryColor?: string | undefined; footerText?: string | null | undefined }): Promise<BrandingView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const cur = await this.brandIn(tx);
      const displayName = (input.displayName ?? cur.displayName).trim();
      const primaryColor = input.primaryColor ?? cur.primaryColor;
      const footerText = input.footerText !== undefined ? (input.footerText === null ? null : input.footerText.trim() || null) : cur.footerText;
      const bad = (m: string) => new DomainError(400, "validation_error", m);
      if (displayName.length < 1 || displayName.length > 100) throw bad("displayName must be 1 to 100 characters.");
      if (!/^#[0-9A-Fa-f]{6}$/.test(primaryColor)) throw bad("primaryColor must look like #1F4E79.");
      if (footerText !== null && footerText.length > 500) throw bad("footerText must be at most 500 characters.");
      await tx.query(
        `INSERT INTO tenant_branding (id, tenant_id, display_name, primary_color, footer_text, created_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (tenant_id) DO UPDATE SET display_name = EXCLUDED.display_name, primary_color = EXCLUDED.primary_color, footer_text = EXCLUDED.footer_text, deleted_at = NULL, updated_by = $6`,
        [newId(), tenantId, displayName, primaryColor, footerText, actorUserId],
      );
      await recordAudit(tx, { tenantId, action: "notification_branding.update", entity: "tenant_branding", entityId: tenantId, actorUserId, after: { displayName, primaryColor }, occurredAt: this.clock.now() });
      return { displayName, primaryColor, footerText };
    });
  }

  private async effectiveTemplate(tx: Tx, key: string): Promise<{ subject: string; body: string }> {
    const [o] = await tx.query(`SELECT subject, body FROM notification_template WHERE key = $1 AND deleted_at IS NULL`, [key]);
    const d = TEMPLATES[key]!;
    return o ? { subject: o["subject"], body: o["body"] } : { subject: d.subject, body: d.body };
  }

  async listTemplates(tenantId: string): Promise<TemplateView[]> {
    const overrides = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT key, subject, body FROM notification_template WHERE deleted_at IS NULL`));
    const by = new Map(overrides.map((o) => [o["key"] as string, o]));
    return Object.values(TEMPLATES).map((t) => {
      const o = by.get(t.key);
      return { key: t.key, category: t.category, urgent: t.urgent, subject: o?.["subject"] ?? t.subject, body: o?.["body"] ?? t.body, overridden: Boolean(o), variables: t.variables };
    });
  }

  async setTemplate(tenantId: string, actorUserId: string, key: string, input: { subject: string; body: string }): Promise<TemplateView> {
    const v = validateOverride(key, input);
    await this.db.withTenant(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO notification_template (id, tenant_id, key, subject, body, created_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (tenant_id, key) DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body, deleted_at = NULL, updated_by = $6`,
        [newId(), tenantId, key, v.subject, v.body, actorUserId],
      );
      await recordAudit(tx, { tenantId, action: "notification_template.update", entity: "notification_template", actorUserId, after: { key }, occurredAt: this.clock.now() });
    });
    const t = TEMPLATES[key]!;
    return { key, category: t.category, urgent: t.urgent, subject: v.subject, body: v.body, overridden: true, variables: t.variables };
  }

  async resetTemplate(tenantId: string, actorUserId: string, key: string): Promise<void> {
    if (!TEMPLATES[key]) throw notFound("Template");
    await this.db.withTenant(tenantId, async (tx) => {
      await tx.query(`UPDATE notification_template SET deleted_at = $2, updated_by = $3 WHERE key = $1 AND deleted_at IS NULL`, [key, this.clock.now(), actorUserId]);
      await recordAudit(tx, { tenantId, action: "notification_template.reset", entity: "notification_template", actorUserId, after: { key }, occurredAt: this.clock.now() });
    });
  }
}

function quietOf(s: { quiet_start: string | null; quiet_end: string | null }): QuietHours | null {
  return s.quiet_start && s.quiet_end ? { start: s.quiet_start, end: s.quiet_end } : null;
}

