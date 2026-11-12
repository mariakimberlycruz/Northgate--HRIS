# Runbook: publish a Country Pack version

A Country Pack holds a country's statutory rules (rates, brackets, ceilings, holidays, leaves) as **data**. No rate, bracket or ceiling is ever put in code or taken from memory. Pack content comes only from official issuances saved in `inputs/` and listed in `inputs/SOURCES.md` with title, agency, effective date and URL. The payroll specialist's golden cases in `tests/golden/ph/` outrank code: if they disagree, the golden case wins.

## Roles

Installing and publishing need **two different platform administrators** (four-eyes). Marking a rule **verified** is done only by the payroll specialist (BRS 9.1); until a specialist exists every rule stays `unverified` and **production mode is refused** for any company using the pack.

## Steps (for a new version, e.g. PH v2)

1. Place the official documents in `inputs/<agency>/` (never auto-overwritten) and add them to `inputs/SOURCES.md`. List anything missing as missing. (Open today: the Pag-IBIG circular.)
2. Update `platform/country-packs/<country>/<version>/manifest.json`: every figure carries a `source_ref` to a line in SOURCES.md and an effective date. The pack's tests refuse a figure without a source.
3. The payroll specialist writes or updates golden cases in `tests/golden/<country>/`. Run `pnpm test`: the provenance tests and golden tests must pass.
4. First administrator: `POST /v1/platform/tenants/:id/country-pack` with the manifest (install into the company). Second administrator: `POST /v1/platform/tenants/:id/country-pack/publish`. Published versions are immutable: a correction is a new version.
5. The specialist verifies rules one by one: `POST /v1/platform/tenants/:id/rule-versions/:versionId/verify`. Only when every rule a company uses is verified can `PATCH .../production-mode` turn on.
6. Existing locked runs are never recalculated under the new version (they keep the version they were computed with). `POST /v1/payroll/runs/:id/verify` still passes after a pack change, because it recomputes with the run's own frozen rule version.
7. Record the decision in `decisions.md`; note the effective date: a version applies by pay-period date.

## Rolling back

Publish the previous content as a new version. Never edit or delete a published one.
