# Runbook: restoring the database, and replaying the erasure ledger

DRAFT, 2026-11-14. Read docs/privacy/backups-and-erasure.md first. Not legal advice.

## Why this step exists

A restore puts the database back as it was at the time of the backup. Anyone erased since then comes back, with their name, numbers, pay and bank values, and the database no longer remembers the erasure. The **erasure ledger** is the memory that a database restore does not touch: every completed erasure and purge is also written to object storage (the same store as the documents, a different place from the database), as one small file per entry, holding **identifiers and timestamps only**: never a name, a number or a value. The restore step reads it and erases again.

## What the ledger holds

- One entry per erasure or purge: the company, the kind (an erasure of one person, or a purge), the data class (employee anonymisation, outbox, notices), the **ids** erased or removed, the request and purge run that did it, the time.
- Each entry carries a hash of itself and the hash of the entry before it, so an altered, added or missing entry shows.
- It is written **after** the erasure commits; the intent to write it is committed **with** the erasure, so an entry waits to be written if and only if the erasure happened. If storage is down, the entry waits in the database and the worker writes it within 5 minutes of storage returning. The officer's overview shows how many wait.

## The steps after a restore

1. **Restore the database** as the hosting provider's procedure says (a snapshot restore, or point-in-time recovery). Keep the **same key service and keys**: the restored database holds data encrypted under them.
2. **Do not let people use the system yet.** Keep the api stopped, or behind a maintenance page.
3. **See what the replay would do** (changes nothing):

   ```
   docker compose run --rm -e ROLE=ledger-replay api --all --dry-run
   ```

   or for one company: `... api --tenant <company id> --dry-run`. The last line is one JSON object: `applied` is how many people or rows would be erased or removed again, `alreadyApplied` how many the restored database already reflects, `missing` how many ids the restored database does not have (a person created after the backup and erased since: nothing to do), `invalid` how many entries failed their hash or named another company, `chainBreaks` how many places an entry is missing or out of place.
4. **If `invalid` or `chainBreaks` is not zero, stop.** The command exits with an error. Ledger entries were altered or lost, or the storage was itself restored from an old copy. Do not use the restore until it is explained; ask the DPO.
5. **Replay for real:**

   ```
   docker compose run --rm -e ROLE=ledger-replay api --all
   ```

   Each entry that the database does not yet reflect is applied through the same guarded path as a purge, as an execution that names its ledger entry (the purge log shows "Replay of the erasure ledger after a restore"). People are anonymised again, their logins disabled, their stored files queued for removal (the worker removes them); outbox rows and notices are deleted again. It is safe to repeat: a second run reports everything as already applied. It never writes to the ledger.
6. **Check.** Privacy > Retention and purge shows the replay runs; the audit log has `privacy.ledger_replay` entries; open an erased person's record and see the placeholders.
7. **Tell the DPO** what was replayed and why the restore happened. Record it in the incident log.

## What the drill proves, and how to run it

`tests/integration/privacy-ledger-drill.test.ts` does it end to end on a throwaway database pair with fake people: it sets up a fake company, takes an earlier copy of the whole database, erases a person, **replaces the database with the earlier copy** (the person is back), replays the ledger, and confirms the person is erased again, the other person is untouched, the stored file is gone, and a second replay does nothing. It runs with `pnpm test`. To drill by hand on the local stack: seed the demo company (docs/demo-walkthrough.md), copy the database (`CREATE DATABASE northgate_copy TEMPLATE northgate` while the stack is stopped), erase a demo person in the screens, swap the copy back in, run the two commands above, and look at the person's record.

## Limits (for the DPO and the owner)

- The ledger covers erasures and purges carried out **from the day it was introduced**: earlier ones are not in it.
- It lives in the **same object storage** as the documents. If that storage is lost too, the ledger is lost with it: the storage needs its own protection (versioning or replication set at the provider, and a copy of the ledger folder kept elsewhere). Nothing here sets that up.
- The hash chain shows alteration and loss, not **forgery by someone who can rewrite the whole ledger**: entries are not signed with a secret key. Signing with a key from the key service is not built.
- Only the classes that a purge or an erasure removes are in it (employee anonymisation, delivered outbox rows, notices). Payroll, time and the audit log are never purged by the job, so they are never in it.
- A restore that is older than the ledger's oldest entry cannot replay what the ledger does not hold.
- A replay re-applies **identifiers**: it cannot know why. The reason is in the audit log and purge log, which are in the restored database only up to the backup.
