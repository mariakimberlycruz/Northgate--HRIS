import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ApiError } from "./api";
import { InfoTip } from "./staff/infotip";

// Small, accessible building blocks shared by the screens. Every status message goes through <Status> (a polite live region) or
// <ErrorNote> (an alert), every input has a visible label, and every page heading takes focus when the page changes.

export const fmtDate = (iso: string): string => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
};
export const fmtRange = (a: string, b: string): string => (a === b ? fmtDate(a) : `${fmtDate(a)} to ${fmtDate(b)}`);
export const todayIso = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
export const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "Something went wrong. Please try again.");

export function PageHeading({ children, info, infoLabel }: { children: ReactNode; info?: ReactNode; infoLabel?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const h = (
    <h1 ref={ref} tabIndex={-1}>
      {children}
    </h1>
  );
  if (info === undefined || info === null) return h;
  // the screen's explanation sits behind an "i" beside the title (D234), so the screen itself shows the work
  return (
    <div className="title-info">
      {h}
      <InfoTip label={infoLabel ?? `About ${typeof children === "string" ? children : "this screen"}`}>{info}</InfoTip>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="note note-error">
      {error}
    </p>
  ) : null;
}
export function Status({ message }: { message: string | null }) {
  // always rendered, so a screen reader hears the text when it appears
  return (
    <div role="status" aria-live="polite" className={message ? "note note-ok" : "sr-only"}>
      {message ?? ""}
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (p: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode }) {
  const id = useId();
  const described = [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(described ? { "aria-describedby": described } : {}), ...(error ? { "aria-invalid": true } : {}) })}
      {hint ? (
        <span id={`${id}-hint`} className="hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-err`} className="field-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Card({ title, children, headingLevel = 2, info }: { title: string; children: ReactNode; headingLevel?: 2 | 3; info?: ReactNode }) {
  const id = useId();
  const H = `h${headingLevel}` as "h2" | "h3";
  return (
    <section className="card" aria-labelledby={id}>
      <H id={id}>{title}</H>
      {/* the card's explanation sits behind an "i" at its top right (D234) */}
      {info === undefined || info === null ? null : (
        <InfoTip label={`About ${title}`} className="card-info">
          {info}
        </InfoTip>
      )}
      {children}
    </section>
  );
}

/** Rows shown before a table offers its filter: a short list needs none. */
const FILTER_MIN_ROWS = 4;
/** A column gets a drop-down filter when its cells hold a few short repeated values (a status, a type, a department). */
const PICK_MAX_VALUES = 8;
const PICK_MAX_LEN = 40;
const PICK_MAX_COLUMNS = 3;

interface TableScan {
  rows: number;
  picks: Array<{ col: number; label: string; values: string[] }>;
  key: string;
}
const cellText = (c: Element | undefined) => (c?.textContent ?? "").replace(/\s+/g, " ").trim();
/** Data rows only: an empty-state row ("No requests yet.") is one cell spanning the table and is never filtered. */
const dataRows = (table: HTMLTableElement) =>
  [...table.querySelectorAll(":scope > tbody > tr")].filter((tr) => !(tr.children.length === 1 && Number((tr.children[0] as HTMLTableCellElement).colSpan) > 1)) as HTMLTableRowElement[];

function scanTable(table: HTMLTableElement): TableScan {
  const rows = dataRows(table);
  const heads = [...table.querySelectorAll(":scope > thead > tr:last-child > th")].map((th) => cellText(th));
  const picks: TableScan["picks"] = [];
  heads.forEach((label, col) => {
    if (!label || /^actions?$/i.test(label) || picks.length >= PICK_MAX_COLUMNS) return;
    const values = new Set<string>();
    for (const tr of rows) {
      const t = cellText(tr.children[col]);
      if (t.length > PICK_MAX_LEN) return;
      if (t) values.add(t);
    }
    if (values.size >= 2 && values.size <= PICK_MAX_VALUES && values.size < rows.length) picks.push({ col, label, values: [...values].sort() });
  });
  return { rows: rows.length, picks, key: `${rows.length}|${picks.map((p) => `${p.col}:${p.values.join("\u0001")}`).join("\u0002")}` };
}

/**
 * A wide table that scrolls sideways on a phone without breaking the page, and can be reached and scrolled by keyboard. A table with
 * more than a few rows also gets a filter: a search over every column, a drop-down for each column of a few repeated values (Status,
 * Type, Department…), and a count of the rows shown. It filters what is on screen only; it never changes what was loaded.
 */
/**
 * A table with a search box and column pickers once it has a few rows. `limit` (D221) shows only the first rows on dashboards with a
 * "Show all n rows" button, so a long list does not take over the page; a filter always searches and shows every row.
 */
export function DataTable({ caption, children, filter = true, limit }: { caption: string; children: ReactNode; filter?: boolean; limit?: number }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [scan, setScan] = useState<TableScan>({ rows: 0, picks: [], key: "" });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [shown, setShown] = useState(0);
  const [all, setAll] = useState(false);
  const id = useId();

  // Read the rows after each render and whenever the table's rows change (a reload, a new page of data).
  useEffect(() => {
    const table = tableRef.current;
    if (!table || !filter) return;
    const read = () => setScan((s) => {
      const n = scanTable(table);
      return n.key === s.key ? s : n;
    });
    read();
    const mo = new MutationObserver(read);
    mo.observe(table, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [filter]);

  // Hide the rows that do not match. Runs after every render, so rows React re-creates are filtered too.
  useEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const q = query.trim().toLowerCase();
    const filtering = q !== "" || Object.values(picked).some(Boolean);
    let n = 0;
    for (const tr of dataRows(table)) {
      const match =
        !filter ||
        ((!q || cellText(tr).toLowerCase().includes(q)) && Object.entries(picked).every(([col, v]) => !v || cellText(tr.children[Number(col)]) === v));
      const ok = match && (filtering || all || !limit || n < limit);
      if (tr.hidden === ok) tr.hidden = !ok;
      if (match) n += 1;
    }
    setShown(n);
  });

  const active = query.trim() !== "" || Object.values(picked).some(Boolean);
  const showBar = filter && (scan.rows >= FILTER_MIN_ROWS || active);
  return (
    <>
      {showBar ? (
        <div className="table-filter" role="search" aria-label={`Filter: ${caption}`}>
          <div className="field">
            <label htmlFor={`${id}-q`}>Search</label>
            <input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type to filter rows" />
          </div>
          {scan.picks.map((p) => (
            <div className="field" key={p.col}>
              <label htmlFor={`${id}-c${p.col}`}>{p.label}</label>
              <select id={`${id}-c${p.col}`} value={picked[p.col] ?? ""} onChange={(e) => setPicked((s) => ({ ...s, [p.col]: e.target.value }))}>
                <option value="">All</option>
                {p.values.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <p className="table-filter-count muted sm" role="status">
            {active ? `Showing ${shown} of ${scan.rows}` : `${scan.rows} rows`}
          </p>
          {active ? (
            <button type="button" className="small" onClick={() => { setQuery(""); setPicked({}); }}>
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
        <table ref={tableRef}>
          <caption className="sr-only">{caption}</caption>
          {children}
        </table>
      </div>
      {showBar && active && shown === 0 ? <p className="muted">No rows match the filter.</p> : null}
      {limit && !active && shown > limit ? (
        <div className="table-more">
          <button type="button" className="small" aria-expanded={all} onClick={() => setAll((x) => !x)}>
            {all ? "Show fewer rows" : `Show all ${shown} rows`}
          </button>
        </div>
      ) : null}
    </>
  );
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}
/** Loads something once (and again on reload()). A failure becomes a message, never a blank screen. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const run = useCallback(fn, deps);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    run().then(
      (data) => live && setState({ data, error: null, loading: false }),
      (e: unknown) => live && setState({ data: null, error: messageOf(e), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [run, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

export function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="muted">
      Loading {what}…
    </p>
  );
}
