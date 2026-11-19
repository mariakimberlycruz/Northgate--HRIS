import { useEffect, useState } from "react";
import { request, type Announcement } from "./api";
import { Icon } from "./icons";
import { posterText } from "./staff/admin-settings";
import { fmtDate } from "./ui";

// The newest announcement, on top of every screen until the person dismisses it (decision D199), so a notice from HR is the first thing
// people see wherever they are. "Dismissed" is remembered in this browser only (a convenience, not a record): the announcement itself
// stays on Home and in Notifications, and it was e-mailed (D198). Checked again every five minutes and on each screen change.

const KEY = "ng.ann.dismissed";
export const readDismissed = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
export const saveDismissed = (ids: string[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    /* private window or blocked storage: it simply shows again next time */
  }
};

export function AnnouncementBar({ route }: { route: string }) {
  const [items, setItems] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () => request<{ items: Announcement[] }>("GET", "/v1/announcements").then((r) => live && setItems(r.items)).catch(() => undefined);
    load();
    const t = window.setInterval(load, 5 * 60_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [route]);

  // birthday greetings are not in the bar: they pop up as a toast at the bottom instead (BirthdayToasts, D217)
  const waiting = items.filter((a) => a.kind !== "birthday" && !dismissed.includes(a.id));
  const a = waiting[0];
  if (!a) return null;
  const by = posterText(a.postedBy);
  const dismiss = () => {
    const next = [...dismissed, a.id];
    setDismissed(next);
    saveDismissed(next);
    setOpen(false);
  };
  return (
    <section className="ann-bar" role="region" aria-label="Announcement">
      <span className="ann-bar-ic" aria-hidden="true">
        <Icon name="bell" />
      </span>
      <div className="ann-bar-text">
        <p className="ann-bar-title">
          <strong>{a.title}</strong>
          <span className="ann-bar-meta">
            {by ? ` · ${by}` : ""} · {fmtDate(a.publishAt)}
          </span>
        </p>
        {open ? <p className="ann-bar-body">{a.body}</p> : null}
      </div>
      <div className="ann-bar-actions">
        <button type="button" className="small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide" : "Read"}
        </button>
        {waiting.length > 1 ? (
          <a className="button small" href="#/notifications">
            +{waiting.length - 1} more
          </a>
        ) : null}
        <button type="button" className="small" onClick={dismiss} aria-label={`Dismiss the announcement: ${a.title}`}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
