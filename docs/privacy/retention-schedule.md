# Retention schedule (draft)

DRAFT, 2026-11-12. Defaults are the BRS section 8.5 values (assumption A6: "configurable per tenant, subject to counsel review"). The legal retention periods for Philippine employment, tax and payroll records must be confirmed by counsel or the labor-law reviewer (not assigned); **the figures below are the BRS's, not a legal finding.**

| Data | Default | Behaviour | Enforced by code today? |
|---|---|---|---|
| Employee records | Life of employment plus 5 years | Effective-dated append; soft delete | **Yes, by anonymisation** after separation plus the period, when no payroll or attendance falls inside theirs (never by deletion; dry run, second person) |
| Payroll runs and payslips | 10 years | Immutable after lock (database triggers) | Immutability yes. **Reported in the dry run, never purged by this job** |
| Time logs and attendance | 5 years | Append | **Reported in the dry run, never purged** (raw punches are append-only by a database rule) |
| Audit log | 7 years, tamper-evident | Append-only, hash-chained, monthly partitioning (as designed) | Append-only and chain verification yes. **Reported in the dry run, never purged**: removing a month needs its closing hash archived first (step 3 below), not built |
| Documents | Per document type | Versioned | No document-type periods are defined |
| Notifications and outbox | Purge delivered after 90 days | | **Outbox: yes** (delivered rows only, 90 days; dead rows are kept as evidence). **In-app notices and e-mail deliveries: yes, but no period is set by default** ("not set": nothing is purged until the company sets one) |
| Soft-deleted rows | Hard purge only through an approved data-subject or retention job | | **Not built** (no class for soft-deleted rows; erasure archives rather than deletes) |
| Report exports | Not set | Encrypted objects | No |
| Integration delivery logs | Not set | | No |
| Backups | WAL 35 days, snapshots 90 days, monthly 12 months | Provider settings | Not applied (no cloud account) |
| Security events | Not set | | No |

## What was built (P3), 2026-11-13

Retention and purge jobs, as a tool a person runs (nothing is scheduled):

- **The schedule as data** per company and class (`retention_policy`): the period and a note, the BRS default when none is set, and a record that **counsel confirmed the period** (a reference to the advice). Setting a period clears the confirmation. **In a company in production mode a purge is refused until counsel's confirmation is recorded** for its class, in the way an unverified statutory rule blocks production.
- **A dry run first** (`purge_run`, mode dry run): for each class, the period, the date before which records are past it, how many, and the first 20 ids (never values). It deletes nothing. A dry run is valid for 7 days and is approved once.
- **An execution needs** the purge right, a stated reason, a dry run, and **a different person from the one who ran the dry run**. It recomputes what is eligible and refuses if it changed since the dry run. Then it deletes exactly that set in one transaction with its log row.
- **Never purged by the job, however old:** payroll, time and attendance, the audit log (they are listed in every dry run as "past the period, never purged", with the reason).
- **Logged:** every dry run and every purge is a row in an append-only log (class, count, when, why, who ran it, who approved it, which dry run) and an audit entry. No name, number or value is in it.
- **Guarded by the database:** the application role cannot delete from the purgeable tables, or blank the protected compensation history, except inside an approved purge run (a transaction-local setting naming an execution row that exists in the same transaction); the purge log itself cannot be changed or deleted.

### Limits, for counsel and the owner

1. The periods are the BRS defaults (assumption A6), **not a legal finding**; the screens say so.
2. **Backups** are not touched: purged data stays in backups until they age out.
3. **Audit log purging** needs the chain's closing hash archived first (step 3 below); not built, so that class is report-only.
4. **Time and attendance** purging needs a decision on the append-only rule and on how payroll that used the punches stays explainable; report-only.
5. **Documents, report exports and integration logs** have no class and no period; documents cannot be removed from storage (no delete in the adapter).
6. Nothing runs by itself: a person must start each dry run and purge. A scheduled dry run that notifies the DPO is a possible next step.

## To do (P3), as it was proposed (for the record)

1. Counsel or the labor-law reviewer confirms the periods; the owner sets them per customer.
2. Build a retention job per data class: it writes an audit entry, runs under the approval of the customer's DPO, and never touches locked payroll inside its period.
3. Decide how a purge of old audit months keeps the hash chain verifiable (archive the month's closing hash before removal).
4. Add tests: a record inside its period is untouched, one past it is purged, the chain verifies, and a restore does not resurrect purged data without a record of it (backups hold purged data until they age out: the schedule above says by when).
