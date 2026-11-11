# Golden cases for the Philippine Country Pack (tests/golden/ph)

**Development only.** Nothing in this folder, and nothing in the pack, has been verified by a payroll specialist. No payroll output from it may be used for real pay (BRS A8, CLAUDE.md).

## Two kinds of case

| Folder or file | Written by | Authority |
|---|---|---|
| `specialist/*.json` | The payroll specialist, by hand, from their own working | **Wins.** If the code, the pack data, or a document-derived case disagrees with a specialist case, the specialist case is right and the code or data is changed (BRS 9.1, CLAUDE.md). |
| `document-derived.json` | The builder (Claude Code) | Only as good as the cited document. Each case was worked by hand from a table in `inputs/`, with the working shown, before the rule data was written. Labelled DOCUMENT-DERIVED in its `label`. A specialist case on the same point replaces it. |

The tests (`ph-pack.golden.test.ts`) run every case in both places against the rule data in `platform/country-packs/ph/v1/manifest.json`, to the centavo, and read `specialist/*.json` automatically. Files whose names start with `_` are ignored (the template).

## Adding a specialist case

1. Copy `specialist/_template.json` to `specialist/<your-name>-<topic>.json`.
2. Fill in `label` (who you are and the date), `asOf` (the date whose rule versions apply), and the cases.
3. For each case give: `id` (unique), `inputs` (exactly the variables the rule declares), `expected` (the value you worked out, per rule key, as a string, or true/false), `working` (your calculation, line by line, so a reviewer can follow it), and `source` (the document, page or section, and its effective date).
4. Do not copy an expected value out of the code or out of `document-derived.json`. A case that only repeats the code proves nothing.
5. Run `pnpm test tests/golden`. A failure means the code or the data is wrong, or your case is: resolve it with the builder, and the specialist's reading of the law decides.

## Rule keys and their inputs

The keys are in `platform/country-packs/ph/v1/manifest.json` (`rules[].key`); each rule's `body.variables` lists the inputs it takes. Money is a decimal string. Amounts are rounded half up to the centavo where the rule says so.

## What the pack does not cover (see inputs/SOURCES.md, "Missing")

Pag-IBIG (no official circular could be downloaded), weekly and daily withholding tables, regional minimum wage rates, final pay, and the government remittance files.
