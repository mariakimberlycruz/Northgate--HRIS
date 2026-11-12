# Runbook: load test (AC-33)

Budget: a 500-employee payroll computation in 10 minutes or less; 100 concurrent users at p95 API latency of 800 ms or less. Latest results: `outputs/load-test-report.md`. Development stack, fake data only.

## Run

From the project folder, with the stack up (`docker compose up -d --build`) and the build done (`pnpm build`):

```bash
LOAD_SLUG=load500x node infra/loadtest/load.mjs seed      # about 45 s
node infra/loadtest/load.mjs payroll                      # about 35 to 45 s
LOAD_SECONDS=90 node infra/loadtest/load.mjs http         # about 2 minutes
```

- Use a **new `LOAD_SLUG` each time**: the slug of a seeded company cannot be reused, and the fake company stays in the development database.
- `LOAD_PEOPLE` (default 500), `LOAD_USERS` (100), `LOAD_SECONDS` (90), `LOAD_THINK_MS` (500) change the size.
- State goes to `outputs/.load-state.json` and the fake accounts' two-factor secrets to `outputs/.load-secrets.json`; both are ignored by git and hold only fake data. Delete them to start clean.
- Results are written to `outputs/load-payroll-*.json` and `outputs/load-http-*.json`; each run prints PASSED or NOT PASSED against the budget.

## Reading the result

The numbers are for the machine they ran on. Compare a run with the previous one on the same machine; do not read them as capacity for production. Run again on the real environment before a pilot, with the database and the API on separate hosts.

## If it fails

Payroll slow: look at the step timings in the JSON (compute, recompute, payslips, verify). HTTP slow: `byEndpoint` shows which call; check the database's slow-query log and the pool size. Errors: `statusCounts` and `sampleErrors`. 409 and 422 on leave requests are expected (overlaps, insufficient balance); 429 means a rate limit was hit (the seed signs in through the services directly to avoid it); any 5xx is a defect.
