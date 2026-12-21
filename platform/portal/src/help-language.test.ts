import { describe, expect, it } from "vitest";
import { HELP_TOPICS } from "./help-content.js";
import { SYNONYMS, editDistance, expandTerms, repair, repairText } from "./help-language.js";

// D350: synonyms and typo repair for the quick-answer chat. No database: the manual text is the only input.
const manualWords = new Set(HELP_TOPICS.flatMap((t) => `${t.title} ${t.text}`.toLowerCase().match(/[a-z]{3,}/g) ?? []));

describe("D350 help language", () => {
  it("counts a swapped pair of letters as one slip", () => {
    expect(editDistance("leva", "leav", 2)).toBe(1);
    expect(editDistance("overtme", "overtime", 2)).toBe(1);
    expect(editDistance("abc", "xyzxyz", 1)).toBeGreaterThan(1);
  });

  it("repairs a misspelt word to a word the manual uses, and leaves good words alone", () => {
    expect(repair("overtme", "en")).toBe("overtime");
    expect(repair("paysilp", "en")).toBe("payslip");
    expect(repair("passwrod", "en")).toBe("password");
    expect(repair("leave", "en")).toBeNull();
    expect(repair("weather", "en")).toBeNull();
    expect(repair("cebu", "en")).toBeNull();
    expect(repair("xyz", "en")).toBeNull();
  });

  it("keeps the person's own word and adds the repair and synonyms to it", () => {
    const [g] = expandTerms(["vacation"], "en");
    expect(g).toEqual(expect.arrayContaining(["vacation", "leave"]));
    const [t] = expandTerms(["overtme"], "en");
    expect(t).toEqual(expect.arrayContaining(["overtme", "overtime"]));
    const [f] = expandTerms(["filing"], "en");
    expect(f).toEqual(expect.arrayContaining(["file", "request"]));
  });

  it("puts misspelt words right in the sentence, except words it is told to skip", () => {
    expect(repairText("whats the balnce of my leve", "en", (w) => w === "whats")).toMatch(/balance of my leave/);
  });

  it("only points at words the manual really uses", () => {
    const bad = Object.entries(SYNONYMS).flatMap(([k, v]) => v.filter((w) => !manualWords.has(w)).map((w) => `${k} -> ${w}`));
    expect(bad).toEqual([]);
  });
});
