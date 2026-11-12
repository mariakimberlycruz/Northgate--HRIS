# Go-live gate (BRS section 18 criteria), status on 2026-11-12

BRS go-live criteria: "AC-01 to AC-34 pass (except cut items agreed in writing), security review closed, DR drill passed, DPO sign-off, pilot parallel-run converged." Pilot: one friendly company of about 100 to 200 employees, run by the owner. **Not started: nothing in the list below that needs a person outside this build exists yet.** Standing rule: development uses fake data only; no production use until a payroll specialist verifies the Country Pack.

| Criterion | Status | Evidence / what is missing |
|---|---|---|
| AC-01 to AC-33 pass on the dev stack | **Met in development** | Full suite: 86 files, 1,020 tests passing, 1 todo (Pag-IBIG). Block reports in `progress.md` |
| AC-34 accessibility and AC-30 mobile | **Partly met** | Automated axe and keyboard checks pass; no real screen reader pass (D106, checklist `outputs/screen-reader-checklist.md`) |
| Cut items agreed in writing | **Not done** | Nothing cut formally; D107 lists what was not built (XLSX, rich dashboards, push/SMS, accounting API); owner to confirm in writing |
| Security review closed | **Open** | In-house review done (`outputs/security-review-report.md`); open: pen test decision (O1), per-process rate limits (O3), web headers (O4), first CI run (O5); cloud KMS built against mocks only (O2, `outputs/mock-cloud-report.md`) |
| DR drill passed | **Met on the Docker fallback only** | `outputs/dr-drill-report.md`; to repeat in the real environment, including object store and master key |
| DPO sign-off | **Not possible** | No DPO. Privacy drafts exist (`docs/privacy/`); P1 to P7 open: DPA, subject request tooling, retention jobs, consent records, Singapore transfer paperwork |
| Payroll specialist verification | **Not possible** | No specialist. Every Country Pack rule is `unverified`; production mode refused. Pag-IBIG circular still missing in `inputs/pagibig/` |
| Labor-law reviewer | **Not assigned** | Needed for leave rules and retention periods |
| Pilot company, import of real data | **Not started** | Employee import exists (Block 6) and an opening leave balance can be entered as a ledger adjustment (Block 8, `POST /v1/leave/employees/:id/adjustments`). **Gap found while writing this: there is no way to load a person's year-to-date payroll totals from the customer's previous payroll, which the BRS (section 18, Migration) needs for tax annualisation in a go-live part-way through a year; the year-to-date figures today come only from earlier locked runs inside the system.** No real data allowed yet; data-cleaning checklist and templates not written |
| Parallel run, 2 to 3 cycles | **Not started** | Parallel-run mode and comparison exist (Block 12, AC-27 on fake data); needs the customer's own payroll results to compare, and the specialist |
| Agency and bank file layouts | **Open** | Block 12b: layouts to be supplied by the owner |
| HR screens | **Open** | Block 13b: HR work is API-only today |
| Invite e-mail | **Open** | D41: until a mail service is chosen, invitation and reset links go to the administrator |
| Real cloud environment | **Not started** | No account. Terraform is a skeleton, never applied. KMS adapters exist and are tested against mocks |
| Training, support owner, SLAs | **Not started** | Named support owner needed (BRS 7.4 SLAs); two sessions for HR and payroll, one for managers, an employee guide |
| Rollback plan for the customer | **Owner decision** | Customer keeps their old payroll running until two clean live cycles (BRS 18) |

## What can be done before the pilot without any outside party

1. A year-to-date opening import for payroll (gap above), with the payroll specialist's input on what the tax calculation needs.
2. Block 12b and 13b once the owner supplies layouts and decides priorities.
3. The privacy tooling P2 to P6 on draft rules (owner chose "before real data").
4. Data-cleaning checklist and import templates (CSV) for the pilot company.
5. Training and support documents drafted for the owner's review.

## What only the owner can supply

A cloud account; a payroll specialist and the golden cases; a DPO; a labor-law reviewer; a pilot company and its data; the mail service decision (D41); a named support owner; the decision on a third-party penetration test (O1).
