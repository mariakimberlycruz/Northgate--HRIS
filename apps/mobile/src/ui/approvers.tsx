import { useState } from "react";
import { View } from "react-native";
import { request } from "../lib/api";
import { fmtDate, statusLabel } from "../lib/format";
import { Badge, Button, IconButton, Item, List, LoadState, Sheet, T, useLoad, type Tone } from "./kit";

// D264, as on the website (apps/web/src/approvers.tsx): who approves a request, step by step: who already decided, who it is waiting
// for now, and who comes next. Used by the approver (Approvals) and by the employee who asked (Requests, Time clock, schedule changes).

export interface StepView {
  key: string;
  position: number;
  status: string;
  skipReason: string | null;
  dueAt: string | null;
  escalationLevel: number;
  decidedBy?: string | null;
  decidedAt?: string | null;
  people?: Array<{ userId: string; name: string }>;
  expected?: boolean;
}
export interface InstanceView {
  id: string;
  status: string;
  definitionKey: string;
  definitionVersion: number;
  steps: StepView[];
  actions: Array<{ action: string; stepKey: string | null; reason: string | null; occurredAt: string }>;
}

export const loadInstance = (id: string) => request<InstanceView>("GET", `/v1/workflows/instances/${id}`);
const names = (s: StepView) => (s.people ?? []).map((p) => p.name).join(", ");
export const liveSteps = (v: InstanceView) => v.steps.filter((s) => s.status !== "cancelled" && s.status !== "skipped");

export function stepLine(s: StepView, mine = false): { who: string; state: string; tone: Tone } {
  const who = names(s);
  if (s.status === "approved") return { who: who || "Someone", state: s.decidedAt ? `Approved ${fmtDate(s.decidedAt)}` : "Approved", tone: "ok" };
  if (s.status === "rejected") return { who: who || "Someone", state: s.decidedAt ? `Declined ${fmtDate(s.decidedAt)}` : "Declined", tone: "danger" };
  if (s.status === "active") return mine ? { who: "You", state: "Waiting for you", tone: "warn" } : { who: who || "Not known yet", state: "Waiting", tone: "warn" };
  if (s.status === "waiting") return { who: who || "Decided when it starts (up the line or HR)", state: "Next", tone: "muted" };
  if (s.status === "skipped") return { who: who || "Not needed", state: "Skipped", tone: "muted" };
  if (s.status === "expired") return { who: who || "Nobody decided", state: "Expired", tone: "danger" };
  return { who, state: statusLabel(s.status), tone: "muted" };
}

/** "Waiting for Liza Ramos (approval 2 of 3), then 1 more" for an open request; null when nothing is waiting. */
export function waitingText(v: InstanceView): string | null {
  const steps = liveSteps(v);
  const now = steps.filter((s) => s.status === "active");
  if (now.length === 0) return null;
  const who = [...new Set(now.flatMap((s) => (s.people ?? []).map((p) => p.name)))];
  const after = steps.filter((s) => s.status === "waiting").length;
  return `Waiting for ${who.length ? who.join(", ") : "an approver"}${steps.length > 1 ? ` (approval ${steps.indexOf(now[0]!) + 1} of ${steps.length})` : ""}${after ? `, then ${after} more` : ""}`;
}

/** Every approver of the request in order. */
export function ApproverList({ instanceId, myStep, data }: { instanceId: string; myStep?: string; data?: InstanceView | null }) {
  const inst = useLoad(() => (data ? Promise.resolve(data) : loadInstance(instanceId)), [instanceId, data]);
  const steps = inst.data ? liveSteps(inst.data) : [];
  return (
    <View style={{ gap: 6 }}>
      <LoadState l={inst} what="the approvers" />
      {inst.data && steps.length === 0 ? <T v="muted">No approval was needed.</T> : null}
      {steps.length > 0 ? (
        <List>
          {steps.map((s, i) => {
            const l = stepLine(s, !!myStep && s.status === "active" && s.key === myStep);
            return <Item key={s.key} title={l.who} sub={`Step ${i + 1}${s.expected && s.status === "waiting" && (s.people?.length ?? 0) > 0 ? " · expected" : ""}`} right={<Badge text={l.state} tone={l.tone} />} />;
          })}
        </List>
      ) : null}
    </View>
  );
}

/** One line for the approver's card: "Approval 2 of 3 · next: Liza Ramos" (or "the last approval"). */
export function ApproverSummary({ instanceId, myStep }: { instanceId: string; myStep: string }) {
  const inst = useLoad(() => loadInstance(instanceId), [instanceId]);
  if (!inst.data) return null;
  const steps = liveSteps(inst.data);
  const at = steps.findIndex((s) => s.key === myStep);
  if (at < 0 || steps.length < 2) return null;
  const before = steps.slice(0, at).filter((s) => s.status === "approved").flatMap((s) => (s.people ?? []).map((p) => p.name));
  const next = steps.slice(at + 1).find((s) => s.status === "waiting");
  const parts = [`Approval ${at + 1} of ${steps.length}`, before.length ? `approved by ${before.join(", ")}` : null, next ? `next: ${names(next) || "decided when it starts"}` : "the last approval"];
  return <T v="small">{parts.filter(Boolean).join(" · ")}</T>;
}

/** Under one of the employee's requests: who it is waiting for (open requests only) and a button for the full list of approvers. */
export function RequestApprovers({ instanceId, status, label }: { instanceId: string | null | undefined; status: string; label: string }) {
  const [open, setOpen] = useState(false);
  const pending = status === "pending" || status === "in_progress";
  const inst = useLoad(() => (instanceId && pending ? loadInstance(instanceId) : Promise.resolve(null)), [instanceId, pending]);
  if (!instanceId) return null;
  const text = inst.data ? waitingText(inst.data) : null;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      {text ? <T v="small">{text}</T> : null}
      {/* icon only, as on the website (D293, D294); hold it to see "See approvers" */}
      <IconButton icon="people-outline" label={`See who approves ${label}`} tip="See approvers" onPress={() => setOpen(true)} />
      {open ? (
        <Sheet title={`Approvers: ${label}`} onClose={() => setOpen(false)}>
          <ApproverList instanceId={instanceId} data={inst.data} />
          <Button kind="primary" label="Close" onPress={() => setOpen(false)} />
        </Sheet>
      ) : null}
    </View>
  );
}
