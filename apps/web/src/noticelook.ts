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
