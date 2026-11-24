import { useState } from "react";
import { request } from "./api";
import { Dialog, IconAction, statusLabel } from "./kit";
import { fmtDate, Loading, useLoad } from "./ui";

// D264: who approves a request, step by step: who already decided, who it is waiting for now, and who comes next. Used by the approver
// (Approvals) and by the employee who asked (My requests, Time, schedule changes). The API lets only the requester, the people asked to
// decide and workflow managers read a request.

export interface StepView {
  key: string;
  position: number;
  status: string;
  skipReason: string | null;
  dueAt: string | null;
  escalationLevel: number;
  decidedBy?: string | null;
  decidedAt?: string | null;
  /** Who decided, who it waits for now, or who it is expected to go to. */
  people?: Array<{ userId: string; name: string }>;
  expected?: boolean;
}
export interface InstanceView {
  id: string;
  status: string;
  definitionKey: string;
  definitionVersion: number;
  entityType: string;
  steps: StepView[];
  tasks: Array<{ id: string; stepKey: string; status: string; source: string }>;
  actions: Array<{ action: string; stepKey: string | null; reason: string | null; occurredAt: string; details?: Record<string, unknown> }>;
}

export const loadInstance = (id: string) => request<InstanceView>("GET", `/v1/workflows/instances/${id}`);

const names = (s: StepView) => (s.people ?? []).map((p) => p.name).join(", ");
/** The steps that count: a step that did not apply (its condition, named approvers instead, the requester themself) or was left out because the request ended early is not shown. */
export const liveSteps = (v: InstanceView) => v.steps.filter((s) => s.status !== "cancelled" && s.status !== "skipped");

/** One step as a line: who, and where it stands. `mine` is the step waiting for the person looking. */
export function stepLine(s: StepView, mine = false): { who: string; state: string; tone: string } {
  const who = names(s);
  if (s.status === "approved") return { who: who || "Someone", state: s.decidedAt ? `Approved ${fmtDate(s.decidedAt)}` : "Approved", tone: "pill-ok" };
  if (s.status === "rejected") return { who: who || "Someone", state: s.decidedAt ? `Declined ${fmtDate(s.decidedAt)}` : "Declined", tone: "pill-err" };
  if (s.status === "active") return mine ? { who: "You", state: "Waiting for your decision", tone: "pill-warn" } : { who: who || "Not known yet", state: "Waiting for a decision", tone: "pill-warn" };
  if (s.status === "waiting") return { who: who || "Decided when it starts (up the line or HR)", state: "Next", tone: "pill-muted" };
  if (s.status === "skipped") return { who: who || "Not needed", state: s.skipReason ? `Skipped (${statusLabel(s.skipReason)})` : "Skipped", tone: "pill-muted" };
  if (s.status === "expired") return { who: who || "Nobody decided", state: "Expired", tone: "pill-err" };
  return { who, state: statusLabel(s.status), tone: "pill-muted" };
}

/** "Waiting for Liza Ramos · 1 more after" for an open request; null when nothing is waiting. */
export function waitingText(v: InstanceView): string | null {
  const steps = liveSteps(v);
  const now = steps.filter((s) => s.status === "active");
  if (now.length === 0) return null;
  const who = [...new Set(now.flatMap((s) => (s.people ?? []).map((p) => p.name)))];
  const after = steps.filter((s) => s.status === "waiting").length;
  const pos = steps.indexOf(now[0]!) + 1;
  return `Waiting for ${who.length ? who.join(", ") : "an approver"}${steps.length > 1 ? ` (approval ${pos} of ${steps.length})` : ""}${after ? `, then ${after} more` : ""}`;
}

/** Every approver of the request in order. */
export function ApproverList({ instanceId, myStep, data }: { instanceId: string; myStep?: string; data?: InstanceView | null }) {
  const inst = useLoad(() => (data ? Promise.resolve(data) : loadInstance(instanceId)), [instanceId, data]);
  if (inst.error) return <p className="muted sm">The approvers could not be loaded.</p>;
  const steps = inst.data ? liveSteps(inst.data) : [];
  return (
    <>
      {inst.loading && !inst.data ? <Loading what="the approvers" /> : null}
      {inst.data && steps.length === 0 ? <p className="muted sm">No approval was needed.</p> : null}
      <ol className="tw:m-0 tw:mb-3 tw:list-none tw:p-0" aria-label="Approvers in order">
        {steps.map((s, i) => {
          const l = stepLine(s, !!myStep && s.status === "active" && s.key === myStep);
          return (
            <li key={s.key} className="tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:py-1">
              <span className="muted sm tw:w-14 tw:shrink-0">Step {i + 1}</span>
              <span className="tw:min-w-0 tw:flex-1">
                {l.who}
                {s.expected && s.status === "waiting" && l.who && (s.people?.length ?? 0) > 0 ? <span className="muted sm"> (expected)</span> : null}
              </span>
              <span className={`pill ${l.tone}`}>{l.state}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** Under a request's status: who it is waiting for (open requests only) and a link to the full list of approvers. */
export function RequestApprovers({ instanceId, status, label }: { instanceId: string | null | undefined; status: string; label: string }) {
  const [open, setOpen] = useState(false);
  const pending = status === "pending" || status === "in_progress";
  const inst = useLoad(() => (instanceId && pending ? loadInstance(instanceId) : Promise.resolve(null)), [instanceId, pending]);
  if (!instanceId) return null;
  const text = inst.data ? waitingText(inst.data) : null;
  return (
    <>
      {text ? <div className="muted sm tw:mt-1">{text}</div> : null}
      {/* icon only, with "See approvers" as a tooltip on hover and focus (D293) */}
      <div className="tw:mt-1">
        <IconAction icon="team" label={`See who approves ${label}`} tip="See approvers" onClick={() => setOpen(true)} />
      </div>
      {open ? (
        <Dialog title={`Approvers: ${label}`} onClose={() => setOpen(false)}>
          <ApproverList instanceId={instanceId} data={inst.data} />
          <button type="button" className="primary" onClick={() => setOpen(false)}>
            Close
          </button>
        </Dialog>
      ) : null}
    </>
  );
}
