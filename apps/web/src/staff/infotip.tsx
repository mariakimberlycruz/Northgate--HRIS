import { useEffect, useRef, type ReactNode } from "react";

/**
 * A small "i" button that opens a panel of help (D234): long explanations stay one press away instead of filling the page. Built on
 * <details>, so it works by keyboard and screen reader without script; Escape or a press anywhere else closes it.
 */
export function InfoTip({ label, text, children, className = "" }: { label: string; text?: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) {
        d.open = false;
        if (e instanceof KeyboardEvent) d.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className={`info-tip ${className}`.trim()}>
      <summary aria-label={label} title={label}>
        <span className="info-i" aria-hidden="true">
          i
        </span>
        {text ? <span className="info-t">{text}</span> : null}
      </summary>
      <div className="info-pop" role="note" aria-label={label}>
        {children}
      </div>
    </details>
  );
}
