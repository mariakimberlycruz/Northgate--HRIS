// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { chartPng, type PngNode } from "./orgchart-png";

// jsdom has no canvas: a stand-in records what is drawn and where, so the layout and the text can be checked (D211).
function fakeCanvas() {
  const texts: Array<{ t: string; x: number; y: number }> = [];
  const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
  const ctx = new Proxy(
    {
      fillText: (t: string, x: number, y: number) => texts.push({ t, x, y }),
      roundRect: (x: number, y: number, w: number, h: number) => boxes.push({ x, y, w, h }),
      measureText: (t: string) => ({ width: t.length * 7 }),
    } as Record<string, unknown>,
    { get: (o, k) => (k in o ? o[k as string] : () => undefined), set: () => true },
  );
  const canvas = { width: 0, height: 0, getContext: () => ctx, toBlob: (cb: (b: Blob) => void) => cb(new Blob(["png"], { type: "image/png" })) };
  const real = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => (tag === "canvas" ? canvas : real(tag))) as typeof document.createElement);
  return { texts, boxes, canvas };
}

const node = (name: string, kids: PngNode[] = [], hidden = 0): PngNode => ({ name, role: "Role", dept: "Ops", color: "#2563eb", hidden, kids });
const tree = node("My team", [node("Ben Aquino", [node("Ana Reyes"), node("Jun Dela Cruz"), node("Ramon Garcia", [], 3)])]);

afterEach(() => vi.restoreAllMocks());

describe("org chart PNG", () => {
  it("draws every box with its name, the title, and the folded count", async () => {
    const f = fakeCanvas();
    const blob = await chartPng(tree, { layout: "tb", title: "My team's org chart", subtitle: "as of 2026-11-19" });
    expect(blob.type).toBe("image/png");
    expect(f.boxes).toHaveLength(5);
    const drawn = f.texts.map((t) => t.t);
    for (const n of ["My team's org chart", "My team", "Ben Aquino", "Ana Reyes", "Jun Dela Cruz", "Ramon Garcia"]) expect(drawn).toContain(n);
    expect(drawn.some((t) => t.includes("+3 more"))).toBe(true);
  });

  it("top down puts a manager above and centred over their team; left to right puts them to the left", async () => {
    let f = fakeCanvas();
    await chartPng(tree, { layout: "tb", title: "t", subtitle: "s" });
    const [, ben, ...team] = f.boxes;
    expect(team.every((b) => b.y > ben!.y)).toBe(true);
    expect(ben!.x).toBeCloseTo((team[0]!.x + team[2]!.x) / 2);
    expect(new Set(team.map((b) => b.x)).size).toBe(3); // side by side, no overlap
    vi.restoreAllMocks();
    f = fakeCanvas();
    await chartPng(tree, { layout: "lr", title: "t", subtitle: "s" });
    const [, ben2, ...team2] = f.boxes;
    expect(team2.every((b) => b.x > ben2!.x)).toBe(true);
    expect(f.canvas.width).toBeGreaterThan(0);
  });

  it("shortens a long name to fit the box", async () => {
    const f = fakeCanvas();
    await chartPng(node("Root", [node("A".repeat(80))]), { layout: "tb", title: "t", subtitle: "s" });
    expect(f.texts.some((t) => t.t.endsWith("…"))).toBe(true);
  });
});
