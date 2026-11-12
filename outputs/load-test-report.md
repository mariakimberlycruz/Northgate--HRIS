# Load test report (AC-33), 2026-11-12

Requirement (BRS AC-33): a 500-employee payroll computation in 10 minutes or less; 100 concurrent users with p95 API latency of 800 ms or less.
Result: **both met on the development stack.** Raw results: `outputs/load-payroll-*.json`, `outputs/load-http-*.json`. Tool: `infra/loadtest/load.mjs` (runbook: `docs/runbooks/load-test.md`).

**Read these numbers as "the design holds up on one laptop", not as production capacity.** Everything ran on one Windows machine under Docker Desktop: Postgres, Redis, the API, the worker, object storage and the load client all shared it. A production environment will differ in both directions.

## Test data

A fake company with made-up people (`load500c`): 500 employees (60% monthly, 30% daily, 10% hourly pay), 100 of them with sign-in accounts, three staff accounts, the Philippine Country Pack v1 (unverified, development only) with SSS, PhilHealth and withholding components, a day shift, 10,000 punches over 3 to 14 March 2025 (some late, some overtime), one semi-monthly pay group holding all 500.

## Payroll: 500 people (two runs)

| Step, through the HTTP API | Run 1 | Run 2 |
|---|---|---|
| Compute 500 people | 18.9 s | 15.7 s |
| Recompute (everyone again) | 10.3 s | 6.0 s |
| Lock, approve | under 1 s | under 1 s |
| Generate 500 payslips (PDF, encrypted) | 8.6 s | 7.3 s |
| Verify the locked run (recompute and compare, 500 of 500 matched, 0 mismatches) | 4.8 s | 3.7 s |
| **Whole sequence** | **43.1 s** | **33.0 s** |
| Budget | 600 s | 600 s |

All 500 computed with no errors. About 7% of the budget. The headroom (roughly 14 times) means this is not the bottleneck; it also leaves room for a slower machine and for rules with more lines than the development set.

## 100 concurrent users, 91 seconds

Mix of what an employee does (view profile, leave balance, my requests, payslips, directory search, announcements, notifications, leave calendar, submit a leave request), a half-second pause between actions, plus three HR users running reports, the dashboard and the employee list.

| | Requests | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| All requests | 16,332 (178 per second) | 30 ms | 176 ms | 342 ms | 1,876 ms |
| The 100 employee users only | 16,204 | 30 ms | **172 ms** | 340 ms | 1,876 ms |
| Budget | | | 800 ms | | |

- Sign-in (Argon2id, 4 at a time): p50 74 ms, p95 93 ms.
- Server errors (5xx): **0**. Responses: 15,422 x 200, 881 x 201, 24 x 409 (a leave request overlapping one already made), 5 x 422 (not enough leave left). These are correct answers to random test requests, not failures.
- Slowest ordinary endpoint at p95: directory search 151 ms.
- Heavier calls from HR (few samples, so read with care): employee list p95 308 ms; roster report p95 339 ms (p99 1.1 s); headcount report p95 141 ms; **dashboard p95 1,076 ms from only 20 calls**. The dashboard's p50 is 19 ms (the five-minute cache); the slow ones are the first calls after the cache expires or starts cold. It is outside the 800 ms line but is not one of the user calls AC-33 counts, and it was not tuned. Noted as a thing to look at if dashboards become heavy (see below).

## Problems found and fixed during the test

- The load script itself had to enrol its payroll and HR accounts in two-factor sign-in, as a real user must (the API refused them until they did). That is the system working as intended; the script now does what a user does and keeps the fake accounts' secrets in `outputs/.load-secrets.json` (now in `.gitignore`).
- The seat limit on the load company was set too low for staff plus 100 employee accounts (409 `seat_limit_exceeded`), which is correct behaviour; the script now provisions enough seats.
- No performance defect in the product was found, so no product change was needed for AC-33.

## Not tested

More than 100 users or more than 500 employees; sustained load over hours; several API replicas; a cold database cache after a restart; a cloud database with network latency between the API and Postgres; running the payroll compute while 100 users are active at the same time (the two tests ran one after the other); report exports and bank file generation under load; the scheduler's nightly jobs at 500 people (the leave accrual ran once as part of setup).

## Where it would bend first (judgement, not measured)

1. The first dashboard after a cache expiry (1 s at p95 here): cache warm-up on a schedule if this matters.
2. Payroll compute scales with people times rules; a customer with 5,000 people and many custom components should be tested before onboarding.
3. Argon2id sign-in cost: a whole company signing in at 08:00 is limited by the sign-in rate limit (20 per address per minute), which is a safety setting, not a capacity limit.
