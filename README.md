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

## The self-service web app (employees and managers)
React + Vite in `apps/web`. It calls the API on its own origin (`/v1/...`), so the dev server forwards `/v1` to the API (`API_URL`, default http://localhost:3000); a deployment puts a reverse proxy in front that serves `apps/web/dist` and forwards `/v1` to the API.

```bash
docker compose up -d --build   # the API on :3000
node apps/web/node_modules/vite/bin/vite.js apps/web --port 5173   # then open http://localhost:5173
pnpm --filter @northgate/web build   # static files in apps/web/dist
```
Sign in with a company id (the tenant slug), work email and password. The screens: home, leave, approvals (managers), payslips, my team (managers), directory, notifications. It is installable on a phone (manifest and a service worker that keeps the app shell and never an API response).

## The phone app (iOS and Android)
React Native (Expo) in `apps/mobile`, over the same `/v1` API, with every screen of the web app plus an operations overview, a time clock and biometric unlock. It is not part of the pnpm workspace; see `apps/mobile/README.md` to run and build it.

## Layout
See BRS 16.1. `platform/adapters` is the only place provider SDKs may be imported (enforced by lint).
The scheduler role's entry point lives in `apps/worker` (`scheduler.ts`); one image runs all three roles via `ROLE`.
