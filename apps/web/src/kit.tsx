import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Field, messageOf } from "./ui";
import { Icon } from "./icons";

// Building blocks for the staff screens (HR, payroll, administration), on top of ui.tsx. Same rules: every control has a visible name,
// messages go through live regions, focus is managed on dialogs, and nothing here knows about a particular screen.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog: named by its title, traps Tab inside, closes on Escape, puts focus on its first control (or the dialog itself), and
 * gives focus back to what opened it. Not a native <dialog>: showModal() is not available everywhere the app must run (and jsdom).
 */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea') ?? box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    return () => opener?.focus?.();
  }, []);
  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const firstEl = items[0]!;
    const lastEl = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === firstEl) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  }
  return (
    <div className="backdrop">
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} onKeyDown={onKey}>
        <h2 id={id}>{title}</h2>
        {children}
        {/* the close icon sits at the top right but comes last in Tab order, so focus still starts on the first field (D292) */}
        <button type="button" className="ib dialog-x" onClick={onClose} title="Close">
          <Icon name="x" />
          <span className="sr-only">Close</span>
        </button>
      </div>
    </div>
  );
}

/** A yes/no question before something that is hard to undo. */
export function Confirm({ title, children, confirmLabel, busy, error, onConfirm, onCancel }: { title: string; children: ReactNode; confirmLabel: string; busy?: boolean; error?: string | null; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog title={title} onClose={onCancel}>
      {children}
      {error ? (
        <p role="alert" className="note note-error">
          {error}
        </p>
      ) : null}
      <div className="row">
        <button type="button" className="primary" onClick={onConfirm} disabled={busy}>
          {busy ? "Working…" : confirmLabel}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/** Previous and next, with where the person is in the list. */
export function Pager({ total, limit, offset, onOffset }: { total: number; limit: number; offset: number; onOffset: (n: number) => void }) {
  if (total <= limit && offset === 0) return <p className="muted">{total === 1 ? "1 result" : `${total} results`}</p>;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + limit);
  return (
    <nav aria-label="Pages" className="row pager">
      <button type="button" onClick={() => onOffset(Math.max(0, offset - limit))} disabled={offset === 0}>
        Previous
      </button>
      <span aria-live="polite">
        {from} to {to} of {total}
      </span>
      <button type="button" onClick={() => onOffset(offset + limit)} disabled={offset + limit >= total}>
        Next
      </button>
    </nav>
  );
}

/** A band across the page for something the person must not miss. role="status" is polite; use `alert` only for a failure. */
export function Banner({ tone = "warn", children }: { tone?: "warn" | "info"; children: ReactNode }) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      {children}
    </div>
  );
}

/** Links to the parts of one thing (an employee's sections, a run's views). The current one is marked for assistive technology. */
export function SubNav({ label, items, current }: { label: string; items: Array<{ href: string; label: string; key: string }>; current: string }) {
  return (
    <nav aria-label={label} className="subnav">
      <ul>
        {items.map((i) => (
          <li key={i.key}>
            <a href={i.href} aria-current={i.key === current ? "page" : undefined}>
              {i.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** A select with a visible label. `options` is value and text; an empty first option is "none". */
export function SelectField({ label, value, onChange, options, empty, hint, error, required }: { label: string; value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }>; empty?: string; hint?: string; error?: string | null; required?: boolean }) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} {...(error !== undefined ? { error } : {})}>
      {(p) => (
        <select {...p} value={value} onChange={(e) => onChange(e.target.value)} required={required}>
          {empty !== undefined ? <option value="">{empty}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function TextField({ label, value, onChange, type = "text", hint, error, required, autoComplete, inputMode, maxLength }: { label: string; value: string; onChange: (v: string) => void; type?: string; hint?: string; error?: string | null; required?: boolean; autoComplete?: string; inputMode?: "numeric" | "decimal" | "text"; maxLength?: number }) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} {...(error !== undefined ? { error } : {})}>
      {(p) => <input {...p} type={type} value={value} onChange={(e) => onChange(e.target.value)} required={required} {...(autoComplete ? { autoComplete } : {})} {...(inputMode ? { inputMode } : {})} {...(maxLength ? { maxLength } : {})} />}
    </Field>
  );
}

/**
 * Runs an action with a busy flag, shows its failure in an alert, and calls `then` on success. Screens use it for every write so a
 * failure is always a message, never a blank screen, and double submits are ignored.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  async function run<T>(fn: () => Promise<T>, message?: string): Promise<T | undefined> {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (message) setDone(message);
      return r;
    } catch (e) {
      setError(messageOf(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, done, run, clear: () => { setError(null); setDone(null); } };
}

/** A form that stops the browser's own submit and ignores a second press while it works. */
export function Form({ onSubmit, children, label }: { onSubmit: () => void | Promise<void>; children: ReactNode; label: string }) {
  return (
    <form
      aria-label={label}
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      {children}
    </form>
  );
}

/** Whole pesos for display from an exact decimal string; the figure itself is never turned into a floating-point number for arithmetic. */
export const peso = (v: string | null | undefined): string => {
  if (v === null || v === undefined || v === "") return "";
  const neg = v.startsWith("-");
  const [whole = "0", frac = ""] = (neg ? v.slice(1) : v).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}.${(frac + "00").slice(0, 2)}`;
};

/** Words that do not read right when only capitalised (D338: the OJT employment type). */
const LABEL_WORDS: Record<string, string> = { ojt: "OJT (on-the-job trainee)" };
export const statusLabel = (s: string): string => LABEL_WORDS[s] ?? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const TONES: Record<string, "ok" | "warn" | "err" | "info" | "muted"> = {
  approved: "ok", active: "ok", paid: "ok", posted: "ok", locked: "ok", present: "ok", published: "ok", verified: "ok", completed: "ok", sent: "ok", delivered: "ok", done: "ok", succeeded: "ok", applied: "ok", deducted: "ok",
  pending: "warn", requested: "warn", draft: "warn", computed: "warn", reviewed: "warn", incomplete: "warn", in_progress: "warn", invited: "warn", scheduled: "warn", retrying: "warn", queued: "warn", running: "warn", unverified: "warn", open: "warn",
  rejected: "err", denied: "err", failed: "err", absent: "err", voided: "err", suspended: "err", error: "err", expired: "err", dead: "err", disabled: "err", separated: "err", breached: "err", overdue: "err",
  leave: "info", on_leave: "info", holiday: "info", restday: "info", computing: "info",
  cancelled: "muted", revoked: "muted", inactive: "muted", archived: "muted", superseded: "muted", skipped: "muted", excluded: "muted", withdrawn: "muted",
};
/** A status as a coloured pill (green done, amber waiting, red refused or failed, blue leave, grey cancelled). The words are statusLabel's. */
export function StatusPill({ status }: { status: string }) {
  return <span className={`pill pill-${TONES[status] ?? "muted"}`}>{statusLabel(status)}</span>;
}

/** Splits a hash route like /people/abc/employment into its parts and reads ?key=value pairs. */
export function parseHash(): { path: string; query: URLSearchParams } {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path = "/", q = ""] = raw.split("?");
  return { path: path || "/", query: new URLSearchParams(q) };
}

/**
 * The one "add something" button (D302): a blue "+" whose name ("Add holiday") is its screen-reader label and its tooltip. It sits at the
 * top right of the card or page it adds to. Buttons that submit a form ("Add pay group" inside the dialog) stay as text.
 */
export function AddButton({ label, onClick, disabled, href }: { label: string; onClick?: () => void; disabled?: boolean; href?: string }) {
  if (href) {
    return (
      <a className="ia ia-add" href={href} aria-label={label} data-tip={label}>
        <Icon name="plus" />
      </a>
    );
  }
  return (
    <button type="button" className="ia ia-add" aria-label={label} data-tip={label} onClick={onClick} disabled={disabled}>
      <Icon name="plus" />
    </button>
  );
}

/**
 * A row action as an icon-only button (D287): edit, remove, cancel, download… The words stay as its accessible name and as a tooltip
 * (`tip`, short, or the label itself) shown on hover and on keyboard focus, so a screen reader, a test and a person who hovers all get the same label. Use text buttons
 * for a screen's main action and for anything unusual; use this for the well-known actions repeated on every row.
 */
export function IconAction({ icon, label, tip, onClick, danger, disabled, type = "button" }: { icon: string; label: string; tip?: string; onClick?: () => void; danger?: boolean; disabled?: boolean; type?: "button" | "submit" }) {
  return (
    <button type={type} className={`ia${danger ? " ia-danger" : ""}`} aria-label={label} data-tip={tip ?? label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}
