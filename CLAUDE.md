# Northgate HRIS — Implementation Project

## What this is
Building Northgate HRIS per the approved BRS. The BRS (brs/BRS-northgate-hris.md) is the source of
truth for WHAT to build. This file governs HOW this project runs and WHO is involved.

## Context
- Client: Internal product (multi-tenant SaaS sold to Philippine SMEs and mid-size enterprises)
- Service line: Web App (SaaS)
- Final environment: Cloud-agnostic containers; Azure reference deployment, AWS second, Docker Compose fallback
- Tools and platforms in play: Claude Code, GitHub (Actions), Terraform, Docker, PostgreSQL, Redis, S3-compatible storage
- Roles not assigned yet: payroll specialist, labor-law reviewer, DPO, pilot customer. Not needed until later blocks.

## Build doctrine
- Build per the BRS's build plan (Section 15); start at Block 0.
- When I say "Start Block N," run only that block, write tests for its listed AC IDs first,
  report the done-check, then wait.
- Do not redesign unless a listed BRS assumption is proven wrong. Surface conflicts; never silently reconcile.
- inputs/ is human-maintained — never auto-overwrite.
- Drafts only for anything external — nothing goes to customers, agencies, or banks without approval.
- Never put a statutory rate, bracket, or ceiling in code or from memory. They are Country Pack data,
  sourced from official issuances and verified by the payroll SME (BRS 9.1). Golden test cases in
  tests/golden/ph/ are written by the SME; if code disagrees, the golden case wins.
- Hard rules: every table carries tenant_id + RLS; money is NUMERIC(18,4), never float; no provider SDK
  imported outside platform/adapters; locked payroll runs are immutable; audit write and business
  change commit together; sensitive fields are encrypted and reads are logged.
- Development only: use fake data. No payroll specialist exists yet, so at Block 11 load statutory data only from official documents placed in inputs/, mark every Country Pack rule "unverified", and block any production use until a specialist verifies them. Flag me before Block 11.
- No secrets, real employee data, or production data in the repo, logs, or test fixtures.
- Connectors are data SOURCES only, never storage.
- Update progress.md at the end of every session and append to decisions.md when a decision is made.

## Files
- brs/          source-of-truth spec
- inputs/       reference files, SME documents, official issuances (human-maintained)
- progress.md   running implementation log — update each session
- decisions.md  decision log — carried from the BRS, append as we build
- outputs/      build artifacts, as-built docs, runbooks, reports

## Version control
- Commit at the end of each block, after the done-check passes. Local commits on main only; do not push or add a remote unless the owner says so.
