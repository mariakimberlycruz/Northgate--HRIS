import { useEffect, useMemo, useState } from "react";
import type { Me } from "./api";
import { AskPanel, myRoles } from "./help";
import { Icon } from "./icons";
import { loadLang, STRINGS } from "./help-i18n";

/**
 * The floating assistant (D352): a round button at the bottom right of every signed-in screen that opens the same quick-answer chat as the Help
 * screen. It answers from the manual and from the person's OWN records (requests, leave balance, attendance, details, shared birthdays).
 * Other people's data is never shown; the server decides that, not this screen. The conversation stays while the person moves between screens.
 */
export function HelpFloat({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false); // the chat is built the first time it opens, then kept so the conversation survives a screen change
  const lang = useMemo(loadLang, [open]);
  const t = STRINGS[lang];
  const mine = useMemo(() => myRoles(me), [me]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const toggle = () => { setUsed(true); setOpen((v) => !v); };
  return (
    <div className="hf">
      {used ? (
        <section className="hf-panel" role="dialog" aria-label={t.floatTitle} hidden={!open}>
          <div className="hf-head">
            <strong>{t.floatTitle}</strong>
            <a href="#/help" className="hf-full" onClick={() => setOpen(false)}>{t.floatFull}</a>
            <button type="button" className="ib" onClick={() => setOpen(false)} aria-label={t.floatClose} title={t.floatClose}>
              <Icon name="x" />
            </button>
          </div>
          <AskPanel mine={mine} lang={lang} t={t} />
        </section>
      ) : null}
      <button type="button" className="hf-btn" onClick={toggle} aria-expanded={open} aria-label={open ? t.floatClose : t.floatOpen} title={open ? t.floatClose : t.floatOpen}>
        <Icon name={open ? "x" : "chat"} />
      </button>
    </div>
  );
}
