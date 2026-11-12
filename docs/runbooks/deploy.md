# Runbook: deploy

## The pieces

One image (`infra/docker/Dockerfile`), five roles chosen by the `ROLE` variable: `migrate` (applies database migrations, then exits), `api`, `worker` (queues and sweeps), `scheduler` (daily jobs), `bootstrap-platform` (creates the vendor's own platform company and first administrator, once). Plus Postgres 16, Redis, S3-compatible storage, a virus scanner (ClamAV), and a mail relay. Three database roles: `northgate_app` (the API; cannot bypass row-level security), `northgate_platform` (platform administration), `northgate_worker` (cross-company queue and audit verification; no HR data), and the owner role used only by `migrate`.

## Local (Docker Compose), also the fallback deployment

1. `docker compose up -d --build` builds the image and starts everything. `migrate` runs first and must exit with code 0 before the API starts.
2. Check: `curl -i http://localhost:3000/health` returns 200 and the security headers (`Content-Security-Policy`, `X-Content-Type-Options`, `Strict-Transport-Security`).
3. First time only: `ROLE=bootstrap-platform` with `PLATFORM_SLUG`, `PLATFORM_ADMIN_EMAIL`, `PLATFORM_ADMIN_NAME` set prints a one-time activation token. Two platform administrators are needed to publish a Country Pack (see publish-country-pack.md).
4. Behind a reverse proxy set `TRUST_PROXY_HOPS` to the number of proxies (0 to 5), otherwise every request looks like it comes from the proxy and the sign-in rate limit counts everyone together.
5. Optional continuous log archiving for point-in-time recovery: add `-f infra/backup/docker-compose.pitr.yml` to every compose command (see backup-restore.md).

## Every release (all environments)

1. The branch is green: `pnpm build`, `pnpm lint`, `pnpm test`, `pnpm audit --audit-level=high` (the same four steps as `.github/workflows/ci.yml`, which has **never run**: nothing has been pushed).
2. **Take a backup first** (backup-restore.md, section 2). A migration cannot be undone by redeploying old code.
3. Read the new migration files (`platform/db/migrations/`). A migration that drops or rewrites data needs a rollback plan written before deploy.
4. Deploy: run `migrate`, wait for success, then roll the `api`, `worker` and `scheduler` together. They must be the same version: the worker reads rows the API writes.
5. Check: health endpoint, one sign-in, one report run, the queue is draining (no growing `outbox` pending count), the audit chain verifies (the worker does this on a schedule; a failure raises an alert).
6. Record the version, time and who did it in `progress.md` or the change log.

## Azure reference deployment [not exercised]

Terraform in `infra/terraform/azure` holds only a resource group and tagging today. The BRS section 7.2 lists the intended resources. Nothing has been applied; sizing and prices are to be taken from the provider calculator (A5). **Before any production deployment**: the cloud KMS adapters (built, tested only against mocks) must be tested on a real account (security review O2) and a payroll specialist must have verified the Country Pack (production mode is blocked until then).

## Do not

- Put a real secret in `docker-compose.yml`, the repo, an image or a log line. Secrets come from the environment or the cloud secret store.
- Run `migrate` with the owner role from anywhere except the deploy pipeline.
- Skip the backup because "it is a small change".
