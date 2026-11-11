import { DomainError } from "@northgate/validation";

/** One row of an effective-dated history. Dates are ISO calendar dates (YYYY-MM-DD); `to` is inclusive, null = open-ended. */
export interface Span {
  id: string;
  from: string;
  to: string | null;
}

export type InsertPlan =
  | { close: { id: string; to: string }; newFrom: string; newTo: string | null }
  | { supersede: string; newFrom: string; newTo: string | null };

export class EffectiveDatingError extends DomainError {
  constructor(code: "invalid_date" | "before_start" | "after_end" | "empty", message: string) {
    super(400, code, message);
  }
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Plans how a change effective on `newFrom` fits into a gap-free history without overlaps:
 *  - the row that covers that day is closed the day before (the new row takes over its end date), or
 *  - if the new date is the first day of the covering row, that row is superseded (kept as history, no longer live).
 * Later rows are never touched. Pure; the caller applies the plan inside one transaction.
 */
export function planInsert(spans: Span[], newFrom: string): InsertPlan {
  if (!isIsoDate(newFrom)) throw new EffectiveDatingError("invalid_date", "The effective date must be a real date like 2025-06-01.");
  if (spans.length === 0) throw new EffectiveDatingError("empty", "There is no history to change.");
  const sorted = [...spans].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const cover = sorted.find((s) => s.from <= newFrom && (s.to === null || s.to >= newFrom));
  if (!cover) {
    if (newFrom < sorted[0]!.from) throw new EffectiveDatingError("before_start", "The date is before the history starts.");
    throw new EffectiveDatingError("after_end", "The date is after the history ended.");
  }
  if (cover.from === newFrom) return { supersede: cover.id, newFrom, newTo: cover.to };
  return { close: { id: cover.id, to: addDays(newFrom, -1) }, newFrom, newTo: cover.to };
}
