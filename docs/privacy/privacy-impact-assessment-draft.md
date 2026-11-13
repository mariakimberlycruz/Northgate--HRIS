# Privacy impact assessment (draft)

DRAFT, 2026-11-12, by the builder from the code and BRS. Not reviewed by a DPO or counsel; no DPO assigned. The BRS requires a documented assessment before cross-border hosting (A4) and a DPO sign-off for go-live.

## 1. The processing

A multi-tenant service for Philippine employers: HR records, attendance, leave, payroll, self-service, reporting and integrations. Scale target: small and mid-size employers (tens to a few thousand employees each). Data: see record-of-processing.md. Includes government identifiers, bank accounts and pay: high-impact if disclosed (identity fraud, financial harm, discrimination).

## 2. Necessity and proportionality

Collected data follows what payroll and statutory reporting need. Access is by role, scope and field; sensitive fields are hidden by default. Gaps: no retention enforcement yet; documents may hold more than needed (not inspected); free-text fields (leave reasons, notes) may hold health information.

## 3. Risks and controls

| Risk | Likelihood / impact | Controls in place | Remaining |
|---|---|---|---|
| One customer sees another's data | Low / critical | Forced row-level security on every table; per-endpoint cross-tenant probes (AC-01, AC-02); per-company keys | Still needs an external test (O1) |
| Staff misuse of pay and ID data | Medium / high | Field rules; every sensitive read needs a reason and is logged; reviewable access log | No automated alerting on unusual reads yet |
| Theft of a database or backup | Low / critical | Sensitive fields and objects encrypted with per-company keys wrapped by the master key | Cloud KMS adapters not built; backups encryption and storage in a real account not built (S11/O2) |
| Account takeover | Medium / high | Argon2id, lockout, rate limits, TOTP for privileged roles, rotating refresh tokens, replay detection | No administrator call to disable or reset a user yet (S19); in-memory rate limits (S12) |
| Leak through logs, audit, notifications, exports | Medium / high | Audit guard refuses sensitive keys; notifications carry ids only; source scan for decrypt sites; no real data in logs or fixtures | None known |
| Over-retention | High / medium | Retention schedule drafted; **purge tool built 2026-11-13** (dry run, second person, log), report-only for payroll, time and the audit log | Periods are BRS defaults not confirmed by counsel; nothing scheduled; backups not touched; documents not purgeable |
| Request from a person cannot be met | High / medium | Procedure drafted; **request tooling built 2026-11-13** (register, due dates, export, retention check, anonymising erasure) | No blocking flag; document files stay in storage after erasure; DPO to confirm the periods and grounds |
| Breach not notified in time | Medium / high | Runbook with 72 hours and customer-first notice | No DPO, no contacts; no alerting built to detect a breach |
| Payroll error harms employees | Medium / high | Immutable locked runs; recompute check; golden tests | Country Pack unverified: **no production use until a payroll specialist verifies** |
| Data lost (no restore) | Low / high | Backup, restore and point-in-time drills passed locally | Not exercised in the cloud; object store restore not drilled |

## 4. Cross-border transfer (Singapore reference region, BRS A4)

The reference deployment hosts in Singapore: a transfer outside the Philippines. Needed: a data processing agreement with the customer that names the location and sub-processors; a written agreement with the cloud provider; transparency in the customers' privacy notices; the ability to pin a company to a region (the `tenant.region` column exists, per-region deployment is built into the design but untested). If a customer needs in-country hosting, that is a separate deployment decision (BRS risk table). **Not arranged.**

## 5. Conclusion (provisional)

The technical controls for isolation, encryption, access logging and audit are in place and tested in development. **Do not process real personal data** until at least: P1 (agreements, DPO), P2 and P3 (request and retention tooling), cloud KMS (O2), a controlled production environment, and DPO sign-off of this assessment.

Sign-off: DPO ______ date ______ (not assigned).
