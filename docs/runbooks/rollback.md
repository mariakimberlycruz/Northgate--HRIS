# Runbook: rollback

Decide first: **is the problem the code or the data?**

## A. The code is bad, the database is fine (no migration in this release, or the migration only added things)

1. Redeploy the previous image tag for `api`, `worker` and `scheduler` together.
2. Leave the database as it is. Migrations here only add (new tables, columns, indexes), so the old code runs on the new schema. Check the release's migration file to confirm before relying on this.
3. Check health, one sign-in, the queue draining.

## B. The release's migration damaged data or the schema

1. Stop the `api`, `worker` and `scheduler` (so nothing writes).
2. Restore from the backup taken before the release (backup-restore.md, section 4) into a **new** database; do not restore over the broken one until the new one is verified.
3. Run the restore drill's checks against it (row counts, recompute of locked runs, objects).
4. Point the services at the restored database and start the previous image.
5. Anything written after the backup is lost, unless point-in-time recovery is on, in which case recover to the moment just before the deploy (backup-restore.md, section 3). Tell affected customers what window was lost.

## C. Payroll run results look wrong after a release

Do **not** rollback the database. Locked runs are immutable. Use `POST /v1/payroll/runs/:id/verify`: it recomputes every person from the run's frozen inputs and shows any difference by person and line. If the code changed a result, that is a defect to fix and a correction run to issue; the original run stays as it was (BRS, immutable locked runs).

## D. Rollback of a Country Pack version

Publishing a pack version creates a new immutable version. To go back, publish the previous content as a new version; do not edit or delete a published one (publish-country-pack.md).

## After any rollback

Write what happened and why into `decisions.md` or the incident log, and add a test that would have caught it.
