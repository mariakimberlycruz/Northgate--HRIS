# Privacy documentation (Data Privacy Act of 2012, RA 10173)

**Status: DRAFTS prepared by the builder on 2026-11-12. Not reviewed by a Data Protection Officer or counsel. Nothing here has been sent to a customer, an agency or a data subject, and nothing here is legal advice.** The BRS (7.5, A6, A8) makes these a go-live criterion: "DPO sign-off". **No DPO is assigned** (A8: deferred), so the sign-off cannot happen yet.

| Document | What it is | State |
|---|---|---|
| [record-of-processing.md](record-of-processing.md) | What personal data the product holds, why, where, who can see it, how long | Draft, derived from the data dictionary and code |
| [privacy-notice-draft.md](privacy-notice-draft.md) | A privacy notice an employer (the customer) can adapt for its employees | Template draft |
| [privacy-impact-assessment-draft.md](privacy-impact-assessment-draft.md) | Impact assessment, with the cross-border transfer (Singapore) | Draft with open risks |
| [data-subject-requests.md](data-subject-requests.md) | How a request to access, correct, or erase is handled, and what tooling does and does not exist | Draft procedure; **tooling mostly not built** |
| [retention-schedule.md](retention-schedule.md) | Default retention periods (BRS 8.5) and what enforces them today | Draft; **no purge job built** |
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
| P2 | Data subject request tooling: export of one person's data, correction history, erasure/blocking, and the "legal retention overrides erasure" check. **Not built.** Today these are manual operations by a platform administrator with database help |
| P3 | Retention and purge jobs (BRS 8.5). **Not built.** Nothing deletes anything automatically |
| P4 | Consent and legal-basis records. The product stores no consent records; most processing of employee data rests on the employment contract and legal obligations (tax, social contributions), which the customer documents, not the product |
| P5 | Cross-border transfer paperwork for Singapore hosting (A4) |
| P6 | Privacy notice acknowledged in the product (an in-app notice and acknowledgement record). Not built |
| P7 | A real privacy impact assessment signed off by the DPO |

These must be decided and, where noted, built before any real personal data is loaded. Until then: fake data only (the standing rule).
