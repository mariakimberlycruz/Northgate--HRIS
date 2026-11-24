// Where a notification goes when it is tapped (D301), as an app path ("/approvals?instance=..."), or null when there is nowhere to go. The
// same rule as the website's (apps/web/src/noticelook.ts): newer notices carry the link the server worked out (details.action.path, the one
// the e-mail button opens); older ones only carry ids, so the link is worked out from the kind of notice. Only paths inside the app are followed.

const REQUEST_SCREEN: Record<string, string> = {
  leave_request: "/leave",
  attendance_correction: "/time",
  overtime_request: "/time",
  offset_request: "/time",
};
const FOR_APPROVER = new Set(["workflow.task_assigned", "workflow.escalated", "workflow.reminder"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "/time" or "/approvals?instance=..." only: no scheme, no "//host", no backslash, no spaces. */
function isAppPath(p: string): boolean {
  return p.startsWith("/") && !p.startsWith("//") && !/[\\:]/.test(p.split("?")[0] ?? "") && !/\s/.test(p);
}

export function noticeLink(n: { templateKey?: string | undefined; data?: Record<string, unknown> | undefined }): string | null {
  const data = (n.data ?? {}) as { details?: { action?: { path?: unknown } | null }; instanceId?: unknown; entityType?: unknown };
  const stored = data.details?.action?.path;
  if (typeof stored === "string" && stored !== "") return isAppPath(stored) ? stored : null;
  const key = n.templateKey ?? "";
  const instance = typeof data.instanceId === "string" && UUID.test(data.instanceId) ? data.instanceId : null;
  if (FOR_APPROVER.has(key) && instance) return `/approvals?instance=${instance}`;
  if (key.startsWith("workflow.")) return REQUEST_SCREEN[String(data.entityType ?? "")] ?? null;
  if (key.startsWith("announcement.")) return "/";
  return null;
}

/** The approval a link points at, so the Approvals screen can put it first. */
export function instanceOf(path: string): string | null {
  const m = /[?&]instance=([^&]+)/.exec(path);
  return m && UUID.test(decodeURIComponent(m[1]!)) ? decodeURIComponent(m[1]!) : null;
}
