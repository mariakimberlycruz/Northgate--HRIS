# Northgate HRIS: Payroll, everything in one place (DRAFT)

Status: draft for owner review. Nothing here goes to a client until approved.
Sources: `apps/web/src/staff/routes.tsx` (screens), `platform/identity/src/rbac.ts` and `areas.ts` (roles and access), `platform/payroll/src/service.ts` (run workflow), `outputs/country-pack-ph-v1-rules.md` (rules). Read from the code; not run end to end for this document.

## 1. What "Payroll" is as a deployment batch

Payroll is sold as Foundation + Payroll. Time clock collection (Biometrics) can be added as the second batch.

| Part | What it includes |
|---|---|
| **Foundation (required)** | Sign-in and two-step verification, Users and roles, Company settings, People and Org chart. Payroll cannot run without employee records and users. |
| **Payroll** | The 15 screens in section 2 |
| **Payroll inputs** | Time and leave data, entered or imported by hand. Or, with Biometrics added, collected from the time clocks before the run. |
| **Payslips for staff** | The "Payslips" screen under My work, so each employee sees their own payslip |

## 2. Payroll screens (the Payroll menu)

| Screen | What it is for | Needs |
|---|---|---|
| Pay runs | List, start and work a run (compute, review, approve, lock) | payroll.read |
| Pay run, Run outputs, Variance, Pay breakdown | Detail of one run, its files, change against the last run, one person's pay | payroll.read |
| Pay groups | Who is paid together, pay frequency (monthly, twice-monthly) | payroll.read |
| Salaries in bulk | Change many salaries at once | compensation.manage |
| Components | Earning and deduction components | payroll.read |
| Pay items | Recurring pay items per person | payroll.read |
| Loans | Employee loans and their installments | payroll.read |
| Adjustments | One-time additions or deductions | payroll.read |
| Opening year to date | Year-to-date totals for people already paid this year (needed for tax annualization) | payroll.read |
| Statutory rules sign-off | The payroll head signs off each statutory rule | rules.signoff |
| Statutory and bank outputs | Payslips, payroll register, bank files, accounting journal, remittance files, BIR data | payroll.read |
| Parallel run | Import the old system's results and compare | payroll.read |

Related screens outside the Payroll menu: Statutory rules (admin rules tab), Reports, and "Payslips" under My work.

## 3. How a pay run moves

1. **Prepare**: the payroll officer starts a run for a pay group and period.
2. **Compute**: the system computes every person. Errors must be fixed, or the person excluded with a reason.
3. **Review**: the payroll officer reviews. Flagged people need a comment before review.
4. **Approve**: the payroll approver approves (blocked while any error is unresolved).
5. **Lock**: the approver locks the run. From here it never changes. Adjustments and loan installments used are marked applied, and converted leave leaves the ledger.
6. **Outputs**: payslips, register, bank file, journal, remittances, BIR data are generated.
7. **Paid / posted**: payment reference recorded. A mistaken run can be voided; a locked run is corrected in the next run, never edited.

**Separation of duties is enforced.** Whoever prepared or computed a run cannot approve or lock it; the attempt is refused with "separation_of_duties" and recorded in the audit log (`platform/payroll/src/service.ts`, `sodDenied`). This corrects my earlier note that no such check was found: it exists. One person holding both Payroll Officer and Payroll Approver can still do each job on different runs, but not on the same run.

## 4. Who does what in payroll

| Position | Role | Payroll powers |
|---|---|---|
| Payroll preparer | **Payroll Officer** | Prepare, compute, review runs; manage salaries and pay items; read and manage rules; reports; collect time clock data; certificates. Sees salary, bank account and government IDs. |
| Payroll signer (a different person) | **Payroll Approver** | Read runs, approve and lock; publish rules; reports. Sees salary but not bank account or government IDs. |
| Company payroll head | **Payroll Rules Sign-off** | Signs off statutory rules |
| Payroll specialist (verifier, external or internal) | **Payroll Specialist (verifier)** | Verifies the Country Pack rules. Not assigned yet. |
| Business owner | **Tenant Owner** | Everything, plus gives the owner-only roles |
| HR head | **HR Admin** | People and time side; not the payroll run powers |
| Auditor | **Auditor / Read-only** | Reads, including audit and access logs |
| Time clock owner | **IT / Device Admin** | Manages devices only; payroll just collects |
| Every employee | **Employee** | Own payslips |

All of Payroll Officer, Payroll Approver, Payroll Specialist and Payroll Rules Sign-off are owner-only roles: only the Tenant Owner can give them. They also need two-step sign-in.

**Custom roles (access areas) for payroll today:** only two exist.
- "Payroll: view runs" (read-only; Payroll menu, runs and results).
- "Payroll: collect time clock data" (needs view runs; reads clocks and imports USB files, cannot add devices).

Preparing, approving, salaries, pay items, loans, rules and outputs have no custom-role area; they come with the built-in roles.

## 5. Payroll rules (Country Pack, Philippines)

- The pack covers SSS (employee, employer, EC), PhilHealth, withholding tax (monthly and semi-monthly), annual tax due, year-end adjustment, and the 13th-month taxable excess. Rates, brackets and ceilings are data with a source document, never in code.
- Golden test cases in `tests/golden/ph/` are written by the payroll SME; if code disagrees, the golden case wins.
- **Every rule is marked "unverified" until a payroll specialist verifies it. Production use is blocked until then** (CLAUDE.md, Block 11). No payroll specialist or labor-law reviewer is assigned yet.

## 6. Payroll deployment checklist

Before the client starts:
1. Foundation ready: company set up, users created, owner plus a backup owner, two-step sign-in on.
2. Roles assigned: a Payroll Officer and a different Payroll Approver, plus the Rules Sign-off person.
3. Pay groups, components and pay items set up; opening year-to-date loaded for anyone paid earlier in the year.
4. Employee import dry-run done and data-cleaning checklist closed.
5. Bank file layout, remittance layouts and journal mapping set for the client's bank and accounting.
6. Statutory rules loaded from official issuances in `inputs/`, verified by a payroll specialist (blocker).
7. Parallel run for 2 to 3 consecutive cycles, variances explained (BRS 18, AC-27). Client keeps its old payroll until two clean live cycles.
8. Training: payroll and HR team, plus a short guide for employees on payslips.

If Biometrics is part of the first batch: clock models and USB formats confirmed, each employee's device ID matched, and someone named to fix wrong punches.

## 7. Gaps and decisions for the owner

1. **No per-client module switch.** A Payroll-only client still gets every module in the build; the others are only hidden by role. Needs a decision (next free decision number is D345).
2. **Custom-role coverage for payroll is thin**: there is no area for preparing, approving, pay items, loans, salaries, rules or outputs.
3. **Statutory verification** has no assigned person yet (blocker for any production use).
4. **Time and leave inputs** for a Payroll-only client are manual or imported until Biometrics or Time and Leave is added.
5. **Known limits from earlier work**: only monthly and twice-monthly pay frequencies; leave year is the calendar year.
