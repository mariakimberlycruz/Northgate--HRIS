import { useRef } from "react";
import type { Actor, Flow } from "./help-flows";
import type { Strings } from "./help-i18n";
import { Icon } from "./icons";

// A process drawn as a picture: one row ("lane") for each person who acts, one box for each step, arrows in order.
// It is drawn with plain SVG attributes on a white panel (no style attributes, which the CSP forbids), so the same picture
// looks right in both themes and can be saved as an image.

const COLOR: Record<Actor, string> = { you: "#2563eb", manager: "#7c3aed", approver: "#d97706", hr: "#059669", payroll: "#0891b2", owner: "#db2777", dpo: "#65a30d", system: "#64748b" };
const FONT = "Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const LABEL_W = 132;
const COL_W = 212;
const BOX_W = 184;
const PAD = 14;
const LH = 15;
const CHARS = 27;
const MAXLINES = 7;

function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    if ((cur + " " + w).trim().length > max && cur) { out.push(cur); cur = w; } else cur = (cur + " " + w).trim();
  }
  if (cur) out.push(cur);
  if (out.length > lines) { const cut = out.slice(0, lines); cut[lines - 1] = cut[lines - 1]!.replace(/.{0,2}$/, "") + "…"; return cut; }
  return out;
}

interface Laid { who: Actor; text: string[]; or: string[]; dyn: boolean; full: string; h: number }

export function FlowDiagram({ f, t }: { f: Flow; t: Strings }) {
  const ACTOR_LABEL = t.actor;
  const ref = useRef<SVGSVGElement>(null);
  const steps: Laid[] = f.steps.map((s) => {
    const text = wrap(s.text, CHARS, MAXLINES);
    const or = s.or ? wrap(s.or, CHARS, 4) : [];
    return { who: s.who, text, or, dyn: !!s.dynamic, full: [s.text, s.dynamic, s.or].filter(Boolean).join(" — "), h: 30 + text.length * LH + (s.dynamic ? 22 : 0) + (or.length ? or.length * LH + 8 : 0) + 8 };
  });
  const lanes = [...new Set(steps.map((s) => s.who))];
  const laneH = lanes.map((l) => Math.max(...steps.filter((s) => s.who === l).map((s) => s.h)) + PAD * 2);
  const laneY = laneH.map((_, i) => laneH.slice(0, i).reduce((a, b) => a + b, 0));
  const width = LABEL_W + steps.length * COL_W + PAD;
  const height = laneH.reduce((a, b) => a + b, 0);
  const pos = steps.map((s, i) => ({ x: LABEL_W + PAD + i * COL_W, y: laneY[lanes.indexOf(s.who)]! + PAD }));
  const mid = `m-${f.id}`;
  const download = () => {
    const svg = ref.current;
    if (!svg) return;
    const src = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = width * 2;
      c.height = (height + 40) * 2;
      const g = c.getContext("2d")!;
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, c.width, c.height);
      g.scale(2, 2);
      g.drawImage(img, 0, 0, width, height + 40);
      c.toBlob((b) => {
        if (!b) return;
        const a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = `northgate-${f.id}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      });
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(src);
  };
  return (
    <div className="hp-dg">
      <div className="hp-dg-scroll">
        <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={width} height={height + 40} viewBox={`0 0 ${width} ${height + 40}`} role="img" aria-label={`${t.diagramAria(f.title)} ${steps.map((s, i) => t.stepAria(i + 1, ACTOR_LABEL[s.who], s.full)).join(". ")}`} fontFamily={FONT}>
          <defs>
            <marker id={mid} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#64748b" /></marker>
          </defs>
          <rect width={width} height={height + 40} fill="#ffffff" />
          <text x={12} y={22} fontSize="14" fontWeight="700" fill="#0f172a">{f.title}</text>
          <g transform="translate(0,34)">
            {lanes.map((l, i) => (
              <g key={l}>
                <rect x={0} y={laneY[i]!} width={width} height={laneH[i]!} fill={i % 2 ? "#ffffff" : "#f8fafc"} />
                <line x1={0} x2={width} y1={laneY[i]!} y2={laneY[i]!} stroke="#e2e8f0" />
                <rect x={0} y={laneY[i]!} width={5} height={laneH[i]!} fill={COLOR[l]} />
                <text x={16} y={laneY[i]! + laneH[i]! / 2 + 4} fontSize="12" fontWeight="700" fill={COLOR[l]}>{ACTOR_LABEL[l].length > 16 ? ACTOR_LABEL[l].split(" ").slice(0, 2).join(" ") : ACTOR_LABEL[l]}</text>
              </g>
            ))}
            <line x1={0} x2={width} y1={height} y2={height} stroke="#e2e8f0" />
            <line x1={LABEL_W} x2={LABEL_W} y1={0} y2={height} stroke="#e2e8f0" />
            {steps.slice(0, -1).map((s, i) => {
              const a = pos[i]!, b = pos[i + 1]!;
              const y1 = a.y + s.h / 2, y2 = b.y + steps[i + 1]!.h / 2, xm = a.x + BOX_W + (COL_W - BOX_W) / 2;
              return <path key={i} d={`M${a.x + BOX_W},${y1} H${xm} V${y2} H${b.x - 1}`} fill="none" stroke="#64748b" strokeWidth="1.6" markerEnd={`url(#${mid})`} />;
            })}
            {steps.map((s, i) => {
              const p = pos[i]!, c = COLOR[s.who];
              return (
                <g key={i}>
                  <title>{s.full}</title>
                  <rect x={p.x} y={p.y} width={BOX_W} height={s.h} rx="8" fill={s.dyn ? "#fffbeb" : "#ffffff"} stroke={s.dyn ? "#b45309" : "#cbd5e1"} strokeWidth="1.4" strokeDasharray={s.dyn ? "5 3" : undefined} />
                  <rect x={p.x} y={p.y} width={BOX_W} height={4} rx="2" fill={c} />
                  <circle cx={p.x + 16} cy={p.y + 19} r="9" fill={c} />
                  <text x={p.x + 16} y={p.y + 23} fontSize="11" fontWeight="700" fill="#ffffff" textAnchor="middle">{i + 1}</text>
                  <text x={p.x + 32} y={p.y + 23} fontSize="11" fontWeight="700" fill={c}>{ACTOR_LABEL[s.who].toUpperCase().slice(0, 18)}</text>
                  {s.text.map((t, n) => <text key={n} x={p.x + 12} y={p.y + 44 + n * LH} fontSize="12" fill="#0f172a">{t}</text>)}
                  {s.dyn ? (
                    <g>
                      <line x1={p.x + 10} x2={p.x + BOX_W - 10} y1={p.y + 34 + s.text.length * LH + 2} y2={p.y + 34 + s.text.length * LH + 2} stroke="#b45309" strokeDasharray="3 3" opacity="0.6" />
                      <text x={p.x + 12} y={p.y + 34 + s.text.length * LH + 17} fontSize="11" fontWeight="700" fill="#92400e">⇄ {t.setByShort}</text>
                    </g>
                  ) : null}
                  {s.or.map((t, n) => <text key={n} x={p.x + 12} y={p.y + s.h - 6 - (s.or.length - 1 - n) * LH} fontSize="11" fill="#b91c1c">{t}</text>)}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <button type="button" className="chip hp-dg-dl" onClick={download} aria-label={t.downloadAria(f.title)} title={t.saveTitle}>
        <Icon name="download" /> {t.saveAsPicture}
      </button>
    </div>
  );
}
