import { useEffect, useId, useRef, useState } from "react";
import { request, type Notice } from "./api";
import { Icon } from "./icons";
import { noticeLook } from "./noticelook";
import { fmtDate, messageOf } from "./ui";

// The bell in the top bar: a count of unread notifications, and a panel with the latest ones that can be marked read in place.
// The full list stays at #/notifications. The count refreshes on every screen change and every minute; the panel closes on
// Escape, on a click outside it, and on a screen change.

type Feed = { notifications: Notice[]; unread: number };

export function NotificationBell({ routeKey }: { routeKey: string }) {
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const headingId = useId();

  async function load() {
    try {
      setFeed(await request<Feed>("GET", "/v1/notifications?limit=8"));
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }

  useEffect(() => {
    setOpen(false);
    void load();
    const t = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(t);
  }, [routeKey]);

  useEffect(() => {
    if (!open) return;
    void load();
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  async function mark(id: string) {
    try {
      await request("POST", `/v1/notifications/${id}/read`, {});
      await load();
    } catch (err) {
      setError(messageOf(err));
    }
  }
  async function markAll() {
    try {
      await request("POST", "/v1/notifications/read-all", {});
      await load();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const unread = feed?.unread ?? 0;
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <div className="nb" ref={box}>
      <button ref={btn} type="button" className="ib" aria-label={label} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <Icon name="bell" />
        {unread > 0 ? (
          <span className="nb-dot" aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <section id={panelId} className="nb-panel" aria-labelledby={headingId}>
          <div className="nb-head">
            <h2 id={headingId} className="h3">
              Notifications
            </h2>
            <span className="muted" role="status" aria-live="polite">
              {unread} unread
            </span>
            <button type="button" className="nb-link" onClick={markAll} disabled={unread === 0}>
              Mark all as read
            </button>
          </div>
          {error ? (
            <p className="nb-empty" role="alert">
              {error}
            </p>
          ) : null}
          {feed && feed.notifications.length === 0 ? <p className="nb-empty muted">You have no notifications.</p> : null}
          {!feed && !error ? <p className="nb-empty muted">Loading notifications…</p> : null}
          <ul className="nb-list">
            {feed?.notifications.map((x) => (
              <li key={x.id} className={`ntf-${noticeLook(x.title, x.body).tone} ${x.readAt ? "" : "unread"}`}>
                <span className={`ntf-ic ntf-ic-sm ntf-ic-${noticeLook(x.title, x.body).tone}`} aria-hidden="true">
                  <Icon name={noticeLook(x.title, x.body).icon} />
                </span>
                <div className="nb-t">
                  <strong>{x.title}</strong>
                  <span>{x.body}</span>
                  <span className="muted">{fmtDate(x.createdAt)}</span>
                </div>
                {x.readAt ? null : (
                  <button type="button" className="nb-link" onClick={() => mark(x.id)} aria-label={`Mark "${x.title}" as read`}>
                    Mark read
                  </button>
                )}
              </li>
            ))}
          </ul>
          <a className="nb-all" href="#/notifications" onClick={() => setOpen(false)}>
            See all notifications
          </a>
        </section>
      ) : null}
    </div>
  );
}
