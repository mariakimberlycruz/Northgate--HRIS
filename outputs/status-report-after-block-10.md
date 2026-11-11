# Northgate HRIS: status report after Block 10

Written 2026-11-11 for pasting into another chat. It is self-contained: it says what the project is, how it is being built, what is done, what the open decisions and risks are, and what comes next.

## 1. What this is

Northgate HRIS is a multi-tenant HR and payroll SaaS for Philippine SMEs and mid-size enterprises, an internal product. It is being built by Claude Code, one block at a time, from an approved Business Requirements Specification (`brs/BRS-northgate-hris.md`, section 15 is the build plan). The owner starts each block ("Start Block N"), the builder writes tests first for that block's acceptance criteria (AC IDs), builds, runs the checks, reports a done-check and then waits.

Rules the builder works under (from `CLAUDE.md`):
- No statutory rate, bracket or ceiling in code or from memory. They are Country Pack data from official issuances, verified by a payroll specialist. Golden cases in `tests/golden/ph/` are written by the specialist; if code disagrees, the golden case wins.
- Every table has `tenant_id` and forced row-level security. Money is NUMERIC(18,4), never float. No provider SDK outside `platform/adapters`. Locked payroll runs are immutable. The audit write and the business change commit together. Sensitive fields are encrypted and reads are logged.
- Fake data only; no secrets or real employee data in the repo. Free tools only. Do not redesign unless a listed assumption is proven wrong; surface conflicts, never silently reconcile. `inputs/` is human-maintained.
- `progress.md` is updated every session and `decisions.md` gets an entry for every decision.

## 2. Where things stand

Blocks 0 to 10 are done and every decision they produced has been accepted by the owner (as-is). The project is stopped, waiting for the owner. Block 11 has not started and needs the owner's go-ahead plus two inputs (section 6).

| Check | Result at the end of Block 10 |
|---|---|
| Test files / tests | 65 files, 709 tests, all passing |
| Lint and typecheck | clean |
| `pnpm audit --audit-level=high` | 1 moderate (the Block 1 baseline), 0 high |
| Database migrations | 0001 to 0009, applied in the running stack |
| Decisions logged | D1 to D85, all accepted by the owner |
| Version control | nothing committed (the repository has no commits); GitHub Actions has never run |

## 3. What was built, block by block

Technology: TypeScript (ESM), NestJS API, PostgreSQL 16 with forced row-level security, Redis and BullMQ, SeaweedFS (S3-compatible), ClamAV, SMTP (Mailpit in development), pnpm workspaces, Docker Compose (Azure reference deployment, AWS second, Compose fallback), Terraform skeleton.

- **Block 0 (confirmation):** environment, stack and assumptions confirmed.
- **Block 1 (skeleton):** monorepo, CI workflow, Docker Compose stack, Terraform skeleton, adapter scaffolding, lint rules. SeaweedFS chosen as the local S3 store.
- **Block 2 (tenants, identity):** tenants, users, roles and permissions with scopes (own, team, department, company, tenant), MFA, sessions, token handling, lockout, seat limits. AC-01 to AC-09: tenant isolation at the database and API layers, field encryption (AES-256-GCM, per-tenant keys), MFA, permissions.
- **Block 3 (audit, jobs):** hash-chained append-only audit log, access log for sensitive reads, a transactional outbox (retry, lease, dead-letter, replay), scheduler and worker. AC-04, AC-28.
- **Block 4 (workflow engine):** configurable approvals with routing conditions, SLA reminders and escalation, delegation, immutable history, self-approval prevention. AC-10 to AC-12.
- **Block 5 (notifications):** in-app and email, quiet hours, digests, templates and per-tenant branding. SMS and push were cut (needs a paid gateway). AC-13, AC-14.
- **Block 6 (org structure, Core HR, documents):** organisation, employees with effective-dated employment and compensation history, CSV import with dry run, duplicate detection, documents (virus scan, encrypted storage, signed 5-minute links), real team/department/company scopes. AC-15, AC-16.
- **Block 7 (rules engine, Country Pack framework):** a sandboxed expression language (decimal arithmetic, rounding, table lookups), rules as versioned data with a second-person publish step, a statutory verification role, Country Pack install/publish per tenant, and a production-mode gate that refuses unverified statutory rules. No statutory data. AC-18, AC-19.
- **Block 8 (leave):** leave types and policies (tenure, status, sex), accrual schedules, carry-over and expiry, requests through the workflow, an append-only ledger with the balance derived from it, team calendar, entitlements that can come from published rules. AC-17.
- **Block 9 (time and attendance):** shifts (fixed, flexible, rotating roster), append-only raw punches (web clock, import with dedupe), daily computation of worked, late, undertime, overtime and night-differential minutes, holiday and rest-day typing from the calendar, corrections and overtime through the workflow, recompute, a payroll lock on days. AC-20, AC-21.
- **Block 10 (payroll engine core):** pay groups, pay components that point at published rules, runs with a state machine (draft, computed, reviewed, approved, locked, paid, posted, voided), the per-employee pipeline (basic pay, attendance reductions, earnings, gross, pre-tax deductions, employer contributions, tax, other deductions, loans, net), adjustments, loans with amortization schedules, negative-net deferral, immutability enforced by database triggers, and separation of duties enforced in code and by database constraints. Each payroll line records the rule version and formula that produced it. AC-25, AC-26.

## 4. Decisions and conflicts worth knowing

All of D1 to D85 are in `decisions.md`. The ones a reviewer should know about:
- **Statutory data is never in code.** The engine takes premiums, contributions and tax from published rules. Every test figure is synthetic and labelled. The 22:00 to 06:00 night window default comes from the BRS and is listed for the specialist to confirm.
- **Conflicts with the BRS, noted and not hidden:** D29 (workflow conditions use the Rules language, extended in place in Block 7); D60 and D81 (employment's `leave_policy_id` and `pay_group_id` are unused; leave and payroll own their own assignments); D66 (daily attendance is computed by an algorithm from tenant settings, so `attendance_day` stores a settings version and input hash instead of a rule version); D25 (audit log is one table with a chain month, not partitioned).
- **Policy choices made by the builder and accepted by the owner:** how leave accrues and is requested (D57 to D59), how attendance minutes are computed (D67), how pay is calculated (D78: pro-rating of part periods, all approved leave treated as paid, absence and late rates), and who may prepare and approve payroll (D76: the owner and HR hold no payroll permission by default).
- **Scope cut or deferred (D36, D42, D62, D72, D85):** SMS and push; XLSX import and custom fields; hourly leave and leave-to-cash conversion; geofence, selfie and IP allow-list for attendance; parallel run, payslips, bank files, journal and remittance outputs (Block 12); final pay, 13th month, automatic retro adjustments, splitting a pay period when pay changes inside it.
- **Defects found in the builder's own earlier work and fixed:** a trigger on rule sets that would have failed on update (Block 7, fixed in Block 8), an invalid-date check that threw instead of returning a 400 (Block 8), a request-body check running before the object lookup on two payroll endpoints (Block 10). Each was caught by the tests.

## 5. Open items and risks

1. **Nothing is committed, and GitHub Actions has never run.** The CI workflow is untested. There is a git repository on `main` with no commits.
2. **D41 (invite emails)** still needs an owner decision, before Block 15: invitation tokens are still returned by the API instead of being emailed.
3. **D28 controls not built:** a lint or test that rejects decrypting sensitive columns outside the sensitive reader, and a guard on audit payloads.
4. **Not load tested** (Block 14): CSV import of 5000 rows in one transaction, in-memory filtering in list and org-chart reads, payroll computing inside an API call.
5. **Reads of payroll results are permission-gated but not logged one by one** (payslip release logging comes with Block 12).
6. **Manual end-to-end runs through the containers were done for Blocks 1 to 6 only.** From Block 7 on, the full flows (country pack install and verify, leave request to ledger, punch to attendance, payroll run to lock) ran in integration tests against the real Postgres and real services, not as separate manual runs.
7. **Housekeeping for the owner:** a stray placeholder file `C:\RONGAS~2\x.txt` (and its empty folder) was created outside the project by a builder mistake in Block 5; the builder is not allowed to delete it. Docker Desktop's engine has been down at the start of several sessions and had to be started by hand.

## 6. What happens next

- **Block 11 (Philippine Country Pack v1 data and golden datasets, AC-22 to AC-24)** is the first block that needs outside input, and the owner asked to be flagged before it. It will:
  - load statutory data (SSS, PhilHealth, Pag-IBIG, BIR withholding, holiday proclamations, DOLE premium guidance) only from official documents placed in `inputs/`;
  - mark every rule "unverified" and block production use until a payroll specialist verifies it;
  - match golden cases written by the specialist "to the centavo".
- **Needed before starting:** the official issuances in `inputs/` (currently empty) and a payroll specialist for the golden cases and verification. If the specialist is not available yet, the block can load the documents provided as unverified and stop there.
- **Remaining blocks:** 12 (payslips, bank files, journal entries, remittance and BIR outputs, parallel-run mode), 13 (reporting, dashboards, employee and manager self-service screens, integration API and webhooks), 14 (hardening: security review, pen test, backup and restore drill, load test, privacy documents), 15 (pilot tenant and parallel run, owner-led).

## 7. Where to look

- `brs/BRS-northgate-hris.md`: the specification. `CLAUDE.md`: the working rules.
- `decisions.md`: D1 to D85. `progress.md`: a dated entry per block, including every mistake the builder reported.
- `docs/data-dictionary.md`: every table and permission added per migration.
- `platform/*`: one package per module (db, identity, tenant, audit, jobs, workflow, notifications, hr, documents, rules, leave, attendance, payroll, adapters). `apps/api`, `apps/worker`: the API and the worker. `tests/integration`: the tests for each acceptance criterion.
