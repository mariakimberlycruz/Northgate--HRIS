# Security review report: authentication layer and HTTP edge (Block 14)

Date: 2026-11-12. Reviewer: the builder (Claude Code), with the owner as approver. **This is a self-review, not an independent one.** BRS 7.5 also asks for an annual third-party penetration test; the project rule for this build is "free tools only, no third-party reviewers", so that item is **not met** and is listed as an open owner decision (O1).

Status key: **Fixed** (change made, test proves it), **Open** (not fixed; owner decision or later work), **Accepted** (known, reason given).

## 1. What was reviewed

| Area | What was looked at |
|---|---|
| Sign-in | Argon2id passwords, lockout (5 failures, 15 minutes), one answer for every failure kind, TOTP with replay protection, recovery codes, mandatory MFA enrolment for privileged roles |
| Tokens and sessions | 15-minute access tokens, rotating refresh tokens (only the hash is stored), reuse of a refresh token ends the session, sign-out and disabled users stop working at once, tokens signed with another key / `none` / wrong audience refused |
| Tenancy | Row-level security on every table (forced), tenant id from the token only, AC-01 probes every `{id}` path in the OpenAPI document |
| HTTP edge | Headers, body-size limits, rate limits on unauthenticated endpoints, input strictness, error bodies |
| Data protection | Field encryption with per-tenant keys, who may decrypt, what reaches the audit log |
| Integrity | Locked payroll runs: stored result against a fresh recompute |
| Dependencies | `pnpm audit` |

Method: reading the code, then writing a probe for each concern as an automated test so that it keeps being checked: `tests/integration/security-hardening.test.ts` (19 tests), `tests/security/sensitive-decrypt.test.ts`, `platform/db/src/audit.test.ts`, `tests/integration/payroll-verify.test.ts`, `tests/integration/key-rotation.test.ts`, plus the existing AC-01 to AC-06 suites.

## 2. Findings

| ID | Finding | Severity | Status |
|---|---|---|---|
| S1 | Request bodies with unknown fields (for example `tenantId`, `roleKeys` on a call that does not take them) were accepted and ignored on some endpoints, which hides mistakes and invites mass-assignment bugs. | Medium | **Fixed.** Every request schema is now `.strict()`; an extra field is a 400. AC-01's "tenantId smuggling" probe now expects 400. |
| S2 | A NUL byte in a query string or body reached Postgres and produced a 500. | Low | **Fixed.** `rejectNulBytes` returns 400 before any handler runs. |
| S3 | No security headers; the framework named itself in `X-Powered-By`. | Low | **Fixed.** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a closed `Content-Security-Policy`, HSTS, `Cross-Origin-Resource-Policy`, `Cache-Control: no-store`; `X-Powered-By` removed. (The web app is served separately and needs its own CSP at the edge: see S14.) |
| S4 | One 16 MB body limit for every route. | Medium | **Fixed.** 16 KB on sign-in and token endpoints, 1 MB on ordinary routes, 16 MB only on the five file and import routes. A body with no declared length is refused outside those routes so the limit cannot be dodged. |
| S5 | No rate limit on the endpoints anyone can call (sign-in, refresh, activation, OAuth token). Only the per-account lockout existed. | High | **Fixed in the API, with a limit (see S12).** Per address, per minute: sign-in 20, refresh 60, activation 10, token 30; 429 with `Retry-After`. The address is the first untrusted proxy hop (`TRUST_PROXY_HOPS`), not a header the client can set. |
| S6 | Audit entries could, by a coding slip, carry a salary, bank number, government number, secret or token in `before` or `after`. | High | **Fixed.** `recordAudit` refuses an entry that carries a key from a forbidden list (22 names, case and punctuation ignored, nested to any depth). The write fails and the business change rolls back with it. |
| S7 | Nothing stopped new code from decrypting sensitive columns outside the logged reader. | High | **Fixed as a standing check.** `tests/security/sensitive-decrypt.test.ts` scans the source: every decrypt call site must be on a reviewed list (stale entries also fail), only the reader and the carry-forward touch salary, bank and government-number columns, and the reader is always called with a reason. |
| S8 | Nothing proved a locked payroll run still equals what the rules would give. | Medium | **Fixed.** `POST /v1/payroll/runs/:id/verify` recomputes every person from the run's own frozen inputs and reports the exact person, line, stored and expected value for any difference. It is part of the restore drill. |
| S9 | Data keys are versioned in the ciphertext, but nothing could add a version: rotation was impossible without hand-written SQL. | Medium | **Fixed for data keys.** `rotateTenantDataKey` adds version N+1 and audits it; old data still reads; script `infra/ops/rotate-data-key.mjs`. **Master (KMS) key rotation is still open: see S11.** |
| S10 | Error bodies: checked for stack traces, file paths, SQL fragments. | n/a | **No defect.** Test added so it stays that way. |
| S11 | The master key. Only the `local` KMS adapter exists (a 32-byte key from an environment variable). The Azure Key Vault and AWS KMS adapters are `notImplemented`, and there is no tool to re-wrap the per-tenant data keys under a new master key. | **High for production** | **Partly fixed in Block 15.** The AWS KMS and Azure Key Vault adapters and a master-key re-wrap tool are built and tested against mocks (`outputs/mock-cloud-report.md`). **Not proven against the real services**: still blocks production until the checklist in that report is done on a real account. |
| S12 | Rate-limit counters live in each API process's memory. With several API replicas the effective limit is the number of replicas times the limit, and a restart clears the counters. The per-account lockout is in the database and is not affected. | Medium | **Accepted for now; open for production (O3).** Fix: enforce at the edge (Front Door/WAF, nginx) or move counters to Redis. |
| S13 | The JWT signing secret is one value with no key id, so it cannot be rotated without every user signing in again. | Low | **Accepted.** Rotation is a redeploy; sessions end; users sign in again (see the key rotation runbook). Overlapping keys can be added later. |
| S14 | The web app (`apps/web`) has no Content-Security-Policy or other headers of its own; it is a static bundle that the API does not serve. | Medium | **Open (O4).** Set at the web host or edge: `default-src 'self'`, no inline script (the build has none). |
| S15 | `pnpm audit`: 1 moderate (`minimatch`, a dev-time dependency of the linter, GHSA-g3hv-75wg-m249), 0 high or critical. | Low | **Accepted.** Not in the runtime image. Re-check at each block. |
| S16 | GitHub Actions has never run (no remote). The pipeline file exists and is the same commands run locally. | Medium | **Open (O5).** First push will show whether it passes. No secret scanning or static analysis step yet beyond `pnpm audit` and lint. |
| S17 | Third-party penetration test (BRS 7.5). | Medium | **Not done by instruction (O1).** What was done instead: the in-house probes above. They are not a substitute. |
| S19 | No administrator controls in the API for a compromised or departing user: reset a password, reset two-factor enrolment, disable an account, or end one person's sessions (the services can; the controllers do not expose them; a person can end only their own sessions). Found while writing the incident runbook. | Medium | **Fixed in Block 14b.** `POST /v1/users/:id/disable`, `/revoke-sessions`, `/reset-mfa`, `/reset-password`: need `user.manage`, only an owner may act on a person with a privileged role, never on yourself, audited, tested (`tests/integration/user-admin-controls.test.ts`, AC-01 covers the new paths). Re-enabling a disabled account is not built. |
| S18 | Per-address limits behind a shared office address: many staff behind one NAT share one sign-in budget of 20 a minute. | Low | **Accepted.** Configurable in code (`DEFAULT_AUTH_LIMITS`); not yet an environment setting. |

## 3. Probes that passed (no defect found)

- Unknown company, unknown person and wrong password return the same status and body and take about the same time.
- A token signed with another key, with no signature, with `alg: none`, or for another audience or issuer is refused; a refresh token is not an access token and the reverse.
- Signing out, or disabling a person, stops their existing access token at once (the session is checked on every request).
- A replayed refresh token ends the whole session, including the thief's new token.
- SQL-looking text in searches and filters is only text; malformed ids and path tricks give 400 or 404, never 500.
- A body with extra fields, wrong types or `__proto__` is refused whole, not half applied.
- An employee cannot list another person's sessions or reach administration; a person can end only their own sessions.
- A weak password is refused at activation; an invitation works once; an expired one does not work.
- AC-01 (every `{id}` path from another tenant: 404 or 403), AC-02 (RLS), AC-03 (ciphertext only), AC-06 (MFA) still pass.

## 4. What this review did not cover

Browser-side issues in `apps/web` beyond what is in AC-34; denial of service at volume (the load test checks capacity, not abuse); the cloud network layout, bastion and WAF (none built yet, Terraform is a skeleton); backup encryption at rest in a cloud account; the webhook sender against hostile receivers beyond the target check in Block 13; social engineering and operational processes.

## 5. Open items for the owner

| ID | Item | Needed before |
|---|---|---|
| O1 | Decide on a third-party penetration test (BRS 7.5 asks for one yearly and a security review of the auth layer before first customer go-live; this report is the latter, done in-house). | First customer go-live |
| O2 | Adapters and re-wrap are built (mocks only). Left: test against a real Azure or AWS account (checklist in `outputs/mock-cloud-report.md`). | Any production use |
| O3 | Rate limits at the edge or in Redis for more than one API replica. | Running more than one API replica |
| O4 | Content-Security-Policy and headers on the web host. | Hosting the web app |
| O5 | First push so GitHub Actions runs; add secret scanning. | When a remote is added |
| O6 | ~~Administrator calls~~ Built in Block 14b (S19). Left: re-enabling a disabled account. | |

## 6. Verdict

For the development stack: the auth layer and HTTP edge hold up against everything probed, and every defect found was fixed with a test. **Not ready for a production go-live** until O2 is closed and the decisions O1, O3, O4 are made are made. Separately, no production use is allowed until a payroll specialist verifies the Country Pack (a standing rule, not a finding of this review).
