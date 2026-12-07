import { useEffect, useState } from "react";
import { request, type Task } from "../api";
import { Icon } from "../icons";
import { Confirm } from "../kit";
import { messageOf, Status } from "../ui";

/**
 * "Approve all" (one button for the requests waiting on this person). It approves one by one through the same endpoint as a single
 * Approve, so the workflow engine still refuses anything this person may not decide; a request that is refused is counted and left
 * waiting. Nothing is declined in bulk, and no comment is added. Asks first because an approval is hard to take back.
 *
 * Give `tasks` (the inbox has them already) or `entityTypes` (the page loads this person's waiting tasks of those kinds itself).
 */
export function ApproveAll({ tasks, entityTypes, label = "Approve all", onDone }: { tasks?: Task[]; entityTypes?: string[]; label?: string; onDone?: () => void }) {
  const [own, setOwn] = useState<Task[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const kinds = entityTypes?.join(",") ?? "";

  useEffect(() => {
    if (tasks) return;
    let live = true;
    request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks")
      .then((r) => live && setOwn(r.tasks.filter((t) => !kinds || kinds.split(",").includes(t.entityType))))
      .catch(() => live && setOwn([]));
    return () => {
      live = false;
    };
  }, [tasks, kinds, tick]);

  const list = tasks ?? own;

  async function run() {
    setBusy(true);
    setError(null);
    let ok = 0;
    let refused = 0;
    let first: string | null = null;
    const seen = new Set<string>();
    for (const t of list) {
      if (seen.has(t.instanceId)) continue; // one decision per request
      seen.add(t.instanceId);
      try {
        await request("POST", `/v1/workflows/instances/${t.instanceId}/approve`, {});
        ok += 1;
      } catch (err) {
        refused += 1;
        first ??= messageOf(err);
      }
    }
    setBusy(false);
    setAsking(false);
    setDone(`${ok} approved${refused ? `; ${refused} left waiting (${first})` : "."}`);
    setTick((n) => n + 1);
    onDone?.();
  }

  return (
    <>
      {list.length > 0 ? (
        <button type="button" className="primary" onClick={() => { setDone(null); setAsking(true); }}>
          <Icon name="check" />
          {label} ({list.length})
        </button>
      ) : null}
      <Status message={done} />
      {asking ? (
        <Confirm title={`${label}?`} confirmLabel={`Approve ${list.length}`} busy={busy} error={error} onConfirm={() => void run()} onCancel={() => setAsking(false)}>
          <p>
            This approves {list.length} {list.length === 1 ? "request" : "requests"} waiting for you, without a comment. An approval cannot be taken back once the day has passed. To look at a request first, close this and use the approvals inbox.
          </p>
        </Confirm>
      ) : null}
    </>
  );
}
