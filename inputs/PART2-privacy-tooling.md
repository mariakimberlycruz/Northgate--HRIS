# Part 2: Privacy tooling (P2 to P6 from progress.md, BRS 7.5)

Free tools only. No third parties. Fake data only. Commit when done.

## Step 1: confirm scope
List P2 to P6 as you understand them. Wait for my confirmation only if they conflict with BRS 7.5.
Otherwise continue.

## Step 2: build
1. Data subject requests (access, correction, erasure). Erasure is subject to legal retention holds.
   Each request has an audit trail, a due date, a status, and a record of who handled it.
2. Retention and purge jobs, following docs/privacy retention schedule.
   - Dry run first, and show what would be purged.
   - Never purge payroll or audit data that retention requires.
   - Log every purge: what class of data, how many records, when, and why.
3. Consent and legal-basis records, per employee and per purpose, with history.
4. Breach register with a 72-hour clock and a timeline of events. Confirm the current NPC notification
   deadline from an official source and cite it in the docs. Do not rely on memory.
5. Export of an employee's own data, in a readable format, logged.
6. Staff screens for all of the above, gated by permission, with server-side refusal tests for every
   role that should not have access.

## Rules
- Tests first.
- Sensitive values (government IDs, bank numbers, salary) must never appear in exports of requests
  or purge logs in plaintext beyond what the data subject is entitled to see, and must be read only
  through the existing logged reader.
- Update docs/privacy, decisions.md and progress.md, including any mistakes made.
- Do not change earlier decisions D1 to D141.

## Report when done
What you built, what you could not test, and what needs a lawyer's or a DPO's review. Then wait.
