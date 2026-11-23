import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { request } from "../api";
import { Dialog, Form, SelectField, TextField, useAction } from "../kit";
import { Card, ErrorNote, Field, Loading, todayIso, useLoad } from "../ui";
import { JOB_LEVELS, levelLabel, orgLabel, type JobLevel, type OrgItem, type OrgLists } from "./shared";
import { chartPng, saveBlob, type PngNode } from "./orgchart-png";

// THE ORG CHART (D202, D203, D204). A drawn tree of reporting lines under the company, on a nested list (a screen reader reads it as one; the
// lines are CSS only). It is flexible:
//   - zoom (buttons, Ctrl + wheel, Fit) and pan (drag the empty background), full screen;
//   - top-down or left-to-right, and colour by department with a legend;
//   - move people (for those who may manage employees): drag a box onto the new manager, or draw a line from a manager's connector dot to the
//     person who should report to them; several at once (Ctrl/Cmd + click, or "Select several"); a manager always brings their team along;
//   - on drop, "Ask first" opens the form (promotion / transfer / correction, new position, date, reason); "Save at once" records a correction
//     dated today straight away, with Undo for a while. "Move" on a box, and the connector dot by keyboard, do the same without dragging.
// Every move is an ordinary employment change (POST /v1/employees/:id/events): in the person's history and the audit log. No inline styles
// (the CSP forbids them): zoom levels are classes, the line drawn while connecting is SVG attributes.

export interface ChartPerson {
  employeeId: string;
  employeeNo: string;
  name: string;
  managerEmployeeId: string | null;
  departmentId: string | null;
  positionTitle: string | null;
  /** The position's level through its job grade (D249); absent from older servers. */
  level?: { grade: string; rank: number; category: JobLevel | null } | null;
}

/** "Supervisory · L3" on a box; the full words go to screen readers. */
const levelShort = (k: ChartPerson): string | null =>
  k.level ? [JOB_LEVELS.find((l) => l.value === k.level!.category)?.label, `L${k.level.rank}`].filter(Boolean).join(" · ") : null;

export const ZOOMS = [40, 50, 60, 70, 80, 90, 100, 110, 125, 150] as const;
type Zoom = (typeof ZOOMS)[number];
type Layout = "tb" | "lr";
type DropMode = "ask" | "quick";
interface Prefs {
  layout: Layout;
  color: boolean;
  /** what the colours mean when on (D254): department, or the position's level group */
  colorBy: "dept" | "level";
  drop: DropMode;
  zoom: Zoom;
}
const PREFS_KEY = "ng.orgchart";
const DEFAULT_PREFS: Prefs = { layout: "tb", color: true, colorBy: "dept", drop: "ask", zoom: 100 };
/** Level group colours (D254), the same as the level dots; for the PNG too. "none" is a person whose position has no level. */
const LEVEL_HEX: Record<JobLevel | "none", string> = { rank_and_file: "#64748b", supervisory: "#2563eb", managerial: "#d97706", executive: "#9333ea", none: "#cbd5e1" };
const levelKey = (k: ChartPerson): JobLevel | "none" => k.level?.category ?? "none";
const DEPT_COLORS = 8;
/** The .oc-d0 … .oc-d7 colours in styles.css, for the PNG (a canvas cannot read the classes). Keep the two in step. */
const DEPT_HEX = ["#2563eb", "#16a34a", "#d97706", "#9333ea", "#db2777", "#0891b2", "#dc2626", "#4d7c0f"] as const;
const QUICK_REASON = "Reporting line changed on the org chart";

/** Per-viewer conveniences only (layout, colour, drop mode, zoom); the chart works the same without them. */
function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    return {
      layout: p.layout === "lr" ? "lr" : "tb",
      color: p.color !== false,
      colorBy: p.colorBy === "level" ? "level" : "dept",
      drop: p.drop === "quick" ? "quick" : "ask",
      zoom: (ZOOMS as readonly number[]).includes(Number(p.zoom)) ? (Number(p.zoom) as Zoom) : 100,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}
function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private window or blocked storage: the choice lasts for this visit */
  }
}

const deptName = (d: OrgItem): string => d.name ?? d.title ?? d.code;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).slice(0, 2).join("");
const stepZoom = (z: Zoom, dir: 1 | -1): Zoom => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + dir))]!;

interface Undo {
  to: string | null;
  done: Array<{ id: string; name: string; prev: string | null }>;
}

/** `title` and `rootLabel` let My team reuse the chart: the server already limits it to the people the viewer may see (D210). */
export function ChartCard({ org, canMove, title = "Org chart", rootLabel, teamOnly = false }: { org: OrgLists | null; canMove: boolean; title?: string; rootLabel?: string; teamOnly?: boolean }) {
  // teamOnly: the viewer and their reporting line only (D248), for My team even when HR may see everyone
  const chart = useLoad(() => request<{ people: ChartPerson[] }>("GET", `/v1/org/chart${teamOnly ? "?team=mine" : ""}`), [teamOnly]);
  // a phone starts on the list: a wide chart does not fit a narrow screen (D291); the chart is one press away
  const [view, setView] = useState<"chart" | "list">(() => (typeof window !== "undefined" && window.matchMedia?.("(max-width: 40rem)").matches ? "list" : "chart"));
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = (patch: Partial<Prefs>) => setPrefsState((p) => { const n = { ...p, ...patch }; savePrefs(n); return n; });
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ ids: string[]; to: string | null | undefined } | null>(null);
  // a person and their manager changing places (D247)
  const [swapping, setSwapping] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [line, setLine] = useState<{ from: string; x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const quick = useAction();
  const png = useAction();
  const scroller = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const connecting = useRef(false);
  const pan = useRef<{ x: number; y: number; left: number; top: number; id: number } | null>(null);
  const [panning, setPanning] = useState(false);

  const people = chart.data?.people ?? [];
  const byId = new Map(people.map((p) => [p.employeeId, p]));
  const byManager = new Map<string | null, ChartPerson[]>();
  for (const p of people) {
    const key = p.managerEmployeeId && byId.has(p.managerEmployeeId) ? p.managerEmployeeId : null;
    byManager.set(key, [...(byManager.get(key) ?? []), p]);
  }
  // people with a team first, then by name, so the managers' branches sit together and the people without a manager follow them
  for (const list of byManager.values()) list.sort((a, b) => Number(byManager.has(b.employeeId)) - Number(byManager.has(a.employeeId)) || a.name.localeCompare(b.name));
  const departments = org?.departments ?? [];
  const deptOf = (k: ChartPerson) => departments.find((d) => d.id === k.departmentId);
  const deptClass = (k: ChartPerson) => {
    const i = departments.findIndex((d) => d.id === k.departmentId);
    if (prefs.color && prefs.colorBy === "level") return ` oc-lvc-${levelKey(k)}`;
    return prefs.color && i >= 0 ? ` oc-d${i % DEPT_COLORS}` : "";
  };
  const managerOf = (id: string): string | null => {
    const m = byId.get(id)?.managerEmployeeId ?? null;
    return m && byId.has(m) ? m : null;
  };
  /** Everyone under `id`, at any depth: none of them can become the manager of `id`. */
  const under = (id: string): Set<string> => {
    const out = new Set<string>();
    const walk = (x: string) => {
      for (const k of byManager.get(x) ?? []) if (!out.has(k.employeeId)) { out.add(k.employeeId); walk(k.employeeId); }
    };
    walk(id);
    return out;
  };
  const kidsOf = (parent: string | null, seen: Set<string>) => (byManager.get(parent) ?? []).filter((k) => !seen.has(k.employeeId));
  const teamSize = (id: string) => under(id).size;
  /** May these people be put under `target` (null: the company)? Not under themselves or their own people, and someone must actually move. */
  const canPlace = (ids: string[], target: string | null) =>
    ids.length > 0 && ids.every((id) => id !== target && (target === null || !under(id).has(target))) && ids.some((id) => managerOf(id) !== target);

  // ---- moving: ask first (the form), or save at once with Undo ----
  const place = (ids: string[], target: string | null) => {
    if (!canPlace(ids, target)) return;
    if (prefs.drop === "ask") setMoving({ ids, to: target });
    else void quickMove(ids, target);
  };
  async function quickMove(ids: string[], target: string | null) {
    const done: Undo["done"] = [];
    await quick.run(async () => {
      for (const id of ids) {
        if (managerOf(id) === target) continue;
        await request("POST", `/v1/employees/${id}/events`, { eventType: "correction", effectiveFrom: todayIso(), reason: QUICK_REASON, managerEmployeeId: target });
        done.push({ id, name: byId.get(id)?.name ?? "someone", prev: managerOf(id) });
      }
      return true;
    });
    if (done.length > 0) setUndo({ to: target, done });
    setSelected(new Set());
    chart.reload();
  }
  async function undoMove() {
    if (!undo) return;
    const u = undo;
    setUndo(null);
    await quick.run(async () => {
      for (const d of u.done) await request("POST", `/v1/employees/${d.id}/events`, { eventType: "correction", effectiveFrom: todayIso(), reason: `Undo: ${QUICK_REASON.toLowerCase()}`, managerEmployeeId: d.prev });
      return true;
    });
    chart.reload();
  }
  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 15_000);
    return () => window.clearTimeout(t);
  }, [undo]);

  // ---- drag a box (or the selected boxes) onto a new manager ----
  const dropProps = (target: string | null) =>
    canMove
      ? {
          onDragOver: (e: DragEvent) => {
            if (!dragging || !canPlace(dragging, target)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(target ?? "top");
          },
          onDragLeave: () => setOver((o) => (o === (target ?? "top") ? null : o)),
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            const ids = dragging;
            setOver(null);
            setDragging(null);
            if (ids) place(ids, target);
          },
        }
      : {};
  const toggleSelect = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // ---- draw a line from a manager's connector dot to the person who should report to them ----
  const latest = useRef({ line, place, canPlace });
  latest.current = { line, place, canPlace };
  const targetAt = (x: number, y: number): string | null | undefined => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-oc-id]");
    if (!el) return undefined;
    return el.dataset["ocId"] === "top" ? null : el.dataset["ocId"] ?? undefined;
  };
  function startLine(e: RPointerEvent<HTMLButtonElement>, from: string) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    connecting.current = true;
    const r = e.currentTarget.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    setLine({ from, x1: x, y1: y, x2: x, y2: y });
  }
  useEffect(() => {
    if (!line) return;
    const move = (e: PointerEvent) => {
      setLine((l) => (l ? { ...l, x2: e.clientX, y2: e.clientY } : l));
      const t = targetAt(e.clientX, e.clientY);
      const from = latest.current.line?.from;
      setOver(t && from && latest.current.canPlace([t], from) ? `line:${t}` : null);
    };
    const up = (e: PointerEvent) => {
      const l = latest.current.line;
      connecting.current = false;
      setLine(null);
      setOver(null);
      if (!l) return;
      if (Math.hypot(e.clientX - l.x1, e.clientY - l.y1) < 6) { setPicking(l.from); return; } // a click, not a line: choose from a list
      const t = targetAt(e.clientX, e.clientY);
      if (t) latest.current.place([t], l.from); // t reports to the dot's owner
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [line !== null]); // only when a line starts or ends: the handlers read the latest state through `latest`

  // ---- zoom (Ctrl + wheel, buttons, Fit) and pan (drag the empty background) ----
  const zoomBy = useCallback((dir: 1 | -1) => setPrefsState((p) => { const n = { ...p, zoom: stepZoom(p.zoom, dir) }; savePrefs(n); return n; }), []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoomBy, view, chart.data]);
  function fit() {
    const el = scroller.current;
    const inner = canvas.current;
    if (!el || !inner) return;
    const scale = prefs.zoom / 100;
    const natW = inner.scrollWidth / scale;
    const natH = inner.scrollHeight / scale;
    const want = Math.min((el.clientWidth - 16) / natW, (el.clientHeight - 16) / natH) * 100;
    setPrefs({ zoom: [...ZOOMS].reverse().find((z) => z <= want) ?? ZOOMS[0] });
  }
  function fullScreen() {
    const el = shell.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void el.requestFullscreen?.();
  }
  const panStart = (e: RPointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el || e.button !== 0 || (e.target as HTMLElement).closest(".oc-node, button, a, input, label")) return;
    pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, id: e.pointerId };
    el.setPointerCapture?.(e.pointerId);
    setPanning(true);
  };
  const panMove = (e: RPointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    const p = pan.current;
    if (!el || !p) return;
    el.scrollLeft = p.left - (e.clientX - p.x);
    el.scrollTop = p.top - (e.clientY - p.y);
  };
  const panEnd = (e: RPointerEvent<HTMLDivElement>) => {
    if (!pan.current) return;
    scroller.current?.releasePointerCapture?.(pan.current.id ?? e.pointerId);
    pan.current = null;
    setPanning(false);
  };

  // ---- the list view (the reporting lines as an indented list) ----
  const list = (parent: string | null, seen: Set<string>, label?: string): ReactNode => {
    const kids = kidsOf(parent, seen);
    if (kids.length === 0) return null;
    return (
      <ul {...(label ? { "aria-label": label } : {})}>
        {kids.map((k) => (
          <li key={k.employeeId}>
            <a href={`#/people/${k.employeeId}`}>{k.name}</a>
            <span className="muted">
              {" "}
              · {k.positionTitle ?? "no position"}
              {k.level ? ` · ${levelLabel(k.level.category, k.level.rank)}` : ""}
              {deptOf(k) ? ` · ${deptName(deptOf(k)!)}` : ""}
            </span>
            {list(k.employeeId, new Set([...seen, k.employeeId]))}
          </li>
        ))}
      </ul>
    );
  };

  // ---- the drawn tree ----
  const tree = (parent: string | null, seen: Set<string>): ReactNode => {
    const kids = kidsOf(parent, seen);
    if (kids.length === 0) return null;
    return (
      <ul>
        {kids.map((k) => {
          const inner = new Set([...seen, k.employeeId]);
          const direct = kidsOf(k.employeeId, inner).length;
          const closed = folded.has(k.employeeId);
          const isSel = selected.has(k.employeeId);
          const cls = [
            "oc-node",
            deptClass(k).trim(),
            canMove ? "oc-movable" : "",
            dragging?.includes(k.employeeId) ? "oc-dragging" : "",
            over === k.employeeId || over === `line:${k.employeeId}` ? "oc-drop" : "",
            isSel ? "oc-selected" : "",
          ].filter(Boolean).join(" ");
          return (
            <li key={k.employeeId}>
              <div
                className={cls}
                data-oc-id={k.employeeId}
                draggable={canMove}
                onClick={canMove ? (e: RMouseEvent) => { if ((e.ctrlKey || e.metaKey) && !(e.target as HTMLElement).closest("a, button, input")) { e.preventDefault(); toggleSelect(k.employeeId); } } : undefined}
                onDragStart={canMove ? (e) => {
                  if (connecting.current) { e.preventDefault(); return; }
                  const ids = isSel ? [...selected] : [k.employeeId];
                  e.dataTransfer.setData("text/plain", ids.join(","));
                  e.dataTransfer.effectAllowed = "move";
                  setDragging(ids);
                } : undefined}
                onDragEnd={canMove ? () => { setDragging(null); setOver(null); } : undefined}
                {...dropProps(k.employeeId)}
              >
                {canMove && (selectMode || isSel) ? (
                  <input type="checkbox" className="oc-check" checked={isSel} onChange={() => toggleSelect(k.employeeId)} aria-label={`Select ${k.name}`} />
                ) : null}
                {canMove ? (
                  <span className="oc-acts">
                    {k.managerEmployeeId && byId.has(k.managerEmployeeId) ? (
                      <button type="button" className="oc-move oc-swap" onClick={() => setSwapping(k.employeeId)} aria-label={`Swap ${k.name} with their manager, ${byId.get(k.managerEmployeeId)!.name}`} title="Swap places with their manager">
                        Swap ↑
                      </button>
                    ) : null}
                    <button type="button" className="oc-move" onClick={() => setMoving({ ids: [k.employeeId], to: undefined })} aria-label={`Move ${k.name} to another manager or position`}>
                      Move
                    </button>
                  </span>
                ) : null}
                <span className="oc-avatar" aria-hidden="true">{initials(k.name)}</span>
                <a className="oc-name" href={`#/people/${k.employeeId}`} draggable={false}>{k.name}</a>
                <span className="oc-role">{k.positionTitle ?? "No position"}</span>
                {k.level ? (
                  <span className={`oc-level oc-lv-${k.level.category ?? "none"}`} title={`Job grade: ${k.level.grade}`}>
                    <span aria-hidden="true">{levelShort(k)}</span>
                    <span className="sr-only">{levelLabel(k.level.category, k.level.rank)}</span>
                  </span>
                ) : null}
                {deptOf(k) ? <span className="oc-dept">{deptName(deptOf(k)!)}</span> : null}
                {direct > 0 ? (
                  <button type="button" className="oc-fold" aria-expanded={!closed} onClick={() => setFolded((f) => { const n = new Set(f); if (n.has(k.employeeId)) n.delete(k.employeeId); else n.add(k.employeeId); return n; })} aria-label={`${closed ? "Show" : "Hide"} the ${teamSize(k.employeeId)} people under ${k.name}`}>
                    {closed ? `+${teamSize(k.employeeId)}` : "−"}
                  </button>
                ) : null}
                {canMove ? (
                  <button
                    type="button"
                    className="oc-link"
                    draggable={false}
                    onPointerDown={(e) => startLine(e, k.employeeId)}
                    onClick={(e) => { if (e.detail === 0) setPicking(k.employeeId); }}
                    aria-label={`Connect someone to report to ${k.name}`}
                    title="Drag a line to the person who should report here"
                  >
                    <span aria-hidden="true">+</span>
                  </button>
                ) : null}
              </div>
              {closed ? null : tree(k.employeeId, inner)}
            </li>
          );
        })}
      </ul>
    );
  };

  const company = rootLabel ?? (org?.companies.length === 1 ? (org.companies[0]!.name ?? "The company") : "The company");
  const teams = [...byManager.keys()].filter((k) => k !== null).length;
  const usedDepts = departments.map((d, i) => ({ d, i })).filter(({ d }) => people.some((p) => p.departmentId === d.id));
  // headcount per level group (D254), in seniority order, then the people whose position has no level
  const levelCounts = [...JOB_LEVELS.map((l) => ({ key: l.value as JobLevel | "none", label: l.label })), { key: "none" as const, label: "No level" }]
    .map((l) => ({ ...l, n: people.filter((p) => levelKey(p) === l.key).length }))
    .filter((l) => l.n > 0);
  const anyLevel = people.some((p) => p.level);

  // ---- download the chart as a PNG (what is on screen: folded branches, layout, colours) ----
  const toPng = (parent: string | null, seen: Set<string>): PngNode[] =>
    kidsOf(parent, seen).map((k) => {
      const inner = new Set([...seen, k.employeeId]);
      const closed = folded.has(k.employeeId);
      const i = departments.findIndex((d) => d.id === k.departmentId);
      return {
        name: k.name,
        role: [k.positionTitle ?? "No position", levelShort(k)].filter(Boolean).join(" · "),
        dept: deptOf(k) ? deptName(deptOf(k)!) : null,
        color: prefs.color && prefs.colorBy === "level" ? LEVEL_HEX[levelKey(k)] : prefs.color && i >= 0 ? DEPT_HEX[i % DEPT_COLORS]! : null,
        hidden: closed ? teamSize(k.employeeId) : 0,
        kids: closed ? [] : toPng(k.employeeId, inner),
      };
    });
  const downloadPng = () =>
    void png.run(async () => {
      const root: PngNode = { name: company, role: `${people.length} people`, dept: null, color: null, hidden: 0, kids: toPng(null, new Set()) };
      const blob = await chartPng(root, { layout: prefs.layout, title, subtitle: `${company} · ${people.length} people · as of ${todayIso()}` });
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "org-chart";
      saveBlob(blob, `${slug}-${todayIso()}.png`);
      return true;
    });
  return (
    <Card
      title={title}
      info={
        canMove ? (
          <ul>
            <li>
              Drag a box onto a new manager, or drag from the <b>+</b> dot under a manager to the person who should report to them.
            </li>
            <li>A manager brings their team along.</li>
            <li>Ctrl + click picks several people.</li>
            <li>Drag the empty space to move around; Ctrl + wheel zooms.</li>
          </ul>
        ) : undefined
      }
    >
      {chart.loading && !chart.data ? <Loading what="the org chart" /> : <ErrorNote error={chart.error} />}
      {chart.data ? (
        people.length === 0 ? (
          <p className="muted">No employees yet.</p>
        ) : (
          <div className="oc-shell" ref={shell}>
            <div className="oc-bar">
              <span className="muted">
                {people.length} people · {teams} with a team
              </span>
              <div className="seg" role="group" aria-label="Show the org chart as">
                <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart</button>
                <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
              </div>
              <button type="button" className="small" onClick={downloadPng} disabled={png.busy} aria-label="Download the org chart as a PNG picture">
                {png.busy ? "Making the picture…" : "Download PNG"}
              </button>
            </div>
            <ErrorNote error={png.error} />
            {view === "chart" ? (
              <>
                <div className="oc-tools" role="toolbar" aria-label="Org chart tools">
                  <div className="oc-tool-group" role="group" aria-label="Zoom">
                    <button type="button" className="small" onClick={() => zoomBy(-1)} disabled={prefs.zoom === ZOOMS[0]} aria-label="Zoom out">−</button>
                    <button type="button" className="small oc-zoom-val" onClick={() => setPrefs({ zoom: 100 })} aria-label={`Zoom ${prefs.zoom}%, press to reset to 100%`}>{prefs.zoom}%</button>
                    <button type="button" className="small" onClick={() => zoomBy(1)} disabled={prefs.zoom === ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">+</button>
                    <button type="button" className="small" onClick={fit}>Fit</button>
                    <button type="button" className="small" onClick={fullScreen}>Full screen</button>
                  </div>
                  <div className="seg" role="group" aria-label="Layout">
                    <button type="button" aria-pressed={prefs.layout === "tb"} onClick={() => setPrefs({ layout: "tb" })}>Top down</button>
                    <button type="button" aria-pressed={prefs.layout === "lr"} onClick={() => setPrefs({ layout: "lr" })}>Left to right</button>
                  </div>
                  <div className="seg" role="group" aria-label="Colour the boxes by">
                    <button type="button" aria-pressed={!prefs.color} onClick={() => setPrefs({ color: false })}>No colour</button>
                    <button type="button" aria-pressed={prefs.color && prefs.colorBy === "dept"} onClick={() => setPrefs({ color: true, colorBy: "dept" })}>By department</button>
                    <button type="button" aria-pressed={prefs.color && prefs.colorBy === "level"} onClick={() => setPrefs({ color: true, colorBy: "level" })}>By level</button>
                  </div>
                  {canMove ? (
                    <>
                      <div className="seg" role="group" aria-label="When a person is dropped on a new manager">
                        <button type="button" aria-pressed={prefs.drop === "ask"} onClick={() => setPrefs({ drop: "ask" })}>Ask first</button>
                        <button type="button" aria-pressed={prefs.drop === "quick"} onClick={() => setPrefs({ drop: "quick" })}>Save at once</button>
                      </div>
                      <button type="button" className="small" aria-pressed={selectMode} onClick={() => { setSelectMode((m) => !m); if (selectMode) setSelected(new Set()); }}>
                        Select several
                      </button>
                    </>
                  ) : null}
                </div>
                {selected.size > 0 ? (
                  <div className="oc-selbar" role="status">
                    <span>{selected.size} selected: {[...selected].map((id) => byId.get(id)?.name).filter(Boolean).join(", ")}</span>
                    <button type="button" className="small primary" onClick={() => setMoving({ ids: [...selected], to: undefined })}>Move selected…</button>
                    <button type="button" className="small" onClick={() => setSelected(new Set())}>Clear</button>
                  </div>
                ) : null}
                {undo ? (
                  <div className="oc-selbar" role="status">
                    <span>
                      Moved {undo.done.map((d) => d.name).join(", ")} to {undo.to ? byId.get(undo.to)?.name ?? "someone" : "the company"} (a correction dated today).
                    </span>
                    <button type="button" className="small" onClick={() => void undoMove()}>Undo</button>
                  </div>
                ) : null}
                <ErrorNote error={quick.error} />
                {anyLevel ? (
                  <ul className="oc-legend oc-levels" aria-label="People by level">
                    {levelCounts.map((l) => (
                      <li key={l.key}>
                        <span className={`oc-swatch oc-lvc-${l.key}`} aria-hidden="true" />
                        {l.label} <strong>{l.n}</strong>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {prefs.color && prefs.colorBy === "dept" && usedDepts.length > 0 ? (
                  <ul className="oc-legend" aria-label="Department colours">
                    {usedDepts.map(({ d, i }) => (
                      <li key={d.id}><span className={`oc-swatch oc-d${i % DEPT_COLORS}`} aria-hidden="true" />{deptName(d)}</li>
                    ))}
                  </ul>
                ) : null}
                <div
                  className={`oc${prefs.layout === "lr" ? " oc-lr" : ""}${panning ? " oc-panning" : ""}`}
                  ref={scroller}
                  tabIndex={0}
                  role="region"
                  aria-label="Org chart, scrolls in both directions"
                  onPointerDown={panStart}
                  onPointerMove={panMove}
                  onPointerUp={panEnd}
                  onPointerCancel={panEnd}
                >
                  <div className={`oc-canvas oc-z-${prefs.zoom}`} ref={canvas}>
                    <ul aria-label="Reporting lines">
                      <li>
                        <div className={`oc-node oc-top${over === "top" ? " oc-drop" : ""}`} data-oc-id="top" {...dropProps(null)}>
                          <span className="oc-name">{company}</span>
                          <span className="oc-role">{people.length} people</span>
                        </div>
                        {tree(null, new Set())}
                      </li>
                    </ul>
                  </div>
                </div>
                {line ? (
                  <svg className="oc-wire" aria-hidden="true">
                    <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
                    <circle cx={line.x2} cy={line.y2} r={5} />
                  </svg>
                ) : null}
              </>
            ) : (
              <div className="tree">{list(null, new Set(), "Reporting lines")}</div>
            )}
          </div>
        )
      ) : null}
      {moving ? (
        <MoveDialog
          persons={moving.ids.map((id) => byId.get(id)!).filter(Boolean)}
          to={moving.to}
          people={people}
          blocked={new Set([...moving.ids, ...moving.ids.flatMap((id) => [...under(id)])])}
          managerOf={managerOf}
          org={org}
          onClose={() => setMoving(null)}
          onSaved={() => { setMoving(null); setSelected(new Set()); chart.reload(); }}
        />
      ) : null}
      {swapping && byId.get(swapping)?.managerEmployeeId ? (
        <SwapDialog
          person={byId.get(swapping)!}
          manager={byId.get(byId.get(swapping)!.managerEmployeeId!)!}
          people={people}
          onClose={() => setSwapping(null)}
          onSaved={() => { setSwapping(null); chart.reload(); }}
        />
      ) : null}
      {picking ? (
        <PickDialog
          manager={byId.get(picking)!}
          options={people.filter((p) => canPlace([p.employeeId], picking))}
          onClose={() => setPicking(null)}
          onPick={(id) => { const m = picking; setPicking(null); place([id], m); }}
        />
      ) : null}
    </Card>
  );
}

/**
 * A person and their manager change places (D247): the person moves up into the manager's place and the manager goes under them, each
 * taking the other's people; optionally their positions are exchanged too. One step on the server: all of it, or nothing.
 */
function SwapDialog({ person, manager, people, onClose, onSaved }: { person: ChartPerson; manager: ChartPerson; people: ChartPerson[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ eventType: "promotion", effectiveFrom: todayIso(), reason: "", swapPositions: true });
  const act = useAction();
  const above = manager.managerEmployeeId ? people.find((p) => p.employeeId === manager.managerEmployeeId)?.name ?? "their manager" : "no one (the top of the company)";
  const hisPeople = people.filter((p) => p.managerEmployeeId === manager.employeeId && p.employeeId !== person.employeeId).length;
  const myPeople = people.filter((p) => p.managerEmployeeId === person.employeeId).length;
  const pos = (p: ChartPerson) => p.positionTitle ?? "no position";
  async function save() {
    const r = await act.run(() => request("POST", `/v1/employees/${person.employeeId}/swap-with-manager`, { eventType: f.eventType, effectiveFrom: f.effectiveFrom, reason: f.reason.trim(), swapPositions: f.swapPositions }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Swap ${person.name} and ${manager.name}`} onClose={onClose}>
      <Form label="Swap places" onSubmit={() => void save()}>
        <div className="swap-preview" aria-label="What changes">
          <div className="swap-col">
            <span className="swap-h">Now</span>
            <span className="swap-box top">{manager.name}<small>{pos(manager)}</small></span>
            <span className="swap-line" aria-hidden="true" />
            <span className="swap-box">{person.name}<small>{pos(person)}</small></span>
          </div>
          <span className="swap-arrow" aria-hidden="true">→</span>
          <div className="swap-col">
            <span className="swap-h">After</span>
            <span className="swap-box top new">{person.name}<small>{f.swapPositions ? pos(manager) : pos(person)}</small></span>
            <span className="swap-line" aria-hidden="true" />
            <span className="swap-box new">{manager.name}<small>{f.swapPositions ? pos(person) : pos(manager)}</small></span>
          </div>
        </div>
        <ul className="swap-notes">
          <li>{person.name} will report to {above}.</li>
          {hisPeople > 0 ? <li>{hisPeople === 1 ? "The 1 other person" : `The ${hisPeople} other people`} under {manager.name} will report to {person.name}.</li> : null}
          {myPeople > 0 ? <li>{myPeople === 1 ? "The 1 person" : `The ${myPeople} people`} under {person.name} will report to {manager.name}.</li> : null}
        </ul>
        <label className="check">
          <input type="checkbox" checked={f.swapPositions} onChange={(e) => setF({ ...f, swapPositions: e.target.checked })} />
          <span>Also swap their positions (job titles)</span>
        </label>
        <SelectField label="What happened" value={f.eventType} onChange={(v) => setF({ ...f, eventType: v })} options={[{ value: "promotion", label: "Promotion" }, { value: "transfer", label: "Transfer" }, { value: "correction", label: "Correction (the chart was wrong)" }]} />
        <TextField label="Effective date" type="date" value={f.effectiveFrom} onChange={(v) => setF({ ...f, effectiveFrom: v })} hint="Today or earlier." required />
        <TextField label="Reason" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} required />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || f.reason.trim().length < 3 || f.effectiveFrom > todayIso()}>
            {act.busy ? "Swapping…" : "Swap them"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** The keyboard way to draw a line: choose who should report to this manager. */
function PickDialog({ manager, options, onClose, onPick }: { manager: ChartPerson; options: ChartPerson[]; onClose: () => void; onPick: (id: string) => void }) {
  const [who, setWho] = useState("");
  return (
    <Dialog title={`Connect someone to ${manager.name}`} onClose={onClose}>
      <Form label={`Who reports to ${manager.name}`} onSubmit={() => { if (who) onPick(who); }}>
        <SelectField label={`Who should report to ${manager.name}?`} value={who} onChange={setWho} options={options.map((p) => ({ value: p.employeeId, label: `${p.name}${p.positionTitle ? `, ${p.positionTitle}` : ""}` }))} empty="Choose a person" />
        <div className="row">
          <button type="submit" className="primary" disabled={!who}>Connect</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </Form>
    </Dialog>
  );
}

/** Records a move as an employment change for one person or several: a new manager and, for one person, optionally a new position. */
function MoveDialog({ persons, to, people, blocked, managerOf, org, onClose, onSaved }: {
  persons: ChartPerson[];
  to: string | null | undefined;
  people: ChartPerson[];
  blocked: Set<string>;
  managerOf: (id: string) => string | null;
  org: OrgLists | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const NONE = "none";
  const one = persons.length === 1 ? persons[0]! : null;
  const start = to === undefined ? (one ? managerOf(one.employeeId) ?? NONE : "") : to ?? NONE;
  const [f, setF] = useState({ manager: start, eventType: "promotion", effectiveFrom: todayIso(), positionId: "", reason: "" });
  const [note, setNote] = useState<string | null>(null);
  const [saved, setSaved] = useState(0);
  const act = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const nameOf = (id: string | null) => (id ? people.find((p) => p.employeeId === id)?.name ?? "someone" : "no one (the company)");
  const newManager = f.manager === NONE ? null : f.manager || undefined;
  const movers = newManager === undefined ? [] : persons.filter((p) => managerOf(p.employeeId) !== newManager);
  const nothing = movers.length === 0 && !(one && f.positionId);
  async function save() {
    let backdated = false;
    let n = saved;
    const r = await act.run(async () => {
      for (const p of persons.slice(n)) {
        const body: Record<string, unknown> = { eventType: f.eventType, effectiveFrom: f.effectiveFrom, reason: f.reason.trim() };
        if (newManager !== undefined && managerOf(p.employeeId) !== newManager) body["managerEmployeeId"] = newManager;
        if (one && f.positionId) body["positionId"] = f.positionId;
        if (Object.keys(body).length === 3) { n++; continue; } // nothing changes for this person
        const res = await request<{ backdated: boolean }>("POST", `/v1/employees/${p.employeeId}/events`, body);
        backdated ||= res.backdated;
        n++;
        setSaved(n);
      }
      return true;
    });
    if (r) {
      if (backdated) setNote("This change starts in the past. Payroll that has already been computed or locked is not recalculated.");
      else onSaved();
    }
  }
  if (note)
    return (
      <Dialog title="Move recorded" onClose={onSaved}>
        <p>{note}</p>
        <button type="button" className="primary" onClick={onSaved}>
          OK
        </button>
      </Dialog>
    );
  const managers = people.filter((p) => !blocked.has(p.employeeId)).sort((a, b) => a.name.localeCompare(b.name));
  const title = one ? `Move ${one.name}` : `Move ${persons.length} people`;
  return (
    <Dialog title={title} onClose={onClose}>
      <Form label={title} onSubmit={save}>
        {one ? (
          <p className="muted">
            Now: {one.positionTitle ?? "no position"}, reporting to {nameOf(managerOf(one.employeeId))}.{newManager !== undefined && movers.length > 0 ? ` After: reporting to ${nameOf(newManager)}.` : ""}
          </p>
        ) : (
          <p className="muted">{persons.map((p) => p.name).join(", ")}. Each one's team comes along with them.</p>
        )}
        <SelectField
          label="Reports to"
          value={f.manager}
          onChange={set("manager")}
          options={[{ value: NONE, label: "No manager (the company)" }, ...managers.map((p) => ({ value: p.employeeId, label: `${p.name}${p.positionTitle ? `, ${p.positionTitle}` : ""}` }))]}
          {...(one ? {} : { empty: "Choose a manager" })}
        />
        <SelectField label="What happened" value={f.eventType} onChange={set("eventType")} options={[{ value: "promotion", label: "Promotion" }, { value: "transfer", label: "Transfer" }, { value: "correction", label: "Correction of the record" }]} />
        {one && org ? <SelectField label="New position" value={f.positionId} onChange={set("positionId")} options={org.positions.map((p) => ({ value: p.id, label: orgLabel(p) }))} empty="No change" hint="For a promotion, the position they move up to." /> : null}
        <TextField label="Effective from" type="date" value={f.effectiveFrom} onChange={set("effectiveFrom")} required />
        <Field label="Reason" hint="Required. Kept in each person's history.">
          {(p) => <textarea {...p} value={f.reason} onChange={(e) => set("reason")(e.target.value)} rows={2} />}
        </Field>
        {nothing ? <p className="muted">Choose a new manager{one ? " or a new position" : ""} to record a move.</p> : null}
        {saved > 0 && saved < persons.length ? <p className="muted">{saved} of {persons.length} recorded; saving again continues with the rest.</p> : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || nothing || !f.reason.trim()}>
            {act.busy ? "Saving…" : "Record the move"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
