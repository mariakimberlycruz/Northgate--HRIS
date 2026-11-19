import { useEffect, useState } from "react";
import { request, type Announcement } from "./api";
import { readDismissed, saveDismissed } from "./announcebar";

// Birthday greetings (D209): a birthday announcement is posted by the system for someone who opted in, and is drawn festive: confetti
// falling, a cake that bounces and a soft shimmer. Decoration only (hidden from screen readers), classes only (the CSP forbids inline
// styles), and still for people who ask for reduced motion (styles.css).

export const isBirthday = (a: Pick<Announcement, "kind">): boolean => a.kind === "birthday";

/** The confetti and cake laid over a birthday card. The card itself carries the words. */
export function BirthdayBurst() {
  return (
    <span className="bday-burst" aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => (
        <i key={i} className={`bday-cf bday-cf-${i + 1}`} />
      ))}
      <span className="bday-cake">🎂</span>
    </span>
  );
}

// A birthday greeting pops up as a toast at the bottom of every screen, with an x to close it (D217); closed is remembered in this
// browser like a dismissed announcement. It is still on Home and in Notifications. The birthday person's own screen also gets
// fireworks for a few seconds. Checked again every five minutes and on each screen change.

const FIREWORKS_MS = 12_000;

export function BirthdayToasts({ route }: { route: string }) {
  const [items, setItems] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [fireworks, setFireworks] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () =>
      request<{ items: Announcement[] }>("GET", "/v1/announcements")
        .then((r) => live && setItems(r.items.filter(isBirthday)))
        .catch(() => undefined);
    load();
    const t = window.setInterval(load, 5 * 60_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [route]);

  const shown = items.filter((a) => !dismissed.includes(a.id)).slice(0, 3);
  const mine = shown.some((a) => a.forMe);
  // fireworks once per page load while the person's own greeting is up, then they stop on their own
  useEffect(() => {
    if (!mine) return;
    setFireworks(true);
    const t = window.setTimeout(() => setFireworks(false), FIREWORKS_MS);
    return () => window.clearTimeout(t);
  }, [mine]);

  if (shown.length === 0) return null;
  const close = (id: string) => {
    const next = [...dismissed, id];
    setDismissed(next);
    saveDismissed(next);
  };
  return (
    <>
      {fireworks && mine ? <Fireworks /> : null}
      <div className="bday-toasts">
        {shown.map((a) => (
          <section key={a.id} className={`bday-toast${a.forMe ? " bday-toast-mine" : ""}`} role="region" aria-label="Birthday greeting">
            <BirthdayBurst />
            <span className="bday-toast-ic" aria-hidden="true">
              🎉
            </span>
            <div className="bday-toast-text">
              <p className="bday-toast-title">
                <strong>{a.title}</strong>
              </p>
              <p className="bday-toast-body">{a.forMe ? "From all of us: have a wonderful day!" : a.body}</p>
            </div>
            <button type="button" className="bday-toast-x" onClick={() => close(a.id)} aria-label={`Close the birthday greeting: ${a.title}`}>
              ×
            </button>
          </section>
        ))}
      </div>
    </>
  );
}

/** Fireworks and a gift over the whole screen: decoration only, never in the way of a click, hidden from screen readers and for reduced motion. */
export function Fireworks() {
  return (
    <div className="fw" aria-hidden="true">
      {/* a gift that pops up in the middle of the screen with the fireworks, then fades (D218) */}
      <span className="fw-gift">🎁</span>
      {Array.from({ length: 6 }, (_, b) => (
        <span key={b} className={`fw-b fw-b${b + 1}`}>
          {Array.from({ length: 12 }, (_, i) => (
            <i key={i} className="fw-s" />
          ))}
        </span>
      ))}
    </div>
  );
}
