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
  action: { label: string; path: string } | null;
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
  if (out.facts.length === 0 && !out.action && forApprover && isUuid(instanceId)) out.action = { label: "Review and approve", path: `/approvals?instance=${instanceId}` };
  return out;
}
