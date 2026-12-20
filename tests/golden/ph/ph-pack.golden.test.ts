import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runExamples, validateRuleBody, type RuleBody } from "@northgate/platform-rules";
import { bodyAsOf, loadGoldenFiles, loadManifest, ROOT, runPackRule, type Manifest } from "./pack";

// Philippine Country Pack v1 (BRS 9.1, AC-22 to AC-24). Every figure in the pack comes from a document in inputs/. These tests
// run the pack's own rule data against golden cases. The "document-derived" cases were worked by hand from the cited tables by
// the builder and are NOT specialist-written; a specialist's case (tests/golden/ph/specialist/) overrides the code and them.
// ALL OF THIS IS DEVELOPMENT ONLY: nothing here has been verified by a payroll specialist.
const manifest: Manifest = loadManifest();

describe("golden cases: every rule gives the figure worked out from the source document", () => {
  for (const g of loadGoldenFiles()) {
    describe(g.file.replace(ROOT, "").replace(/\\/g, "/"), () => {
      it("is labelled as to who wrote it", () => {
        expect(g.label.length).toBeGreaterThan(40);
        if (g.file.endsWith("document-derived.json")) expect(g.label).toMatch(/DOCUMENT-DERIVED/);
      });
      it("every case shows its working and its source, and ids are unique", () => {
        for (const c of g.cases) {
          expect(c.working.length, c.id).toBeGreaterThan(15);
          expect(c.source.length, c.id).toBeGreaterThan(5);
        }
        expect(new Set(g.cases.map((c) => c.id)).size).toBe(g.cases.length);
      });
      for (const c of g.cases) {
        it(`${c.id}: ${Object.keys(c.expected).join(", ")}`, () => {
          const asOf = c.asOf ?? g.asOf;
          for (const [key, expected] of Object.entries(c.expected)) {
            // each rule declares its own variables: pass exactly those, taken from the case's inputs
            const inputs = Object.fromEntries(bodyAsOf(manifest, key, asOf).variables.map((v) => [v.name, c.inputs[v.name]]));
            const actual = runPackRule(manifest, key, asOf, inputs);
            if (typeof expected === "boolean") expect(actual, `${c.id} ${key}`).toBe(expected);
            else {
              expect(String(actual), `${c.id} ${key}`).toMatch(/^-?\d+(\.\d+)?$/);
              expect(Number(actual), `${c.id} ${key}`).toBe(Number(expected));
            }
          }
        });
      }
    });
  }

  it("a day that is in no proclamation is an error, never a quiet 'ordinary'", () => {
    expect(() => runPackRule(manifest, "ph.holiday_type", "2026-06-15", { date: "2026-03-03" })).toThrow(/no entry/i);
  });
});

describe("the pack's own examples agree with the golden cases (they run again when a version is published)", () => {
  for (const r of manifest.rules) {
    for (const v of r.versions) {
      it(`${r.key} ${v.effectiveFrom}`, () => {
        const body = validateRuleBody(v.body) as RuleBody;
        expect(body.examples?.length ?? 0).toBeGreaterThan(0);
        expect(runExamples(body)).toEqual([]);
      });
    }
  }
});

describe("provenance: no figure without a document behind it", () => {
  const sources = readFileSync(join(ROOT, "inputs", "SOURCES.md"), "utf8");
  const REF = /^inputs\/([\w.\-/]+) \| [^|]{3,} \| effective (\d{4}-\d{2}-\d{2})$/;

  it("every version cites real files in inputs/, a page or section, and an effective date, in the form: inputs/<file> | <where> | effective YYYY-MM-DD", () => {
    for (const r of manifest.rules) {
      for (const v of r.versions) {
        for (const part of v.sourceRef.split(" ;; ")) {
          const m = REF.exec(part.trim());
          expect(m, `${r.key}: "${part}" is not in the required form`).not.toBeNull();
          expect(existsSync(join(ROOT, "inputs", ...m![1]!.split("/"))), `${r.key}: ${m![1]} is not in inputs/`).toBe(true);
          expect(sources, `${m![1]} must be listed in inputs/SOURCES.md`).toContain(m![1]!);
        }
        expect(v.sourceRef.length).toBeLessThanOrEqual(500);
      }
    }
  });

  it("no rule expression carries a number of its own: only counting numbers (0, 1, 2); everything else is a parameter or a table", () => {
    for (const r of manifest.rules) {
      for (const v of r.versions) {
        const expr = (v.body as { expression: string }).expression;
        const nums = expr.match(/(?<![\w.'])\d+(\.\d+)?/g) ?? [];
        for (const n of nums) expect(["0", "1", "2"], `${r.key} has the literal ${n} in its expression`).toContain(n);
      }
    }
  });

  it("SOURCES.md lists what could not be sourced", () => {
    expect(sources).toMatch(/## Missing/);
  });

  // D336: the Pag-IBIG rules were written from Circular 460's table as restated in DBM Circular Letter 2024-2, because the agency site
  // blocks scripted downloads. They cite inputs/pagibig/Circular-460.pdf, which the owner saves; until then the provenance test above fails.
  it("Pag-IBIG: both shares are loaded, cite Circular 460, and say they are the builder's reading for the specialist to confirm", () => {
    for (const key of ["ph.pagibig_employee", "ph.pagibig_employer"]) {
      const r = manifest.rules.find((x) => x.key === key);
      expect(r, key).toBeDefined();
      expect(r!.versions[0]!.sourceRef).toMatch(/^inputs\/pagibig\/Circular-460\.pdf \| /);
      expect((r!.versions[0]!.body as { description: string }).description).toMatch(/specialist to confirm/);
    }
  });
});

describe("the SSS table equals the circular's printed Total column", () => {
  // The Total column (employee + employer + EC) of Circular 2024-006, MSC 5,000 to 35,000 in steps of 500, read off the image.
  const PRINTED = [760, 835, 910, 985, 1060, 1135, 1210, 1285, 1360, 1435, 1510, 1585, 1660, 1735, 1810, 1885, 1960, 2035, 2110, 2185, 2280, 2355, 2430, 2505, 2580, 2655, 2730, 2805, 2880, 2955, 3030, 3105, 3180, 3255, 3330, 3405, 3480, 3555, 3630, 3705, 3780, 3855, 3930, 4005, 4080, 4155, 4230, 4305, 4380, 4455, 4530, 4605, 4680, 4755, 4830, 4905, 4980, 5055, 5130, 5205, 5280];
  it("has the 61 printed rows, each row's parts adding to the printed total, with row starts 250 below each salary credit", () => {
    const body = bodyAsOf(manifest, "ph.sss_employee", "2026-06-15");
    const t = body.tables!["sss"] as { rows: Array<{ from: string; to: string | null; values: Record<string, string> }> };
    expect(t.rows).toHaveLength(PRINTED.length);
    t.rows.forEach((r, i) => {
      const v = r.values;
      expect(Number(v["ee_regular"]) + Number(v["ee_mpf"]) + Number(v["er_regular"]) + Number(v["er_mpf"]) + Number(v["ec"]), `row ${i + 1}`).toBe(PRINTED[i]);
      expect(Number(r.from), `row ${i + 1} start`).toBe(i === 0 ? 0 : 5000 + 500 * i - 250);
    });
  });
});

describe("the holiday calendar equals the proclamations, entry for entry", () => {
  // type: 1 regular holiday, 2 special non-working day, 3 special working day. From Proclamations 1006 (s. 2025), 1189 and
  // 1264 (s. 2026) for 2026 and 1427 (s. 2026) for 2027. Weekdays are the ones the proclamations print.
  const D = (date: string, type: 1 | 2 | 3, weekday?: string) => ({ date, type, weekday });
  const y2026 = [
    D("2026-01-01", 1, "Thu"), D("2026-04-02", 1), D("2026-04-03", 1), D("2026-04-09", 1, "Thu"), D("2026-05-01", 1, "Fri"), D("2026-06-12", 1, "Fri"),
    D("2026-08-31", 1, "Mon"), D("2026-11-30", 1, "Mon"), D("2026-12-25", 1, "Fri"), D("2026-12-30", 1, "Wed"), D("2026-03-20", 1, "Fri"), D("2026-05-27", 1, "Wed"),
    D("2026-08-21", 2, "Fri"), D("2026-11-01", 2, "Sun"), D("2026-12-08", 2, "Tue"), D("2026-12-31", 2, "Thu"),
    D("2026-02-17", 2, "Tue"), D("2026-04-04", 2), D("2026-11-02", 2, "Mon"), D("2026-12-24", 2, "Thu"),
    D("2026-02-25", 3, "Wed"),
  ];
  const y2027 = [
    D("2027-01-01", 1, "Fri"), D("2027-03-25", 1), D("2027-03-26", 1), D("2027-04-09", 1, "Fri"), D("2027-05-01", 1, "Sat"), D("2027-06-12", 1, "Sat"),
    D("2027-08-30", 1, "Mon"), D("2027-11-30", 1, "Tue"), D("2027-12-25", 1, "Sat"), D("2027-12-30", 1, "Thu"),
    D("2027-08-21", 2, "Sat"), D("2027-11-01", 2, "Mon"), D("2027-12-08", 2, "Wed"), D("2027-12-31", 2, "Fri"),
    D("2027-02-06", 2, "Sat"), D("2027-03-27", 2), D("2027-11-02", 2, "Tue"), D("2027-12-24", 2, "Fri"),
    D("2027-02-25", 3, "Thu"),
  ];
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  it("the weekdays the proclamations print match the real calendar (catches a mistyped date)", () => {
    for (const h of [...y2026, ...y2027]) if (h.weekday) expect(WD[new Date(`${h.date}T00:00:00Z`).getUTCDay()], h.date).toBe(h.weekday);
  });

  for (const [year, list] of [["2026", y2026], ["2027", y2027]] as const) {
    it(`${year}: the pack lists exactly these days with exactly these types`, () => {
      const rule = manifest.rules.find((r) => r.key === "ph.holiday_type")!;
      const v = rule.versions.find((x) => x.effectiveFrom === `${year}-01-01`);
      expect(v, `a ${year} version`).toBeDefined();
      const table = (v!.body as { tables: { calendar: { rows: Array<{ key: string; values: { type: string } }> } } }).tables.calendar;
      const got = Object.fromEntries(table.rows.map((r) => [r.key, Number(r.values.type)]));
      expect(got).toEqual(Object.fromEntries(list.map((h) => [h.date, h.type])));
    });
  }
});
