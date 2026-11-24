import { describe, expect, it } from "vitest";
import { achievementPct, bandFor, checkBands, overallScore, suggestedScore, weightsTotal } from "./scoring.js";

// AC-K04: the same inputs always give the same score. Table-driven per measure type, with the cap, actual = 0 and 4-decimal rounding.
const CAP = "120";

describe("AC-K04 achievement % per measure type", () => {
  const cases: Array<[string, Parameters<typeof achievementPct>[0], string | null]> = [
    ["higher_better, on target", { type: "higher_better", target: "100", actual: "100", capPct: CAP }, "100.00"],
    ["higher_better, under", { type: "higher_better", target: "200", actual: "150", capPct: CAP }, "75.00"],
    ["higher_better, capped", { type: "higher_better", target: "100", actual: "500", capPct: CAP }, "120.00"],
    ["higher_better, rounding half up", { type: "higher_better", target: "3", actual: "2", capPct: CAP }, "66.67"],
    ["higher_better, actual 0", { type: "higher_better", target: "10", actual: "0", capPct: CAP }, "0.00"],
    ["lower_better, under target is good", { type: "lower_better", target: "4", actual: "5", capPct: CAP }, "80.00"],
    ["lower_better, actual 0 = cap", { type: "lower_better", target: "4", actual: "0", capPct: CAP }, "120.00"],
    ["lower_better, capped", { type: "lower_better", target: "10", actual: "1", capPct: CAP }, "120.00"],
    ["percent, entered by the employee", { type: "percent", target: null, actual: "90", capPct: CAP }, "90.00"],
    ["percent, above cap is capped", { type: "percent", target: null, actual: "150", capPct: CAP }, "120.00"],
    ["binary met", { type: "binary", target: null, actual: "1", capPct: CAP }, "100.00"],
    ["binary not met", { type: "binary", target: null, actual: "0", capPct: CAP }, "0.00"],
    ["scale has no %", { type: "scale", target: null, actual: null, capPct: CAP }, null],
    ["no actual yet", { type: "higher_better", target: "10", actual: null, capPct: CAP }, null],
    ["system lower_better", { type: "system", direction: "lower_better", target: "2", actual: "4", capPct: CAP }, "50.00"],
  ];
  it.each(cases)("%s", (_n, input, expected) => {
    expect(achievementPct(input)).toBe(expected);
  });
});

describe("AC-K04 suggested score maps achievement onto the scale", () => {
  it("0 % is the bottom, the cap is the top, linear in between, 4 decimals", () => {
    expect(suggestedScore("0", { min: "1", max: "5" }, CAP)).toBe("1.0000");
    expect(suggestedScore("120", { min: "1", max: "5" }, CAP)).toBe("5.0000");
    expect(suggestedScore("100", { min: "1", max: "5" }, CAP)).toBe("4.3333");
    expect(suggestedScore(null, { min: "1", max: "5" }, CAP)).toBeNull();
  });
});

describe("AC-K04 overall score and band", () => {
  const bands = [
    { minScore: "1", maxScore: "1.8", label: "Unsatisfactory" },
    { minScore: "1.8", maxScore: "2.6", label: "Needs improvement" },
    { minScore: "2.6", maxScore: "3.4", label: "Meets expectations" },
    { minScore: "3.4", maxScore: "4.2", label: "Exceeds expectations" },
    { minScore: "4.2", maxScore: "5", label: "Outstanding" },
  ];

  it("is the weighted average of manager scores, rounded half up to 4 decimals", () => {
    expect(overallScore([{ weight: "50", score: "4" }, { weight: "30", score: "3" }, { weight: "20", score: "5" }])).toBe("3.9000");
    expect(overallScore([{ weight: "33.33", score: "4" }, { weight: "33.33", score: "3" }, { weight: "33.34", score: "2" }])).toBe("2.9999");
    expect(overallScore([{ weight: "100", score: "3.33335" }])).toBe("3.3334");
  });

  it("the same inputs give the same result every time", () => {
    const items = [{ weight: "60", score: "3.5" }, { weight: "40", score: "4.25" }];
    const runs = new Set(Array.from({ length: 20 }, () => overallScore(items)));
    expect([...runs]).toEqual(["3.8000"]);
  });

  it("a score on a boundary belongs to the higher band; the top of the scale to the last band", () => {
    expect(bandFor("3.4", bands)).toBe("Exceeds expectations");
    expect(bandFor("3.3999", bands)).toBe("Meets expectations");
    expect(bandFor("5", bands)).toBe("Outstanding");
    expect(bandFor("1", bands)).toBe("Unsatisfactory");
    expect(bandFor("0.5", bands)).toBeNull();
  });

  it("bands must cover the scale without gaps or overlaps", () => {
    expect(checkBands({ min: "1", max: "5" }, bands)).toBeNull();
    expect(checkBands({ min: "1", max: "5" }, bands.slice(1))).toMatch(/start/);
    expect(checkBands({ min: "1", max: "5" }, bands.slice(0, 4))).toMatch(/end/);
    expect(checkBands({ min: "1", max: "5" }, [bands[0]!, { ...bands[1]!, minScore: "1.9" }, ...bands.slice(2)])).toMatch(/gap|overlap/);
  });
});

describe("AC-K02 weights add up to exactly 100", () => {
  it("adds as decimals, not floats", () => {
    expect(weightsTotal(["33.33", "33.33", "33.34"])).toBe("100.00");
    expect(weightsTotal(["0.1", "0.2"])).toBe("0.30");
    expect(weightsTotal([])).toBe("0.00");
  });
});
