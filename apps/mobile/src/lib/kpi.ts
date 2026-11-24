// KPI scorecards on the phone (D304-D312): the pure parts, so they can be tested without a device. The server decides what a person may
// do (`can`); these only turn a scorecard into words and steps, add weights without floating point, and build what is sent when saving.

export interface KpiItem {
  id: string; kpiId: string | null; title: string; description: string | null; howMeasured: string | null; measureType: string; unit: string | null;
  weight: string; target: string | null; targetDate: string | null; actual: string | null; actualSource: string; overrideReason: string | null;
  achievementPct: string | null; suggestedScore: string | null; selfScore: string | null; selfComment: string | null; managerScore: string | null;
  managerComment: string | null; files: Array<{ id: string; stage: string; fileName: string; sizeBytes: number }>;
}
export interface ScorecardFull {
  id: string; cycleName: string; employeeName: string; status: string; selfEvalRequired: boolean; selfEvalWaived: boolean; reviewerName: string | null;
  periodStart: string; periodEnd: string; scale: { min: string; max: string; bands: Array<{ minScore: string; maxScore: string; label: string }> };
  weightTotal: string; overallScore: string | null; ratingLabel: string | null; previewScore: string | null; returnedReason: string | null; managerComment: string | null;
  employeeComment: string | null; acknowledgedAt: string | null; items: KpiItem[];
  can: Record<"editGoals" | "submitGoals" | "reviseGoals" | "selfEvaluate" | "managerEvaluate" | "screen" | "review" | "acknowledge" | "reopen" | "withdraw" | "checkIn", boolean>;
}

export const STAGE_LABEL: Record<string, string> = {
  draft: "Setting goals", goals_submitted: "Goals waiting for approval", goals_approved: "Goals approved", self_evaluation: "Self-evaluation",
  hr_screening: "With HR (after self-evaluation)", manager_evaluation: "With the manager", hr_review: "With HR (final review)", finalized: "Final", withdrawn: "Withdrawn",
};
export const STAGE_TONE: Record<string, "ok" | "warn" | "info" | "muted"> = {
  draft: "warn", goals_submitted: "warn", goals_approved: "info", self_evaluation: "info", hr_screening: "warn", manager_evaluation: "warn", hr_review: "warn", finalized: "ok", withdrawn: "muted",
};
export const MEASURE_LABEL: Record<string, string> = {
  higher_better: "Number, higher is better", lower_better: "Number, lower is better", percent: "% accomplished", binary: "Done or not done", scale: "Rated directly", system: "From attendance",
};

/** The evaluation steps in order, with where the scorecard is now: self-evaluation (if asked and not waived) -> HR -> manager -> HR -> final. */
export function steps(s: { status: string; selfEvalRequired: boolean; selfEvalWaived: boolean }): Array<{ key: string; label: string; state: "done" | "now" | "todo" }> {
  const list = [
    ...(s.selfEvalRequired && !s.selfEvalWaived ? [{ key: "self_evaluation", label: "Self-evaluation" }] : []),
    { key: "hr_screening", label: "HR check" }, { key: "manager_evaluation", label: "Manager" }, { key: "hr_review", label: "HR review" }, { key: "finalized", label: "Final" },
  ];
  const order = ["draft", "goals_submitted", "goals_approved", ...list.map((x) => x.key)];
  const at = order.indexOf(s.status);
  return list.map((x) => {
    const i = order.indexOf(x.key);
    return { ...x, state: s.status === "withdrawn" ? "todo" : i < at ? "done" : i === at ? "now" : "todo" };
  });
}

/** Weights in hundredths, added as integers: "33.33" + "33.33" + "33.34" is exactly 100. Bad input counts as 0. */
export function weightHundredths(w: string): number {
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*$/.exec(w);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : 0;
}
export const weightsText = (ws: string[]): string => {
  const h = ws.reduce((a, w) => a + weightHundredths(w), 0);
  const whole = Math.floor(h / 100);
  const frac = h % 100;
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}%`;
};
export const weightsMake100 = (ws: string[]): boolean => ws.reduce((a, w) => a + weightHundredths(w), 0) === 10_000;

/** A number from the server ("90.0000") as people write it ("90"). */
export const short = (v: string | null): string => (v === null ? "" : v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v);

/** Whether the employee types an actual for this KPI (not for attendance KPIs, which fill themselves, nor for ones rated directly). */
export const typesActual = (measureType: string): boolean => !["system", "scale"].includes(measureType);
export const actualLabel = (i: { measureType: string; title: string }): string =>
  i.measureType === "percent" ? `% accomplished for ${i.title}` : i.measureType === "binary" ? `Done for ${i.title} (1 yes, 0 no)` : `Actual for ${i.title}`;

export type Draft = Record<string, { actual?: string; selfScore?: string; selfComment?: string; managerScore?: string; managerComment?: string; overrideReason?: string }>;

/** What the employee's self-evaluation save sends: only what they changed, and never an actual for an attendance or rated KPI. */
export function selfPayload(items: KpiItem[], d: Draft): { items: Array<Record<string, string | null>> } {
  return {
    items: items.map((i) => {
      const x = d[i.id] ?? {};
      return {
        itemId: i.id,
        ...(typesActual(i.measureType) && x.actual !== undefined ? { actual: x.actual.trim() || null } : {}),
        ...(x.selfScore !== undefined ? { selfScore: x.selfScore.trim() || null } : {}),
        ...(x.selfComment !== undefined ? { selfComment: x.selfComment } : {}),
      };
    }),
  };
}

/** What the manager's save sends; a changed actual goes with the reason the manager gave (the server refuses it without one). */
export function managerPayload(items: KpiItem[], d: Draft, overallComment: string): { items: Array<Record<string, string | null>>; overallComment: string } {
  return {
    overallComment,
    items: items.map((i) => {
      const x = d[i.id] ?? {};
      const changed = x.actual !== undefined && x.actual.trim() !== "" && x.actual.trim() !== short(i.actual);
      return {
        itemId: i.id,
        ...(x.managerScore !== undefined ? { managerScore: x.managerScore.trim() || null } : {}),
        ...(x.managerComment !== undefined ? { managerComment: x.managerComment } : {}),
        ...(changed ? { actual: x.actual!.trim(), overrideReason: x.overrideReason?.trim() || null } : {}),
      };
    }),
  };
}
