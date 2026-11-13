# Privacy documentation (Data Privacy Act of 2012, RA 10173)

**Status: DRAFTS prepared by the builder on 2026-11-12. Not reviewed by a Data Protection Officer or counsel. Nothing here has been sent to a customer, an agency or a data subject, and nothing here is legal advice.** The BRS (7.5, A6, A8) makes these a go-live criterion: "DPO sign-off". **No DPO is assigned** (A8: deferred), so the sign-off cannot happen yet.

| Document | What it is | State |
|---|---|---|
| [record-of-processing.md](record-of-processing.md) | What personal data the product holds, why, where, who can see it, how long | Draft, derived from the data dictionary and code |
| [privacy-notice-draft.md](privacy-notice-draft.md) | A privacy notice an employer (the customer) can adapt for its employees | Template draft |
| [privacy-impact-assessment-draft.md](privacy-impact-assessment-draft.md) | Impact assessment, with the cross-border transfer (Singapore) | Draft with open risks |
| [data-subject-requests.md](data-subject-requests.md) | How a request to access, correct, or erase is handled, and what the tooling does and does not do | Draft procedure; **tooling built 2026-11-13** (D142 onward) |
| [retention-schedule.md](retention-schedule.md) | Default retention periods (BRS 8.5) and what enforces them | Draft; **retention and purge jobs built, with limits** (below) |
| [consent-and-legal-basis.md](consent-and-legal-basis.md) | Consent and legal-basis records, per person and purpose | Draft; built, nothing yet acts on a withdrawal |
| [purge-guards.md](purge-guards.md) | D149 in plain language: the delete guards and the pay-history guard, and the tests that prove them | Draft |
| [backups-and-erasure.md](backups-and-erasure.md) | What remains after an erasure, until when, what to do after a restore, and the notice wording | Draft |
| [breach-register.md](breach-register.md) | The breach register, the 72-hour clock, and the NPC deadline with its sources | Draft; built; **cites the NPC's own pages** |
| Breach procedure | [../runbooks/incident-and-breach.md](../runbooks/incident-and-breach.md) | Draft |

## Roles, as this product sees them

The customer (the employer) decides why and how its employees' data is used: it is the **personal information controller**. Northgate, as the vendor, processes it on the customer's behalf: a **personal information processor**, bound by a data processing agreement (not yet written: open item P1). The vendor is the controller only of its own data (customer contacts, its own staff). Counsel should confirm this split.

## What the product already does for privacy (verified in code and tests)

- Every table is separated by company with forced row-level security; tests probe every endpoint across companies (AC-01, AC-02).
- Government IDs, bank account, salary and secrets are stored encrypted with a per-company key (AC-03). Reading them goes through one reader that requires a reason and writes an access log row (`access_log`) for each read; a source scan fails the build if new code decrypts them elsewhere.
- The audit log is hash-chained and refuses entries that carry salary, bank, government numbers, secrets or tokens.
- Payslips and exports are stored encrypted; documents are virus-scanned.
- Role-based access with field-level rules: sensitive fields are hidden unless a role is allowed.
- Notification payloads, outbox rows and webhooks carry ids and non-sensitive data only.
- Fake data only in development; no real employee data in the repo, logs or fixtures.

## What is NOT done (the open items)

| ID | Item |
|---|---|
| P1 | Data processing agreement and customer terms (template); a DPO appointed and the NPC registration question answered (the Act's rules on DPO designation and registration of data processing systems need a current check by the DPO or counsel) |
| P2 | Data subject request tooling: request register with due dates and handler, export of one person's data, correction record, erasure with the "legal retention overrides erasure" check. **Built 2026-11-13** (staff "Privacy > Requests"; the person's own "My data"). **Not built:** a "block this person" flag (objection/blocking); erasure of the stored document files is built (2026-11-14; provider-side copies and backups remain, see backups-and-erasure.md); correction by the person in the product (they ask, HR corrects) |
| P3 | Retention and purge jobs (BRS 8.5). **Built 2026-11-13** for delivered outbox messages, in-app notices, and employees separated beyond their period (anonymisation), with a dry run, a second person's approval, a purge log, and database guards. **Payroll, time and attendance, and the audit log are reported but never purged by this job** (immutable by design, and the audit chain archive is not built). Since 2026-11-14 a weekly dry run runs by itself and is shown to the officer; nothing is ever purged by a job: a person starts or reviews every purge and a different person approves it |
| P4 | Consent and legal-basis records. **Built 2026-11-13**, per person and purpose, with history. Nothing in the product acts on a withdrawal yet; most processing rests on the employment contract and legal obligations, which the customer documents |
| P5 | Cross-border transfer paperwork for Singapore hosting (A4). **Not tooling; legal paperwork. Not done** (counsel/DPO) |
| P6 | Privacy notice acknowledged in the product (an in-app notice and acknowledgement record). **Not built** (it was not in the Part 2 brief) |
| P7 | A real privacy impact assessment signed off by the DPO |

The breach register (BRS 7.5's "breach procedure") is a tool of its own, not one of P1 to P7: built 2026-11-13. These must be decided and, where noted, built before any real personal data is loaded. Until then: fake data only (the standing rule).
