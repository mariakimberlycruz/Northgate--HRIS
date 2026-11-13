# Backups after an erasure or a purge

DRAFT, 2026-11-14. Not legal advice; the DPO or counsel confirms the wording and the periods. **No cloud account exists yet, so no backup is configured and the periods below are the BRS's targets (section 8.5), not something running.**

## What remains after an erasure, and for how long

| Where | What remains | Until |
|---|---|---|
| **The live system** | The person's row, anonymised: a placeholder name, e-mail and employee number, the **sex**, **date hired**, **separation date**, status and company. Their id appears in leave, attendance and (where retention allowed) payroll rows, with no name. The audit log keeps entries about the person's id (ids, field names and times, never values) for its own retention period (7 years by default). The purge log and the request's timeline keep the fact of the erasure (ids and counts). The staff's free-text notes on the request remain as typed | Their own retention periods (docs/privacy/retention-schedule.md). Whether the retained columns still identify anyone is for the DPO |
| **The database backups** | **Everything the person had at the time of the backup, unchanged**: the encrypted values are still in the backup, and so is the company's key that opens them (the key is per company, not per person, so destroying it would destroy everyone's data) | Continuous (point-in-time) copies: **35 days**. Daily snapshots: **90 days**. Monthly copies: **12 months**. The data therefore stays recoverable from a backup for **up to 12 months after the erasure** (a monthly copy taken the day before expires 12 months after it was taken) |
| **Stored files (documents)** | Removed from object storage at erasure, with retries until it succeeds. Any **copy kept by the storage provider** (versioning, replication, snapshots) follows the provider's settings, which are not set | Not defined: no provider account |
| **Report exports and payslip files** | Removed from object storage at erasure (the person's payslips, and the exports run from their account) and by the report-exports retention class; other payroll outputs stay under the payroll hold; an export run by someone else that contains the person's rows stays until its own period ends | Provider-side copies: not defined |
| **E-mail already sent** | Whatever left the system (notices and e-mail, notifications) cannot be recalled | Not applicable |

## What must be done after a restore

A restore brings back people who were erased, and also loses the record that they were erased if that record was written after the backup. **After any restore, every erasure and purge carried out since the backup must be done again.** Since 2026-11-14 the product helps: every completed erasure and purge is also written to the **erasure ledger** in object storage (identifiers and timestamps only), and a restore step replays it. The steps, and the limits, are in **docs/runbooks/restore-and-replay.md**. The ledger lives in the same object storage as the documents, so that storage needs its own protection; and the ledger covers only erasures from the day it was introduced.

## Rules for the operator (proposed)

1. Backups are encrypted and access is limited to named operators; nobody reads a backup to look up an erased person.
2. A restore is approved by the owner and the DPO together, and the replay of erasures is part of the restore's checklist.
3. Backup periods are set no longer than the BRS targets; shortening them shortens the time erased data survives.
4. The provider's own copies (object storage versions, replicas) get the same limit, and the provider's setting is recorded in the data processing agreement.

## Wording for the privacy notice (draft)

This is added to the notice template as the section "If your data is erased" (docs/privacy/privacy-notice-draft.md):

> **If your data is erased.** If you ask us to erase your personal data and the law does not require us to keep it, we will anonymise your record and remove your stored documents. We keep what the law requires us to keep, such as payroll and employment records for the periods the law sets, and a record that your request was made and what we did, which does not show your pay, bank or government numbers. For a time after an erasure, copies of your data remain in our backups. They are not used for any purpose, they are protected like the rest of our data, and they are deleted automatically when each backup expires, which can be up to **[12 months]** after your request. If a backup is ever restored, we will erase your data again. [Employer name] decides these periods; you can ask [DPO contact] about them.

**Bracketed parts are for the employer and the DPO to confirm** (the period is the BRS target, not a legal finding).
