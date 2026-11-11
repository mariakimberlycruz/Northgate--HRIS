import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runRule, validateRuleBody, type RuleBody } from "@northgate/platform-rules";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, "..", "..", "..");
export const MANIFEST_PATH = join(ROOT, "platform", "country-packs", "ph", "v1", "manifest.json");

export interface Version {
  effectiveFrom: string;
  sourceRef: string;
  body: unknown;
}
export interface PackRule {
  key: string;
  ruleType: string;
  name: string;
  versions: Version[];
}
export interface Manifest {
  packKey: string;
  packVersion: string;
  countryCode: string;
  rules: PackRule[];
}
export interface GoldenCase {
  id: string;
  asOf?: string;
  inputs: Record<string, string | boolean>;
  expected: Record<string, string | boolean>;
  working: string;
  source: string;
}

export const loadManifest = (): Manifest => JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;

/** The version in force on a date: the latest one that starts on or before it, like RuleService.resolve. */
export function versionAsOf(rule: PackRule, asOf: string): Version {
  const v = rule.versions.filter((x) => x.effectiveFrom <= asOf).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
  if (!v) throw new Error(`${rule.key} has no version in force on ${asOf}`);
  return v;
}

export function bodyAsOf(m: Manifest, key: string, asOf: string): RuleBody {
  const rule = m.rules.find((r) => r.key === key);
  if (!rule) throw new Error(`rule ${key} is not in the pack`);
  return validateRuleBody(versionAsOf(rule, asOf).body);
}

export function runPackRule(m: Manifest, key: string, asOf: string, inputs: Record<string, unknown>): string | boolean {
  return runRule(bodyAsOf(m, key, asOf), inputs).value;
}

export function loadGoldenFiles(): Array<{ file: string; label: string; asOf: string; cases: GoldenCase[] }> {
  const dir = join(ROOT, "tests", "golden", "ph");
  const files = [join(dir, "document-derived.json")];
  const specialist = join(dir, "specialist");
  if (existsSync(specialist)) for (const f of readdirSync(specialist)) if (f.endsWith(".json") && !f.startsWith("_")) files.push(join(specialist, f));
  return files.map((f) => {
    const j = JSON.parse(readFileSync(f, "utf8")) as { label: string; asOf: string; cases: GoldenCase[] };
    return { file: f, label: j.label, asOf: j.asOf, cases: j.cases };
  });
}
