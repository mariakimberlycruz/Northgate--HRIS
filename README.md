# Northgate HRIS

Multi-tenant HR and payroll SaaS for the Philippines. Spec: `brs/BRS-northgate-hris.md`. Project rules: `CLAUDE.md`.

## Local development
Prerequisites: Node 22+, Docker, pnpm (`corepack enable`).

```bash
pnpm install
docker compose up -d postgres   # integration tests (RLS, auth) need a real Postgres
pnpm check                 # build (typecheck), lint, test
docker compose up --build  # api :3000, worker, scheduler, postgres, redis, seaweedfs (S3 :8333), mailpit
curl localhost:3000/health
```

## Layout
See BRS 16.1. `platform/adapters` is the only place provider SDKs may be imported (enforced by lint).
The scheduler role's entry point lives in `apps/worker` (`scheduler.ts`); one image runs all three roles via `ROLE`.
