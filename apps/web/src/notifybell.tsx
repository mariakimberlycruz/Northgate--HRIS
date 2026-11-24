import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { request, type Notice } from "./api";
import { Icon } from "./icons";
import { noticeLink, noticeLook } from "./noticelook";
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
  /** Clicking a notice (D301): mark it read, close the panel and open what it is about. A Ctrl/Cmd/middle click opens it in a new tab as usual. */
  async function openNotice(e: ReactMouseEvent<HTMLAnchorElement>, x: Notice, link: string) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      if (!x.readAt) void request("POST", `/v1/notifications/${x.id}/read`, {}).catch(() => undefined);
      return;
    }
    e.preventDefault();
    setOpen(false);
    if (!x.readAt) {
      try {
        await request("POST", `/v1/notifications/${x.id}/read`, {});
      } catch {
        /* still open it; the count catches up on the next refresh */
      }
    }
    if (window.location.hash === `#${link}`) void load();
    else window.location.hash = link;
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
            {feed?.notifications.map((x) => {
              const link = noticeLink(x);
              const text = (
                <>
                  <strong>{x.title}</strong>
                  <span>{x.body}</span>
                  <span className="muted">{fmtDate(x.createdAt)}</span>
                </>
              );
              return (
              <li
                key={x.id}
                className={`ntf-${noticeLook(x.title, x.body).tone} ${x.readAt ? "" : "unread"} ${link ? "nb-has-link" : ""}`}
                // the icon and the padding open it too (mouse only: keyboard users reach the link itself)
                onClick={(e) => {
                  if (link && !(e.target as HTMLElement).closest("a,button")) e.currentTarget.querySelector<HTMLAnchorElement>("a.nb-open")?.click();
                }}
              >
                <span className={`ntf-ic ntf-ic-sm ntf-ic-${noticeLook(x.title, x.body).tone}`} aria-hidden="true">
                  <Icon name={noticeLook(x.title, x.body).icon} />
                </span>
                {link ? (
                  <a className="nb-t nb-open" href={`#${link}`} onClick={(e) => void openNotice(e, x, link)}>
                    {text}
                  </a>
                ) : (
                  <div className="nb-t">{text}</div>
                )}
                {x.readAt ? null : (
                  <button type="button" className="nb-link" onClick={() => mark(x.id)} aria-label={`Mark "${x.title}" as read`}>
                    Mark read
                  </button>
                )}
              </li>
              );
            })}
          </ul>
          <a className="nb-all" href="#/notifications" onClick={() => setOpen(false)}>
            See all notifications
          </a>
        </section>
      ) : null}
    </div>
  );
}
