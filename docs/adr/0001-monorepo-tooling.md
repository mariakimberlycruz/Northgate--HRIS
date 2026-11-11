# ADR 0001: Monorepo tooling (Block 1)
Date: 2026-11-10. Status: accepted (A3, D10, D16).

- pnpm workspaces (via corepack). Workspaces: `apps/*`, `packages/validation`, `platform/adapters`. Other BRS 16.1
  directories exist as placeholders and become workspaces when they gain code.
- TypeScript pinned to ~6.0 because typescript-eslint does not yet support TypeScript 7. Revisit when it does.
- All packages are ESM (`nodenext`) because NestJS 12 is ESM-only.
- Vitest for tests, ESLint flat config for lint. `pnpm build` is also the typecheck.
- Provider SDK boundary (BRS 7.1) is enforced by `no-restricted-imports` plus a `require()` selector, tested in
  `tests/lint/provider-sdk-boundary.test.ts`.
- One Docker image, role chosen by `ROLE`. The scheduler entry point lives in `apps/worker`.
- CI lives in `.github/workflows` (GitHub requires that path), not `infra/ci`.
