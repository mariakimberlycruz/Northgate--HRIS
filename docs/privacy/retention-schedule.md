# Retention schedule (draft)

DRAFT, 2026-11-12. Defaults are the BRS section 8.5 values (assumption A6: "configurable per tenant, subject to counsel review"). The legal retention periods for Philippine employment, tax and payroll records must be confirmed by counsel or the labor-law reviewer (not assigned); **the figures below are the BRS's, not a legal finding.**

| Data | Default | Behaviour | Enforced by code today? |
|---|---|---|---|
| Employee records | Life of employment plus 5 years | Effective-dated append; soft delete | **No.** Nothing purges |
| Payroll runs and payslips | 10 years | Immutable after lock (database triggers) | Immutability yes; purge no |
| Time logs and attendance | 5 years | Append | No |
| Audit log | 7 years, tamper-evident | Append-only, hash-chained, monthly partitioning (as designed) | Append-only and chain verification yes; no purge and **no check that a purge keeps the chain valid** |
| Documents | Per document type | Versioned | No document-type periods are defined |
| Notifications and outbox | Purge delivered after 90 days | | **No.** The outbox has delivery and dead-letter states, but no code was found that purges delivered rows |
| Soft-deleted rows | Hard purge only through an approved data-subject or retention job | | **No such job** |
| Report exports | Not set | Encrypted objects | No |
| Integration delivery logs | Not set | | No |
| Backups | WAL 35 days, snapshots 90 days, monthly 12 months | Provider settings | Not applied (no cloud account) |
| Security events | Not set | | No |

## To do (P3)

1. Counsel or the labor-law reviewer confirms the periods; the owner sets them per customer.
2. Build a retention job per data class: it writes an audit entry, runs under the approval of the customer's DPO, and never touches locked payroll inside its period.
3. Decide how a purge of old audit months keeps the hash chain verifiable (archive the month's closing hash before removal).
4. Add tests: a record inside its period is untouched, one past it is purged, the chain verifies, and a restore does not resurrect purged data without a record of it (backups hold purged data until they age out: the schedule above says by when).
