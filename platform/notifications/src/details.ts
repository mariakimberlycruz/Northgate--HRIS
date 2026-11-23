import { isUuid, type Tx } from "@northgate/platform-db";

// What an approval e-mail shows besides its wording (D194): the request (who, what, when, how long, their reason), the decision on
// approved / rejected ones (who decided, when, their comment), and one button that opens the request in Northgate. Read when the event is
// routed and kept with the in-app notice, so the e-mail sent later shows the request as it was. Only the requester and the approvers get
// these notices; nothing here is a sensitive field (no pay, no government numbers).

type Row = Record<string, any>;
export type Fact = [label: string, value: string];
export interface NoticeDetails {
  facts: Fact[];
  decision: Fact[];
  /** D268: every approver in order, with what they did and when (absent on notices made before it). */
  approvers?: Fact[];
  action: { label: string; path: string } | null;
}

/** The approvers the workflow attached to the event (D268), one line per step: "Step 1", "Ben Aquino - approved Fri, 20 November 2026, 10:20 am". */
function approverLines(list: unknown): Fact[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((s: Row, i) => {
    const names = (Array.isArray(s?.["names"]) ? s["names"] : []).map((n: unknown) => clip(n, 80)).filter(Boolean);
    const who = names.length === 0 ? "" : names.length <= 3 ? names.join(" or ") : `${names.slice(0, 3).join(", ")} or ${names.length - 3} more`;
    const at = typeof s?.["decidedAt"] === "string" && !Number.isNaN(Date.parse(s["decidedAt"])) ? new Date(s["decidedAt"]) : null;
    const when = at ? ` ${day(at)}, ${time(at)}` : "";
    const status = String(s?.["status"] ?? "");
    const what =
      status === "approved" ? `approved${when}`
      : status === "rejected" ? `declined${when}`
      : status === "active" ? "waiting for a decision"
      : status === "waiting" ? "next"
      : status === "cancelled" ? "not needed"
      : status.replace(/_/g, " ");
    return [`Step ${i + 1}`, who ? `${who} - ${what}` : status === "waiting" ? "next, approver chosen when it gets there" : what] as Fact;
  });
}

const APPROVER_TOPICS = new Set(["workflow.task_assigned", "workflow.reminder", "workflow.escalated"]);
const MANILA = "Asia/Manila";
const day = (d: string | Date) => new Date(typeof d === "string" ? `${d.slice(0, 10)}T00:00:00Z` : d).toLocaleDateString("en-PH", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: typeof d === "string" ? "UTC" : MANILA });
const time = (d: Date) => d.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", timeZone: MANILA });
const minutes = (n: number) => (n % 60 === 0 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${Math.floor(n / 60)} h ${n % 60} min`);
const clip = (s: unknown, max = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function noticeDetails(tx: Tx, topic: string, p: Row): Promise<NoticeDetails> {
  const out: NoticeDetails = { facts: [], decision: [], action: null };
  const entityType = String(p["entityType"] ?? "");
  const entityId = p["entityId"];
  const instanceId = p["instanceId"];
  const forApprover = APPROVER_TOPICS.has(topic);

  if (isUuid(entityId)) {
    const person = async (employeeId: string) => {
      const [e] = await tx.query(`SELECT first_name, last_name, employee_no FROM employee WHERE id = $1`, [employeeId]);
      return e ? `${e["first_name"]} ${e["last_name"]} (${e["employee_no"]})` : "";
    };
    if (entityType === "leave_request") {
      const [r] = await tx.query(
        `SELECT r.*, to_char(r.start_date,'YYYY-MM-DD') AS s, to_char(r.end_date,'YYYY-MM-DD') AS e, t.name AS type FROM leave_request r JOIN leave_type t ON t.id = r.leave_type_id WHERE r.id = $1`,
        [entityId],
      );
      if (r) {
        const days = Number(r["days"]);
        out.facts.push(["Employee", await person(r["employee_id"])], ["Request", `${r["type"]} leave`]);
        out.facts.push(["Dates", r["s"] === r["e"] ? day(r["s"]) : `${day(r["s"])} to ${day(r["e"])}`]);
        out.facts.push(["Length", `${days} ${days === 1 ? "day" : "days"}${r["day_part"] && r["day_part"] !== "full" ? ` (${String(r["day_part"]).replace(/_/g, " ")})` : ""}`]);
        if (r["reason"]) out.facts.push(["Reason given", clip(r["reason"])]);
      }
      out.action = forApprover ? { label: "Review and approve", path: `/approvals?instance=${instanceId}` } : { label: "View my leave", path: "/leave" };
    } else if (entityType === "overtime_request") {
      const [r] = await tx.query(`SELECT *, to_char(work_date,'YYYY-MM-DD') AS d FROM overtime_request WHERE id = $1`, [entityId]);
      if (r) {
        out.facts.push(["Employee", await person(r["employee_id"])], ["Request", "Overtime"], ["Date", day(r["d"])], ["Overtime", minutes(Number(r["minutes"]))]);
        if (r["reason"]) out.facts.push(["Reason given", clip(r["reason"])]);
      }
      out.action = forApprover ? { label: "Review and approve", path: `/approvals?instance=${instanceId}` } : { label: "View my time", path: "/time" };
    } else if (entityType === "attendance_correction") {
      const [r] = await tx.query(`SELECT *, to_char(work_date,'YYYY-MM-DD') AS d FROM attendance_correction WHERE id = $1`, [entityId]);
      if (r) {
        out.facts.push(["Employee", await person(r["employee_id"])], ["Request", `Time ${r["direction"] === "in" ? "in" : "out"} correction`], ["Date", day(r["d"])]);
        out.facts.push([`Corrected time ${r["direction"] === "in" ? "in" : "out"}`, time(r["corrected_at"] as Date)]);
        if (r["reason"]) out.facts.push(["Reason given", clip(r["reason"])]);
      }
      out.action = forApprover ? { label: "Review and approve", path: `/approvals?instance=${instanceId}` } : { label: "View my time", path: "/time" };
    } else if (entityType === "schedule_change_request") {
      // D225: a new regular shift from a date, or particular days on another shift or off
      const [r] = await tx.query(
        `SELECT r.*, to_char(r.effective_from,'YYYY-MM-DD') AS f, s.name AS shift_name, to_char(make_time(s.start_min / 60, s.start_min % 60, 0),'HH24:MI') AS s_start,
                to_char(make_time((s.end_min % 1440) / 60, s.end_min % 60, 0),'HH24:MI') AS s_end
           FROM schedule_change_request r LEFT JOIN shift s ON s.id = r.shift_id AND s.tenant_id = r.tenant_id WHERE r.id = $1`,
        [entityId],
      );
      if (r) {
        out.facts.push(["Employee", await person(r["employee_id"])]);
        if (r["kind"] === "regular") {
          out.facts.push(["Request", "New regular shift"], ["From", day(r["f"])], ["Shift", `${r["shift_name"]}, ${r["s_start"]} to ${r["s_end"]}`]);
        } else {
          const days = await tx.query(
            `SELECT to_char(d.work_date,'YYYY-MM-DD') AS d, s.name FROM schedule_change_day d LEFT JOIN shift s ON s.id = d.shift_id AND s.tenant_id = d.tenant_id
              WHERE d.request_id = $1 AND d.deleted_at IS NULL ORDER BY d.work_date`,
            [entityId],
          );
          out.facts.push(["Request", "Schedule change"]);
          for (const d of days.slice(0, 7)) out.facts.push([day(d["d"]), d["name"] ? `${d["name"]} shift` : "Day off"]);
          if (days.length > 7) out.facts.push(["And", `${days.length - 7} more days`]);
        }
        if (r["reason"]) out.facts.push(["Reason given", clip(r["reason"])]);
      }
      out.action = forApprover ? { label: "Review and approve", path: `/approvals?instance=${instanceId}` } : { label: "View my time", path: "/time" };
    } else if (forApprover) {
      out.action = { label: "Review and approve", path: `/approvals?instance=${instanceId}` };
    }
  }

  // the decision: the last step someone decided, with their comment
  if ((topic === "workflow.approved" || topic === "workflow.rejected") && isUuid(instanceId)) {
    const [s] = await tx.query(
      `SELECT s.decided_at, s.decision_comment, u.display_name, u.email FROM workflow_step s LEFT JOIN app_user u ON u.id = s.decided_by
        WHERE s.instance_id = $1 AND s.decided_at IS NOT NULL ORDER BY s.decided_at DESC LIMIT 1`,
      [instanceId],
    );
    if (s) {
      out.decision.push([topic === "workflow.approved" ? "Approved by" : "Declined by", String(s["display_name"] ?? s["email"] ?? "")]);
      out.decision.push(["On", `${day(s["decided_at"] as Date)}, ${time(s["decided_at"] as Date)}`]);
      if (s["decision_comment"]) out.decision.push(["Comment", clip(s["decision_comment"], 500)]);
    }
  }
  // D264: one approver approved and the request goes on: that step's decision, and who it waits for now
  if (topic === "workflow.step_approved" && isUuid(instanceId)) {
    const [s] = await tx.query(
      `SELECT s.decided_at, s.decision_comment, COALESCE(e.first_name || ' ' || e.last_name, u.display_name, u.email) AS n FROM workflow_step s
         LEFT JOIN app_user u ON u.id = s.decided_by LEFT JOIN employee e ON e.user_id = s.decided_by AND e.deleted_at IS NULL
        WHERE s.instance_id = $1 AND s.step_key = $2 AND s.decided_at IS NOT NULL LIMIT 1`,
      [instanceId, String(p["stepKey"] ?? "")],
    );
    if (s) {
      out.decision.push(["Approved by", String(s["n"] ?? "")], ["On", `${day(s["decided_at"] as Date)}, ${time(s["decided_at"] as Date)}`]);
      if (s["decision_comment"]) out.decision.push(["Comment", clip(s["decision_comment"], 500)]);
    }
    const next = (Array.isArray(p["nextApprovers"]) ? p["nextApprovers"] : []).filter(isUuid);
    if (next.length > 0) {
      const rows = await tx.query(
        `SELECT COALESCE(e.first_name || ' ' || e.last_name, u.display_name, u.email) AS n FROM app_user u
           LEFT JOIN employee e ON e.user_id = u.id AND e.deleted_at IS NULL WHERE u.id = ANY($1::uuid[]) ORDER BY 1`,
        [next],
      );
      out.decision.push(["Still waiting for", rows.map((r) => String(r["n"])).join(", ")]);
    }
  }
  if (out.facts.length === 0 && !out.action && forApprover && isUuid(instanceId)) out.action = { label: "Review and approve", path: `/approvals?instance=${instanceId}` };
  const approvers = approverLines(p["approvers"]);
  if (approvers.length > 0) out.approvers = approvers;
  return out;
}
