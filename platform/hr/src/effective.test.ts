import { describe, expect, it } from "vitest";
import { addDays, EffectiveDatingError, planInsert, type Span } from "./effective.js";

const s = (id: string, from: string, to: string | null): Span => ({ id, from, to });

describe("addDays", () => {
  it("handles month, year and leap-year boundaries", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("planInsert", () => {
  it("appends to an open-ended row: the old row is closed the day before, the new one is open-ended", () => {
    expect(planInsert([s("a", "2024-02-01", null)], "2026-06-01")).toEqual({ close: { id: "a", to: "2026-05-31" }, newFrom: "2026-06-01", newTo: null });
  });

  it("a back-dated change splits the covering row and keeps the later rows untouched", () => {
    const spans = [s("a", "2024-02-01", "2025-12-31"), s("b", "2026-01-01", null)];
    expect(planInsert(spans, "2025-06-15")).toEqual({ close: { id: "a", to: "2025-06-14" }, newFrom: "2025-06-15", newTo: "2025-12-31" });
  });

  it("a change on the first day of a row supersedes that row instead of leaving an empty one", () => {
    const spans = [s("a", "2024-02-01", "2025-12-31"), s("b", "2026-01-01", null)];
    expect(planInsert(spans, "2026-01-01")).toEqual({ supersede: "b", newFrom: "2026-01-01", newTo: null });
    expect(planInsert(spans, "2024-02-01")).toEqual({ supersede: "a", newFrom: "2024-02-01", newTo: "2025-12-31" });
  });

  it("refuses a date before the chain starts, or after it ended", () => {
    expect(() => planInsert([s("a", "2024-02-01", null)], "2024-01-31")).toThrowError(EffectiveDatingError);
    expect(() => planInsert([s("a", "2024-02-01", "2025-01-31")], "2025-02-01")).toThrowError(EffectiveDatingError);
    expect(() => planInsert([], "2025-02-01")).toThrowError(EffectiveDatingError);
  });

  it("refuses a malformed date", () => {
    for (const bad of ["2026-13-01", "2026-02-30", "tomorrow", "", "2026-1-1"]) {
      expect(() => planInsert([s("a", "2024-02-01", null)], bad), bad).toThrowError(EffectiveDatingError);
    }
  });

  it("never produces overlaps or gaps, whatever the order of changes (randomised, fixed seed)", () => {
    let seed = 20261111;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let round = 0; round < 40; round++) {
      let spans: Span[] = [s("r0", "2020-01-01", null)];
      let n = 0;
      for (let step = 0; step < 25; step++) {
        const day = addDays("2020-01-01", Math.floor(rand() * 2500));
        const plan = planInsert(spans, day);
        const id = `r${++n}`;
        let next = spans.map((x) => ({ ...x }));
        if (plan.supersede) next = next.filter((x) => x.id !== plan.supersede);
        if (plan.close) next = next.map((x) => (x.id === plan.close!.id ? { ...x, to: plan.close!.to } : x));
        next.push({ id, from: plan.newFrom, to: plan.newTo });
        next.sort((a, b) => (a.from < b.from ? -1 : 1));
        spans = next;
        for (let i = 0; i < spans.length; i++) {
          const cur = spans[i]!;
          if (cur.to !== null) expect(cur.to >= cur.from, `empty span ${JSON.stringify(cur)}`).toBe(true);
          const after = spans[i + 1];
          if (after) expect(cur.to, "only the last span may be open").not.toBeNull();
          if (after) expect(addDays(cur.to!, 1), `gap or overlap between ${JSON.stringify(cur)} and ${JSON.stringify(after)}`).toBe(after.from);
        }
        expect(spans.at(-1)!.to).toBeNull();
        expect(spans[0]!.from).toBe("2020-01-01");
      }
    }
  });
});
