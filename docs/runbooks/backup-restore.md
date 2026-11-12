# Runbook: backup, restore and recovery

Targets (BRS 7.3): **RPO 15 minutes, RTO 4 hours.** PostgreSQL: continuous log archive (point-in-time recovery 35 days) plus a nightly snapshot (kept 90 days, monthly for 12 months). Object storage: versioning plus soft delete (90 days) and a second region. Redis is not backed up (it holds only rebuildable data). Terraform state: versioned remote storage.

In Azure or AWS the managed database and storage provide these **[not exercised]**. The Docker Compose fallback and the drills below are what has been run.

## 1. What exists and has been run (local stack)

| Tool | What it proves |
|---|---|
| `node infra/backup/dr-drill.mjs` | Backs up, restores into a scratch database, compares every table (rows, content hash), the schema, row-level security and migrations, recomputes every locked payroll run, and checks every stored object decrypts and matches its hash |
| `node infra/backup/pitr-drill.mjs` (needs the PITR override) | Rebuilds a separate database from a base backup plus archived log, stopped at a chosen time |

Latest results: `outputs/dr-drill-report.md`.

## 2. Taking a backup now (before a release)

```bash
docker compose exec -T postgres pg_dump -U northgate -Fc -f /tmp/before-release.dump northgate
docker compose exec -T postgres sha256sum /tmp/before-release.dump
```
Copy the dump out of the container and keep it **encrypted** and off the machine that runs the database. Record the checksum. Object storage must be backed up as well: documents and payslips live there, and the database rows only point to them. A database restore without its objects leaves broken links.

## 3. Point-in-time recovery (the "undo to 14:05" case)

1. Start Postgres with the archive override: `docker compose -f docker-compose.yml -f infra/backup/docker-compose.pitr.yml up -d postgres`. Check `show archive_mode;` says `on`.
2. Take a base backup regularly (`pg_basebackup`, see `infra/backup/pitr-drill.mjs` for the exact commands) and keep the archive volume.
3. To recover: unpack the newest base backup older than the target time into a **new** data directory, add `recovery.signal` and in `postgresql.auto.conf` set `restore_command` (copy from the archive), `recovery_target_time`, `recovery_target_action = 'promote'`. Start a Postgres on it **on another port**. Check the data. Only then switch the application to it.
4. In the cloud use the provider's point-in-time restore to a new server [not exercised].

## 4. Full restore

1. Stop `api`, `worker`, `scheduler`.
2. Create a new empty database. `pg_restore --exit-on-error -d <new db> <dump>` (verify the dump's checksum first).
3. Run the checks in `dr-drill.mjs` against the new database (set `DRILL_SOURCE_DB` to the restored one and run it, or follow its steps). **Do not skip the payroll recompute and the object check.**
4. Restore the object store if it was lost, from its own versions or backup.
5. Make sure the **same encryption keys** are available: the master key (KMS) and the `tenant_data_key` rows that came with the database. Without the master key nothing encrypted can be read.
6. Point the services at the new database; start `api`, then `worker` and `scheduler`.
7. Tell customers the data window that was lost (from the last backup or the recovery time).

## 5. Drill cadence and sign-off

Quarterly restore drill into staging (BRS 7.3). Not scheduled yet: owner to put it in the calendar. The first drills were run by the builder; **a second person should perform one from this document alone** and fix whatever is unclear.

## 6. Known gaps

- Object storage restore itself is not drilled. Master key backup and recovery depend on the cloud KMS, which is not built (security review O2). Cross-region restore not done.
