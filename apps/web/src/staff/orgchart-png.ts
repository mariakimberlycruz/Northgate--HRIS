// Download the org chart as a PNG (D211). The chart is redrawn on a canvas from the same tree the screen shows (folded branches stay
// folded, the layout and department colours follow the viewer's choice), so the picture is clean at any zoom and needs no library and no
// inline styles (the CSP forbids them). Only what the chart already shows goes in: name, position, department.

export interface PngNode {
  name: string;
  role: string;
  dept: string | null;
  color: string | null;
  /** people hidden under a folded box */
  hidden: number;
  kids: PngNode[];
}

const W = 184;
const H = 82;
const GAP_SIBLING = 24;
const GAP_LEVEL = 56;
const PAD = 40;
const HEADER = 64;
const BRAND = "#2563eb";
const MAX_SIDE = 16_000; // browsers refuse larger canvases
const MAX_AREA = 120_000_000;

interface Placed {
  n: PngNode;
  x: number; // centre on the sibling axis, in slots
  depth: number;
  kids: Placed[];
}

/** A tidy tree: leaves take the next slot, a parent sits over the middle of its children. */
function place(n: PngNode, depth: number, next: { slot: number }): Placed {
  const kids = n.kids.map((k) => place(k, depth + 1, next));
  const x = kids.length === 0 ? next.slot++ : (kids[0]!.x + kids[kids.length - 1]!.x) / 2;
  return { n, x, depth, kids };
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

export async function chartPng(root: PngNode, opts: { layout: "tb" | "lr"; title: string; subtitle: string }): Promise<Blob> {
  const next = { slot: 0 };
  const tree = place(root, 0, next);
  let maxDepth = 0;
  const all: Placed[] = [];
  const walk = (p: Placed) => { all.push(p); maxDepth = Math.max(maxDepth, p.depth); p.kids.forEach(walk); };
  walk(tree);

  const lr = opts.layout === "lr";
  const slotStep = (lr ? H : W) + GAP_SIBLING;
  const levelStep = (lr ? W : H) + GAP_LEVEL;
  const spanSlots = Math.max(1, next.slot) * slotStep - GAP_SIBLING;
  const spanLevels = (maxDepth + 1) * levelStep - GAP_LEVEL;
  const width = Math.max(PAD * 2 + (lr ? spanLevels : spanSlots), 480);
  const height = PAD * 2 + HEADER + (lr ? spanSlots : spanLevels);
  // box top-left for a placed node
  const pos = (p: Placed) => {
    const along = p.x * slotStep;
    const level = p.depth * levelStep;
    return lr ? { x: PAD + level, y: PAD + HEADER + along } : { x: PAD + along, y: PAD + HEADER + level };
  };

  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw the picture.");
  try { await document.fonts?.ready; } catch { /* draw with the fallback font */ }
  const font = (weight: number, size: number) => `${weight} ${size}px "Inter Variable", "Segoe UI", system-ui, sans-serif`;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  // title
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a";
  ctx.font = font(700, 20);
  ctx.fillText(opts.title, PAD, PAD + 18);
  ctx.fillStyle = "#64748b";
  ctx.font = font(400, 13);
  ctx.fillText(opts.subtitle, PAD, PAD + 40);

  // lines: elbows from the parent's edge to each child's edge
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1.5;
  for (const p of all) {
    if (p.kids.length === 0) continue;
    const a = pos(p);
    ctx.beginPath();
    for (const k of p.kids) {
      const b = pos(k);
      if (lr) {
        const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = x1 + GAP_LEVEL / 2;
        ctx.moveTo(x1, y1); ctx.lineTo(mx, y1); ctx.lineTo(mx, y2); ctx.lineTo(x2, y2);
      } else {
        const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y, my = y1 + GAP_LEVEL / 2;
        ctx.moveTo(x1, y1); ctx.lineTo(x1, my); ctx.lineTo(x2, my); ctx.lineTo(x2, y2);
      }
    }
    ctx.stroke();
  }

  // boxes
  ctx.textAlign = "center";
  for (const p of all) {
    const { x, y } = pos(p);
    const accent = p.n.color ?? BRAND;
    ctx.beginPath();
    ctx.roundRect(x, y, W, H, 10);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, W, 4);
    ctx.restore();
    const cx = x + W / 2;
    ctx.fillStyle = "#0f172a";
    ctx.font = font(600, 14);
    ctx.fillText(ellipsize(ctx, p.n.name, W - 16), cx, y + 28);
    ctx.fillStyle = "#475569";
    ctx.font = font(400, 12);
    ctx.fillText(ellipsize(ctx, p.n.role, W - 16), cx, y + 47);
    const foot = [p.n.dept, p.n.hidden > 0 ? `+${p.n.hidden} more` : null].filter(Boolean).join(" · ");
    if (foot) {
      ctx.fillStyle = p.n.color ?? "#64748b";
      ctx.font = font(500, 11);
      ctx.fillText(ellipsize(ctx, foot, W - 16), cx, y + 66);
    }
  }

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be made."))), "image/png"));
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
