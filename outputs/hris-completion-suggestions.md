# What Northgate HRIS still needs to be complete — suggestions

Written 2026-11-18 by the builder (Claude Code), for the owner. Based on the BRS (`brs/BRS-northgate-hris.md`), `outputs/go-live-gate.md`, `progress.md` and decisions D1–D177, and a search of the code. Nothing here is built yet; each item waits for the owner's yes, and for the people named where the law or payroll rules are involved.

**Where it stands:** blocks 0–14 are built and tested, plus HR screens, privacy tooling, the phone app (iOS, Android, web), My time dashboard and the manager's team time card. What blocks go-live is mostly **people the project does not have yet**, not code. A real gap list for the product is below.

---

## A. Blocked on people (no code can fix these)

| # | Needed | Why it blocks |
|---|---|---|
| A1 | **Payroll specialist** | Every Country Pack rule is "unverified"; production is refused until they verify (BRS 9.1). They also write the golden cases. |
| A2 | **Pag-IBIG circular** in `inputs/` | Pag-IBIG contributions are not computed at all (1 test still "todo"). |
| A3 | **DPO** and **labor-law reviewer** | Privacy sign-off; leave rules and retention periods are placeholders. |
| A4 | **Bank and agency file layouts** (Block 12b) | Bank file and remittance files are configurable templates waiting for the real layouts. |
| A5 | **Pilot company** | The parallel run (2–3 payroll cycles) is the go-live test. |
| A6 | **Cloud account**, pen-test decision, named support owner | Terraform never applied; key vault tested on mocks only. |

---

## B. Suggested features — Must have for a Philippine HRIS

| # | Feature | What it does | Size | Needs |
|---|---|---|---|---|
| B1 | **Final pay and separation** | Separate an employee (resignation, end of contract, termination) and compute last pay: salary to last day, pro-rated 13th month, convertible unused leave, loans still owed, tax refund or payable. Clearance checklist (equipment, accountabilities) before release. Release deadline tracked. | L | Specialist for the rules; DOLE issuance in `inputs/` |
| B2 | **BIR Form 2316** per employee | The yearly certificate of pay and tax withheld every employee must receive; also needed when someone leaves mid-year. Today only 1601-C and 1604-C data exist. | M | Specialist; BIR form layout in `inputs/bir/` |
| B3 | **Year-end tax adjustment run** | The December (or last-pay) true-up of withholding tax with refund or extra deduction, shown on the payslip. | M | Specialist |
| B4 | **Probation and regularization tracker** | Alert HR and the manager before a probationary employee's evaluation date (e.g. Mia Flores), record the decision, change the employment type on the right date. | S | Labor-law reviewer for the period |
| B5 | **Certificate of Employment (COE)** | Employee requests a COE from the app; HR approves; a PDF with the company letterhead is generated and logged. One of the most common HR requests. | S | — |
| B6 | **Employee profile change requests** | Employee updates address, phone, emergency contact, civil status, dependents (affects tax/benefits) from the app; HR approves before it changes the record. Today only HR can edit. | M | — |

## C. Suggested features — Should have (daily operations)

| # | Feature | What it does | Size | Needs |
|---|---|---|---|---|
| C1 | **Late / absent alerts for managers** | At shift start + grace period, notify the manager who has not clocked in; daily summary of exceptions. Builds on the new team time card. | S | — |
| C2 | **Clock-in location and photo** (phone) | Optional per company: record GPS position and/or a selfie with each punch; allowed-area check (geofence). Was a BRS cut item because there was no native app; now there is. | M | Owner decision + DPO (location and photos are personal data) |
| C3 | **Push notifications** (phone) | Approvals waiting, request approved, payslip ready. Was a BRS cut item; the native app makes it possible. | M | Owner decision; Expo/APNs/FCM accounts |
| C4 | **Shift swap and roster planner** | Manager drag-and-drop weekly roster; employees request a shift swap; manager approves. | M | — |
| C5 | **Document expiry reminders** | Contracts, licences, IDs, medical certificates: reminder N days before expiry to HR and the employee. | S | — |
| C6 | **Onboarding checklist** | New hire tasks for HR, IT, manager and the employee (documents to submit, accounts, orientation) with due dates. BRS Phase 2. | M | — |
| C7 | **Org chart view** | Visual reporting lines from the existing organisation data. | S | — |
| C8 | **Excel (XLSX) export** of reports | Reports export CSV only (D107); HR teams expect Excel. | S | — |
| C9 | **HR analytics dashboard** | Headcount trend, turnover, overtime cost, absenteeism, leave liability. BRS cut item 1 ("rich dashboards"). | M | — |

## D. Developer and project health (do soon)

| # | Item | Why |
|---|---|---|
| D1 | **Commit the work** | Many changes since the last commit (phone app, web redesign, My time, logo, team time card) are not committed. One bad step could lose them. |
| D2 | **Run this folder's own backend** | The running backend is the older Downloads copy, so the newer demo seed (D175) is not in use. Make the API port configurable (3000 is taken by another app), then run this copy and retire the other. |
| D3 | **Easy developer sign-in** | Fixed dev password for the demo and "Sign in as…" buttons in dev builds only (stripped from production, tested). Two-step stays on. |
| D4 | **Full test suite + end-to-end** | Run `pnpm check` with its own Postgres; the web e2e tests have not run since the redesign. |
| D5 | **One web front end** | There are now two browser apps (`apps/web` and the phone app's web build, D173). Pick one to avoid building every screen twice. |
| D6 | **Real phones and screen readers** | Nothing has been tried on a real iPhone/Android or with VoiceOver/TalkBack yet. |
| D7 | **First CI run** | GitHub Actions has never run (no remote yet; owner decides). |

## E. Not suggested for Release 1 (BRS says later)

Recruitment, performance reviews, training, expense claims, SSO, AI features, other countries, direct bank/BIR/SSS submission. Listed so they are a deliberate choice, not a gap.

---

## Recommended order

1. **D1** commit, **D2** run this copy's backend, **D3** easy sign-in — a day of work, removes daily friction.
2. **B5** COE, **B4** probation tracker, **C1** late/absent alerts, **B6** profile changes — no outside people needed, visible value.
3. **B1** final pay and **B2/B3** BIR 2316 and year-end — build the framework now; the rules stay "unverified" until the specialist arrives.
4. **C2/C3** location and push — after the owner and DPO decide.
5. **A1–A6** in parallel: find the payroll specialist and the pilot company — these decide when go-live can happen.
