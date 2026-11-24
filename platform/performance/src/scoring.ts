import { Decimal } from "decimal.js";

// KPI scoring (brs/BRS-addendum-kpi.md §5.3, D305, D306). Pure functions on decimal strings: no floating point anywhere. Rounding is half up:
// achievement % to 2 decimals, scores to 4. The cap, the scale and its bands are the company's data, passed in.

export type MeasureType = "higher_better" | "lower_better" | "percent" | "binary" | "scale" | "system";
export type Direction = "higher_better" | "lower_better";

const D = (v: string | number) => new Decimal(v);
const HALF_UP = Decimal.ROUND_HALF_UP;

/**
 * How much of the target was reached, in %, capped at the cycle's cap and never below 0. Null when there is nothing to compute yet (no
 * actual) or the type has no % (a 'scale' KPI is rated directly).
 *  - higher_better: actual / target
 *  - lower_better:  target / actual (an actual of 0 is the best possible: the cap)
 *  - percent:       the % accomplished the employee entered
 *  - binary:        1 (met) = 100, 0 = 0
 *  - system:        as its direction, with the actual read from attendance
 */
export function achievementPct(i: { type: MeasureType; direction?: Direction | null; target: string | null; actual: string | null; capPct: string }): string | null {
  if (i.actual === null || i.type === "scale") return null;
  const cap = D(i.capPct);
  const actual = D(i.actual);
  const type = i.type === "system" ? (i.direction ?? "higher_better") : i.type;
  let pct: Decimal;
  switch (type) {
    case "percent":
      pct = actual;
      break;
    case "binary":
      pct = actual.gte(1) ? D(100) : D(0);
      break;
    case "higher_better":
      if (i.target === null || D(i.target).lte(0)) return null;
      pct = actual.div(i.target).times(100);
      break;
    case "lower_better":
      if (i.target === null || D(i.target).lte(0)) return null;
      pct = actual.lte(0) ? cap : D(i.target).div(actual).times(100);
      break;
    default:
      return null;
  }
  return Decimal.max(0, Decimal.min(cap, pct)).toDecimalPlaces(2, HALF_UP).toFixed(2);
}

/** The score a KPI's achievement suggests: 0 % is the bottom of the scale, the cap the top, linear between. Only a suggestion: people pick. */
export function suggestedScore(pct: string | null, scale: { min: string; max: string }, capPct: string): string | null {
  if (pct === null) return null;
  const share = Decimal.min(1, Decimal.max(0, D(pct).div(capPct)));
  return D(scale.min).plus(D(scale.max).minus(scale.min).times(share)).toDecimalPlaces(4, HALF_UP).toFixed(4);
}

/** The overall score: sum of (score × weight) / 100, half up to 4 decimals. The manager's scores are the official ones (D305). */
export function overallScore(items: Array<{ weight: string; score: string }>): string {
  const sum = items.reduce((acc, i) => acc.plus(D(i.score).times(i.weight)), D(0));
  return sum.div(100).toDecimalPlaces(4, HALF_UP).toFixed(4);
}

export interface Band {
  minScore: string;
  maxScore: string;
  label: string;
}

/** The band a score falls in. A score on a boundary belongs to the higher band; the very top of the scale to the last band. */
export function bandFor(score: string, bands: Band[]): string | null {
  const s = D(score);
  const sorted = [...bands].sort((a, b) => D(a.minScore).cmp(b.minScore));
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i]!;
    const last = i === sorted.length - 1;
    if (s.gte(b.minScore) && (s.lt(b.maxScore) || (last && s.eq(b.maxScore)))) return b.label;
  }
  return null;
}

/** Null when the bands cover the scale exactly (contiguous, no overlap); otherwise what is wrong, in words. */
export function checkBands(scale: { min: string; max: string }, bands: Band[]): string | null {
  if (bands.length === 0) return "A scale needs at least one band.";
  const sorted = [...bands].sort((a, b) => D(a.minScore).cmp(b.minScore));
  if (!D(sorted[0]!.minScore).eq(scale.min)) return `The first band must start at the scale's lowest score (${scale.min}).`;
  if (!D(sorted[sorted.length - 1]!.maxScore).eq(scale.max)) return `The last band must end at the scale's highest score (${scale.max}).`;
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i]!;
    if (!D(b.maxScore).gt(b.minScore)) return `Band "${b.label}" must end above where it starts.`;
    const next = sorted[i + 1];
    if (next && D(next.minScore).gt(b.maxScore)) return `There is a gap between "${b.label}" and "${next.label}".`;
    if (next && D(next.minScore).lt(b.maxScore)) return `"${b.label}" and "${next.label}" overlap.`;
  }
  return null;
}

/** The total of the weights, to 2 decimals, added as decimals. */
export function weightsTotal(weights: string[]): string {
  return weights.reduce((a, w) => a.plus(w), D(0)).toFixed(2);
}
