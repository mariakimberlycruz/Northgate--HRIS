# Northgate HRIS: status report after Block 15 (mock-cloud edition)

Written 2026-11-13 for pasting into another chat. It is self-contained: what the project is, how it is built, what is done, what is open, what only the owner can supply, and some questions worth asking. It is written by the builder (Claude Code), so it describes the builder's own work; where something was not independently checked it says so.

## 1. What this is, and the rules it is built under

Northgate HRIS is a multi-tenant HR and payroll SaaS for Philippine SMEs and mid-size enterprises (an internal product). Claude Code builds it one block at a time from an approved Business Requirements Specification (`brs/BRS-northgate-hris.md`, build plan in section 15). "Start Block N" means: write tests for that block's acceptance criteria (AC) first, build, report the done-check, then wait.

Standing rules (`CLAUDE.md`):
- No statutory rate, bracket or ceiling in code or from memory. They are Country Pack data from official issuances, verified by a payroll specialist. Golden cases in `tests/golden/ph/` are the specialist's; if code disagrees, the golden case wins.
- Every table has `tenant_id` and forced row-level security. Money is NUMERIC(18,4), never float. No provider SDK outside `platform/adapters`. Locked payroll runs are immutable. The audit write and the business change commit together. Sensitive fields are encrypted and every read is logged.
- Fake data only; no secrets or real employee data in the repo. Free tools only, no third-party reviewers. Drafts only for anything external. Local commits on `main`; nothing pushed, no remote.
- Do not redesign unless a listed assumption is proven wrong; surface conflicts. `inputs/` is human-maintained. `progress.md` and `decisions.md` are updated as work happens.

## 2. Where things stand

| Item | State |
|---|---|
| Blocks | 0 to 14 done and committed; Block 15 done only in a mock-cloud form (below); **the real pilot (Block 15 proper) has not started** and cannot until outside parties exist |
| Tests | 87 files, 1,029 passing, 1 todo (Pag-IBIG, because its source document is missing) |
| Lint, typecheck, build | clean |
| `pnpm audit --audit-level=high` | 1 moderate (a dev-time linter dependency), 0 high |
| Migrations | 0001 to 0012, applied to the running development stack |
| Decisions | D1 to D119 logged. All reviewed by the owner except **D115** (administrator controls), built after the last review |
| Version control | 14 local commits on `main`, nothing pushed, GitHub Actions has never run |
| Production | **Not allowed.** Every Country Pack rule is "unverified"; production mode is refused until a payroll specialist verifies them |

## 3. What was built, block by block

Technology: TypeScript (ESM), NestJS API, React 19 + Vite web app, PostgreSQL 16 with forced RLS, Redis and BullMQ, SeaweedFS (S3), ClamAV, SMTP (Mailpit in dev), pnpm workspaces, Docker Compose (Azure reference deployment, AWS second, Compose fallback).

- **0 to 5 (foundation):** monorepo, CI file, Compose stack, Terraform skeleton (never applied); tenants, identity, roles with scopes, mandatory MFA for privileged roles, sessions, lockout, seat limits (AC-01 to AC-09); hash-chained audit log, access log, outbox, scheduler (AC-04, AC-28); workflow engine (AC-10 to AC-12); notifications (AC-13, AC-14; SMS and push cut).
- **6 (Core HR):** organisation, employees with effective-dated history, CSV import with dry run, documents (virus scan, encrypted, signed links), encrypted government IDs and bank numbers read only through a logged reader (AC-15, AC-16).
- **7 (rules engine):** sandboxed expression language, versioned rules with two-person publish, Country Pack install/publish per company, a statutory verification role (AC-18, AC-19).
- **8 and 9 (leave, attendance):** leave ledger with derived balance, accrual, carry-over; punches, shifts, overtime, night differential (AC-17, AC-20, AC-21).
- **10 (payroll core):** run state machine, compute pipeline, lock with database-level immutability, adjustments, loans, separation of duties (AC-25, AC-26).
- **11 (Philippine Country Pack v1):** 22 rules (SSS, PhilHealth, BIR withholding with annualisation, 13th month, holiday premiums, overtime, night differential, leaves, holiday calendar) loaded only from official documents saved in `inputs/` and listed in `inputs/SOURCES.md`; **every rule unverified**; golden cases derived from the documents (AC-22 to AC-24). **Pag-IBIG is missing: its circular was not supplied.**
- **12 (payroll outputs):** payslip PDF, register, bank file layouts (configurable templates), journal export, remittance and BIR data as CSV, variance and parallel-run comparison (AC-27). Agency and bank layouts to be supplied by the owner (Block 12b).
- **13 (reporting, self-service, integration):** semantic reporting layer with row and field security, saved and scheduled reports, dashboards as an API; an employee/manager self-service web app (8 screens, mobile layout, axe checks); API keys, OAuth client credentials, signed webhooks with retries (AC-29 to AC-31; AC-34 only partly met: no real screen-reader pass). HR screens are not built (Block 13b).
- **14 (hardening):** in-house security review of the auth layer and HTTP edge (`outputs/security-review-report.md`, S1 to S19: strict request schemas, security headers, body-size limits, rate limits on sign-in and token calls, audit guard that refuses sensitive values, a source scan that fails the build if sensitive decryption appears outside the logged reader); payroll recompute check (`POST /v1/payroll/runs/:id/verify`); per-company data-key rotation; restore drill and point-in-time recovery drill (AC-32 met on the Docker fallback: 83 tables, 81,895 rows, 3 locked runs and 1,002 people recomputed and matched, 1,003 stored objects decrypted); load test (AC-33 met: 500-person payroll in 33 to 43 s against a 600 s budget; 100 users for 91 s at p95 172 ms against 800 ms, 0 server errors, on one laptop so not production capacity); eight runbooks (`docs/runbooks/`); privacy drafts (`docs/privacy/`: record of processing, privacy notice template, impact assessment, data subject requests, retention schedule).
- **14b (administrator controls):** disable a user, end a user's sessions, reset two-factor, reset password (one-time link): owner-only for privileged targets, never on yourself, audited (D115).
- **15, mock-cloud edition (the owner has no Azure or AWS account):** AWS KMS and Azure Key Vault key adapters, a master-key move tool (`infra/ops/rewrap-master-key.mjs`: dry run, resumable, audited), tested against an AWS KMS mock (real wire protocol, fake keys, compose profile `mockcloud`, also started in CI) and a stand-in written for Azure. Proven on the dev database both ways (local key to the AWS mock and back) with the stack and restore drill running on the mock in between. **Not proven against the real services** (checklist in `outputs/mock-cloud-report.md`).
- **15 addendum, year-to-date opening import (D119):** a payroll officer loads each person's taxable income and tax already withheld by the previous payroll (`POST /v1/payroll/opening-ytd/import`), so annualised withholding is right for a company starting mid-year; all or nothing, frozen once the person has a locked run in that year. Tested with made-up figures; **no payroll specialist has reviewed what belongs in "taxable income"**.

## 4. The go-live gate (`outputs/go-live-gate.md`)

BRS go-live criteria: AC-01 to AC-34 pass, security review closed, DR drill passed, DPO sign-off, pilot parallel run converged.

| Criterion | Status |
|---|---|
| AC-01 to AC-33 on the dev stack | Met in development |
| AC-34 accessibility / AC-30 mobile | Partly met (automated checks only) |
| Security review closed | **Open**: in-house only; pen test not done (decided "later, before the pilot"); rate limits per process; no CSP on the web host; cloud key adapters mock-tested only |
| DR drill passed | Met on the Docker fallback only; object-store restore, cloud point-in-time recovery and cross-region not drilled |
| DPO sign-off | **Not possible**: no DPO |
| Payroll specialist verification | **Not possible**: no specialist; Pag-IBIG circular missing |
| Pilot, parallel run | **Not started** |

## 5. Open items and known gaps

- **Cloud:** no account; Terraform never applied; key adapters mock-tested only; re-enabling a disabled user not built.
- **Privacy (BRS 7.5):** data subject request tooling, retention and purge jobs, consent records, the data processing agreement and the Singapore transfer paperwork are not built or written. Documents are drafts nobody has signed off.
- **Security:** third-party penetration test not done; web app security headers; per-process rate limits; GitHub Actions never run.
- **Payroll:** all statutory rules unverified; Block 12b (agency and bank layouts) waiting on the owner; year-to-date import not reviewed by a specialist; JSON only (CSV later).
- **Product:** HR screens (Block 13b), a real screen-reader pass, invite e-mail (D41: invitation and reset links go to the administrator), SSS/PhilHealth/Pag-IBIG year-to-date not carried.
- **Housekeeping:** a stray folder `C:\RONGAS~2\...` outside the project (created by builder path mistakes in Blocks 5 and 13) needs deleting by the owner; fake demo and load-test companies remain in the local dev database.

## 6. What only the owner can supply

A cloud account (Azure or AWS); a payroll specialist and their golden cases; a DPO; a labor-law reviewer; a pilot company (about 100 to 200 employees) with its data; the mail service decision; a named support owner; the decision on a third-party penetration test; the Pag-IBIG circular in `inputs/pagibig/`; agency and bank file layouts.

## 7. Builder mistakes disclosed over the project (selected)

Tests-first held only partly in several blocks (edge probes, rotation test, load script written alongside or after the code); my own tests caught several defects that were fixed (body judged before object lookup, a 500 on a malformed id, a webhook target check allowing plain http, an audit regex bug); the load script failed on my own set-up errors and left fake companies behind; I twice described API calls that do not exist and corrected them after checking the code; I wrote that a year-to-date import existed before checking, found it did not, and then built it; several shell patches failed on quoting and wrote nothing; two scratch files landed outside the project through path typos.

## 8. Questions worth putting to Claude chat

1. With no cloud account yet, is it sensible to keep building against mocks, or should the next effort wait for a real Azure or AWS subscription? What would a minimal first real-account test look like?
2. What should a payroll specialist check first in the Country Pack and in the year-to-date opening import (what goes into "taxable income" from a previous provider)?
3. How should a small company without a DPO handle RA 10173 duties before a pilot (registration, DPA with a customer, breach notice within 72 hours)?
4. Is a self-review plus the in-house probes enough for a pilot of one friendly customer, or is a third-party pen test a hard gate?
5. Which of the unbuilt items should come first while waiting for outside parties: Block 12b, 13b, the privacy tooling, or training and support documents?

Where to look: `progress.md` (session log with each block's done-check and mistakes), `decisions.md` (D1 to D119 with reasons and trade-offs), `outputs/` (reports), `docs/runbooks/` and `docs/privacy/`.
