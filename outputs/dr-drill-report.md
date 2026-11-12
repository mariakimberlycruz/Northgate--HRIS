# Backup, restore and DR drill report (AC-32), 2026-11-12

Requirement (BRS 7.3, AC-32): restore into a staging database; it passes only if the restored database matches the source by row counts and checksums **and** a payroll recompute of a locked run matches the stored result. RPO 15 minutes or less, RTO 4 hours or less.
Result: **the restore drill passes; the point-in-time recovery drill passes.** Both ran on the local Docker stack with fake data. Raw reports: `outputs/dr-drill-2026-11-12T15-01-10-702Z.json` and `outputs/pitr-drill-2026-11-12T14-45-10-282Z.json`. Procedure: `docs/runbooks/backup-restore.md`. (A first, smaller drill report from earlier the same day was deleted and replaced by this stronger run.)

## 1. Restore drill (`node infra/backup/dr-drill.mjs`)

What it does: backs up the live development database with `pg_dump` (custom format, checksum taken), restores it into a scratch database `northgate_stg`, then checks three things before it says PASSED.

| Check | Result |
|---|---|
| Every table: same row count and same content hash; schema hash; row-level security enabled and forced on each table; policies; applied migrations | 83 tables, 78,460 rows, **0 differences** |
| Recompute of **every** locked payroll run in the restored copy against the stored result, line for line | 3 locked runs, 1,002 people, **all matched** |
| Every stored object the restored copy points at (documents, payroll outputs, report exports): present, decrypts with the tenant key, hash matches | 1,003 objects, **all good** |

Timing: backup 2.9 s, restore 6.5 s, whole drill 37.1 s. The data is small (a 460 KB dump earlier, a few MB now), so the time says nothing about a real company; the RTO budget is 4 hours.

**The drill can fail.** With `DRILL_SIMULATE_DAMAGE=1` it changes one stored value in the restored copy and the drill refuses (verified when the drill was built). A drill that cannot fail proves nothing; this one is also covered by unit tests of the comparison (`platform/db/src/dr.test.ts`).

## 2. Point-in-time recovery drill (`node infra/backup/pitr-drill.mjs`)

Needs the WAL-archiving override (`infra/backup/docker-compose.pitr.yml`). It takes a base backup, writes a row, notes the time, writes another row, forces the log out to the archive, then builds a **separate** Postgres from the base backup plus archived log, stopped at the noted time.

| Check | Result |
|---|---|
| The row written before the target time is present | yes |
| The row written after it is absent | yes |
| The log was archived within seconds of being written (last archived segment 4 s old at the check; 0 archive failures) | yes |
| Whole drill | 12.6 s |

Meaning for the RPO: log segments are archived when full and at least every 5 minutes (`archive_timeout=300`), so the most that can be lost on a crash is about 5 minutes plus copy time, inside 15 minutes. This is the Docker Compose fallback's mechanism. In Azure or AWS the managed database's own point-in-time recovery does this, and **that has not been exercised** (no cloud account).

The restore drill was also run with the whole stack's master key held by the AWS KMS mock (`KMS_PROVIDER=aws-kms`): 83 tables, 81,895 rows, 3 locked runs and 1,002 people recomputed and matched, 1,003 objects decrypted (`outputs/dr-drill-2026-11-12T15-34-46-520Z.json`). The drill reads its key settings from the environment.

## 3. What the drills do NOT prove

- Restoring **object storage** itself (documents, payslips). The object check reads the live store; it proves restored database rows point at objects that exist and decrypt, not that the store can be restored after loss. In the cloud this is versioning plus soft delete on the storage account, set by Terraform that has not been applied.
- A restore in **another region** (geo-redundancy), or the **RTO at real data size**.
- Restoring the **encryption keys**: the drill uses the same key material the running system uses. Losing the master key loses all encrypted data. In production the KMS must be backed up and recoverable on its own (open finding O2 in the security review: the cloud KMS adapters are not built).
- A restore performed by someone other than the builder, from the runbook alone. The owner or a colleague should do one before the pilot.
- The quarterly cadence in the BRS: nothing is scheduled yet. Until a scheduler exists in a real environment this is a calendar item for the owner.

## 4. Acceptance

AC-32's pass condition (row counts and checksums, plus a payroll recompute of a locked run matching) is met on the development stack. The BRS go-live criterion "DR drill passed" is met for the Docker Compose fallback only; it must be repeated in the real environment.
