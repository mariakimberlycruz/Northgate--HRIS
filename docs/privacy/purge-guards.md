# The purge guards in plain language (decision D149)

DRAFT, 2026-11-14. This explains, without database terms, the two changes made for the privacy tooling that touch rules from earlier blocks, and where each is proved by a test. Nothing here is legal advice.

## The background

Two earlier rules are worth keeping exactly as they were:

1. **The application can never delete from the database.** The program the API runs as was given no right to delete anything, anywhere. That is a hard rule of the project: records are corrected by adding, never by removing.
2. **A person's pay history is never edited.** Each row of a person's pay and bank details is history. A database rule refuses any change to it other than closing it or replacing it with a newer row.

The privacy tooling has a lawful need to go against both, narrowly:

- **Retention:** some records (delivered system messages, notices, and their e-mail delivery records) are meant to be removed after a period.
- **Erasure:** when a person has the right to be erased and no law requires their records to be kept, their pay and bank values must be blanked.

## What was changed, and what each change allows

**1. Three tables can now be deleted from, but only inside an approved purge run.**
The application was granted the right to delete from three tables only: delivered outbox messages (`outbox`), in-app notices (`notification`), and their e-mail delivery records (`notification_delivery`). The right comes with a lock. Each of those tables has a rule that refuses every delete unless the delete happens inside a transaction that has named a **purge run** that (a) really exists, (b) is an execution and not a dry run, (c) belongs to the same company, (d) is not a protected class, and (e) was written in that same transaction. Because the purge run is written together with the deletes, it is the record of what was done, and without it nothing can be deleted, whatever the program does or whoever calls it. A bug, or someone with the API's database login, cannot delete a message or a notice any other way.

**2. A person's pay and bank values can be blanked, but only inside the same kind of approved purge run.**
The guard on pay history was replaced by one that behaves exactly as before, with one exception. Inside an approved purge run (the same five conditions) it allows four columns of that person's rows to be set to empty: the encrypted pay rate, the encrypted bank account, the allowances, and the tax status flags. Nothing else about the row can change, even inside a run: not the pay basis, not the dates, not the reason. Outside a run, none of the four can be blanked and nothing can be edited, as before. To allow the blanking, the pay rate column was also allowed to hold nothing (it could not before); only a purge run can put that empty value in.

## What did **not** change

- The application still cannot delete from any other table, including the audit log, the time log, payroll, documents, consent records and the purge log itself.
- Locked payroll is still immutable.
- The purge log is append-only: a run, once written, cannot be changed or deleted, so an approval cannot be rewritten afterwards.

## Where each claim is proved

All in `tests/integration/privacy-guards.test.ts` (25 tests), run against a real Postgres:

| Claim | Test |
|---|---|
| A delete of an outbox row, a notice, or an e-mail delivery record is refused when no run is named | "is refused with no purge run named" (once per table) |
| …when the named run does not exist | "is refused when the named run does not exist" (once per table) |
| …when the named run is only a dry run | "is refused when the named run is only a dry run" (once per table) |
| …when the named run is a protected class, even as an execution | "is refused when the named run is a protected class" (once per table) |
| …when the named run belongs to another company | "is refused when the named run belongs to another company" (once per table) |
| …when a run was written earlier but not named by the delete | "is refused when an execution was inserted in a different transaction…" (once per table) |
| A delete inside an approved execution works, and only for the rows named | "is allowed inside an approved execution…" (once per table) |
| Pay and bank values cannot be blanked, nor the row edited, outside a run | "cannot have its pay or bank values blanked outside an approved execution…" |
| Not even with a dry run, a missing run named | "not even with a dry run…" |
| Inside an execution the four columns can be blanked and nothing else | "inside an approved execution the four personal columns can be blanked…" |
| The purge log cannot be changed or deleted | "the purge log cannot be changed or deleted by the application role…" |

Also: `tests/integration/privacy-retention.test.ts` ("the database itself refuses what the job refuses") covers the audit log, the time log and the purge log; and `tests/integration/privacy-requests.test.ts` shows an erasure blanking pay and bank values end to end.

The test file was written first and **passed without any change to the guard** (one failure in its first run was a mistake in the test: it tried to blank two columns that were already empty, which changes nothing, so it was not refused; the test now fills them first).

## For review

The first thing a reviewer should read is `platform/db/migrations/0013_privacy.sql`: the functions `purge_authorised`, `purge_delete_guard` and the replaced `effective_history_guard`, and the single `GRANT DELETE`. Whether blanking those four columns is the right extent of erasure for pay history is a question for the DPO and counsel.
