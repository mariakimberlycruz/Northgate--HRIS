# Northgate HRIS — Progress Log

## 2026-11-10
- BRS v1.0 drafted (Fast mode). Assumptions A1 to A9 awaiting owner red-lines.
- Build has not started. Next step: confirm assumptions, then "Start Block 0".

## 2026-11-10 — Block 0 (confirmation block) — DONE, owner signed off
- Read CLAUDE.md, BRS v1.0, decisions.md, progress.md, SETUP.md.
- Directory: not a git repo (no branch). Contains CLAUDE.md, SETUP.md, brs/, decisions.md, progress.md,
  .gitignore, and empty placeholders (inputs/, outputs/, tests/golden/ph/). inputs/ is empty.
- Machine: Node v24.16.0, npm 11.13.0, Git 2.54.0, Docker 29.6.1 + Compose v5.1.4 (daemon not responding at
  check time), corepack 0.35.0. NOT installed: pnpm, Terraform, psql, Azure CLI, AWS CLI, GitHub CLI.
  git user.name/user.email not configured.
- Assumptions A1-A9 presented to owner for confirm/change (owner's answer recorded below).
- No application code written, no infrastructure created, no dependencies installed.
- Open items: see Block 0 report (missing inputs, conflicts surfaced).
- Owner confirmed A1 to A9 as defaults (no changes). Logged as D15; pnpm via corepack logged as D16.
- Still open, not blocking Block 1 start: Terraform install, Docker daemon running, git identity, repo location
  (OneDrive vs elsewhere), GitHub repo name, Azure subscription, product owner / tech lead names,
  Azure cost quote (A5), SME timing reading for Block 7 (framework only, fake data).
- Next: wait for "Start Block 1".

## 2026-11-10 — Block 1 (monorepo, CI, Compose, Terraform skeleton) — DONE, awaiting owner review
- Built: pnpm monorepo (apps/api NestJS, apps/worker with worker + scheduler entry points, apps/web Vite+React,
  packages/validation env config, platform/adapters interfaces and factories), ESLint provider-SDK boundary rule
  with tests, one Dockerfile with ROLE switch, docker-compose.yml, GitHub Actions ci.yml, Terraform azure skeleton, docs/.
- Tests written first: 25 passing (lint boundary x15, config x3, adapters x4, health x1, plus parametrised cases).
  `pnpm build`, `pnpm lint`, `pnpm test` all green locally.
- Done-check: `docker compose up --build` ran api (healthy, /health ok), worker, scheduler, postgres, redis, mailpit.
  Bad ROLE exits 64. Terraform fmt and validate passed (run via the hashicorp/terraform Docker image, since
  Terraform is not installed locally).
- NOT verified: the GitHub Actions workflow has never run (no GitHub repo yet), so "CI passes" is unproven.
- Deviations: see D17 (TS ~6.0, ESM, scheduler in apps/worker, CI under .github) and D18 (MinIO removed).
- `pnpm audit`: 1 moderate finding, below the CI threshold (high). Not investigated.
- Nothing committed. Git repo initialised on branch main, no identity configured.
- Docker Desktop was started by me for the check.

## 2026-11-10 — D18 resolved: SeaweedFS as local S3 store (not a new block)
- Pulled chrislusf/seaweedfs (latest = 4.53) successfully, pinned to 4.53. Added to docker-compose.yml with the S3 API
  on :8333 and fake dev credentials in infra/docker/seaweedfs-s3.json. Container reports healthy.
- Verified with signed curl requests: create bucket, put, get, list, delete all succeed (200/204); an unsigned
  request is rejected (403). Test bucket and object were deleted afterwards.
- Renamed STORAGE_PROVIDER minio -> s3 in compose, .env.example, config validation, tests, adapter type.
- BRS 16.2 wording updated and D18 rewritten, at owner request.
- Healthcheck uses 127.0.0.1, because "localhost" resolved to an address the server was not listening on inside the container.
- Block 2 not started.

## 2026-11-10 — Block 2 (tenant, identity, RBAC, MFA, sessions, RLS, seat metering) — DONE, awaiting owner review
- Built: platform/db (pool with transaction-local tenant context, migration runner, migration 0001), platform/tenant
  (tenant service, field cipher with per-tenant keys, seat service), platform/identity (Argon2id, TOTP, JWT tokens,
  rotating refresh tokens, RBAC engine, users, sessions, auth, provisioning), apps/api (guard, controllers, OpenAPI),
  local KMS adapter, migrate and bootstrap-platform jobs, compose migrate service, CI Postgres service.
- Tests written first. Full suite: 105 passed, 1 todo (AC-04), 0 failed. lint and build green.
  Results: AC-01 (spec-generated, every id endpoint), AC-02 (RLS on every table, role checks), AC-03, AC-05, AC-06,
  AC-07, AC-08, AC-09 pass; AC-04 deferred. See D20 for what is partial until Block 6.
- Stack check: docker compose up runs migrate (applies 0001, exits 0), api healthy, worker, scheduler. Unknown-tenant
  login returns a generic 401; the bootstrap-platform job created a platform tenant through the platform role + KMS.
  The dev compose database now contains one fake platform tenant (slug northgate-platform, root@northgate.test).
- NOT verified: GitHub Actions has never run. `pnpm audit` not re-run this block. No load or concurrency testing.
  No browser/UI work (none in scope).
- Known gaps, not built: IP or global rate limiting, password-reset flow, invitation resend, email delivery of
  invite tokens (they are returned in the API response until Block 5), permission-denial audit events, Redis fallback
  for sessions (sessions are DB-backed already). OpenAPI file not written to docs/openapi (generated in tests).
- Decisions: D19 to D23. D22 (role matrix) accepted as-is by the owner on 2026-11-10.
- pnpm prints "Access is denied" writing node_modules workspace state inside OneDrive. Harmless so far, but it is the
  OneDrive sync issue flagged in Block 0.

## 2026-11-10 — Block 3 (audit log, access log, job scheduler, outbox) — DONE, awaiting owner review
- Owner accepted the Block 2 role matrix (D22) as-is before this block started.
- Built: migration 0002 (audit_log with a database-computed hash chain, audit_chain_check, access_log, outbox, role
  northgate_worker); platform/db `recordAudit` (replaces the interim security_event, whose callers now write the chain);
  platform/audit (SensitiveReader, AuditChainVerifier); platform/jobs (OutboxService, job definitions, schedule
  registration); apps/worker runs the jobs and its scheduler entry registers them in BullMQ; compose, .env.example,
  config and the migrate job know the worker role.
- Tests written first. Full suite green: 19 files (AC-04 and AC-28 are new; the AC-04 todo is gone), lint and build green.
  AC-28: an edited row, a deleted middle row, a deleted tail and a wiped month are all flagged; append-only for the app
  role and the owner; concurrent writers keep one valid chain; one chain per tenant per month; audit and change commit
  or fail together. AC-04 (mechanism, D28): one access-log row per read with actor, role, fields, reason, ip, request id;
  refusals audited; values never logged. Outbox: transactional, retry with backoff, dead-letter after 8, lease recovery,
  no double delivery.
- Live stack check (docker compose): migrate applied 0002 on the existing dev database; the scheduler registered the
  jobs; the worker ran them against real Redis and Postgres. An outbox message with no handler was claimed, its error
  recorded and a retry scheduled. audit.verify: a clean chain passed; after I edited one row as superuser the job failed
  naming tenant, month and row; after I restored the row it passed again. Test rows were cleaned up. The dev database
  now also holds a second fake platform tenant (slug smoke-b3, smoke-b3@northgate.test).
- NOT verified: GitHub Actions has never run (workflow unchanged; tests get the worker role from the migration).
  `pnpm audit` not re-run. No load test of the per-chain lock. AC-04 is not yet proven on real salary and ID columns
  (Block 6). Run only through docker compose, not on any cloud deployment.
- Decisions: D24 to D28. One DEVIATION from the BRS: audit_log is not partitioned by month (D25), accepted by the owner as-is on 2026-11-10.
- Known gaps, not built: alert channel (alerts are error logs and failed jobs until Block 5), real outbox handlers
  (Block 5), delivered-message purge (BRS 8.5), external anchor for the chain head, a lint rule forcing sensitive
  decrypts through SensitiveReader, a guard against sensitive plaintext in audit payloads, permission-denial audit
  events outside sensitive reads.
- A transient EBUSY from OneDrive locking node_modules failed one test run; the immediate re-run was green. Same
  OneDrive concern as Block 0.

## 2026-11-10 — Block 4 (workflow engine) — DONE, awaiting owner review
- Owner accepted the audit-log partitioning deviation (D25) before this block started.
- Built: migration 0003 (six workflow tables, append-only history, immutable published definitions); platform/rules (sandboxed
  decimal expression subset); platform/workflow (definition validation, WorkflowService: submit in the caller's transaction,
  approve, reject, cancel, delegations, SLA sweep with reminder, escalation, expiry and reassignment, OrgResolver port);
  api endpoints under /v1/workflows (definitions, tasks, instances, delegations); a new `workflow.sla_sweep` scheduler job
  every minute; new permission `workflow.manage`.
- Tests written first. Full suite green: 25 files, 228 tests, lint and build clean. AC-10 (routing, conditional HR step,
  immutable history, pinned versions, parallel steps), AC-11 (reminder once, escalation up the chain to HR then owner then
  expiry, delegation by date range, departed approver), AC-12 (requester skipped, never self-approves, refused when nobody
  else can approve, no accidental auto-approval) and the existing AC-01 spec-driven isolation test now covers every new
  endpoint that takes an id.
- Live stack check (docker compose): migrate applied 0003, the scheduler registered four jobs, a request created through
  the built api code with a 1-hour SLA was forced overdue, and the real worker's minute sweep escalated it from HR Admin to
  the owner, with history, tasks and outbox events recorded. The dev database now also holds a fake tenant (slug starting
  smoke-b4-).
- CONFLICTS with the BRS ordering, surfaced and logged, not silently reconciled: conditions need the Block 7 rules language
  (D29), manager lookups need the Block 6 org structure (D30). Open policy choices for the owner are in D31.
- NOT verified: GitHub Actions has never run. `pnpm audit` not re-run. No load test of the SLA sweep (it scans every active
  tenant each minute). The worker has no real org resolver, so its escalations do not climb a manager chain until Block 6.
- Known gaps, not built: business-hours SLAs, delegation applied to tasks already assigned, a way to un-publish or roll back a
  definition (publish a new version instead), a role-matrix sync for tenants created before `workflow.manage` existed,
  notifications for any of the events (Block 5), consumers of `workflow.approved` and `.rejected` (Block 8).
- Decisions: D29 to D35. D31 (engine policy defaults) accepted as-is by the owner on 2026-11-10.


## 2026-11-10 — Block 5 (notification service and adapters) — DONE, awaiting owner review
- Owner accepted the workflow engine policy defaults (D31) before this block started.
- Built: migration 0004 (six notification tables); SMTP `EmailAdapter` (nodemailer, header-injection safe) behind the adapter
  interface; platform/notifications (event routing, templates with variables, per-tenant branding and wording overrides, in-app
  centre, preferences, quiet hours in the person's own time zone, daily digest, idempotent delivery); `OutboxService.replayDead`;
  API under /v1/notifications (centre, read, settings, preferences, branding, templates); worker registers the handlers and a
  `notification.digest` job every 15 minutes; compose points email at Mailpit.
- Tests written first. Full suite green: 31 files, 283 tests, lint and build clean. AC-13 (provider down 10 minutes: approval
  unaffected, in-app notice immediate, email delivered after recovery, not sent twice; stays down: dead-letters after 8 attempts,
  delivery marked failed, replay works) and AC-14 (quiet hours defer non-urgent email to the end of the window in the person's
  time zone, urgent bypasses, preferences, daily digest) pass. AC-01 now also covers /v1/notifications/{id}/read.
- Live stack check (docker compose): migrate applied 0004; a request created through the built api code produced a real email
  through the real worker and SMTP into Mailpit ("Approval needed"), and after approval a second one. After setting branding the
  sender name, colour and footer appeared in the real message, and the markup in the display name arrived escaped. The dev
  database holds another fake tenant (slug starting smoke-b4-).
- SCOPE REDUCTION to confirm: SMS and web push are not built (D36). Invitation emails are not built, and the invite token is still
  returned by the API (D41, needs an owner decision).
- Dependency incident, resolved: `pnpm audit` on my first nodemailer choice (7.x) showed 4 HIGH advisories, which would have
  failed the CI audit gate. Upgrading to 10.5.0 cleared them, but pnpm had to add that release (published the same day) to its
  `minimumReleaseAgeExclude` list to install it, so I reverted that exemption and pinned nodemailer to 10.3.1 (12 days old, above
  the patched version). The lockfile had to be regenerated for that, which moved a few packages by patch versions inside their
  ranges (NestJS 12.4.1 to 12.4.2, vite 8.3.6 to 8.3.7, rolldown 1.2.16 to 1.2.18). Audit now: 1 moderate, 0 high (the Block 1
  baseline), exit 0 at the CI threshold. Full suite and the live stack re-run on the new lockfile.
- NOT verified: GitHub Actions has never run. No real SMTP relay was
  tried, only Mailpit. Deliverability (SPF, DKIM) is an infrastructure matter and untested. No load test of the digest sweep.
- Known gaps, not built: retention purge of delivered notifications (BRS 8.5, 90 days), an operator command or endpoint for DLQ
  replay, a configurable digest hour, deep links in emails (no web UI exists yet), SMTP credentials via the SecretsAdapter.
- MISTAKE to report: while working I wrote a 12-byte placeholder file outside this project by accident, to `C:\RONGAS~2\x.txt`
  (this created a folder `C:\RONGAS~2`). A built-in safety check blocked me from deleting it. It contains only the word
  "placeholder". Please delete the file and the empty folder yourself.
- Decisions: D36 to D41. D36 (no SMS or push for now) accepted as-is by the owner on 2026-11-11. D41 (invite emails) still awaits an owner decision.


## 2026-11-11 — Block 6 (org structure, Core HR, documents, import) — DONE, awaiting owner review
- Owner accepted dropping SMS and push for now (D36) before this block started.
- Built: migration 0005 (org tables, employee, employment and compensation as append-only effective-dated history with an overlap guard,
  documents); platform/hr (org, employees, effective dating, CSV import with dry run, real team, department and company scopes, the real org
  resolver, the real seat counter, separation and pre-hire sweeps); platform/documents (scan, encrypt, version, signed 5-minute links,
  expiry alerts); ClamAV scanner and S3 storage adapters; API under /v1/employees, /v1/org and /v1/documents; three more scheduled jobs;
  role-matrix sync; compose adds ClamAV.
- Tests written first. Full suite green: 44 files, 432 tests, lint and typecheck clean. AC-15 (500 rows, 10 bad: 490 imported, the report
  lists each reason and line), AC-16 (back-dated promotion: new row, no overlap, split old row, recompute request queued, history immutable,
  compensation ciphertext never rewritten) pass. Re-verified on real data as promised in D20: AC-03 (every table scanned: no plaintext SSS,
  TIN, bank account or salary anywhere, nor in logs), AC-04 (different roles, one access-log row per read, refusals audited), AC-05 (seat limit
  on real employees, race-safe), AC-09 (a manager asking for another team's data is denied). AC-01 now covers all new id endpoints.
- Live stack check (docker compose): migrate applied 0005; real ClamAV flagged the EICAR test file and passed a clean one; a document went to
  real SeaweedFS as ciphertext only (the marker text was not in the stored object) and came back byte for byte through a signed link; a
  salary and an SSS number were revealed with their reads logged; the three new jobs ran on the real worker (the role sync added 176 missing
  default grants across the 7 existing dev tenants). The dev database also holds a fake tenant (slug starting smoke-b6-).
- Dependency check: `pnpm audit` 1 moderate (the Block 1 baseline), 0 high, exit 0 at the CI threshold, no supply-chain policy exemptions.
  New dependency: @aws-sdk/client-s3, imported only inside platform/adapters.
- NOT built (D42): XLSX import, custom fields, employee self-service profile changes, rehire, the attendance recompute itself. The two
  controls D28 asked for are STILL OPEN: a lint or test that rejects decrypting sensitive columns outside SensitiveReader, and a guard on
  audit payloads.
- NOT verified: GitHub Actions has never run (the workflow was not changed; CI has no ClamAV or SeaweedFS, and the tests use fakes for both).
  No load test: import of 500 rows runs in seconds but 5000 rows in one transaction is untested, and list and org-chart reads load up to
  5000 rows and filter in memory. Ownership of the real KMS key rotation (the blind index depends on the first data key) is untested.
- Decisions D42 to D49. D43 and D44 accepted as-is by the owner on 2026-11-11. (Earlier wording: open policy choices D43 (later rows not touched by a back-dated change) and D44 (default field rules, the
  manager's limited view).
- MISTAKES to report: (1) the stray file from Block 5, `C:\RONGAS~2\x.txt`, is still there; during this block I again tried twice to write
  to that same path by mistake (a bad path in my own tool call). Both attempts were denied by a safety check and changed nothing. Please delete
  the file and the empty folder. (2) My first test run had eight failures that were all errors in my tests (a duplicate variable, a seat limit
  I outgrew, a CSV too small to prove the body limit, one SSS number reused across tests which the new duplicate detection correctly flagged,
  a wrong token assertion); the product code needed one type fix. I corrected the tests rather than the behaviour.



## 2026-11-11 — Block 7 (rules engine, expression sandbox, Country Pack framework) — DONE, awaiting owner review
- Built: migration 0006 (rule_set, rule_version with an immutability trigger, tenant_country_pack, tenant.production_mode; RLS forced);
  platform/rules (expression language extended with round and lookup, rule body validation, tables, examples runner, RuleService,
  CountryPackService); permissions rules.read/manage/publish/verify and the platform-only payroll_specialist role; API under /v1/rules and
  /v1/platform/tenants/{id}/country-pack, /production-mode, /rule-versions/{versionId}/verify.
- Tests written first. Full suite green: 51 files, 548 tests, lint and typecheck clean. AC-18 (a rule change takes effect on its date, old
  versions stay reproducible, published versions immutable) and AC-19 (each evaluation records version, formula, inputs, parameters) pass on
  the engine. AC-01 now covers the new id endpoints.
- Live check: docker compose rebuilt; migrate applied 0006; forced RLS on all three new tables; the api rejects unauthenticated calls (401).
  The install, publish and verify walkthrough ran in the integration tests against the real Postgres, NOT as a separate manual run through
  the containers.
- Dependency check: `pnpm audit` 1 moderate (the Block 1 baseline), 0 high, exit 0. New direct dependencies for platform/rules: decimal.js, zod.
- NOT built / partial: the payslip half of AC-18 and AC-19 (no payroll lines exist; re-verify in Blocks 11 and 12); no operator UI; pack
  updates must be reinstalled per tenant; production mode is a flag payroll must check (Block 11). No statutory rate, bracket or ceiling
  exists anywhere in code or fixtures; all test data is synthetic. FLAG: Block 11 needs official issuances placed in inputs/ and a payroll
  specialist before any pack can be verified.
- Decisions D50 to D54, accepted as-is by the owner on 2026-11-11. Still open: D41 (invite emails, before Block 15), D28 controls (lint rule for
  SensitiveReader, audit-payload guard), GitHub Actions never run, nothing committed.
- Environment: Docker Desktop's engine was down at the start of this session and had to be started by hand; nothing in the project was affected.
- MISTAKES to report: the stray file `C:\RONGAS~2\x.txt` from Block 5 is still there and needs deleting by you, along with the empty folder.
  In this block my first test run had three failures, all in my own API layer (a response field named differently from the tests, a route
  parameter name, an extra route the isolation test did not know); I fixed the code, not the tests.


## 2026-11-11 — Block 8 (leave) — DONE, awaiting owner review
- Built: migration 0007 (leave types, policies, requests, an append-only ledger, holidays, rest days; forced RLS; fix for the Block 7
  `rule_set` trigger defect, D64); platform/leave (requests through the workflow engine, working-day counting, half days, reserved balances,
  cancellation with reversal, accrual schedules, year-end expiry, carry-over and carry expiry, entitlements from published rules, team
  calendar); API under /v1/leave; the daily `leave.daily` job in the worker (01:30 Manila); permissions leave.read, leave.request,
  leave.manage; the outbox now allows several handlers per topic.
- Tests written first. Full suite green: 54 files, 582 tests, lint and typecheck clean. AC-17 (accrue, use, cancel, expire: the balance
  equals the ledger sum as of any date, every entry has a reference, accrual and expiry are idempotent, the ledger rejects update and delete
  from every role including the owner) passes. Also covered: day counting, overlaps, balance and negative limits, documents, who sees what,
  accrual schedules and eligibility, rule-driven entitlements with the rule version recorded, carry-over with a cap and a carry expiry,
  the HTTP surface end to end. AC-01 now covers the new id endpoints.
- Live check: docker compose rebuilt; migrate applied 0007; forced RLS on all six new tables; the api rejects unauthenticated calls (401);
  the `leave.daily` schedule is registered. NOT run by hand through the containers: a full request, approval and posting; that ran in the
  integration tests against the real Postgres and the real workflow engine. The append-only trigger was proven by the tests (the live table
  is empty, so a manual UPDATE there proves nothing).
- Dependency check: `pnpm audit` 1 moderate (the Block 1 baseline), 0 high. No new third-party dependencies.
- NOT built (D62): hourly leave and conversion to cash, accrual recompute on a hire-date change, editing or archiving types and policies,
  leave filed on someone's behalf, leave-specific notices, any screen. No statutory leave entitlement exists anywhere in code or fixtures
  (D56); statutory leave types arrive with the Country Pack at Block 11 and need tenant policies. Employment's `leave_policy_id` is unused (D60).
- Decisions D55 to D64, accepted as-is by the owner on 2026-11-11. Still open: D41 (invite emails, before
  Block 15), D28 controls, GitHub Actions never run, nothing committed. Reminder: Block 11 needs official documents in inputs/ and a payroll
  specialist; I will flag it again before it starts.
- MISTAKES to report: the stray file `C:\RONGAS~2\x.txt` from Block 5 is still there and needs deleting by you, along with the empty folder.
  My first test run of this block had seven failures, all mine: tests that read today's balance for 2030 accruals, a hire date in the
  future (which makes a pre-hire), a leave dated before its policy began, and an invalid-date check in the service that threw a RangeError
  instead of a 400 (a real defect, fixed in the code).


## 2026-11-11 — Block 9 (time and attendance) — DONE, awaiting owner review
- Built: migration 0008 (shifts, assignments, a rotating roster, append-only raw punches, computed attendance days with a payroll lock,
  overtime and correction requests, tenant settings; forced RLS); platform/attendance (pure computation of worked, late, undertime,
  overtime, night-differential minutes and day type; the web clock; punch import with dedupe and a dry run; overtime and correction
  requests through the workflow engine, an approved correction adding a new punch; recompute; the daily job); API under /v1/attendance;
  permissions attendance.read, .punch, .request, .manage; the `attendance.daily` job in the worker (01:45 Manila).
- Tests written first. Full suite green: 60 files, 659 tests, lint and typecheck clean. AC-20 (a golden punches dataset: 31 hand-worked
  cases in the pure computation, then a week of punches through the database, a night shift crossing midnight, a roster, approved overtime,
  recompute is idempotent, a locked day is untouched and the database refuses to change it) and AC-21 (a punch on a regular holiday, a rest
  day, a holiday that is also a rest day and a special working day is typed from the calendar, and the typing follows later calendar
  changes) pass. Also covered: punches and imports, who sees what, the correction and overtime workflows, the Block 6 recompute requests
  being consumed, the HTTP surface. AC-01 now covers the new id endpoints.
- Live check: docker compose rebuilt; migrate applied 0008; forced RLS on all eight new tables; the api rejects unauthenticated calls
  (401); the `attendance.daily` schedule is registered. NOT run by hand through the containers: a punch, an approval and a recompute; that
  ran in the integration tests against the real Postgres and the real workflow engine.
- Dependency check: `pnpm audit` 1 moderate (the Block 1 baseline), 0 high. No new third-party dependencies.
- NOT built (D72): geofence and selfie checks, the IP allow-list, device-specific adapters (JSON and CSV import is the fallback and is
  built), the "incomplete day" notice, any dashboard or screen, and half-day leave shortening a day's expected hours. Payroll must set
  `locked_at` on the days it uses (D65). No statutory figure is in code or tests; the night window default comes from the BRS and is listed
  for the payroll specialist (D68). The day is computed by an algorithm, not by a rule version: a conflict with BRS 8.2 noted in D66.
- Decisions D65 to D73, accepted as-is by the owner on 2026-11-11 (D67 computation choices, D70 HR recompute after
  changing a schedule) are worth a look. D42's "Block 10" was a numbering slip and is corrected in D71. Still open: D41 (invite emails,
  before Block 15), D28 controls, GitHub Actions never run, nothing committed. Block 10 is the payroll engine core; Block 11 needs official
  documents in inputs/ and a payroll specialist, and I will flag it again before Block 10 ends.
- MISTAKES to report: the stray file `C:\RONGAS~2\x.txt` from Block 5 is still there and needs deleting by you, along with the empty folder.
  In this block a `$$` in one of my patch scripts was collapsed by JavaScript's string replace and broke the migration; the first test run
  caught it at once. Lint then caught an unused import in one of my tests before typecheck and the tests could run.


## 2026-11-11 — Block 10 (payroll engine core) — DONE, awaiting owner review
- Built: migration 0009 (pay groups and membership, pay components, runs, per-employee results and lines, adjustments, loans and their
  schedules; forced RLS; immutability triggers; CHECK constraints for separation of duties); platform/payroll (pure arithmetic: rounding,
  periods, pay by basis, loan amortization, deferral to keep net pay above zero; the service: run lifecycle, the per-employee pipeline,
  adjustments, loans); API under /v1/payroll; permissions payroll.read, .prepare, .approve, .manage. Attendance gained three small methods
  for payroll (bring days up to date, read them, lock them).
- Tests written first. Full suite green: 65 files, 709 tests, lint and typecheck clean. AC-25 (a locked run: every API attempt refused with
  run_locked and audited; 15 SQL statements refused for both the application role and the owner; only locked to paid to posted remains;
  a correction goes into the next run as an adjustment) and AC-26 (a preparer, or whoever computed the run, cannot approve or lock it, even
  holding both sets of permissions; the database refuses it as well) pass. Also covered: a golden run on synthetic figures for a monthly,
  a daily and an hourly person (gross, contribution, tax, net to the centavo), the rule version and formula on each line, idempotent and
  resumable computing, one person's error not stopping the run, adjustments, loans and the negative-net deferral, voiding, two computes
  at once, salary reads logged, the HTTP surface. AC-01 now covers the new id endpoints (and caught that two endpoints judged the body
  before looking up the run; fixed).
- Live check: docker compose rebuilt; migrate applied 0009; forced RLS on all nine tables; the immutability triggers are in place; the api
  rejects unauthenticated calls (401). NOT run by hand through the containers: a full run from draft to posted; that ran in the integration
  tests against the real Postgres, real attendance and the real rules engine.
- Dependency check: `pnpm audit` 1 moderate (the Block 1 baseline), 0 high. No new third-party dependencies.
- NOT built (D85): parallel run (Block 12), payslips, bank files, journal, remittance and BIR outputs (Block 12), final pay, 13th month,
  automatic retro adjustments, splitting a period when pay changes inside it, variance review, run notices, company scoping of payroll.
  No statutory rate, bracket, ceiling or divisor is in code or tests: the engine takes them from published rules, and every test figure is
  synthetic and labelled as such. The statutory components (contributions, tax, premiums, holiday pay) do not exist until Block 11.
- Decisions D74 to D85, accepted as-is by the owner on 2026-11-11. D78 (the pay-calculation choices: proration, treating all leave as paid, absence and late
  rates) and D76 (who may prepare and approve; the owner and HR hold no payroll permission by default) are the ones to look at. D84 closes
  D65. Still open: D41 (invite emails, before Block 15), D28 controls, GitHub Actions never run, nothing committed.
- BEFORE BLOCK 11 (as instructed): Block 11 loads statutory data from official documents placed in inputs/, marks every Country Pack rule
  "unverified", and blocks production use until a payroll specialist verifies it. inputs/ must hold the official issuances (SSS, PhilHealth,
  Pag-IBIG, BIR withholding, holiday proclamations, DOLE guidance) and a payroll specialist is needed for the golden cases and the
  verification. I will not start Block 11 without the owner's go-ahead.
- MISTAKES to report: the stray file `C:\RONGAS~2\x.txt` from Block 5 is still there and needs deleting by you, along with the empty folder.
  In this block: my expected last loan installment was a guess (1066.18); the code gave 1066.14, I checked it independently in whole cents,
  and the code was right, so I corrected the test. Three test failures were my test data (a flat synthetic contribution made a person with
  almost no pay correctly show as a negative-net error). Docker Desktop's engine was down again at the start and had to be started by hand.

## 2026-11-12 — Block 11 (Philippine Country Pack v1 data and golden cases) — DONE as far as the sources allow, awaiting owner review
- Part 1: `.gitignore` extended (keys, certificates, tfvars, secrets/, build info); the tree was scanned and no real-looking secret found (`.env.example` holds fake development values); baseline commit of Blocks 0 to 10 made locally on `main` (no remote, nothing pushed); CLAUDE.md now says to commit at the end of each block after the done-check passes.
- Documents downloaded into `inputs/` from agency sites (listed with title, agency, effective date, URL and checksum in `inputs/SOURCES.md`): SSS Circular 2024-006 (image), BIR Annex E and RR 11-2018, PhilHealth Advisories 2025-0002 and 2026-0042 with RA 7875 and RA 11223, the DOLE 2023 Handbook on Statutory Monetary Benefits, Proclamations 1006, 1189, 1264 and 1427, and RA 11210, 8187, 11861, 9262, 9710.
- MISSING and not filled from memory: the Pag-IBIG circular (the agency site shows a reCAPTCHA page; not bypassed), so there is no Pag-IBIG rule; DOLE Labor Advisory 16-25 (403); divisor 314; regional wage rates; Eid'l Fitr and Adha 2027; weekly and daily BIR tables (and a typo in the printed daily bracket 6).
- Built: `platform/country-packs/ph/v1/manifest.json` (22 rules, 23 versions, every one with a source_ref, all installed as draft and unverified); `outputs/country-pack-ph-v1-rules.md` lists each rule and source. No platform code changed.
- Tests written first: `tests/golden/ph/ph-pack.golden.test.ts` (95 hand-worked document-derived cases with working shown, the pack's examples, provenance and no-literal-number checks, SSS table against the printed Total column of all 61 rows, calendar against the proclamations and real weekdays) and `tests/integration/ac22-24-country-pack-ph.test.ts` (install, second-person publish, evaluation, and the production gate refusing unverified rules, including when all but one are verified). `tests/golden/ph/` has a README, a specialist template and an empty `specialist/` folder. Full suite 67 files, 847 tests, 1 todo (Pag-IBIG); lint, typecheck and build clean; `pnpm audit` 1 moderate, 0 high.
- Decisions D86 to D91, none owner-reviewed. D88 (how the premium rules count the base rate) and D89 (what is not yet wired into payroll runs) matter most. AC-22 to AC-24 are NOT met as written: they need specialist cases, and final pay is not built.
- ALL PAYROLL OUTPUT FROM THIS PACK IS DEVELOPMENT-ONLY; production mode refuses it until a specialist verifies every rule.
- MISTAKES to report: my first draft of the integration test created about ten tenants and pushed the existing daily-attendance sweep (which walks every tenant) over its 30-second limit; I cut the test to two tenants. A first golden case (SSS-03) was a muddled draft and was deleted before any run. Variable names over 41 characters were refused by the rule validator and shortened. The stray file `C:\RONGAS~2\x.txt` from Block 5 is still there for you to delete.

## 2026-11-12 — Block 12 (payslips, bank files, journal, remittance and BIR data, parallel run) — DONE as far as the sources allow, awaiting owner review
- Owner chose to wire the statutory rules into payroll first (D92). Built: migration 0010 (component options, `payroll_output` append-only, bank layouts, journal accounts, parallel-run imports; forced RLS on all five new tables, verified in the live stack); `platform/payroll/src/outputs.ts` and `files.ts`; API `/v1/payroll/...` outputs and `/v1/me/payslips`; permission `payslip.read`.
- Wiring: SSS, PhilHealth, withholding and the year-end adjustment now run in payroll runs (new variables, `applyWhen`, `monthlyBasis`, year to date from locked runs). Tested against figures worked from the cited documents, in `payroll-statutory-wiring.test.ts`.
- Outputs: payslip PDFs (encrypted, hashed, own-and-after-pay-date for employees, every read logged), register, bank file from tenant layouts, journal, SSS/PhilHealth/Pag-IBIG remittance data, BIR 1601-C and 1604-C data, variance against the previous run, parallel-run import and comparison with tolerance and convergence (AC-27).
- Done-check: lint, typecheck and build clean; 71 files, 883 tests passing, 1 todo (Pag-IBIG); `pnpm audit` 1 moderate, 0 high; stack rebuilt, migration 0010 applied, API 401 unauthenticated. The full flows ran in integration tests against the real Postgres, a fake object store and the real rules; not run by hand through the containers.
- NOT validated: no bank layout and no agency layout (SSS, PhilHealth, Pag-IBIG, BIR) exists in inputs/, so the files are neutral CSV and the owner's real layouts are unchecked. Still development only: every statutory rule is unverified, and a payslip says so.
- Decisions D92 to D99, none owner-reviewed. D92 (wiring policy: split or last period, no previous-employer income), D93 (CSV instead of XLSX, plain PDF) and D97 (not agency layouts) matter most.
- MISTAKES to report: I wrote the outputs code before its tests, against the tests-first rule (the wiring test was first). Defects found by my own tests and fixed: `convergence` answered 200 for another tenant's pay group instead of 404 (caught by AC-01); the period-wide outputs were blocked by my own database trigger; the own-scope payslip permission was checked without the owner and refused every employee; fixed-width numbers were space-padded, not zero-padded. Test mistakes: a hand-written expected line with the wrong number of zeros, test employees with no punches in the second half (negative pay, so an error), and a compensation edit the database rightly refuses. Docker Desktop's engine would not start for about 25 minutes and needed a full restart (with the owner's help). The stray file `C:\RONGAS~2\x.txt` from Block 5 is still there.
- 2026-11-12 owner review of Block 12 decisions: D92 (split per period recommended), D93 (CSV for now) and D97 (owner supplies agency layouts later, built as Block 12b) decided. D94, D95, D96, D98 and D99 were put to the owner as accept-as-is but not yet answered; they stay unreviewed.
- 2026-11-12: owner accepted D94, D95, D96, D98 and D99 as-is. All of D92 to D99 are now reviewed.

## 2026-11-12 — Block 13 (reporting and dashboards, self-service web app, integration API and webhooks) — DONE as far as the tools allow, awaiting owner review
- Built: migration 0011 (saved and scheduled reports, exports, announcements, API clients and tokens, webhook endpoints, deliveries, attempts, cursor; forced RLS on all ten new tables); three packages (`platform/reporting`, `platform/portal`, `platform/integration`); API controllers for reports and the dashboard, the portal (`/v1/me`, announcements, directory) and integration (clients, OAuth2 token, webhooks); jobs `reports.scheduled` and `webhooks.sweep`; permissions `report.read`, `report.manage`, `directory.read`, `announcement.manage`, `integration.manage`; the React self-service app in `apps/web` (sign in, home, leave, approvals, payslips, my team, directory, notifications; installable).
- Tests written first for AC-29 (`ac29-report-security.test.ts`); the rest were written alongside or after the code (see mistakes). AC-29: a manager's report masks salary and says which column, asking for it by name is refused and audited, row scope is the team, payroll reports need payroll.read. AC-31: a scoped key creates an employee over HTTP, a signed webhook fires, a 500 is retried with back-off (500, 503, then 200), six tries then failed, a 4xx is final, redelivery, scopes, revocation, expiry, rate limit, the OAuth2 grant, target rules. AC-30: employee files leave, manager approves, employee reads and downloads the payslip, HR never called (API) and the same flow in a browser at 375 by 812. AC-34: axe-core on all eight screens, keyboard and ARIA checks, contrast from the stylesheet.
- Done-check: lint, typecheck and build clean; 78 files, 964 tests passing, 1 todo (Pag-IBIG); `pnpm audit` 1 moderate, 0 high (two new dev-only dependencies, axe-core and jsdom, changed nothing); stack rebuilt, migration 0011 applied, worker and API running; a fake demo company (`demo13`, made-up people) was created in the local dev database to try the screens.
- NOT done: a real screen-reader pass (none available), Safari and Firefox, keyboard testing on a real phone (D106); screens for HR (reports, dashboard, announcements, integration settings are API only); XLSX; push; a payslip download click in the browser (it opens a save dialog; the API test covers the file).
- Decisions D100 to D107, none owner-reviewed. D104 (the worker now holds the encryption key) and D106 (AC-34 only partly met) matter most.
- MISTAKES to report: (1) I mistyped a scratch path and a script landed in the stray `C:\RONGAS~2\...` tree outside the project again (the same tree as the Block 5 `x.txt`), so that folder needs deleting by you; nothing in it is needed. (2) I tried to run axe-core fetched from a CDN inside the browser pane; the permission check refused, rightly, and I added it as a pinned dev dependency and ran it as a test instead. (3) Tests first only held for AC-29; the AC-31, portal and AC-30 tests were written after the code. (4) Defects found by my own tests and fixed: the schedule on/off call judged its body before looking up the object (AC-01 caught it); `listReports` threw before returning a promise; the webhook target check allowed plain http to any host when local targets were on. (5) The seed script forgot leave policies, which the screen showed correctly as an error. (6) The attendance tenant-sweep test timed out at 30 seconds because the suite now creates more tenants than before; its limit is now 180 seconds. (7) Docker's engine was down again at the start (this time it came up after about 25 minutes with your help).
- 2026-11-12 owner review of Block 13 decisions: D104 (worker keeps the key), D105 (HR screens later as Block 13b) and D106 (screen-reader pass by the owner or a colleague before the pilot, checklist in outputs/screen-reader-checklist.md) decided. D100, D101, D102, D103 and D107 were put to the owner as accept-as-is but not yet answered; they stay unreviewed.
- 2026-11-12: owner accepted D100, D101, D102, D103 and D107 as-is. All of D100 to D107 are now reviewed.

## Block 14: hardening (2026-11-12)
- Done: HTTP edge hardening (strict request schemas, security headers, body limits by route, NUL rejection, rate limits on unauthenticated endpoints; D108); audit payload guard and a sensitive-decrypt source scan (D109); `POST /v1/payroll/runs/:id/verify` recompute check; data key rotation `rotateTenantDataKey` plus `infra/ops/rotate-data-key.mjs` (D110); restore drill and point-in-time recovery drill (D111, `infra/backup/`); load test harness (D112, `infra/loadtest/`); security review (`outputs/security-review-report.md`, S1 to S19, D114); eight runbooks (`docs/runbooks/`); privacy drafts (`docs/privacy/`, D113).
- Done-check: AC-32 met on the Docker Compose fallback: restore drill 83 tables, 78,460 rows, 0 differences, 3 locked runs and 1,002 people recomputed and matched, 1,003 stored objects good; point-in-time recovery drill passed (`outputs/dr-drill-report.md`). AC-33 met: 500-person payroll 33 to 43 s (budget 600 s); 100 users for 91 s at p95 172 ms (budget 800 ms), 0 server errors (`outputs/load-test-report.md`, on one laptop, not production capacity). Lint, typecheck and build clean; 84 files, 999 tests passing, 1 todo (Pag-IBIG); `pnpm audit` 1 moderate (dev-time minimatch), 0 high.
- NOT done / open: third-party penetration test (not done by instruction, O1); **cloud KMS adapters (Azure Key Vault, AWS KMS) and master-key rotation are not built, which blocks any production use (O2)**; rate limits are per process (O3); web app headers and CSP at the host (O4); GitHub Actions never run (O5); administrator calls to disable a user, reset password and two-factor, end a person's sessions are missing (O6); no DPO; data subject request tooling, retention and purge jobs, consent records, the data processing agreement and the Singapore transfer paperwork are not built or written (P1 to P7); object storage restore, cloud point-in-time recovery, cross-region restore not drilled; runbooks not yet tested by anyone but the builder; Block 12b, 13b, screen-reader pass (D106), Pag-IBIG circular, D41 invite e-mail still open.
- Decisions D108 to D114, none owner-reviewed. D110 (no cloud KMS), D113 (privacy duties still open) and D114 (self-review only, not ready for go-live) matter most.
- MISTAKES to report: (1) Tests first only held for part of this block: the edge-hardening probes and the audit guard were written alongside the code, and the rotation test and the load script were written after it. (2) The load script's first runs failed on my own errors: seat limit too low, then two-factor enrolment needed for the accounts (the system was right), then secrets not kept, so one fake company was abandoned and re-seeded; fake companies `load500`, `load500b`, `load500c`, `demo13` and the `loadplat-*` platform companies remain in the local dev database. (3) An earlier, smaller restore drill report was deleted and replaced by a drill on the bigger database. (4) I found, while writing runbooks, that I had described API calls that do not exist (an admin session revoke, webhook secret rotation, an MFA reset) and corrected the runbooks to say they are gaps. (5) Earlier stray-path mistakes still stand: `C:\RONGAS~2\...` (x.txt from Block 5, icons13.cjs from Block 13) is outside the project and needs deleting by you.

## Block 14b: administrator controls (2026-11-12)
- 2026-11-12 owner review of Block 14 decisions: D110 (cloud KMS) to be built in Block 15 with the cloud account; D114 (third-party pen test) decided later, before the pilot; D113 (privacy tooling) later, before real data; the owner said yes to building the administrator controls (O6) now. D108, D109, D111 and D112 were put to the owner as accept-as-is but not yet answered; they stay unreviewed.
- Done: `disable`, `revoke-sessions`, `reset-mfa`, `reset-password` for users (D115), audited, tested first (`tests/integration/user-admin-controls.test.ts`, 7 tests) and included in AC-01. Runbooks and the security review (S19 fixed) updated.
- A defect found by my own test: a malformed id in the path gave a 500; it is now a 404. Not built: re-enabling a disabled account.
- 2026-11-12: owner accepted D108, D109, D111 and D112 as-is. All of D108 to D115 except D115 (built after the review, not yet put to the owner) are now reviewed.

## Block 15: mock-cloud edition (2026-11-12)
- Owner has no Azure or AWS account and asked for a mock account instead. Built and tested against mocks (D116, D117): AWS KMS adapter, Azure Key Vault adapter, master key re-wrap tool, environment settings with start-up validation, compose profile `mockcloud` (AWS KMS mock with fake seeded keys), CI step for the mock, restore drill that reads its KMS settings from the environment.
- Done-check: 13 new adapter and re-wrap tests and 1 config test, written first; on the real dev database the data keys were moved to the AWS mock and the stack (API, worker, scheduler) ran on it (MFA sign-in, 100-user load for 20 s, 0 server errors) and the restore drill passed on it, then everything was moved back to the local key and the default stack restored (drill passed again). Reports: `outputs/mock-cloud-report.md`, `outputs/go-live-gate.md`.
- NOT done: Block 15 proper (pilot company, parallel run, go-live; needs a customer, payroll specialist, DPO, cloud account); anything against the real Azure or AWS services (checklist in the mock-cloud report); the year-to-date opening import (D118); Block 12b, 13b; privacy tooling; pen test decision; first GitHub Actions run.
- MISTAKES to report: (1) The adapter and re-wrap tests were written first, but the mock seed, compose profile and CI step came around the first run. (2) Two attempts to patch files through a quoted shell heredoc failed on quoting and wrote nothing; I switched to writing files directly. (3) My first override file started the stack without the compose profile and failed with "undefined service"; fixed by adding the profile to the command. (4) My first draft of the go-live gate claimed a year-to-date opening import exists; I checked the code, found it does not, and corrected it. (5) The stray `C:\RONGAS~2\...` folder outside the project still needs deleting by you.

## Block 15 addendum: year-to-date opening import (2026-11-13)
- Owner said yes to building it (D119). Done: migration 0012 (`payroll_opening_ytd`, guard trigger, RLS), `importOpeningYtd` and `listOpeningYtd` in the payroll service, `POST /v1/payroll/opening-ytd/import` and `GET /v1/payroll/opening-ytd`, one shared year-to-date helper used by compute and by the recompute check, data dictionary, onboarding runbook, go-live gate updated.
- Tests written first (`tests/integration/payroll-opening-ytd.test.ts`, 9 tests): permissions, all-or-nothing with every bad row named, strict body, dry run, audit without amounts, year-end withholding worked from the printed annual table with the opening figures, replacement changes the next compute and keeps history, cut-over date that overlaps the period is refused for that person only, locked run freezes the figures (service and database), recompute check still matches.
- NOT done: payroll specialist review of what goes into taxable income for a real previous provider; a CSV template or upload (the import is JSON); an HTTP-level test of the two new routes (the service is tested directly; the OpenAPI and authentication suites cover the routes); other year-to-date figures (SSS, PhilHealth, Pag-IBIG) are not carried.
- MISTAKES to report: (1) My first test figures made the year-end tax larger than one period's pay, so the run correctly refused that person with negative net pay; the figures were mine, not a code defect, and I changed them. (2) A patch that I sent through the shell failed on quoting again; I wrote it to a file instead. (3) The stray `C:\RONGAS~2\...` folder outside the project still needs deleting by you.
- 2026-11-13 owner review of D116 to D119: D116 and D117 accepted as-is; D118 agreed (Block 15 proper waits until a cloud account, payroll specialist, DPO and pilot company exist); D119 accepted as-is, CSV upload and template later when the pilot is near and the specialist has confirmed what goes into taxable income. D115 (administrator controls) has still not been put to the owner.

## Block 13b-1: people and organization screens (2026-11-13)
- Plan and inventory: `docs/web-screens.md` (screens, endpoints, gates, and five endpoints that do not exist, asked about when 13b-4 starts: audit log read, access log read, chain-verification status, company settings update, a payroll rules-status summary).
- Done: staff shell (route table, sections, second nav), two-step verification set-up in the sign-in (D122), employee list, create, profile (personal, employment history, compensation history, documents), edit, effective-dated change, separation with confirmation, hidden details through a reason prompt and the logged reader (cleared after 60 s, never in the address, storage or errors), document upload (scanned), versions and download with a reason, organization lists with add and edit, org chart, CSV import with dry run and error-report download.
- Tests: 13 end-to-end tests (`apps/web/e2e/people.test.tsx`: real app, real API, real Postgres, axe on every screen state, dialogs, focus), 13 server-side refusal tests (`tests/integration/staff-people-authz.test.ts`), existing web and HR suites still pass. Lint, typecheck, web build clean; `pnpm audit` 1 moderate (unchanged), 0 high.
- NOT tested here: a phone viewport, a real Tab key, colour contrast of the rendered page, a real screen reader (real-browser pass at the end; screen reader stays with the owner, D106).
- Decisions D120 to D124. MISTAKES: (1) I wrote the screens before their tests, so tests-first held only for the refusal tests; the end-to-end tests then found real accessibility defects (a tree role without items, repeated landmark names) that I fixed. (2) A defect found by the refusal tests: employee create and import validated before checking rights (D124). (3) I first put the end-to-end tests under `tests/` where React and jsdom did not resolve, then moved them next to the web app. (4) One mistaken attempt to write a file in the stray `C:\RONGAS~2\` folder was refused by the tool (the folder still needs deleting by you).

## Block 13b-2: leave, attendance and approvals screens (2026-11-13)
- Done: leave setup, balances and ledger with adjustments, leave calendar, shifts and schedules, attendance day view with flags and recompute, overtime and correction requests, one approvals inbox for every request type with a details view, read-only workflow viewer (D125 to D127).
- Tests (written before the screens this time): 11 end-to-end tests (`apps/web/e2e/time.test.tsx`: real app, API and Postgres; axe on every screen and dialog; a decline without a reason is stopped on the screen and nothing is sent; approving changes the real request; recompute shows the flags), 10 server-side refusal tests (`tests/integration/staff-time-authz.test.ts`: employees, managers, auditors and payroll are refused every set-up call, cannot read a colleague's balance, ledger, request or attendance, and neither the requester nor an unassigned person can decide a request; nothing changed). All pass, with the 13b-1 and Block 13 web tests (55 in those three files). Lint, typecheck, web build clean; `pnpm audit` 1 moderate (unchanged), 0 high.
- Found: no defect in the server-side checks for these endpoints. The end-to-end tests caught two accessibility defects of mine (a table caption that repeated its card's name, so two landmarks had one name) and several wrong waits in my own tests.
- NOT tested here: a phone viewport, a real Tab key, rendered colour contrast, a real screen reader. The rest days cannot be read back (D127, missing endpoint M6).
- MISTAKES: (1) one table caption repeated its section title (fixed). (2) My first test waited on text that was already in the page, so it passed too early; fixed to wait for the data.

## Block 13b-3: payroll screens (2026-11-13)
- Done: everything in D128 to D131: pay runs and the full run lifecycle with separation of duties shown on the screen, per-person breakdown with rule version and formula per line, variance, outputs and downloads, set-up screens, opening year to date, statutory and bank outputs, parallel run, and the permanent unverified-rules banner.
- Tests (written before the screens): 13 end-to-end tests (`apps/web/e2e/payroll.test.tsx`: real app, API and Postgres; a whole run from start to posted by two different people; the preparer has no approve button and the server refuses them if they ask; a locked run offers no change; payslips and the register generated and a payslip downloaded as a real PDF; the banner on every payroll screen; axe on every screen and dialog) and 19 server-side refusal tests (`tests/integration/staff-payroll-authz.test.ts`). All pass. Lint, typecheck, web build clean; `pnpm audit` 1 moderate (unchanged), 0 high. Contrast of the new banner and sub-menu colours added to the stylesheet checks.
- Found: no defect in the server-side payroll checks; three of my own expectations about who may do what were wrong and the code was right (an approver may cancel a run before lock; preparers and approvers may both generate outputs and import parallel results). One test wait was too early and flaked once; fixed.
- NOT tested here: a phone viewport, a real Tab key, rendered colour contrast, a real screen reader. Bank file generation and a real bank layout were not exercised through the screen (the layout is the bank's to supply). Journal and remittance generation were exercised only as far as the screens call them.
- MISTAKES: (1) a table caption repeated its section title again (fixed). (2) My first test waited on a heading that is also shown while the page is loading, so it passed or failed depending on timing. (3) Two `any` types slipped in and lint caught them.
- 13b-3 follow-up: I committed 13b-3 before checking a failing re-run of the payroll end-to-end test. The failure was a race in my test (it read a formula before the screen had loaded it, then the later tests of that group failed on the page it left behind), not a product defect; the test now waits for the data, waits for the link before clicking, and the default wait is 15 seconds. All 72 web tests passed three times in a row, together.

## Block 13b-4: administration and reporting screens, CSP, and the 13b close (2026-11-13)
- Owner approved adding the missing endpoints M1 to M6 (D132) and chose to put the Country Pack screen in the same app for platform staff. Done: users and roles with seats, invitation, activation page, role changes, disable, end sessions, reset two-step verification and password (D133); audit log, access log and chain check; reports with run, export, saved and scheduled reports; dashboard; announcements; company settings, message look, templates and a person's own notification settings (D135); the company's rules with publish and retire, and the platform Country Pack screen (D134); the Content-Security-Policy and the hosting notes (`docs/web-hosting.md`, D136).
- Tests (written before the screens): 11 end-to-end tests (`apps/web/e2e/admin.test.tsx`), 4 server-side refusal tests (`staff-admin-authz.test.ts`), 10 for the new endpoints (`admin-endpoints.test.ts`), 4 for the CSP (`csp.test.ts`). The whole suite: 97 files, 1,141 tests passing, 1 todo; lint, typecheck, builds clean; `pnpm audit` 1 moderate (unchanged), 0 high.
- Real-browser pass (D137): policy enforced, 16 screens at 375 px (one page scrolled sideways, fixed), a real Tab walk on the run screen. Demo data lived in the throwaway test database; its servers were stopped and the temporary serving test deleted.
- NOT done / not tested: Safari and Firefox, a real screen reader, the service worker (it would not register in the browser pane, with no policy violation), a real phone; integration screens (API keys, webhooks), invitation e-mail, re-enabling a person, editing workflow definitions; M7 (platform staff cannot pick a company's rule versions, so ids are pasted).
- MISTAKES: (1) my chain-check test first switched the audit triggers off for the whole table, which made other test files' writes fail with a 500 while it ran (they pass again); the same class of mistake sat in my Block 14 payroll damage test. Both now use a transaction-local switch. (2) After 13b-3 I committed before a failing re-run was looked at (a race in my test). (3) Several end-to-end waits matched text that was already on the page ("Locked by", "Reviewed by"), so tests passed or failed with timing; they now wait for the status line. (4) Vitest was running too many test files at once for Postgres's 100 connections; it now runs 6. (5) The stray `C:\RONGAS~2\` folder still needs deleting by you.

## Block 13b follow-up: M7 added (2026-11-13)
- Owner approved M7. `GET /v1/platform/tenants/:id/rules` (platform staff and the payroll specialist, read only) and the Country Pack screen's rule-version pick-list (D139). Tests first: 4 new server-side tests (`platform-rules-list.test.ts`: allowed roles, refusals, 404s, writes nothing) and the end-to-end specialist test now picks the version. Not changed: the specialist still pastes the company id.

## Flaky tests and the specialist's company list (2026-11-14)
- Reproduced (3 runs at 6 workers: failures 1, 7 and 2 in web end-to-end and one EBUSY file; 3 runs at 1 worker: all 98 files passed). Cause and fix in D140. Final check, 5 consecutive `pnpm test` runs: all exit 0 (1,101 server-side and 48 web end-to-end tests each; run 3 needed one EBUSY file load repeated, and its repeat also ran the whole set by mistake, now fixed).
- Company list for the statutory verification role (D141), tests first (4 in `platform-company-list.test.ts`), Country Pack screen updated.
- MISTAKES: (1) two tests of mine were wrong (tampered link, word search in company names) and caused 4 of the failures seen during the five runs; (2) the first retry runner skipped the retry whenever another test had also failed, and the second passed absolute paths with spaces to the shell, which re-ran every test; (3) my first five-run attempt (driver fix only) still showed EBUSY file failures, which is what led to the runner.

## Part 2: privacy tooling, P2 to P6 and the breach register (2026-11-13)
- Scope (D142): data subject requests, retention and purge, consent and legal basis, the breach register with the 72-hour clock, a person's own data export, and the staff screens; no conflict with BRS 7.5. P5 (cross-border paperwork) and P6 (in-app notice acknowledgement) were not in the brief and are not built.
- Built: migration 0013 (7 tables, `employee.erased_at`, the purge guards, a replaced history guard: D149); services in `platform/hr/src/privacy/` (holds, requests, retention, consent, breach, export); `apps/api/src/controllers/privacy.controller.ts` (staff and "me" calls); permissions `privacy.read/manage/purge` and the Data Protection Officer role (D143); six staff screens and "My data" (`apps/web/src/staff/privacy.tsx`); docs: breach-register.md (NPC deadline with the Commission's own sources), consent-and-legal-basis.md, and updates to the DSR, retention, record-of-processing, impact assessment, README, incident runbook, data dictionary, web screens.
- NPC deadline (D148), read on the NPC's site: 72 hours; 5 days for the full report, read two ways (from notification / from discovery), so the earlier is shown and flagged for counsel.
- Tests: written first. See D150. Server-side 6 files; unit 7; end-to-end 11 with axe on every screen; AC-01 generated test extended.
- NOT done / not tested: see D144, D146, D147, D148, D150. In short: document bytes are not removed on erasure (no delete in the storage adapter); no blocking flag; payroll, time and audit purging are report-only; nothing runs on a schedule; nothing acts on a consent withdrawal; the annual incident report; a real-browser pass at phone width, a screen reader; periods are BRS defaults not confirmed by counsel.
- MISTAKES: (1) My first tests moved the clock by hours and days, which expires the 15-minute access tokens, so calls came back 401: the test world now signs a person in again, as a person would. (2) Several of my first expectations were wrong, with the code right (a retention period of 180 days was refused by my own upper bound of 100, which I then replaced with a per-unit maximum; government numbers are stored without punctuation; another company's owner correctly sees their own empty list, not a refusal). (3) A real defect caught by the project's generated cross-company test: my services checked the request body before looking the object up, so a foreign id with an empty body got a 400 rather than a 404; fixed in every handler (permission, then object, then body, the order the rules service already used). (4) Two shell heredocs mangled quotes again, so scripts were written with the Write tool. (5) I named a screen `RequestsPage` that already existed for overtime requests (caught by the type check). (6) A mid-run edit made one background test run fail on files I was changing; I re-ran them rather than trusting either result.

## Privacy follow-ups: guards explained, file removal, consent rule, weekly dry run, backups note (2026-11-14)
- D149 explained in plain language (docs/privacy/purge-guards.md) and proved per table (privacy-guards.test.ts, 25 tests): the guard was not changed (D154).
- `StorageAdapter.delete` added (D151); erasure and the retention purge of leavers remove the stored document files, mark the records, log counts only, retry every 15 minutes; nothing under a retention hold is touched.
- The consent-withdrawal rule (D152): recorded always; the directory is hidden automatically; everything else is a staff follow-up; **nothing deletes data**. **Open question to the owner: should a withdrawal also delete data? (three options in docs/privacy/consent-and-legal-basis.md).**
- Weekly dry run as a job, visible to the officer, with a review and a different approver for any purge from it; no job can purge (D153).
- Backups note and the notice wording (D155).
- NOT done / not tested: see D151, D152, D155, D157. In short: provider-side copies and backups; payslip and export files; an erasure ledger outside the database and a restore replay; blocking access to medical documents; a pushed notice to the officer; the versioned-bucket delete against a real server; a phone-width pass.
- MISTAKES: (1) my tool turned backslash escapes in a test key list into a real NUL character and a backspace, so one of my storage tests passed or failed for the wrong reason until I rewrote the line byte by byte. (2) My first guard test tried to blank columns that were already empty, which changes nothing, so it was not refused: a mistake in the test, not the guard (the guard was left alone). (3) My first consent-rule wording said "delete it" in an instruction that exists to say the rule does not delete: reworded. (4) Two of my end-to-end checks shared fixtures (a person given consent statements by one test was expected to have none in another; a table found by its position instead of its caption): both made independent. (5) The first sweeper would have swept every company in the shared test database, which could have disturbed other test files running at the same time: it now takes an optional list of companies and the tests use it. (6) Shell heredocs mangled quotes again, so patches were written as script files.

- Owner's answer (D158): a consent withdrawal does **not** delete data; kept as built. The open question in the entry above is closed. Still open from it: whether the product should restrict access to medical documents after a withdrawal (not asked).

## Remaining gaps, item 1: the erasure ledger and the restore drill (2026-11-14)
- `StorageAdapter.list` added (S3-compatible, tested live against SeaweedFS). The ledger (D159): entries in object storage, identifiers and timestamps only, hash-chained; the intent is committed with the erasure and the worker writes it; `ROLE=ledger-replay` replays it after a restore. Runbook: docs/runbooks/restore-and-replay.md.
- The restore drill (`privacy-ledger-drill.test.ts`, 6 steps) passes: set up, take an earlier copy, erase, restore the copy (person is back), replay (person erased again, other person untouched, files gone, second replay no-op).
- NOT done / not tested: a real provider snapshot or point-in-time restore; ledger signing; protection of the storage that holds the ledger; entries from before today.
- MISTAKES: (1) my first drill assertion expected storage to be empty after the erasure, forgetting that the ledger entry itself is now in storage: the test was wrong, not the code.

## Remaining gaps, item 2: payslip and report-export files (2026-11-14)
- Erasure and the leaver purge now remove the person's payslip files and the exports run from their account; a new retention class removes aged report exports; counts only, retried, in the ledger (D160). Other payroll outputs are payroll records and stay.
- Tests first (`privacy-files-kinds.test.ts`, 10): removal and counts, 410 on a removed file, a failed delete retried, a real payslip under a payroll hold untouched, other payroll outputs untouched, the report-exports class end to end, the ledger replaying it.
- NOT done / not tested: an export of someone else's that contains the person; provider-side copies; a payslip under a real aged run (the aged payslips are synthetic rows).
- MISTAKES: none found in this item beyond the usual: I had to extend my own class-list tests (seven classes now) and rename the table I created in the previous round, which touched four test files.

## Remaining gaps, item 3: the Azure Blob storage adapter (2026-11-14)
- `@azure/storage-blob` added (MIT, free) to the adapters package; `createStorage("azure", ...)` works with the same rules as S3; the api, worker and restore tool share one function that builds the store (D161). Azurite in the compose `mockcloud` profile plus an override file for the whole stack.
- Tested: unit tests with a fake Azure client, config tests, 3 live tests against Azurite, and the privacy path end to end on Azurite (a stored document removed by an erasure, the ledger written and read back).
- NOT done / not tested: real Azure (versioning and soft delete are unrun; managed identity not built); the whole docker stack on the Azure override (not rebuilt in this round).
- MISTAKES: two older tests asserted that Azure was "not implemented"; they were true when written and are now updated, which is a change to earlier test expectations, listed here.

## Remaining gaps, item 4: integration screens, re-enable a user, e-mailed links (2026-11-14)
- Invitation and password-reset links are e-mailed (D162) and no longer returned by any API answer; `resend-invitation` and `enable` (owner only) added (D163); API keys and webhooks screens with one new read call for scopes (D164).
- Tests first: `user-invitations.test.ts` (12), `integration-scopes.test.ts` (2), `apps/web/e2e/integration.test.tsx` (5), the users flow in `admin.test.tsx` updated and extended (2 new); the test harness now fails any API answer that carries a token or link, and reads links from a fake mail server; ac01 covers the new paths.
- NOT done / not tested: sending through the outbox with retries; a platform-level resend of a new company's first owner link; a real mail server beyond Mailpit; the docker stack rebuilt with these changes (done in item 5).
- MISTAKES: (1) my first e2e for resending forgot to confirm in the dialog; (2) one webhook test expected a page to reload when the route did not change; (3) one regex in a test expected 'once' where the screen said 'one time'. All three were my tests, not the screens.

## Remaining gaps, item 5: the demo company (2026-11-14)
- `apps/api/src/demo.ts` (seed and cleanup), `ROLE=demo` in the entrypoint, the `demo` compose service (profile `demo`), the Country Pack manifest copied into the image (`COUNTRY_PACK_DIR`), `docs/demo-walkthrough.md` (D165, D166). `pg` added to the api's dependencies (the cleanup uses the owner connection).
- Tests: `tests/integration/demo-seed.test.ts` (4, in a throwaway database): the seed runs and refuses a second run, 14 people, every account can sign in, rules unverified, one pending leave request and one privacy request, punches present, a payroll run computes 14 with no errors and goes through review, approve and lock; cleanup leaves no row in any table, files and another company untouched, runs twice safely, and the demo can be made again.
- Also run for real through the containers (`docker compose run --rm demo seed`, then `cleanup` twice) against the local development stack: it worked after the stack's migrate image was rebuilt (see below).
- MISTAKES: (1) my first test used a table name that does not exist (`attendance_punch`; it is `time_log`); (2) the first real seed failed with "relation privacy_request does not exist" because the running stack still used 13-hour-old images and an older schema: not a defect in the seed, but it shows the walkthrough must start with `docker compose up -d --build` (it does); (3) the account list printed by the seed first left out the first platform administrator (fixed).
- NOT tested: the walkthrough's click-by-click steps in a browser by a person who is not a developer (the screens' labels were read from the code; two-step verification needs a phone); a seed against Azure or other non-local storage.

## Follow-up 1: demo cleanup safeguards (2026-11-14, D167)
- Migration 0017 (`tenant.is_demo`, fixed at creation by a trigger); `cleanupDemo` refuses non-local databases, unmarked or mis-kinded companies and ids that are not the two demo companies; the checks run again inside the transaction with the guards off and after the deletes; a failure rolls back and changes nothing. Seed marks both companies.
- Tests: `demo-cleanup-safeguards.test.ts` (13, in a throwaway database; each refusal compares the row count of every table before and after; the mark cannot be set or removed by the platform role; the rollback test shows the audit-log guard is still in force afterwards; files untouched on a refusal) and the earlier demo tests still pass.
- NOT tested: a real remote database (refused by name and address in unit tests only, never attempted); the rebuilt containers running migration 0017 (done in the final step).
- MISTAKES: (1) my first draft of the test's set-up helper was convoluted and I rewrote it; (2) a Python/heredoc edit of `demo.ts` silently did not apply (my shell quoting) and I only noticed from a grep, so I applied it from a file instead.

## Follow-up 3: re-enable and the seat limit (2026-11-14, D168)
- `SeatService.assertRoomForReEnableIn` (same lock as a hire, platform company exempt), called from `UserService.enable` after the earlier checks; `UserService` takes an optional seat guard, wired in `compose.ts`.
- Tests first: `user-enable-seat-limit.test.ts` (8): allowed one under the limit, refused at 3 of 3 and over (3 of 2) with the numbers and what to do, nothing changed and no audit entry, works after seats are added or someone is separated, the earlier refusals still answer first, simultaneous re-enables decided on the same count, platform company exempt. Web: one new end-to-end test (the dialog shows the message; the person stays disabled; accessibility check clean). The earlier invitation and admin tests still pass.
- NOT tested: more than two simultaneous re-enables; a limit change by the platform during the request.
- MISTAKES: (1) I first titled one test as a race for the last seat although, since accounts hold no seats, it could not be one; I renamed it to what it shows. (2) The first version of the platform test was going to go through HTTP, which cannot work (a platform administrator is not an owner), so it calls the service.

## Follow-up 2: the platform-company-list flake (2026-11-14, D169)
- Reproduced nothing: 10 isolated runs and 3 full runs (full output kept for each) passed; the test took about 3.6 s in the full runs. The failures in those runs were EBUSY file locks on `node_modules` files (OneDrive), handled by the runner's re-run of the affected file (run 2 re-ran `privacy-consent-rule`, which passed).
- Read the code for a cause: the company list has no limit and no ordering dependence; the only assertion that depended on other files' data was the "@" check, replaced by a check on the actual e-mail addresses of this test's two companies. Three isolated runs after the change passed; the three full runs were before it.
- NOT established: the cause of the one earlier failure (its first-pass output was lost; EBUSY is the likeliest explanation, not a proven one).
- MISTAKES: (1) I did not save the first-pass output of the run that failed, which is why the cause is not proven; (2) my first wait for the three full runs counted a line twice and stopped early; (3) an earlier summary line of mine called the failure a "flake" before I had any evidence of what failed.

## Follow-up 4: the D167 refusals, run against the live stack (2026-11-14)
- **Test added** (`demo-cleanup-evidence.test.ts`, 6, own throwaway database): demo loaded, a locked payroll run made by the demo's own officer and approver, and a real company beside it. Each refusal (a real company's id; an id that does not exist; the demo and a real company together; an unmarked company; a non-local host by name and by address; a check failing after the guards were off) is followed by a fingerprint of `audit_log` and of every payroll table (row count and an md5 over every column of every row, not just a count), the number of locked runs, a row count of every table, and the audit chain verification: all identical, chain unbroken. A last test shows the owner role still cannot change or delete a locked run's lines or the audit log afterwards. `demo cleanup --company <id>` (repeatable; anything else is an error) was added so a wrong id can be tried from the command line (`parseCleanupArgs`, tested).
- **Live run** (the local stack, rebuilt demo image, demo seeded, one payroll run computed 14, reviewed, approved and locked through the demo's officer and approver): fingerprint of the whole tables before = audit_log 11250 rows `5ad6c082...`, payroll_run 4 `9a9ddea3...`, payroll_run_employee 1016 `ce461ac2...`, payroll_line 4921 `dfb26c0d...`, payroll_output 1002 `b1aaf04b...`, locked runs 3, tenants 16.

| Refusal tried live | Exit code and message | Audit and payroll fingerprints after |
|---|---|---|
| `--company <a real company's id>` | 1, "not one of the two demo companies" | identical |
| `--company 00000000-0000-4000-8000-000000000000` | 1, same | identical |
| `--company <demo id> --company <real id>` | 1, same (names the real one) | identical |
| demo company unmarked (mark removed with the owner role, restored afterwards) | 1, "...is not marked as demo" | identical (the tenants table differed only while I held the mark off, and matched again after I restored it) |
| `DATABASE_ADMIN_URL` pointing at `db.example.com` | 1, "...not on this machine..." (before any connection) | identical |

- Final fingerprint after all five = the one before, all seven lines. Then the real cleanup removed the two demo companies (1194 rows, including the locked run and 177 audit entries) and the rows of every other company were identical before and after (audit_log 11073 rows `e784c396...`, payroll_run 3 `36be0c33...`, payroll_line 4826 `b187bd57...`, 2 locked runs).
- NOT tested live: the "check fails after the guards are off" and "stray delete" refusals (they need a seam only the tests have, so they are covered by tests only); a refusal when the database really is remote.
- MISTAKES: (1) my first version of the evidence test fingerprinted a table that no longer exists (`security_event`; security events are audit rows) and five tests failed on that, nothing else; (2) in the live case "unmarked" I changed the demo mark of a company in the local development database with owner-level SQL and restored it, which is the same access the cleanup uses, on fake data only, but it was a direct edit of the database; (3) my first reading of the live diff said "line 7 differs" before I had noticed it was my own deliberate change to the tenants table, not the refusal; (4) the live payroll run was made by a throwaway script piped into the container, not committed, so it is not repeatable from the repository (the test makes the same run through the same services).

## Follow-up 5: the seat-limit error on the owner's re-enable screen (2026-11-14)
- **Confirmed by an end-to-end test** (`apps/web/e2e/seat-limit.test.tsx`, 2; real API and Postgres, the JSDOM browser driver): a company at 3 of 3 seats, an owner opens Users and roles, chooses Enable on a disabled payroll officer and confirms. The dialog shows the alert "This company is at its seat limit (3 of 3 seats in use), so this account cannot be re-enabled yet. Ask the platform to add seats, or end someone's employment first." The test checks the text is exactly what the API answers (409 `seat_limit_exceeded`), that the dialog stays open and can be cancelled, that the person is still Disabled in the list and in the database, that no `user.enabled` audit entry exists, and that the page passes the automated accessibility check. A second test adds a seat while the dialog is open and the same button then works ("Account enabled", person active, no alert left).
- This replaces the weaker check I added earlier in `admin.test.tsx` (a seat limit of 0), which stays and still passes.
- NOT tested: in a real browser (the driver is a simulated one: it proves the page's content and behavior, not its look or a real keyboard and screen reader); the message in a language other than English.
- MISTAKES: (1) my first draft of the test built the button name with a pointless conditional that gave the same text either way; I replaced it with the plain name. No other problem: the screen already showed the message correctly.

## Follow-up 6: do the two hook-only refusal tests assert fingerprints? (2026-11-14)
- **Question: "a check fails after the guards are switched off" and "a stray delete".** Found before changing anything:
  - `demo-cleanup-evidence.test.ts` had the first with full fingerprints (audit log and every payroll table: row count and md5 over every column) and a locked run, but **had no stray-delete test at all**.
  - `demo-cleanup-safeguards.test.ts` had both, but compared only a **row count per table** (not checksums), and that database had **no locked payroll run** (only the demo companies and their audit trail), and the stray-delete test did not assert why it was refused.
- **Changed (tests only):** shared helpers in `tests/integration/demo-helpers.ts` (`fingerprint`, `lockedRuns`, `lockDemoPayroll`). The evidence test gained "a stray delete inside the transaction": refused with "would have removed 3 companies instead of 2", audit and payroll fingerprints identical, locked run still locked, the real company and both demo companies still present. In the safeguards file both hook tests now first make sure both demo companies and a locked payroll run exist (the demo had been re-seeded without one), assert row counts above zero (audit 100+, payroll lines 50+), compare the fingerprints before and after, and assert the refusal reason as well.
- **Proof the assertions can fail:** I changed `cleanupDemo` so a failed check committed instead of rolling back, and ran both files: all four hook tests failed (two in each file); with the code restored, 20 of 20 pass. The mutation also showed that, before I added the reason check, the safeguards stray-delete test would have passed for the wrong reason (an earlier, broken run had left the demo unmarked, so something else refused first).
- **GAP in the safeguard itself (not fixed; needs your decision):** the check after the deletes counts only rows of the `tenant` table. I tried a stray statement that deletes ANOTHER company's audit rows and leaves its company row alone, inside the cleanup's transaction: **the cleanup committed it and did not refuse** (that company's audit rows went from 2 to 0). The cleanup's own statements cannot do that (each names only the two demo ids), so it needs a bug or a changed hook, but the claim "no company other than the demo's was touched" is therefore only checked for the company rows, not their data. A small fix would be to compare, before and after, the row count of every company-id table for companies not on the list. I verified the gap with a temporary test that is not kept.
- **MISTAKE found and fixed (mine):** running the two files together failed once with `tuple concurrently updated` in `ensureLoginRoles`. Database roles belong to the whole server, and four test files I added (the restore drill, the demo seed, the safeguards and the evidence tests) each make a throwaway database and set the roles up; run in parallel they can collide. This could have made the full suite fail at random. Fixed with `prepareDatabase` (tries again, up to six times, on that error, "already exists" and deadlocks only), used by all four files; they pass together (30 tests).
- MISTAKES (smaller): (1) my first edit to the safeguards test referred to a variable before it existed; (2) the first mutation run also showed my earlier stray-delete test was weaker than I had described it in follow-up 4.

## Follow-up 7: the cleanup now checks that no other company's data was touched (2026-11-14, D170)
- **Tests first** (in `demo-cleanup-evidence.test.ts`, run red before the change): a stray statement inside the cleanup's transaction that (a) deletes another company's audit entries, (b) changes one of its audit entries (an update), (c) deletes its users, each with its company row left alone. Before the fix, (a) was committed (the cleanup resolved and removed 1193 rows, and the other company's audit rows were gone), the others followed the same way; after the fix all three are refused with "changed rows of companies that are not on the list, in <table>", with the audit log and every payroll table identical (fingerprint), the locked run still locked, and the real company's data intact. A fourth test shows the real cleanup still works and leaves the other company's audit rows byte-identical. Safeguards, evidence and seed tests: 28 pass; lint and types clean.
- **Live stack** (rebuilt demo image, demo seeded, one locked payroll run, the worker and scheduler running): the real cleanup removed the two demo companies (1194 rows, 177 audit entries, the locked run) in 17 seconds including container start, and the rows of every other company (audit_log 11073 `e784c396...`, payroll_run 3 `36be0c33...`, payroll_line 4826 `b187bd57...`, 2 locked runs) were identical before and after. No spurious refusal from the other processes writing at the time.
- NOT tested: a concurrent write to a row the cleanup deletes (serialization failure path); a table without a company id column; a deliberately large database (the cost of the fingerprint).
- MISTAKES: none new in the code. One process note: my first red run of the new tests cascaded (the first test's committed damage removed the demo, so the later tests failed for that reason, not their own); the order of the tests means only the first of them shows the original gap on its own, which I noted here rather than restructure.

## Follow-up 8: two full runs in a row, and the role-setup retry (2026-11-14)
- **Two full runs, complete output saved** under `logs/` (git-ignored; `full-run-1.log` is kept because that run failed). Run 1 (21:14): web end-to-end 72 passed; everything else FAILED: 5 test files failed (`ac29-report-security`, `privacy-files-kinds`, `privacy-requests`: `read ECONNRESET` while opening a database connection, so their 6, 8 and 13 tests were skipped; `ac31-api-webhooks` "the sweep job runs for every tenant with an endpoint and reports what it did" and `privacy-ledger` "the worker's sweep reaches every active company's pending entries": timed out at 30 s, though each normally takes under a second); 1323 passed, 2 failed, 34 skipped (27 of them in the three files that did not start, the rest the live-storage tests), 1 todo. Run 2 (21:21): web end-to-end 72 passed; everything else passed: 118 files, 1352 passed, 7 skipped, 1 todo. No file-lock (EBUSY) error and no runner re-run in either run.
- **Cause of run 1: NOT found.** The five failures happened within the same few seconds, about 30 s into the second step, which looks like one short loss of database connectivity rather than five separate faults. PostgreSQL had not restarted (up 22 h, no out-of-memory) and logged no error, no dropped connection and no "too many clients" in those seconds. My hypothesis, that the four test files I added that create and drop their own database (`CREATE DATABASE` forces a checkpoint) stall other connections at the start of a run, was tested: the five files alone 3 times (53 of 53 each) and together with those four files 3 times (87 of 87 each): not reproduced, so **not supported**. Nothing in the code or the tests is shown to be at fault, and nothing was changed for it. It is one failure in two full runs (three of five earlier full runs after item 5 were clean); the saved log is the evidence for whoever looks next.
- **Role-setup retry (check 2).** The helper I wrote in follow-up 6 was **broader than I told you**: it retried on three messages ("tuple concurrently updated", "already exists", "deadlock detected"), 6 attempts, random wait. The last two were my own additions, never seen in a failure, and "already exists" could hide a real migration failure for six tries. Now: `retryOnConcurrentRoleUpdate` retries ONLY an Error whose message is exactly `tuple concurrently updated`, at most `ROLE_SETUP_ATTEMPTS` = 6 attempts in all (first try included), waits a short random time between tries and not after the last, and after the last attempt throws the original error object unchanged. Everything else is thrown at once after one attempt with no wait (tests: already exists, role already exists, deadlock, permission denied, the right words with more text, the right words in another case, a non-Error). `tests/integration/demo-helpers.test.ts` (6 tests, run red first) and the five files that use `prepareDatabase` pass (40 tests).
- **MISTAKES:** (1) I described the retry in follow-up 6 as retrying "that error, 'already exists' and deadlocks only", which was already wider than the one error needed, and I did not question my own extras; (2) I ran the suite while a stale hypothesis about the cause was in my head and wrote it down as likely before testing it; it was not supported; (3) I did not run the suite after follow-up 7 (the cleanup fingerprint) until now.
- NOT established: whether run 1's failure will recur; whether the live Docker network or the machine's load was involved (no log of either was available for that minute).

## Follow-up 9: three more full runs (2026-11-14)
- Full output of each run saved under `logs/` (git-ignored): `full-run-3.log`, `-4`, `-5`. All three passed. Web end-to-end 72 passed each time.
  - Run 3: everything else 1339 passed, 7 skipped, 1 todo, with ONE re-run by the runner: `tests/integration/privacy-requests.test.ts` could not be read (`EBUSY: resource busy or locked`, `node_modules/.pnpm/es-toolkit@1.53.1/.../compat/map.mjs`, the OneDrive file-lock problem handled by D140); the re-run passed (13 of 13).
  - Run 4: 118 files passed, 1352 passed, 7 skipped, 1 todo, no retry.
  - Run 5: the same as run 4, no retry.
- Over the five full runs since the narrowed retry and the other recent changes (runs 1 to 5): 4 passed (one of them after an EBUSY re-run), 1 failed (run 1: three `ECONNRESET` file failures and two 30 s timeouts, within the same few seconds). The failure of run 1 has **not recurred in the four runs since** and was not reproduced in the six diagnostic runs; its cause is still **unknown**. The EBUSY re-run in run 3 is a different, known cause (a file lock), not the same event.
- NOT established: why run 1 failed. Four clean runs lower the likelihood that something I changed causes it, but do not exclude it (a failure that occurs about once in five runs would not be unusual to miss in four).
- MISTAKES: none new.

## Local run for the owner (2026-11-14)
- Brought the stack up (it was already running; `docker compose up -d` changed nothing), seeded the demo (`docker compose run --rm demo seed`; the output, with the one-time password, saved to `logs/demo-access.txt`, which is git-ignored), started the web dev server in the background (`pnpm --filter @northgate/web dev`, output in `logs/web-dev.log`). Checked: `http://localhost:3000/health` answers ok; `http://localhost:5173` loads ("Northgate HRIS") and its proxy reaches the API (a wrong-password login answers 401 "Invalid credentials"); the manager's sign-in answers a full session; the owner's sign-in answers an "mfa_enrollment" session (two-step verification is still required: nothing was weakened or skipped). I did not enrol or sign in any account the owner will use, so the first sign-in of each protected role is still theirs.
- Added `scripts/demo-totp.mjs` (an authenticator app in a script: the setup key in, the current six-digit code out) and `tests/integration/demo-totp.test.ts` (5, run red first; the server's own verifier accepts the helper's codes for 20 different keys and times). It does not change the check. Documented in `docs/demo-walkthrough.md`.
- NOT tested: the helper against the live enrollment page by a person (the test uses the server's verifier, the same function the API calls); the web dev server staying up after this session ends (it runs as a background process of this session).
- MISTAKES: (1) my first attempt to commit was refused by a safety check because I put the commit and some web checks in one command together with the git author address; I split them. (2) A limit, not a mistake: the web server is a development server (vite) without the production content-security headers; the walkthrough is for the owner's own machine only.

## Two-step enrollment: "The verification code is incorrect" (2026-11-14)
- **Cause (from the owner's screenshot and the audit log):** the code box held a code made for an OLD setup key. The enrollment page asks the server for a new key every time it opens (`useEffect` once on mount), and each new sign-in of a protected role that has not finished setup opens it again. Liza Ramos signed in at 22:18:59, signed out 22:20:00, in again at 22:20:22 and at 22:23:43; the helper in the terminal was still running for the first key (`BPJA...`), the page showed the last one (`3VQI...`). The server was right to refuse. Clocks were checked and agree (host and API container 1 second apart; codes are accepted one 30-second step either side). No account was enrolled, nothing was weakened, and I did not touch any account's key.
- **My earlier paste had a second cause visible:** the code box then held the text `otpauth:` rather than digits.
- **Bug in my helper, fixed:** `--watch` printed every code twice (it tested "30 seconds left" on two checks per second). It now prints once per 30-second step (`currentStep`), and stops at once with a clear message if the key is not a key. Test added (6 in all). Checked live with the new key.
- **Open question, not proven (no change made):** the app runs React in development mode with `StrictMode`, which runs the page's start-up effect twice, so the enrollment page may ask the server for two keys and show one of them while the server keeps the other (whichever request the server handled last). I saw no evidence of it in this failure (the explanation above is complete), and in a production build StrictMode does not do this. It is worth a test before anyone relies on the development server for enrollment; I have not checked it because testing it on a live account would overwrite that account's key.
- MISTAKES: (1) my instruction to "keep the page open" did not warn that signing in again, not just reloading, makes a new key, and the first sheet I wrote said nothing about it; (2) I changed the test and the helper in one edit and ran them after, so I did not see the new test fail first.

## Phone walkthrough copy (2026-11-17)
- Added `docs/demo-walkthrough-mobile.md`: a copy of `docs/demo-walkthrough.md` with a new step 5A (open the web app on an iPhone or Android phone over the same Wi-Fi with `pnpm --filter @northgate/web dev --host`, add to the home screen, a short phone tour), a table of what the phone version does and does not do (D11, D36, D105), what was and was not tested for phones (D106, D137), and a troubleshooting row. The original walkthrough is unchanged. No code changed.
- NOT tested: the `--host` steps on a real phone; Safari on iPhone; the home-screen install over a plain http address.

## Native phone app, iOS and Android (2026-11-17, D171)
- Built `apps/mobile` (React Native, Expo SDK 58, Expo Router): every web screen (self-service, approvals, people, organisation and import, leave and attendance administration, payroll runs, set-up and outputs, reports and dashboard, settings, users, rules and Country Pack, integrations, audit and access logs, privacy) over the same API with the same gates; plus the operations overview from the UI concept (KPI tiles, run pipeline and net-pay trend, live attendance donut, 12-month headcount, approval queue with approve/decline, attendance exceptions, event stream with audit-chain status), a time clock with overtime and correction requests, command search, dark and light themes, and biometric unlock (refresh token in the keychain/keystore, access token in memory).
- No backend change. Root changes only so the server tooling ignores the app: `pnpm-workspace.yaml` (`!apps/mobile`), `eslint.config.mjs` and `vitest.config.mts` (ignore `apps/mobile`), `.dockerignore`, and a pointer in `README.md`.
- Checked: strict typecheck clean; 7 unit tests of the pure logic pass (`npm test` in apps/mobile: money summed in centavos, dates, gates, route matching, attendance flags/summary/exceptions, headcount by month, pipeline and run code), also run on this computer; Android and iOS bundles build (`expo export`); the web build rendered at iPhone size against a fake API with demo-shaped data (overview, queue, more, light theme) and looked right.
- NOT tested: on a real iPhone or Android phone, in Expo Go, or against the live API; VoiceOver/TalkBack; push notifications, GPS on the clock and an offline queue were not built (not chosen). Date fields are typed with quick buttons, not native pickers.
- Leftovers to delete by hand (no delete permission was asked): `apps/northgate-mobile.zip` (the transfer copy) and `apps/mobile/.claude/` (a template settings file).
- Not committed (no block done-check was asked for).

## Web app redesign and new screens (2026-11-17, D172)
- `apps/web`: new shell (`App.tsx`: header with company/screen, rules badge, search on Ctrl+K in `palette.tsx`, api/queue status, light/dark switch in `theme.ts`, icon rail in `icons.tsx`), a rewritten `styles.css` (light and dark themes, rail layout, the concept's tiles, pipeline, charts, queue, exceptions, event stream), the Operations overview (`staff/overview.tsx`, staff at `#/`), the time clock (`time.tsx`, `#/time`, also a card on Home for people who may punch), `#/home` for staff, the directory taking `?q=` from search, and `ops.ts` (overview figures; same logic as the phone app).
- Tests: `ops.test.ts` (5, new); `a11y.test.tsx` contrast section now reads each theme's block and checks text, notes, badges, banners, buttons, borders and the focus ring in light AND dark (both pass); the existing screen, keyboard and CSP tests pass unchanged: 67 of 67 for `src/` (a11y, csp with a real production build, ops). Strict typecheck clean. In a real browser (Chromium, production build behind a fake API with demo-shaped data) axe-core reported no violations on the overview in either theme, colour contrast included.
- NOT run: the web end-to-end tests in `apps/web/e2e` (they need the API and Postgres; this session had neither). I read them for what they rely on (the "Main" navigation, link and button names, one h1, landmarks) and kept those, but they must be run with `pnpm check` before this is relied on. Not tried in Safari or Firefox, or with a screen reader.
- Leftovers to delete by hand: `apps/web-src.tgz` and `apps/web-update.tgz` (transfer copies), besides the two noted above.

## 2026-11-18 — Mobile/web UI concept exploration (no app code changed)
- Owner asked for a React Native redesign for iOS, Android and web, based on BRS v2.0 (as-built), using the /uiux process.
- Built 7 isolated HTML prototypes (5 screens each, same fake Acme Demo data) in `outputs/mobile-ui-concepts/` (open `index.html`): 01 Ledger, 02 Bento Soft, 03 Night Shift, 04 Harbor Glass, 05 Blocktype, 06 Day Line, 07 Adaptive Split (adds a 1280 px web layout).
- Scored and ranked. Recommendation: 07 as the base (phone → tablet → web from one codebase), plus 06's time-first home, due-time inbox and dated pay-run track.
- Waiting for the owner to choose. After that: design tokens, kit and shell in `apps/mobile/src/ui`, restyle all screens, enable Expo web; API, auth, routes and gates stay the same.

## 2026-11-18 (later) — Concept 07 "Adaptive Split" applied to apps/mobile, now iOS + Android + web (D173)
- Owner chose concept 07 and asked for web as well as iOS and Android.
- Changed in `apps/mobile`: `src/ui/theme.tsx` (new tokens light/dark, `useLayout()` breakpoints), `src/ui/kit.tsx` (restyled components, `Grid`, `Split`, centred dialogs on wide screens, `buzz()`), `src/ui/shell.tsx` (phone header + tabs, tablet rail, desktop sidebar + top bar, Ctrl K), screens overview/ess/approvals (list + detail on wide)/payroll (totals, people table)/auth/more/people/org, `src/lib/api.ts` (web storage like apps/web, same-origin API, browser downloads, `readPicked`), `app.json` (web output, orientation), `package.json` (+react-dom, react-native-web, @expo/metro-runtime; scripts web, build:web, serve:web), new `scripts/serve-web.mjs`, README.
- Checks: `npm run typecheck` clean, `npm test` 7/7, `expo export` for ios, android and web all build; screenshots of the web build against a fake API at phone/tablet/desktop, light and dark, with sign-in, Ctrl K search, approve from the split view and the decline sheet clicked through (no console errors). Screenshots in `outputs/mobile-ui-concepts/implemented/`.
- Not done: real devices, the real API, VoiceOver/TalkBack. Open: two browser front ends now exist (apps/web and this web build). Nothing committed to git.

## 2026-11-18 — Project moved to the Desktop and tidied
- Moved from `Downloads\HRIS\HRIS` to `Desktop\HRIS` (copied without `node_modules`, checked identical, then the old copy deleted). Run `pnpm install` at the root and `npm install` in `apps/mobile` again.
- Removed extras (none tracked by git): `apps/northgate-mobile.zip`, `apps/web-src.tgz`, `apps/web-update.tgz`, `apps/mobile/.claude/`, every `dist/` build folder and `platform/rules/tsconfig.tsbuildinfo` (rebuilt by `pnpm build` / Docker), the Terraform provider cache `infra/terraform/azure/.terraform/` (234 MB; `terraform init` restores it), and scratch logs (`logs/diag-*`, `logs/_*.txt`, `logs/web-dev.log`). Kept: `logs/demo-access.txt`, the five full-run logs, `Claude outputs/`, `branding/`, `outputs/`.

## 2026-11-18 (later) — Web: navigation rail tidy-up and the "My time" dashboard (D174)
- Rail (desktop): header pinned at 58 px so the rail sits exactly under it; the extra green bar beside the selected item removed (the pill is the marker); icons and labels centred with more room; the Payroll icon redrawn to the same height as the others.
- New `apps/web/src/mytime.tsx` + `mytime-data.ts` on My home and on the staff Overview: tiles (today, this week, leave left, my pending requests, to approve), clock, "File a request" (overtime, offset, fix a punch, leave), leave credits, a 14-day time in / time out chart, and a history table. Offset = the company's leave type named Offset/CTO (D174). `LeavePage` accepts `?type=` to preselect a leave type; `ClockCard` takes `onPunch`; the overtime and correction dialogs are exported.
- Tests: `mytime-data.test.ts` (6) and `mytime.test.tsx` (4, includes axe). The web suite (77 tests) was run without the Postgres global setup; the full suite was not run (Postgres not up). Not yet looked at in a browser.

## 2026-11-18 (later) — Demo data: a month of scenarios, sample payslips, government numbers (D175)
- `apps/api/src/demo.ts`: `seedMonth` (Ana and Jun, every time/leave/approval scenario over the last 30 days plus today), an Offset leave type with credits, punches for everyone from the sample pay period to yesterday, a paid sample run with 14 payslips, and the seed prints each person's made-up SSS / PhilHealth / Pag-IBIG / TIN.
- `tests/integration/demo-seed.test.ts` checks the counts (leave 3 pending / 4 approved / 1 rejected / 1 cancelled; overtime 1/1/3/1; corrections 1 approved / 2 pending), the paid run, 14 payslips and the numbers. Type-check and lint pass. All 5 demo test files (40 tests) pass against a throwaway Postgres 16 container (port 55432, removed afterwards); `demo-cleanup-safeguards` now compares the file list before/after a refusal, since the seed stores 14 payslips. The live demo has not been re-seeded: the running stack was started from `Documents\HRIS-mobile`, not this folder.

## 2026-11-18 (later) — Running both apps, Ascend H logo on the web, demo reset, manager's team time card (D176, D177)
- Running: the backend in use is the `hris-mobile` Docker stack started from `Downloads\HRIS\HRIS-mobile` (API on :3001; :3000 is taken by an unrelated `waltermart-kiosk` container). That copy's own web (:5173), Expo (:8081) and web build (:8090, no API forwarding, cannot sign in) are older. This folder's apps run against :3001: website `API_URL=http://localhost:3001 pnpm --filter @northgate/web dev --host --port 5180`, phone web build `API_URL=http://localhost:3001 PORT=8091 node scripts/serve-web.mjs`, Expo `npx expo start --lan --port 8096`. `docker compose up` in this folder clashes on ports while that stack runs; it was stopped again.
- Demo reset at the owner's request (old password lost): `docker compose -p hris-mobile run --rm demo cleanup` then `seed` in the Downloads copy (that copy's older seed, not D175's). Output and a per-person "who does what / processes" guide in `logs/demo-access.txt` (git-ignored).
- Logo (D176): the website now uses the Ascend H (`BrandMark` in `icons.tsx`, header tile `#0f1b33`; `public/icon.svg`, `icon-192/512.png` from `branding/final/hris-08-app-icon.png`; manifest theme colour; service-worker cache `northgate-shell-v2`). The phone app already used it.
- Team time card (D177): `apps/web/src/teamtime.tsx` and `apps/mobile/src/screens/teamtime.tsx`, on Home (managers) and My team, web and phone. Pure logic `teamDay` in `mytime-data.ts` / `lib/ops.ts`.
- Checks: web strict typecheck and eslint clean; web `src/` suite 79/79 run without the Postgres global setup (adds a teamDay unit test and a UI test with axe); mobile typecheck clean, `npm test` 8/8; web export rebuilt. Against the live API as Ben: team list (4 reports plus himself) and Ana's seeded 15 Oct punches read fine. NOT run: web e2e (need Postgres; the only one running belongs to the other stack). Nothing committed.
- Live: the Desktop copy now runs next to the old `Documents\HRIS-mobile` stack (which was left running) as compose project `hris-desktop` with a port override kept outside the repo: web http://localhost:5180 (Vite, `API_URL=http://localhost:3100`), API 3100, Postgres 55433, mail 8026. Demo seeded there; sign-ins, government numbers and scenario list in `logs/demo-access-desktop.txt` (git-ignored). Fixes found on the way: a type error in the seed (`Set<string>`), and the demo command now gets `DATABASE_WORKER_URL` (docker-compose.yml) because the seed applies approvals through the outbox.
- Gap list for the owner: `outputs/hris-completion-suggestions.md` (blocked-on-people items, Must/Should features, developer health, recommended order). Nothing in it is built; each waits for the owner's yes.
- Extended to **three months** (owner request): scenarios repeat in three 30-day blocks (older blocks fully decided, the latest keeps the waiting requests), six paid semi-monthly sample runs (84 payslips), OT and ND pay components from the pack's `ph.overtime_pay` / `ph.night_differential` rules (unverified). The walkthrough period is now the latest finished half month; waiting punch fixes sit after it so that run still locks. Demo tests 40/40 against a throwaway Postgres; live demo re-seeded (`logs/demo-access-desktop.txt`).
- Design sample for a modern My time screen published for review (private artifact); no app code changed for it yet.

## 2026-11-18 (later) — Suggestions D1–D3: commit, this copy's backend, developer sign-in (D178)
- D1: committed the phone app, web redesign, My time, team time card, logo, branding and docs as `2ad94c2` (local, main). Left out on purpose: `apps/api/src/demo.ts`, `tests/integration/demo-seed.test.ts`, `tests/integration/demo-cleanup-safeguards.test.ts`, `docker-compose.yml` (D175 seed work still in progress in another session) and `Claude outputs/` (screenshots, owner's call).
- D2: this folder's own stack runs as compose project `hris-desktop` (API :3100, mail :8026; started by another session, password in `logs/demo-access-desktop.txt`). Website :5180 and the phone web build :8091 now both use it; Expo :8096 restarted.
- D3 (D178): developer sign-in buttons, web (`apps/web/src/devsignin.tsx`, used in `LoginPage`) and phone (`apps/mobile/src/screens/devsignin.tsx`, used in `LoginScreen`), password from git-ignored `.env.local` files. Tests: `devsignin.test.tsx` (new), `csp.test.ts` "development-only code" (new, real production build). Web `src/` suite 81/81 without the Postgres global setup, typecheck and eslint clean; mobile typecheck clean, 8/8; phone release export checked: 0 matches for the button text, demo e-mails, password, env name.
- **Redesign applied (owner approved the sample) + expandable side menu**: My time rebuilt to the sample (clock with a progress ring against today's scheduled minutes, request tiles, tiles with small charts, a day-by-day timeline with worked / late / approved OT / open / missing / leave, history with status pills, leave credits with meters, a payslips card with downloads). Monospace dropped from headings, tiles, tables and badges; `--sans` / `--display` font stacks (Inter / Plus Jakarta Sans first, then Segoe UI Variable / system). The side menu has an Expand / Collapse button (icons only, or icons with names, 232 px), remembered in localStorage `ng.nav`. Still no inline styles (CSP): bars are SVG shapes, text is HTML. Web tests 82/82, lint clean. Not looked at in a browser by the agent. Bundling the two fonts (`@fontsource-variable/*`) was not allowed in this session; needs the owner's go-ahead.
- Owner approved bundling the fonts and carrying the look to every screen: `@fontsource-variable/inter` and `@fontsource-variable/plus-jakarta-sans` added to apps/web (imported in main.tsx; the build ships the woff2 files from the app's own origin, so the CSP is unchanged). The last monospace/uppercase chrome (dates, tags, the rules badge, pipeline, chips) moved to the sans face; inputs, buttons, notes and tables got rounder corners; a shared `StatusPill` (kit.tsx) now shows statuses as coloured pills in 21 places across 12 screens. Web tests 82/82, lint and type-check clean. Still not looked at in a browser by the agent.
- Blank page on :5180 (owner report): the agent's Vite server had cached `staff/leave.tsx` as an empty module, caught mid-write by a scripted edit; stopping its npx wrapper left the server running. That server was stopped; a second Vite server on :5180 (`--host`, started outside this session) proxies to a different API, so the agent's dev server now runs on **:5181** with `API_URL=http://localhost:3100` and `--force`. `apps/web/.env.local` demo password re-synced with `logs/demo-access-desktop.txt`.

## 2026-11-18 (later) — Demo data copied to local SQL Server (D179)
- New `scripts/export-demo-to-mssql.mjs` (dev only, no new dependency: `pg` + `sqlcmd`). Ran it against the `hris-desktop` Postgres (:55433) into the owner's local SQL Server 2025 default instance, database `NorthgateHRIS_Demo`: 88 tables, 5,823 rows of `acme-demo` (attendance 2026-08-01 to 2026-11-18, 2,081 punches, 6 paid pay runs, 658 payroll lines, leave/overtime/corrections/workflow). Verified with sqlcmd queries. Re-run the script after any re-seed. Not committed.

## 2026-11-18 (later) — Dynamic documents, logo, pay items, certificates of employment (D180–D183)
- Owner: "make sure dynamic the format for all report even the payslip, put some logo, add some other payment"; chose all three kinds of pay items and every document option; COE was suggestion B5.
- New package `platform/pdf` (pdf-lib renderer + document settings schema/loader). Migration `0018_documents_pay_items.sql`: `document_settings`, `employee_pay_item` (immutable, trigger), `coe_request`, `pay_component.source` 'item', `payroll_adjustment.component_id`, `payroll_line.ref_type` 'employee_pay_item'. New permissions `coe.request`, `coe.manage`, `document.manage` (existing companies get them through the scheduled role sync, D32).
- Payroll: `createPayItem`/`listPayItems`/`stopPayItem`, named one-off adjustments, engine and recompute check updated; payslips now `payroll/src/payslip.ts` on the renderer (letterhead, position/department, attendance, year to date, employer contributions, note). Reports: PDF exports on the letterhead with the report layout.
- Documents: `DocumentSettingsService` (get/update/logo/preview) and `CoeService` (request, list, cancel, issue, reject, download). API: `/v1/document-settings` (+ `/logo`, `/preview`), `/v1/me/coe`, `/v1/coe`, `/v1/coe/:id/issue|reject|pdf`, `/v1/payroll/pay-items`.
- Privacy: export lists pay items (under Pay) and a new "certificates" section; erasure clears COE snapshots/salary and pay-item notes.
- Screens: web Payroll > Pay items; Administration > Documents and branding (letterhead, logo upload, payslip / certificate / report tabs, preview); Administration > Certificates of employment (HR queue); employee "Certificates" (web and phone).
- Tests: `tests/integration/documents-pay-items.test.ts` (14), `platform/pdf/src/render.test.ts` (8); `payroll-outputs` and `reporting` PDF assertions now read text through `tests/integration/pdf-text.ts`; `privacy-export` expects the new section.
- Phone (Expo Go): `apps/mobile` from this folder runs on Metro **:8085** (`exp://192.168.1.8:8085`, `--lan`, CI mode so no live reload); `app.json` `extra.apiUrl` now `http://192.168.1.8:3100` (the new stack). Three older Expo servers from `Downloads\HRIS\HRIS-mobile` (8081-8083, started 2026-11-17) are still running and were left alone. Web for a phone browser: :5182 (`--host`).

## 2026-11-18: web UI concept exploration (/uiux)
- The owner asked to modernise the web interface and to use Tailwind. Seven interactive concepts are in `outputs/web-ui-concepts/`, isolated from `apps/web`: 01 Ledger, 02 Bento Glass, 03 Adaptive Split, 04 Command Center, 05 Quiet Inspector, 06 Bold Block, 07 Aurora Analytics.
- Every concept has the same 5 screens, fake data, light and dark themes, and widths of 1440, 1024 and 390. Thumbnails are in `thumbs/`, and the gallery with scores is `index.html`, published as a private artifact.
- Recommended: 03 (the phone app's design, D173) plus 05's inspector panel and 04's status bar.
- Waiting on the owner's choice. Nothing in `apps/web` has changed. Implementation plan: Tailwind v4 (`@tailwindcss/vite` 4.3.5, which supports Vite 8), tokens in `@theme`, CSP and the contrast test kept. The decision gets recorded when it's made.
- My details (D184): `apps/web/src/mydetails.tsx` (+ `mydetails.test.tsx`, 3 tests incl. axe) and `apps/mobile/src/screens/mydetails.tsx`, at the top of My data on both. Web src suite 85/85, typecheck and lint clean, mobile 8/8. Live as Ana on the desktop stack: reveal 200 and logged with the fields only; a colleague's numbers 403.
- **Owner chose concept 03 Adaptive Split ("exactly like this") and Tailwind. Implemented in `apps/web` (D185).** The work:
  - Added Tailwind v4 with the `tw:` prefix.
  - Rewrote `styles.css` with 03's colours and components.
  - Built the new shell in `App.tsx`.
  - Rebuilt Overview (`staff/overview.tsx`), Employees (`staff/people.tsx`), Approvals (`staff/approvals.tsx`, list + detail) and the pay run's stepper and totals (`staff/payroll.tsx`).
  - Added `useClock` and `ClockHero` in `time.tsx`.
  - Made light the default theme.
- Tests:
  - 85 web unit tests and 72 web browser tests pass. The browser tests ran against the `hris-docs-test-pg` container with `TEST_PG_ADMIN_URL=postgres://northgate:northgate_dev@localhost:55441/postgres`.
  - Lint and build are clean.
  - Two tests were changed on purpose: the side-menu default in `mytime.test.tsx`, and the Approvals layout in `e2e/time.test.tsx`.
- Prototype vs app comparison: `outputs/web-ui-concepts/build-check/` (also a private artifact).
- Not committed. The working tree also holds earlier uncommitted work.
- Fix after the owner's report (Reports page broken): the top bar's class `top` clashed with the existing `row top` used by ten screens (Reports, Payroll, Attendance, Privacy and others). That turned each row of fields into a 60 px sticky bar. Renamed the top bar to `topbar`. A script now checks that every class added for concept 03 is unused elsewhere. Also removed the extra 6 px above every second report tile.
- **Leave counts follow each person's schedule (D186).** The owner asked about night shift. Working-day leave now uses the person's roster, then their shift's rest days, then the company rest days. Night shifts count as one day on the date they start. New test in `tests/integration/leave-requests.test.ts`; the leave, attendance, time-screen and accessibility tests pass (114), and the typecheck and lint are clean. Leave setup and Shifts screens explain the rule and mark shifts that end "(next day)". Not committed.
- **File from the time chart (D187).** Each day on the My time chart has a "File…" button for a punch fix, overtime or offset with that day filled in. New test in `apps/web/src/mytime.test.tsx`; 97 web unit and time-screen browser tests pass, and the typecheck and lint are clean. Not committed.
- E-mail routing (D188): migration `0019_tenant_mail_settings.sql`; `platform/notifications/src/mail-settings.ts` (`MailSettingsService`), notifications send to the work e-mail through the company's server when set; `InvitationMailer` uses the company's server, still to the sign-in e-mail; `/v1/mail-settings` (+ `/test`); web Administration > Email settings. Tests: `tests/integration/mail-settings.test.ts` (12). Full run 4 had 45 failures, nearly all from the test database being reset mid-run by another process (`terminating connection due to administrator command`), plus one of mine (invitations no longer refused without a mail server: fixed, `assertAvailable(tenantId)`); every failed file passed on a private database (12 files, 148 tests), web src 86/86. Live: Ben's approval e-mail went to the Gmail address set as his work e-mail (still caught by Mailpit until the owner saves Gmail settings).
- **Time clock page uses the full width (D188).** Clock and requests side by side, a one-line filter, attendance beside the request lists. 97 web tests pass; typecheck clean. Not looked at in a browser by me. Not committed.
- **Time clock alignment pass (D189).** Screenshots at 1536 / 1100 / 500 px; 97 web tests pass, typecheck clean. Not committed.
- **Approvals list filters (D190).** Search, person, due and sort under the kind chips; browser test added to e2e/time.test.tsx; screenshots at 1820 and 1280 px. Not committed.
- Owner sign-in for the demo: Olivia's two-step set up through the API (setup key and recovery codes in the git-ignored `logs/demo-access-desktop.txt`); Email settings pre-filled for Microsoft 365 (`smtp.office365.com` 587 STARTTLS, `kimcruz@northgate-it.com.ph`), switched off, no password (the owner types it). Her failed sign-in was a wrong/expired code, so the developer sign-in now fills the current two-step code for demo staff whose key is in `apps/web/.env.local` (`VITE_DEMO_TOTP_KEYS`, git-ignored), waits for the next code if this one was just used (`devsignin.tsx` `demoCode`, test against `scripts/demo-totp.mjs`); dev builds only, production-bundle test unchanged and passing. Web src 87/87.
- **Leave page: request modal and full-width layout (D191).** a11y tests updated (open the modal first) and one added (?type= and tiles open the modal with that type); all 160 web tests pass; screenshots at 1536 and 500 px. Not committed.
- **Time clock top row aligned (D192).** Three request tiles laid out per width; clock centred; screenshots at 1536/1240/900 px; web tests pass. Not committed.
- **Clock card alignment everywhere (D193).** Punch chips level, status and punches on one line, Home clock centred; web tests pass. Not committed.
- Approval e-mails (D194): `platform/notifications/src/details.ts` (request/decision facts and button, stored in `notification.data.details`), `buildEmailHtml`/`buildEmailText` redesigned, logo attachment through the e-mail adapter, `appBaseUrl` wired in API and worker, Approvals page opens `?instance=`. Tests: `tests/integration/approval-emails.test.ts` (2) plus all notification tests (58 in all), web e2e time/integration 16/16. Live: Brevo switched on by the owner (last test OK); a real approval e-mail for Ana's sick leave went out through Brevo to Ben's work e-mail with 5 details and the button.
- **Office staff clock in and out; per-person switch (D194).** Own self-service added to Owner, HR Admin, Payroll Officer/Approver, DPO; employee.clocks_in_out (migration 0020) set per person, on the hire import, or in bulk (clocking-import). New tests/integration/clocks-in-out.test.ts (6) and a web test; two payroll-output tests updated for the new rule. Backend suite: all pass except the 4 kms-cloud tests that need the local AWS KMS mock (not running). Packages rebuilt (identity, hr, attendance, portal). Running stack not restarted: needs rebuild + migrate + role sync. Not committed.
- **My home full width without leave/payslip rights (D195).** Screenshots of both cases at 1750 px; web tests pass. Not committed.
- **HR manager's desk in the demo (D196).** `seedHrDesk` in `apps/api/src/demo.ts` (called by the seed, and on its own as `demo hr-desk`); demo tests 41/41 against a throwaway Postgres (`demo-seed` checks Liza's team, her 3 waiting requests, and that it refuses twice). Live desktop demo topped up with `docker compose -p hris-desktop ... --profile demo run --rm --build demo hr-desk` (it also ran the role sync for acme-demo): today 12 present, 1 on leave; Liza has 2 leave and 1 overtime waiting. Earlier: Liza could not sign in because her two-step was set up in an earlier session and her key was not saved; she is in now. Not committed.
- **Late beyond the limit report (D196).** Test added to tests/integration/reporting.test.ts; 176 web + reporting tests pass; reporting package rebuilt. Not committed.
- Overview layout (owner: "maximize this overview"): the Team time in / out card moved from a full-width row under the two columns into the wide left column under the approvals, and the overview columns now stretch so the shorter column's last card reaches the bottom (`.ov-grid` `align-items: stretch`, `.ov-col > :last-child { flex: 1 1 auto }`). Made inside the other session's uncommitted overview redesign (`staff/overview.tsx`, `styles.css`), so it is NOT committed separately: it goes in with that redesign. Web src 89/89.
- **Announcements by HR with poster name and samples (D197).** Test in tests/integration/portal.test.ts; 175 tests incl. demo seed pass; portal package rebuilt. The demo company needs a re-seed (or the HR-desk step) to get the sample announcements. Not committed.
- Late arrivals (D198): `apps/web/src/lates.tsx` + `lates-data.ts` (+ `lates.test.tsx`: figures and the card with axe) on Home and Time clock; phone `apps/mobile/src/screens/lates.tsx` + helpers in `lib/ops.ts` (+ test) on Home and Time. Web src 93/93, mobile 9/9, typecheck and lint clean. Live: Ana's data shows 6 late days in November (9 Oct, 10 Sep, 6 Aug).
- **Announcements e-mailed (D198).** New tests/integration/announcement-email.test.ts (4); notifications, portal, demo seed and web tests pass. One web browser test, 'lists every approval flow' (e2e/time.test.tsx), fails because the Approval workflows page was redesigned by other in-progress work (it now says 'Leave', not 'Leave request'); not changed here. Notifications and portal packages rebuilt. Not committed.
- Approval workflows (D199): `staff/workflow-editor.tsx` (list, step editor, approver per employee, approval tree; + test with axe), routes `/workflows`, `/workflows/:id`, `/workflows/tree`, `/workflows/approvers`; engine `resolve()` uses `approver_override`; `setOverride` / `removeOverride` / `listOverrides` / `approvalMap`; migration 0021. Tests: `approver-override.test.ts` (8), AC-01 isolation with the new paths, workflow/leave tests (98 in all), web src 95/95. Live: leave tree on the demo (Ben approves Ana and Jun; Liza approves Rina; five people have no manager set).
