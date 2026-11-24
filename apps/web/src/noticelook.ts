// How a notification looks: its kind (overtime, punch fix, leave, payslip...) picks the icon, and its outcome (approved, rejected,
// waiting...) picks the colour. Notifications carry only a title and a body, so both are read from that text; anything not
// recognised falls back to a plain bell in the neutral colour.

export type NoticeTone = "ok" | "err" | "warn" | "info" | "muted";
export interface NoticeLook {
  icon: string;
  kind: string;
  tone: NoticeTone;
  outcome: string;
}

const KINDS: Array<[RegExp, string, string]> = [
  [/overtime/i, "clock", "Overtime"],
  [/correction|punch/i, "edit", "Punch fix"],
  [/offset/i, "swap", "Offset"],
  [/leave/i, "leave", "Leave"],
  [/payslip|payroll|pay\b/i, "payslips", "Pay"],
  [/certificate|document/i, "directory", "Document"],
  [/approv|request|waiting|task/i, "approvals", "Approval"],
  [/announce/i, "bell", "Announcement"],
];

const OUTCOMES: Array<[RegExp, NoticeTone, string]> = [
  [/rejected|declined|denied|failed/i, "err", "Rejected"],
  [/cancel+ed|withdrawn|expired/i, "muted", "Cancelled"],
  [/approved|released|ready|completed|done/i, "ok", "Approved"],
  [/waiting|pending|needs your|to approve|submitted|filed/i, "warn", "Waiting"],
];

export function noticeLook(title: string, body = ""): NoticeLook {
  const text = `${title} ${body}`;
  const kind = KINDS.find(([re]) => re.test(title)) ?? KINDS.find(([re]) => re.test(text));
  const outcome = OUTCOMES.find(([re]) => re.test(title)) ?? OUTCOMES.find(([re]) => re.test(text));
  return {
    icon: kind?.[1] ?? "bell",
    kind: kind?.[2] ?? "Notice",
    tone: outcome?.[1] ?? "info",
    outcome: outcome ? (outcome[2] === "Approved" && /released|ready/i.test(text) ? "Ready" : outcome[2]) : "",
  };
}

// Where a notification goes when it is clicked (D301), as an app path for the hash router ("/approvals?instance=..."), or null when
// there is nowhere to go. Newer notices carry the link the server worked out (details.action.path, the same one the e-mail button
// opens); older ones only carry ids, so the link is worked out from the kind of notice. Only paths inside the app are followed.
const REQUEST_SCREEN: Record<string, string> = {
  leave_request: "/leave",
  attendance_correction: "/time",
  overtime_request: "/time",
  offset_request: "/time",
};
const FOR_APPROVER = new Set(["workflow.task_assigned", "workflow.escalated", "workflow.reminder"]);

/** "/time" or "/approvals?instance=..." only: no scheme, no "//host", no backslash, no spaces. */
function isAppPath(p: string): boolean {
  return p.startsWith("/") && !p.startsWith("//") && !/[\\:]/.test(p.split("?")[0] ?? "") && !/\s/.test(p);
}

export function noticeLink(n: { templateKey?: string | undefined; data?: Record<string, unknown> | undefined }): string | null {
  const data = (n.data ?? {}) as { details?: { action?: { path?: unknown } | null }; instanceId?: unknown; entityType?: unknown };
  const stored = data.details?.action?.path;
  if (typeof stored === "string" && stored !== "") return isAppPath(stored) ? stored : null;
  const key = n.templateKey ?? "";
  const instance = typeof data["instanceId"] === "string" && /^[0-9a-f-]{36}$/i.test(data["instanceId"]) ? data["instanceId"] : null;
  if (FOR_APPROVER.has(key) && instance) return `/approvals?instance=${instance}`;
  if (key.startsWith("workflow.")) return REQUEST_SCREEN[String(data["entityType"] ?? "")] ?? null;
  if (key.startsWith("announcement.")) return "/";
  return null;
}
