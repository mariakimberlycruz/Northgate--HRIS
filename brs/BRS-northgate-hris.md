# BRS — Northgate HRIS

| | |
|---|---|
| **Document** | Business Requirements Specification, build-ready |
| **Version** | 1.0 (Fast mode draft: assumptions flagged as **[A#]**, red-line these) |
| **Date** | 2026-11-10 |
| **Product** | Northgate HRIS, multi-tenant HR and payroll SaaS for the Philippines |
| **Implementation mode** | Option A: product team builds with Claude Code |
| **Status** | Awaiting owner red-lines |

---

## 1. Executive summary

**What it is.** Northgate HRIS is a web application sold as SaaS to Philippine SMEs and mid-size enterprises. It covers the employee lifecycle from Core HR through time and attendance, leave, and payroll, with Philippine statutory compliance (SSS, PhilHealth, Pag-IBIG, BIR withholding, DOLE labor standards) built in as data-driven rules rather than code.

**Problem.** Philippine employers commonly run HR and payroll on spreadsheets, biometric exports, and disconnected tools. Statutory rules change often, errors in contributions, holiday pay, and withholding tax create legal and employee-relations exposure, and approvals happen over chat and email with no audit trail.

**Intended users.** Tenant HR admins, payroll officers and approvers, managers, employees (self-service), tenant auditors, and the vendor's platform operators.

**Final environment.** Cloud-agnostic containers (`api`, `worker`, `scheduler`) on managed PostgreSQL, Redis, and S3-compatible object storage. **Azure is the reference deployment [A1]**, AWS is the second target via the same Terraform layout, and Docker Compose on a VPS is the portable fallback.

**Scale target.** About 500 employees at launch **[A2: total across the first few tenants, not per tenant]**. Architecture is sized for up to 5,000 employees per tenant and 50 tenants without re-architecture.

**Release 1 scope (this BRS).** Foundation (tenant, identity, RBAC, audit, jobs, outbox) → Workflow engine → Notifications → Core HR and documents → Rules engine with Philippine Country Pack v1 → Leave → Time and attendance → Payroll (with parallel-run mode and Philippine remittance and BIR outputs) → Basic reporting and ESS/MSS → Hardening and pilot.

**Business value.** Accurate, auditable, configurable payroll and HR administration for Philippine employers, with a tenant-ready product the company can sell and renew.

**Deliberately not included yet.** Recruitment, performance, L&D, talent and succession, employee relations, native mobile apps, SSO/SAML federation, self-serve billing, AI features, other country packs. See Section 20.

---

## 2. Quick start: using this BRS

**2.1 Dev workspace.** This BRS was developed in a chat workspace. It is not the production environment. The final system environment is defined in Sections 7 and 16.

**2.2 Final environment.** Containers on Azure (reference), portable to AWS or any Docker host. PostgreSQL 16+, Redis 7+, S3-compatible object storage.

**2.3 Handoff instruction (verbatim).**
> Use this BRS as the build reference. Follow the build plan block by block. Do not redesign the workflow unless a listed assumption is proven wrong. If implementation constraints arise, preserve the business rules, source-of-truth hierarchy, audit requirements, and acceptance criteria.

**2.4 First instruction.**
> Start building from the Build plan, Block 0. Confirm the final environment, tech stack, source files, access, user roles, implementation owner, build scope, and assumptions first, then proceed block by block.

---

## 3. Goals and non-goals

### Goals (specific and testable)

| ID | Goal | Measure |
|---|---|---|
| G1 | Each tenant's data is fully isolated | Cross-tenant access tests fail closed at both the application and Row-Level Security layers (AC-01, AC-02) |
| G2 | Payroll computes correctly for Philippine rules | Golden-dataset payroll results match the payroll SME's manual computation to the centavo for 100% of test employees (AC-20 to AC-24) |
| G3 | Statutory and policy rules are changeable without a code deploy | A contribution table or leave rule change is made as effective-dated data and applied to the next run (AC-18) |
| G4 | Every approval is configurable and auditable | Leave, overtime, and correction requests route through the workflow engine with an immutable history (AC-10 to AC-12) |
| G5 | Sensitive data is protected | Salary, government IDs, and bank accounts are encrypted at the field level, and reads are audit-logged (AC-03, AC-04) |
| G6 | A locked pay run can never change | Update attempts on locked runs are rejected and corrections occur as adjustments in a later run (AC-25) |
| G7 | Safe go-live | Payroll parallel-run mode compares Northgate output against the customer's current payroll for 2 to 3 cycles before cutover (AC-27) |
| G8 | Employees and managers self-serve | Employees file leave, view payslips, and managers approve without HR intervention (AC-30) |

### Non-goals (Release 1)
- No recruitment/ATS, performance, L&D, talent, or employee-relations modules. *Amended 2026-11-24 (D304): KPI scorecards are in scope per `brs/BRS-addendum-kpi.md`; the rest of performance management stays out.*
- No native iOS/Android apps. Responsive web and PWA only. Biometric and geofenced clock-in are handled through the web app and device import adapters.
- No SSO/SAML/OIDC federation (the auth layer is built behind an interface so it can be added later).
- No self-serve credit-card billing. Subscription and seat metering is recorded, invoicing is manual.
- No payroll for countries other than the Philippines.
- No direct filing or API submission to BIR, SSS, PhilHealth, or Pag-IBIG. The system generates files and reports for the customer to upload.
- No direct bank API payouts. Bank files are generated for upload.
- No AI features.

---

## 4. Users, roles, and permissions

Permissions use **role → permission → scope** (`own`, `team`, `department`, `company`, `tenant`, `platform`). Field-level permissions apply on top for salary, government IDs, bank details, and medical data.

| Role | Description | Permissions (scope) | Notes |
|---|---|---|---|
| **Platform Super Admin** | Vendor operator | Create/suspend tenants, manage plans, publish Country Pack versions, view system health. **No access to tenant HR data** | Break-glass access requires a ticket, time-boxed grant, and an audit entry visible to the tenant |
| **Tenant Owner** | Customer executive/admin | Everything in the tenant, manage roles, billing contact, data export | At least 2 per tenant, MFA required |
| **HR Admin** | HR staff | View/create/edit employee records, manage leave and attendance config, run HR reports, approve per workflow (company) | Salary visibility is granted separately |
| **Payroll Officer** | Prepares payroll | Manage pay groups and components, compute runs, view salary and payslips, generate bank and remittance files (company) | Cannot approve own run |
| **Payroll Approver** | Finance/HR head | Review and approve or reject runs, lock runs | Separation of duties enforced: approver ≠ preparer (AC-26) |
| **Manager** | Line manager | View team profile (limited), approve leave/OT/corrections, view team attendance and leave calendar (team) | No salary visibility by default |
| **Employee** | Any worker | View/update own profile (changes need approval where configured), file requests, clock in/out, view payslips and balances (own) | |
| **Auditor / Read-only** | Internal or external audit | Read-only across modules and audit log, export (company) | Salary visibility only if granted, reads are logged |
| **Integration Client** | API key/OAuth client | Scoped API access (e.g., attendance import) | Per-key scopes, rate limits, revocable |

**Per-role action matrix (summary)**

| Action | Owner | HR Admin | Payroll Officer | Payroll Approver | Manager | Employee | Auditor |
|---|---|---|---|---|---|---|---|
| View employee profile | ✓ | ✓ | ✓ | ✓ | team (limited) | own | ✓ |
| View salary | ✓ | grant | ✓ | ✓ | ✗ | own | grant |
| Edit employee | ✓ | ✓ | ✗ | ✗ | ✗ | own (approval) | ✗ |
| Approve leave/OT | ✓ | ✓ | ✗ | ✗ | team | ✗ | ✗ |
| Compute payroll | ✓ | ✗ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Approve/lock payroll | ✓ | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| Export data | ✓ | ✓ | ✓ | ✓ | ✗ | own | ✓ |
| Delete | soft only, reason required, no hard delete of payroll or audit data | | | | | | |
| Override (e.g., force balance) | ✓ (reason + audit) | ✓ (reason + audit) | ✗ | ✗ | ✗ | ✗ | ✗ |

---

## 5. Current process and pain points (customer segment)

| Step | Current owner | Current tool | Pain point | Impact |
|---|---|---|---|---|
| Employee records | HR | Excel, paper 201 files | Duplicates, no versioning, lost documents | Compliance risk, slow audits |
| Attendance | HR/Admin | Biometric exports, Excel | Manual cleaning, disputes | Payroll errors, hours lost |
| Leave | HR | Email/chat, Excel balances | Wrong balances, no approval trail | Disputes, overpaid leave |
| Payroll | Payroll staff | Excel macros or legacy software | Hardcoded contribution and tax tables, formula errors, single-person dependency | Underpaid or overpaid statutory remittances, penalties |
| Government reporting | Payroll/Finance | Manual forms | Late or inaccurate BIR/SSS/PhilHealth/Pag-IBIG filings | Fines, employee complaints |
| Approvals | Managers | Chat/email | No audit trail, bottlenecks | Control gaps |
| Payslips | Payroll | PDF by email | Security risk, no access history | Data privacy exposure |

---

## 6. Future-state workflow

**Master flow:**
`Tenant setup → Org & employee master data → Policies & rules → Daily attendance & leave → Approvals → Payroll inputs → Compute → Review → Approve → Lock → Pay & remit → Post → Audit log`

| Step | Trigger | Actor/System | Action | Output | Business rule |
|---|---|---|---|---|---|
| 1. Tenant provisioning | Sale closed | Platform Super Admin | Create tenant, owner user, plan, apply PH Country Pack version | Tenant ready | Owner must enable MFA at first login |
| 2. Org setup | Tenant ready | Tenant Owner/HR | Define companies, branches, departments, cost centers, positions, grades, calendars | Org structure | Every employee belongs to one company, one pay group |
| 3. Employee onboarding | New hire | HR | Create employee, employment record, compensation, docs, assign shift and leave policy | Active employee | Employee number unique per tenant; government IDs format-validated |
| 4. Daily attendance | Punch or import | Employee/device/adapter | Raw `time_log` stored immutably, `attendance_day` computed | Attendance record | Raw punches are never edited, corrections create new records via workflow |
| 5. Attendance correction | Employee flags error | Employee → Manager → HR | Request through workflow | Corrected computed day | Approved via configured chain, audit logged |
| 6. Leave request | Employee files | Workflow engine | Validate balance, route to approvers, post ledger on approval | Leave posted | Balance is derived from ledger, insufficient balance blocks unless policy allows negative |
| 7. Overtime request | Employee/manager | Workflow engine | Pre- or post-approval per policy | Approved OT hours | Only approved OT is payable (configurable per policy) |
| 8. Payroll cut-off | Pay period closes | Scheduler | Freeze attendance for the period, collect approved inputs | Input snapshot | Late approvals roll to next period as adjustments |
| 9. Compute | Payroll Officer starts run | Worker | Gross → deductions → contributions → tax → net, using the rule versions effective for the period | Draft computed run | Idempotent, resumable, each line stores formula and rule version |
| 10. Review | Run computed | Payroll Officer | Review variances vs. prior period, exceptions list, fix inputs and recompute | Reviewed run | Variance threshold flags (configurable, default ±10% net pay) |
| 11. Approve | Run reviewed | Payroll Approver | Approve or reject with reason | Approved run | Approver ≠ preparer |
| 12. Lock | Run approved | Payroll Approver | Lock, generate payslips, bank file, remittance data | Locked run | Locked runs are immutable |
| 13. Pay & remit | Pay date | Payroll Officer | Upload bank file, mark paid, produce remittance and BIR reports | Paid run, reports | Reports derive only from locked runs |
| 14. Post | Paid | System | Generate journal entries for accounting export | JE file | Balanced debits and credits per run |
| 15. Separation | Resignation | HR workflow | Clearance, final pay computation, COE | Separated employee | Final pay includes pro-rated 13th month, leave conversion per policy, and tax annualization |

**Exception paths:** rejected request → returns to requester with a reason, and they can edit and resubmit. Approval timeout → escalation to the next approver or HR per SLA. Failed computation for an employee → run continues, the employee is listed in the exception queue, and the run cannot be approved until resolved or explicitly excluded with a reason. Locked-run error → a correction is raised as an adjustment in the next run, never an edit.

---

## 7. System architecture

Modular monolith, one deployable image run in three roles (`api`, `worker`, `scheduler`). Modules communicate through service interfaces and domain events, never by reading each other's tables.

| Layer | Responsibility | Tool/environment | Notes |
|---|---|---|---|
| Client | Web app, PWA, ESS/MSS | React + TypeScript **[A3]** | Responsive, accessible, i18n-ready (en-PH first) |
| Edge | TLS, WAF, rate limiting, CDN for static assets | Nginx/Traefik + cloud WAF/CDN | Provider-specific parts behind Terraform modules |
| API | REST (OpenAPI 3.1), validation, tenancy and auth middleware | NestJS (Node, TypeScript) **[A3]** | Every request carries `tenant_id` from the token, never from the client body |
| Domain modules | Core HR, Leave, Time & Attendance, Payroll, Reporting | Inside the monolith | Each owns its tables |
| Platform services | Identity & Access, Workflow, Rules, Notifications, Audit, Documents, Scheduler, Tenant/Config, Integration | Inside the monolith | Built in-house, behind interfaces (see decision D1) |
| Worker | Payroll runs, report exports, notifications, imports, accrual jobs | BullMQ on Redis | Idempotent and resumable jobs |
| Data | System of record | PostgreSQL 16+ (primary + read replica), RLS | Money as `NUMERIC(18,4)` |
| Cache/queue | Sessions, rate limits, queues | Redis 7+ | No business data of record in Redis |
| Objects | Documents, payslip PDFs, exports | S3-compatible via `StorageAdapter` | Encrypted, versioned, signed URLs |
| Secrets/keys | Secrets, KMS, per-tenant data keys | `SecretsAdapter` / `KmsAdapter` | Azure Key Vault (ref), AWS KMS/Secrets Manager |
| Observability | Logs, metrics, traces, errors | OpenTelemetry, Grafana/Prometheus/Loki, Sentry | |
| Delivery | Build, test, deploy | GitHub Actions + Terraform + Docker | Same pipeline for all clouds |

### 7.1 Cloud adapter rule
All cloud-specific code lives in `/platform/adapters/{storage,secrets,kms,email,sms,queue-health}/<provider>`. Business code imports only the interface. A CI lint rule fails the build if a provider SDK is imported outside `/platform/adapters`.

### 7.2 Resource specification (Azure reference deployment, production)

| Resource | Type | SKU / Spec | Qty | Region | Purpose | Monthly est. (PHP) |
|---|---|---|---|---|---|---|
| App | Azure Container Apps (`api`) | 1 vCPU / 2 GiB, min 2 replicas | 2 | Southeast Asia (Singapore) **[A4]** | API | Quote with provider calculator at Block 0 |
| Worker | Container Apps (`worker`) | 2 vCPU / 4 GiB, min 1, scale on queue depth | 1+ | same | Payroll/report jobs | same |
| Scheduler | Container Apps (`scheduler`) | 0.25 vCPU / 0.5 GiB, exactly 1 | 1 | same | Cron and delayed jobs | same |
| Database | Azure Database for PostgreSQL Flexible | General Purpose 4 vCore / 16 GiB, 256 GiB, zone-redundant HA, PITR 35 days | 1 + 1 read replica | same | System of record | same |
| Cache | Azure Cache for Redis | Standard C1 | 1 | same | Queues and sessions | same |
| Storage | Blob Storage (S3-compat via adapter) | Hot tier, GRS, soft delete, versioning | 1 | same | Documents and payslips | same |
| Secrets/KMS | Key Vault | Standard | 1 | same | Secrets, data keys | same |
| Edge | Front Door + WAF | Standard | 1 | Global | TLS, WAF, CDN | same |
| Monitoring | Log Analytics + Grafana | | 1 | same | Logs and alerts | same |

Tagging convention: `app=northgate-hris`, `env=dev|stg|prod`, `owner=<team>`, `cost-center=<code>`. Environments: `local` (Docker Compose), `dev`, `stg` (production-like, anonymized data only), `prod`. Costs are quoted at Block 0 from the provider calculator. The BRS does not hardcode prices **[A5]**.

**Data residency [A4].** There is no assumption of an in-country hyperscaler region. Hosting in Singapore is a cross-border transfer under RA 10173, requiring contractual safeguards (data processing agreement), a documented privacy impact assessment, and transparency to tenants. The `tenant.region` column and per-region deployment support are built in so a tenant can be pinned to a region if required later.

### 7.3 Backup and DR specification

| Workload | Backup type | Schedule | Retention | Target |
|---|---|---|---|---|
| PostgreSQL | Continuous WAL (PITR) + nightly snapshot | Continuous / 02:00 PHT | PITR 35 days, snapshots 90 days, monthly 12 months | Provider backup, geo-redundant |
| Object storage | Versioning + soft delete + GRS | Continuous | Versions 90 days | Secondary region |
| Redis | None (non-authoritative, rebuildable) | n/a | n/a | n/a |
| Config/Terraform state | Versioned remote state | On change | 12 months | Separate storage account |

**RPO ≤ 15 minutes. RTO ≤ 4 hours.** Restore test quarterly into `stg` with a pass condition of "restored DB passes a row-count and checksum check, and a payroll recompute of a locked run matches the stored result."

### 7.4 Monitoring and alerting

| Alert level | Condition | Notified | Response SLA |
|---|---|---|---|
| P1 | API 5xx > 5% for 5 min, DB unavailable, backup failed, payroll job stuck > 30 min | On-call engineer (pager) | 15 min |
| P2 | p95 latency > 1.5 s for 15 min, queue depth > 1,000 for 15 min, replica lag > 60 s, disk > 80% | On-call (chat) | 1 hour |
| P3 | Cert expiry < 30 days, dependency CVE high, error rate trend up | Team channel | Next business day |

### 7.5 Security baseline
- **Admin access:** no shared accounts, cloud console access via SSO with MFA, production DB access only through a bastion with session recording and a time-boxed grant.
- **Application:** Argon2id password hashing, TOTP MFA mandatory for Owner, HR Admin, Payroll Officer, and Approver roles, session tokens short-lived (15 min) with rotating refresh tokens, lockout and throttling.
- **Data:** TLS 1.2+ everywhere, AES-256 at rest, field-level encryption for government IDs, bank accounts, and salary values with per-tenant data keys.
- **Patching:** base images rebuilt weekly, critical CVEs patched within 72 hours, dependency scan on every PR.
- **Testing:** annual third-party penetration test, and a **mandatory security review of the auth layer before first customer go-live**.
- **Privacy (RA 10173):** appoint a DPO, register with the NPC as required, provide a privacy notice, consent and legal-basis records, data subject request workflow (access, correction, erasure subject to legal retention), and a breach procedure with notification within 72 hours.

---

## 8. Data model and source-of-truth design

### 8.1 Source-of-truth hierarchy

| Data object | Source of truth | Can system modify? | Notes |
|---|---|---|---|
| Employee master and employment history | Northgate `employee`, `employment` | Yes, via HR workflows only, effective-dated | Corrections add new effective rows |
| Raw punches | `time_log` | **Never edited**, append-only | Imports are deduplicated, not overwritten |
| Computed attendance | `attendance_day` | Recomputed by rules | Reproducible from punches + rules + approvals |
| Leave balance | `leave_ledger` | Append-only, balance is derived | Overrides are ledger entries with reason |
| Compensation | `employee_compensation` | Effective-dated inserts | Salary changes never overwrite |
| Statutory rates, tax tables, holidays | `country_pack` / `rule_version` | Platform publishes versions, tenant may not alter statutory rows | Tenants can add policy overrides |
| Payroll results | `payroll_run*`, `payroll_line` | Draft only, **immutable once locked** | Snapshot of inputs, rule versions |
| Payslips, bank files, BIR/SSS files | Generated from locked runs | Regenerable, never source | Stored in object storage with hash |
| Documents | Object storage + `document` record | Versioned, never overwritten | |
| User-uploaded import files | `inputs/` in the customer's import area | Never auto-overwritten | Imports produce new records |
| Audit log | `audit_log` | **Append-only, hash-chained** | Not editable by any role including Super Admin |
| Customer's accounting ledger | External | **No** | Northgate only exports journal files |

### 8.2 Global conventions (every table)
`id UUID v7 PK`, `tenant_id UUID NOT NULL` (RLS policy `tenant_id = current_setting('app.tenant_id')`), `created_at`, `updated_at`, `created_by`, `updated_by`, `deleted_at` (soft delete), `version int` (optimistic locking). Effective-dated tables add `effective_from date NOT NULL`, `effective_to date NULL` with an exclusion constraint preventing overlaps per entity. Money: `NUMERIC(18,4)` plus `currency CHAR(3) DEFAULT 'PHP'`. Timestamps `timestamptz` stored in UTC, business dates in `Asia/Manila`. Enum-like values are lookup tables or checked text, never magic numbers.

### 8.3 Data entities

**`employee`** (owner: HR Admin; updated on events)

| field | type | req | example | notes |
|---|---|---|---|---|
| employee_no | text | yes | `NG-000123` | Unique per tenant |
| company_id | uuid | yes | | FK `company` |
| first_name / middle_name / last_name | text | yes/no/yes | Juan / Santos / Dela Cruz | |
| birth_date | date | yes | 1990-05-14 | |
| sex | text | yes | `M` | Drives gender-specific leave eligibility, configurable |
| civil_status | text | no | `single` | |
| email_work / mobile | text | yes/no | | Unique work email per tenant |
| sss_no_enc, philhealth_no_enc, pagibig_no_enc, tin_enc | bytea | no | | Field-encrypted, masked in UI by default |
| status | text | yes | `active` | `pre_hire/active/on_leave/separated` |
| date_hired | date | yes | 2024-02-01 | |

**`employment`** (effective-dated)

| field | type | req | notes |
|---|---|---|---|
| employee_id | uuid | yes | |
| position_id, department_id, branch_id, cost_center_id, job_grade_id | uuid | yes | |
| manager_employee_id | uuid | no | Org chart source |
| employment_type | text | yes | `regular/probationary/project/casual/contractual` |
| pay_group_id | uuid | yes | |
| leave_policy_id / shift_id | uuid | yes | |
| effective_from / effective_to | date | yes/no | |
| event_type | text | yes | `hire/promotion/transfer/regularization/separation` |

**`employee_compensation`** (effective-dated; salary fields encrypted)

| field | type | req | example | notes |
|---|---|---|---|---|
| employee_id | uuid | yes | | |
| pay_basis | text | yes | `monthly` | `monthly/daily/hourly` |
| basic_rate_enc | bytea | yes | 30000.00 | Encrypted at field level |
| daily_rate_factor | int | yes | 261 | Days-per-year divisor, configurable (e.g., 261/313/314/365) |
| is_minimum_wage_earner | bool | yes | false | Tax-exemption rule input |
| tax_status_flags | jsonb | no | | Declared exemptions, per current BIR rules |
| bank_account_enc | bytea | no | | Encrypted |
| allowances | jsonb | no | `[{"component":"RICE","amount":1500}]` | |

**`time_log`** (append-only)

| field | type | req | example | notes |
|---|---|---|---|---|
| employee_id | uuid | yes | | |
| punched_at | timestamptz | yes | 2026-11-10T00:58:00Z | |
| direction | text | yes | `in` | `in/out` |
| source | text | yes | `web` | `web/device/import/api` |
| device_id / lat / lng / selfie_doc_id | | no | | Geofence and selfie evidence |
| source_hash | text | yes | | Dedupe key |

**`attendance_day`** (computed)

| field | type | notes |
|---|---|---|
| employee_id, work_date | | Unique pair |
| scheduled_minutes, worked_minutes, late_minutes, undertime_minutes | int | |
| ot_minutes_approved, nd_minutes | int | Night differential minutes (default window 22:00 to 06:00, configurable) |
| day_type | text | `ordinary/rest_day/regular_holiday/special_nonworking/special_working` |
| status | text | `present/absent/leave/holiday/restday` |
| rule_version_id | uuid | Which rules produced this |

**`leave_ledger`** (append-only)

| field | type | example | notes |
|---|---|---|---|
| employee_id, leave_type_id | | | |
| entry_type | text | `accrual/use/adjustment/carry_over/expiry/conversion/reversal` | |
| days | numeric(6,2) | -1.00 | Signed |
| ref_type / ref_id | | `leave_request` | |
| effective_date | date | | |
| reason | text | | Required for adjustment |

**`workflow_definition`** (versioned JSON)
```json
{
  "key": "leave_request",
  "version": 3,
  "steps": [
    {"id": "mgr", "approver": {"type": "direct_manager"}, "sla_hours": 48, "on_timeout": "escalate"},
    {"id": "hr", "approver": {"type": "role", "role": "hr_admin"},
     "condition": "request.days > 5"}
  ],
  "on_approve": "post_leave_ledger",
  "on_reject": "notify_requester"
}
```

**`payroll_run`** and **`payroll_line`**

| field | type | notes |
|---|---|---|
| payroll_run: pay_group_id, period_start, period_end, pay_date, status | | `draft/computed/reviewed/approved/locked/paid/posted` |
| payroll_run: country_pack_version, rule_snapshot jsonb, input_hash, prepared_by, approved_by, locked_at | | Snapshot for reproducibility |
| payroll_run_employee: run_id, employee_id, gross, total_deductions, net, status, error | numeric | `status` includes `excluded` with reason |
| payroll_line: run_employee_id, component_code, kind, amount, quantity, rate, formula_ref, rule_version_id | | `kind` = earning/deduction/employer_contribution/tax/adjustment |

**`audit_log`** (append-only, monthly partitions)
```json
{
  "id": "01JC...",
  "tenant_id": "…",
  "actor_user_id": "…",
  "actor_role": "payroll_officer",
  "action": "payroll_run.lock",
  "entity": "payroll_run",
  "entity_id": "…",
  "before": {"status": "approved"},
  "after": {"status": "locked"},
  "reason": null,
  "ip": "203.0.113.5",
  "request_id": "…",
  "occurred_at": "2026-11-10T09:00:00+08:00",
  "prev_hash": "…",
  "hash": "…"
}
```
Other entities (organization, identity, documents, shift, leave type/policy/balance, loans, pay components, rule sets, notifications, outbox, webhook) follow the table list in the architecture outline and the global conventions above. The builder produces the full DDL in Block 1 to Block 12 and records it in `docs/data-dictionary.md`.

### 8.4 Validation rules
- Employee no. unique per tenant. Work email unique per tenant. Birth date not in the future, at least 15 years before date hired (configurable).
- Government ID formats validated (SSS 10 digits, PhilHealth 12 digits, Pag-IBIG 12 digits, TIN 9 or 12 digits, validated against the current agency format at Block 11).
- No overlapping effective-dated rows for the same entity. Effective ranges are gap-free for `employment` and `employee_compensation` while status is active.
- Leave requests cannot overlap another approved request for the same employee. Half-day and hourly units follow the leave type.
- Punch dedupe by `source_hash`. Punches more than 24 hours in the future are rejected.
- Payroll: a run cannot be created for a period that overlaps a non-voided run in the same pay group. A run cannot be approved while any employee has an unresolved error. Net pay must be ≥ 0, otherwise the employee is flagged and deductions are applied by priority rule.
- Money rounding: compute at 4 decimals, round half-up to 2 decimals at the payslip line level, with the rounding rule recorded in the rule version.

### 8.5 Refresh and retention

| Data | Behavior | Retention (default, configurable per tenant and subject to counsel review) **[A6]** |
|---|---|---|
| Employee records | Effective-dated append | Life of employment + 5 years |
| Payroll runs, payslips | Immutable after lock | 10 years |
| Time logs and attendance | Append | 5 years |
| Audit log | Append, partitioned monthly | 7 years, tamper-evident |
| Documents | Versioned | Per document type |
| Notifications and outbox | Purge delivered after 90 days | 90 days |
| Soft-deleted rows | Hard-purge only via approved data-subject or retention job | Per policy |

---

## 9. Component specifications

Each component follows: purpose · inputs · outputs · behavior and rules · edge cases and failure handling · audit · acceptance.

### C1. Tenant & Config
- **Purpose:** isolate customers, hold settings, plan, features, branding, templates.
- **Inputs/outputs:** tenant profile, plan, seat limit, feature flags, Country Pack assignment, settings, custom field definitions.
- **Behavior:** the tenant context is set per request and per job and the DB session sets `app.tenant_id`. Seat usage is metered nightly and surfaced to the Super Admin. Exceeding the seat limit blocks creating new active employees with a clear message and does not block payroll for existing ones.
- **Failure:** a missing tenant context aborts the request (HTTP 403) and writes a security audit event.
- **Audit:** every config change. **Acceptance:** AC-01, AC-02, AC-05.

### C2. Identity & Access
- **Behavior:** login, MFA (TOTP + recovery codes), password policy per tenant, session/device list, revoke-all, lockout after 5 failed attempts for 15 minutes, invitation and activation flow, RBAC evaluation with scopes and field-level masks. An `AuthProvider` interface allows later OIDC/SAML.
- **Edge cases:** user with multiple roles takes the union, but a deny on a field mask wins. Role change takes effect on the next token refresh at most 15 minutes later and immediately for revoke.
- **Failure:** IdP-independent, so no external dependency in Release 1. A Redis outage falls back to DB-backed sessions with stricter rate limits.
- **Audit:** logins, failures, MFA changes, role grants, permission denials on sensitive fields. **Acceptance:** AC-03 to AC-09.

### C3. Audit Log & Access Log
- **Behavior:** a write-ahead hook on every mutating service call on sensitive entities, plus read-logging for salary, ID, and bank fields. Hash chain per tenant per month: `hash = SHA256(prev_hash || canonical_json(entry))`. A nightly verification job recomputes chains and alerts on mismatch.
- **Failure:** if the audit write fails, the business transaction fails (audit and change commit together).
- **Acceptance:** AC-04, AC-28.

### C4. Workflow & Approvals Engine
- **Inputs:** workflow definitions (JSON, versioned), a request entity reference. **Outputs:** instance state, step actions, events (`WorkflowApproved`, `WorkflowRejected`, `WorkflowEscalated`).
- **Behavior:** state machine `pending → in_progress → approved | rejected | cancelled | expired`. Approver resolution: direct manager, N-level manager, role, department head, specific user, and delegate or substitute (date-ranged). Conditions use the Rules expression language (Section 9, C6). Parallel and sequential steps. SLA timers from the scheduler send reminders and then escalate. A requester cannot approve their own request. An approver unreachable for more than SLA escalates to the next level, then to HR Admin.
- **Edge cases:** the approver's employment ended mid-flow → auto-reassign to their manager. The definition changes mid-flight → in-flight instances keep their pinned version.
- **Audit:** every transition is immutable (`workflow_action` rows). **Acceptance:** AC-10 to AC-12.

### C5. Notification Service
- **Behavior:** transactional outbox written in the same DB transaction as the business change, a worker delivers with exponential retry (max 8 attempts) then dead-letters. Channels: in-app, email, push (web), SMS. Templates with variables, per-tenant branding, user preferences, quiet hours, digest batching. Provider adapters for SMTP/email API and SMS gateway.
- **Failure:** provider outage → retries and alert at DLQ > 100. **Never blocks** the business transaction.
- **Acceptance:** AC-13, AC-14.

### C6. Rules Engine & Country Pack
- **Purpose:** hold all variable business and statutory rules as versioned, effective-dated data.
- **Rule types:** leave accrual, attendance rules, overtime and premium multipliers, night differential, holiday pay, contribution tables, tax tables, rounding.
- **Expression language:** a small, sandboxed, side-effect-free expression language (arithmetic, comparisons, `min/max/round/lookup(table, key)`, variable references from a declared variable set). No loops, no I/O, execution time and node limits.
- **Versioning:** `rule_version` has `effective_from`, status `draft/published/retired`. Publishing requires a second-person approval. A computation stores the `rule_version_id` it used. Past computations are never silently recomputed with newer rules.
- **Country Pack `PH-v1`** (seeded as data, see Section 9.1).
- **Failure:** an expression error fails only the affected employee's computation and the error is recorded in the exception queue. **Acceptance:** AC-18, AC-19.

### 9.1 Philippine Country Pack v1 contents

**All rates, brackets, and ceilings below are data, loaded at Block 11 from the current official issuances (BIR, SSS, PhilHealth, Pag-IBIG, DOLE wage orders), cited in the rule version's `source_ref`, and verified by the payroll SME. No numeric rate is hardcoded and none appears in this BRS on purpose [A7].**

| Area | Content | Rule notes |
|---|---|---|
| SSS | Contribution schedule (monthly salary credit brackets, employee/employer/EC shares) | Applied per payroll period per employer policy (e.g., monthly or split), configurable |
| PhilHealth | Premium rate, income floor and ceiling, employee/employer split | |
| Pag-IBIG (HDMF) | Employee/employer rates and maximum fund salary | |
| BIR withholding tax | TRAIN-era annual graduated schedule, with semi-monthly/monthly withholding computation and year-end annualization | Minimum wage earners exempt, taxable-income base excludes mandatory contributions and exempt benefits |
| 13th month pay | 1/12 of basic salary earned in the calendar year (PD 851), pro-rated for partial service | Paid on or before Dec 24, tax-exemption ceiling for 13th month and other benefits is a parameter |
| Regular holiday pay | Unworked: paid (covered employees). Worked: premium multiple of daily rate. Premiums for rest day or overtime on holidays | Configurable multipliers, defaults per DOLE guidelines |
| Special non-working day | Worked: premium rate, unworked: no work, no pay unless policy says otherwise | |
| Special working day | Ordinary day treatment | |
| Overtime | Premiums for ordinary days, rest days, and holidays | |
| Night differential | Additional premium for the night window (default 22:00 to 06:00) | |
| Daily/hourly rate derivation | Divisor from `daily_rate_factor` | Tenants choose 261, 313, 314, or 365 per policy |
| Statutory leaves | Service Incentive Leave, maternity (RA 11210), paternity (RA 8187), solo parent (RA 8972 as amended), VAWC (RA 9262), special leave for women (RA 9710) | Entitlements as data with eligibility criteria and documentation requirement flags |
| Holidays | Annual national holiday proclamations (regular, special non-working, special working) | Published as a Country Pack update each year, tenants add local holidays |
| Government outputs | BIR 2316, monthly withholding remittance data (1601-C), annual alphalist data (1604-C), SSS, PhilHealth, and Pag-IBIG remittance files | File layouts follow each agency's current specification at build time |

### C7. Core HR & Documents
- **Behavior:** employee CRUD, employment events, org structure and org chart, positions and headcount, custom fields, bulk import (CSV/XLSX with a validation report and dry-run), employee ID generation, document upload with virus scan, versioning, encryption, expiry alerts, and signed URLs (5-minute expiry). Employee self-service profile changes are routed through the workflow engine.
- **Edge cases:** duplicate detection on name + birth date + government ID. A back-dated change creates effective-dated rows, and re-triggers recomputation of affected attendance days only (not locked payroll).
- **Failure:** a failed import row does not abort the file and is listed in the import report. **Acceptance:** AC-15, AC-16.

### C8. Leave
- **Behavior:** leave types, policies by tenure/status/sex, accrual by schedule (monthly, anniversary, front-loaded), carry-over and expiry, request and approval through the workflow, half-day and hourly leave, conversion to cash, team calendar. Balance = `SUM(leave_ledger.days)` as of date. Accrual and expiry jobs are idempotent (keyed by employee, leave type, and period).
- **Edge cases:** a request spanning a holiday or rest day counts working days only per policy. Cancelling approved leave writes a `reversal` entry. A retroactive hire date change recomputes accruals via adjustment entries.
- **Acceptance:** AC-17, AC-18, AC-19.

### C9. Time & Attendance
- **Behavior:** web clock-in/out with optional geofence, IP allow-list, and selfie capture. Device and CSV imports via adapters with dedupe. Shift scheduling (fixed, rotating, flexible). Daily computation of worked, late, undertime, OT, and ND minutes from raw punches, schedule, approvals, and holiday calendar. Correction requests through the workflow. Real-time dashboard for HR and managers.
- **Edge cases:** missing out-punch → flagged `incomplete`, requires correction. Shifts crossing midnight attribute to the shift start date. Punch from a geofence miss → recorded with a `flag`, policy decides reject or flag.
- **Acceptance:** AC-20, AC-21.

### C10. Payroll Engine
- **Pipeline:** collect inputs → compute gross → deductions → contributions → tax → net → validate → lock → post.
- **Inputs:** approved attendance, approved OT, leave, compensation, allowances, loans, adjustments, one-off earnings/deductions, the tenant's pay group schedule, and rule versions effective for the period.
- **Components:** pay components defined as formulas over a declared variable set, evaluated in the sandbox. Loans create amortization schedules and deduct per run. Retro adjustments are computed as differences by period and carried into the current run.
- **States:** `draft → computed → reviewed → approved → locked → paid → posted`, plus `voided` (before lock only, with reason). Locked is immutable.
- **Execution:** jobs partitioned by employee batch, each batch is idempotent (keyed by run, employee, input hash). A crash resumes from unfinished batches. Concurrent runs for the same pay group are blocked.
- **Parallel-run mode:** import the customer's current payroll results (CSV) per employee, compute Northgate results in the same period, produce a variance report by component with tolerance (default ± PHP 1.00 per line), and track convergence over cycles.
- **Outputs:** payslips (PDF, encrypted at rest, released to employees on the pay date), bank files (configurable per-bank layout), payroll register, journal entries, remittance and BIR data (Section 12).
- **Final pay:** pro-rated salary, 13th month, unused leave conversion per policy, loan balances, tax annualization.
- **Edge cases:** mid-period hire or separation proration, unpaid leave, negative net pay, employee with multiple employments, zero-hour period, change in tax status mid-year.
- **Audit:** every state change, every recompute, every exclusion with reason. **Acceptance:** AC-20 to AC-27.

### C11. Reporting & Dashboards
- **Behavior:** standard reports (headcount, turnover, attendance, leave, payroll register, statutory summaries), a semantic layer over the read replica with row/field security enforced in the query layer, saved and scheduled reports, CSV/XLSX/PDF export via background jobs, HR, manager, and executive dashboards.
- **Acceptance:** AC-29.

### C12. ESS/MSS
- **Behavior:** personal dashboard, request center, payslip download (after pay date), approval inbox, team view, announcements, directory (limited fields), PWA install, notification center.
- **Acceptance:** AC-30.

### C13. Integration Layer
- **Behavior:** public REST API with versioning (`/v1`), OAuth2 client credentials / API keys with scopes, outbound webhooks (HMAC-signed, retries, delivery log), biometric/CSV import adapters, accounting journal export (CSV, configurable chart-of-accounts mapping).
- **Acceptance:** AC-31.

---

## 10. AI role and prompt specifications
AI is not required for Release 1 of this system. AI features (HR chatbot, resume screening, attrition prediction) are deferred to Section 20. No payroll or compliance computation may ever be delegated to an AI model.

---

## 11. Integrations

| System | Direction | Data exchanged | Frequency | Phase | Notes |
|---|---|---|---|---|---|
| Biometric devices / CSV | In | Raw punches | Scheduled import or push | R1 | Adapter per device format, dedupe by `source_hash`, manual CSV import is the fallback |
| Email provider (SMTP/API) | Out | Transactional email | Real time | R1 | `EmailAdapter`, provider is replaceable |
| SMS gateway (PH provider) | Out | OTP/alerts | Real time | R1 | `SmsAdapter`, optional per tenant |
| Banks | Out (file) | Payroll credit file | Per pay run | R1 | Per-bank file layout templates, uploaded by the customer, no API |
| Accounting (any, e.g., Odoo, QuickBooks) | Out (file) | Journal entries | Per pay run | R1 | CSV export, direct API deferred |
| BIR / SSS / PhilHealth / Pag-IBIG | Out (file) | Remittance and tax data | Monthly/annual | R1 | File generation only, customer files manually |
| Public REST API / webhooks | In/Out | Employees, attendance, approvals | On demand | R1 (basic) | Scoped OAuth clients, signed webhooks |
| Microsoft 365 / Google calendar | Out | Leave calendar | | Deferred | Phase 2 |
| SSO/SAML/OIDC | In | Identity | | Deferred | Behind `AuthProvider` |

---

## 12. Reporting, dashboards, and outputs

| Output | Audience | Format | Frequency | Source data | Purpose |
|---|---|---|---|---|---|
| Payslip | Employee | PDF | Per run | Locked run | Pay transparency |
| Payroll register | Payroll, Finance | XLSX/PDF | Per run | Locked run | Review and audit |
| Bank file | Payroll | Per-bank CSV/TXT | Per run | Locked run | Disbursement |
| Journal entry file | Finance | CSV | Per run | Locked run | Accounting posting |
| Variance report | Payroll Approver | In-app/XLSX | Per run | Draft vs. previous | Review |
| Parallel-run comparison | Payroll, Owner | XLSX | Per run in parallel mode | Both payrolls | Go-live confidence |
| Statutory remittance files (SSS, PhilHealth, Pag-IBIG) | Payroll | Agency layouts | Monthly | Locked runs | Remittance |
| BIR 1601-C data, 1604-C alphalist, 2316 | Payroll, Employee | Per BIR spec / PDF | Monthly / annual | Locked runs | Tax compliance |
| Headcount, turnover, tenure | HR, Executive | Dashboard/XLSX | Live | Core HR | Workforce insight |
| Attendance and leave summary | HR, Manager | Dashboard/XLSX | Live | Attendance, leave | Operations |
| Audit extract | Auditor | CSV | On demand | Audit log | Review |

Dashboard definitions: metric names live in the semantic layer (`headcount`, `active_employees`, `attrition_rate`, `avg_tenure`, `absenteeism_rate`, `leave_utilization`, `payroll_cost_by_department`), with filters company, branch, department, period. Data refreshes on read from the replica, and results are cached up to 5 minutes. Metrics must carry a definition string shown in the UI.

---

## 13. Controls, auditability, and exception handling (mandatory: money, approvals, regulated data)

### 13.1 Controls
- RBAC with scopes and field-level masks, and separation of duties (preparer ≠ approver, requester ≠ approver).
- Mandatory MFA for privileged roles.
- Locked pay runs immutable, enforced by DB trigger and application rule.
- Rule publication requires a second-person approval.
- Variance thresholds on payroll review.
- Duplicate detection (employees, punches, payments).
- Break-glass access is time-boxed, ticketed, and visible to the tenant.
- Reads of salary, ID, and bank fields are logged.
- Exports are logged and watermarked with requester and timestamp.
- Rate limits and anomaly alerts for bulk exports.

### 13.2 Audit log schema
See Section 8.3 (`audit_log`). Required fields: `actor_user_id`, `actor_role`, `action`, `entity`, `entity_id`, `before`, `after`, `reason`, `ip`, `request_id`, `occurred_at`, `prev_hash`, `hash`.

### 13.3 Exception handling

| Exception | Detection | System response | Owner | Resolution path |
|---|---|---|---|---|
| Missing out-punch | Daily compute | `incomplete` day, notify employee/manager | Employee → HR | Correction workflow |
| Duplicate punch | `source_hash` | Ignore duplicate, log | System | None |
| Insufficient leave balance | Request validation | Block or allow negative per policy | Employee | Choose another type or unpaid |
| Approver unavailable | SLA timer | Reminder → escalate | Workflow | Next approver or HR |
| Payroll computation error for employee | Sandbox error or validation | Employee to exception queue, run continues | Payroll Officer | Fix input and recompute, or exclude with reason |
| Negative net pay | Validation | Flag, apply deduction priority, require review | Payroll Officer | Adjust deductions or defer loan |
| Statutory table missing for period | Rule lookup | Block run start with clear error | Platform | Publish rule version |
| Variance above threshold | Review step | Require explanation before approval | Payroll Approver | Accept with comment or fix |
| Locked run needs correction | User request | Reject edit, offer adjustment in next run | Payroll Officer | Adjustment line |
| Notification provider failure | Delivery attempt | Retry, DLQ, alert | Platform | Replay from DLQ |
| Import file invalid rows | Import validation | Partial import with report | HR | Fix and re-import failed rows |
| Audit chain mismatch | Nightly verify | P1 alert | Platform security | Investigate, preserve evidence |
| Cross-tenant access attempt | RLS/app guard | Deny, security audit event, alert | Platform security | Investigate |
| Conflicting source data (two employments overlap) | Constraint | Reject write | HR | Correct effective dates |

---

## 14. Acceptance criteria and test cases

| ID | Acceptance criterion | Test method | Pass condition |
|---|---|---|---|
| AC-01 | Tenant isolation, app layer | Automated: user of tenant A requests tenant B IDs | 404/403 for 100% of endpoints (generated from the OpenAPI spec) |
| AC-02 | Tenant isolation, DB layer | Run queries as tenant A role with missing filter | Zero rows from tenant B (RLS) |
| AC-03 | Field-level encryption | Inspect DB for SSS/TIN/bank/salary columns | Ciphertext only, no plaintext in DB, logs, or backups |
| AC-04 | Sensitive reads logged | View salary and IDs as different roles | One access-log row per read, with actor and reason |
| AC-05 | Seat limit enforced | Add employee beyond the limit | Blocked with message, existing payroll unaffected |
| AC-06 | MFA required for privileged roles | Log in as HR Admin without MFA | Access denied until MFA enrolled |
| AC-07 | Lockout | 5 failed logins | Locked 15 min, audit event |
| AC-08 | Token and session security | Reuse revoked refresh token | Rejected, all family sessions revoked |
| AC-09 | Permission limits | Manager requests another team's data | Denied |
| AC-10 | Workflow routing | Leave of 6 days with a conditional HR step | Routes manager then HR, history immutable |
| AC-11 | Delegation/escalation | Manager absent, SLA exceeded | Escalates per definition, logged |
| AC-12 | No self-approval | Requester is also approver | Step skipped to the next approver |
| AC-13 | Outbox delivery | Approve leave, provider down 10 min | Notification delivered after recovery, business change unaffected |
| AC-14 | User preferences | Quiet hours set | Non-urgent notification deferred |
| AC-15 | Employee import | 500-row file with 10 bad rows | 490 imported, report lists 10 reasons |
| AC-16 | Effective dating | Back-dated promotion | New row, no overlap, attendance recomputed, locked payroll untouched |
| AC-17 | Ledger balance | Accrue, use, cancel, expire | Balance equals ledger sum and every entry has a reference |
| AC-18 | Rule change without deploy | Publish a new contribution table version effective next period | Next run uses it and prior runs unchanged |
| AC-19 | Rule version stored | Open any payroll line | Shows `rule_version_id` and formula |
| AC-20 | Daily computation | Golden punches dataset | Worked/late/UT/OT/ND minutes match expected |
| AC-21 | Holiday/rest-day typing | Punch on regular holiday | `day_type` correct from calendar |
| AC-22 | Payroll gross-to-net | Golden employees (≥ 30 cases from payroll SME) | Match to the centavo |
| AC-23 | Statutory contributions | Golden cases across salary brackets | Match the SME's tables |
| AC-24 | Withholding tax and annualization | Golden cases incl. mid-year hire, MWE, final pay | Match the SME |
| AC-25 | Locked run immutable | Attempt API, SQL update, and UI edit | All rejected, audit event |
| AC-26 | Separation of duties | Preparer tries to approve own run | Denied |
| AC-27 | Parallel run | Import customer payroll | Variance report lists differences by component |
| AC-28 | Audit chain | Tamper with one audit row in `stg` | Nightly verify flags it |
| AC-29 | Report security | Manager runs a report with salary field | Field masked or denied |
| AC-30 | ESS/MSS | Employee files leave, manager approves, views payslip | Complete without HR, on mobile viewport |
| AC-31 | API and webhooks | Create employee via API with scoped key, webhook fires | Signed delivery, retries on 500 |
| AC-32 | Backup/restore | Restore into `stg` | Passes the RPO/RTO check and recompute check |
| AC-33 | Performance | 500-employee payroll computation, 100 concurrent users | Payroll ≤ 10 min, p95 API ≤ 800 ms |
| AC-34 | Accessibility | Keyboard and screen-reader pass on core flows | WCAG 2.1 AA for ESS and approvals |

| Test case | Scenario | Input | Expected result |
|---|---|---|---|
| TC-01 | Regular holiday, worked, ordinary day | Daily rate 1,000, 8 hrs | Holiday-worked premium multiple applied per Country Pack default (verify with SME) |
| TC-02 | Regular holiday, unworked | Daily-paid, covered | Paid at daily rate |
| TC-03 | Overtime ordinary day | Hourly rate 125, 2 hrs | 125 × OT multiplier × 2 per pack |
| TC-04 | Night differential | 2 hrs inside the window | 2 × hourly × ND premium |
| TC-05 | Missing data | Employee without compensation | Exception queue, run continues |
| TC-06 | Duplicate punches | Same punch imported twice | One stored |
| TC-07 | Invalid input | Bad CSV header | Import rejected with a clear error |
| TC-08 | Mid-period separation | Resigns on the 20th | Prorated pay, final pay, tax annualized |
| TC-09 | Loan deduction | Loan with 6 equal installments | Deduct per run, balance reaches zero |
| TC-10 | Retro pay | Raise back-dated 1 period | Difference line in the next run |
| TC-11 | Permission limit | HR Admin without salary grant | Salary masked |
| TC-12 | Locked run correction | Wrong allowance found after lock | Adjustment in next run, original unchanged |
| TC-13 | Integration failure | Bank file template invalid | Generation fails with clear error, run state unchanged |
| TC-14 | Rule gap | Period with no published contribution table | Run blocked |
| TC-15 | 13th month | Employee hired mid-year | Pro-rated 1/12 of basic earned |

TC expected values for TC-01 to TC-04, TC-08, TC-10, and TC-15 come from the payroll SME's golden dataset at Block 11, committed to `/tests/golden/ph/`, and are never derived from the code under test.

---

## 15. Build plan

Blocks run one at a time. Each block ends with its done-check, then the builder waits.

| Block | What gets built | Who runs it | Output | Done when… |
|---|---|---|---|---|
| **0** | Confirm environment, tech stack **[A3]**, access, roles, owner, scope, assumptions [A1-A7], SME availability, repo and cloud accounts, NPC/DPO owner | Product owner + Claude Code | `decisions.md` updated, assumptions confirmed or changed | Owner signs off on the assumption list |
| **1** | Monorepo, CI/CD, Docker Compose, Terraform skeleton (Azure ref), adapters scaffolding, lint rules (no provider SDK outside adapters), `docs/` | Claude Code | Running skeleton, green pipeline | `docker compose up` runs api/worker/scheduler and CI passes |
| **2** | Tenant, Identity, RBAC, MFA, sessions, RLS, seat metering | Claude Code | AC-01 to AC-09 passing | Those tests green |
| **3** | Audit log (hash chain), access log, job scheduler, outbox | Claude Code | AC-04, AC-28 | Tests green |
| **4** | Workflow engine | Claude Code | AC-10 to AC-12 | Tests green |
| **5** | Notification service and adapters | Claude Code | AC-13, AC-14 | Tests green |
| **6** | Org structure, Core HR, documents, import | Claude Code | AC-15, AC-16 | Tests green |
| **7** | Rules engine, expression sandbox, Country Pack framework | Claude Code + payroll SME | AC-18, AC-19 | Tests green |
| **8** | Leave | Claude Code | AC-17 | Tests green |
| **9** | Time & attendance | Claude Code | AC-20, AC-21 | Tests green |
| **10** | Payroll engine core (states, pipeline, locking, adjustments, loans) | Claude Code | AC-25, AC-26 | Tests green |
| **11** | PH Country Pack v1 data and golden datasets | Payroll SME + Claude Code | AC-22 to AC-24 | Golden suite matches to the centavo |
| **12** | Payslips, bank files, JE export, remittance and BIR outputs, parallel-run mode | Claude Code + SME | AC-27 | Outputs validated against agency layouts |
| **13** | Reporting, dashboards, ESS/MSS, integration API/webhooks | Claude Code | AC-29 to AC-31, AC-34 | Tests green |
| **14** | Hardening: security review of auth, pen test, backup/restore and DR drill, load test, privacy docs | Owner + Claude Code + external | AC-32, AC-33 | Findings closed, DR drill passed |
| **15** | Pilot tenant, parallel run for 2 to 3 cycles, go-live | Owner | Signed pilot report | Variance within tolerance for consecutive cycles |

**Addendum blocks.** KPI scorecards (D304) are built as Blocks K0–K5 in `brs/BRS-addendum-kpi.md` §9, with acceptance criteria AC-K01 to AC-K12.

### 15.1 Cut order (if time runs short)
1. Rich dashboards (keep standard reports)
2. Hourly leave and cash conversion
3. Selfie and geofence checks
4. Webhooks (keep the REST API)
5. PWA push and SMS notifications (keep in-app and email)

### 15.2 Never cut
Tenant isolation and RLS, audit log and hash chain, field-level encryption, immutable locked runs, separation of duties, the rules engine with effective dating, golden-dataset payroll tests, parallel-run mode, auth security review, and backup/restore drill.

---

## 16. Setup details and implementation prompts

### 16.1 Repository layout
```
northgate-hris/
├── apps/{web,api,worker}
├── modules/{core-hr,leave,time-attendance,payroll,reporting}
├── platform/{identity,workflow,rules,notifications,audit,documents,scheduler,tenant,integration}
│   └── adapters/{storage,secrets,kms,email,sms}/<provider>
├── packages/{types,ui,validation,sdk}
├── infra/{terraform/{azure,aws,modules},docker,ci}
├── tests/{unit,integration,e2e,golden/ph}
└── docs/{adr,openapi,data-dictionary.md}
```

### 16.2 Environment configuration
`DATABASE_URL`, `REDIS_URL`, `STORAGE_PROVIDER=azure|s3` (`s3` = any S3-compatible endpoint), `SECRETS_PROVIDER`, `KMS_PROVIDER`, `EMAIL_PROVIDER`, `SMS_PROVIDER`, `APP_BASE_URL`, `OTEL_EXPORTER_OTLP_ENDPOINT`. Secrets are never committed and are loaded through `SecretsAdapter`. Local development uses SeaweedFS (S3 API) and Mailpit in Docker Compose (see D18; MinIO no longer publishes pullable images).

### 16.3 Implementation prompts (copy-paste for Claude Code)

**Prompt: Block start**
```
Start Block N from brs/BRS-northgate-hris.md Section 15. Read the Block's component specs
(Section 9), the data entities (Section 8), and the acceptance criteria listed for the Block
(Section 14). Write tests first for the listed AC IDs. Implement. Run the full test suite.
Report: what was built, AC results, deviations from the BRS, new assumptions. Then wait.
Do not start the next Block.
```

**Prompt: Schema work**
```
Create the migration for <entities>. Apply the global conventions in Section 8.2: tenant_id,
RLS policy, audit columns, soft delete, version, effective-dating with an exclusion constraint
where applicable, NUMERIC(18,4) for money, encrypted columns for sensitive fields. Add an RLS
test proving tenant A cannot read tenant B. Update docs/data-dictionary.md.
```

**Prompt: Payroll rule implementation**
```
Implement <rule> as data in the PH Country Pack, not code. Cite the official issuance in
source_ref. Do not use any rate from memory: stop and ask the payroll SME for the current
table or the source document. Add golden test cases from /tests/golden/ph/ that you did not
write yourself. If a golden case disagrees with the code, the golden case wins and you
surface the discrepancy.
```

### 16.4 Handover deliverables
As-built architecture diagram, environment inventory and IaC, runbook (deploy, rollback, restore, rotate keys, onboard a tenant, publish a Country Pack version), data dictionary, OpenAPI spec, security review report, DR drill report, privacy documentation set, and a knowledge-transfer session for the support team.

---

## 17. Decision log

| Decision | Reason | Trade-off | Revisit trigger |
|---|---|---|---|
| D1. Build auth, workflow, notifications, and reporting in-house | Owner requirement to fully build, one deployable, fewer vendor dependencies | More security and maintenance burden than Keycloak/Camunda/Metabase | First security review finding that is hard to fix, or enterprise customers demanding SSO (add via `AuthProvider`) |
| D2. Modular monolith | 500 employees at launch, small team, simpler operations | Cannot scale modules independently | Sustained load that a single deployable can't serve, or a module needing a separate release cycle |
| D3. Cloud-agnostic with Azure reference | Owner requirement, Philippine enterprise buyers often use Microsoft 365 | Lowest-common-denominator services, extra adapter code | A customer mandates a specific cloud or an in-country region |
| D4. Shared schema + `tenant_id` + RLS | Cheapest to operate for 50 tenants | Noisy-neighbor and blast-radius risk | A customer requires physical isolation, or a tenant exceeds 5,000 employees |
| D5. PostgreSQL as the only system of record | Transactions for payroll, RLS, JSONB | Vendor-neutral but scaling is vertical first | Reporting load impacts payroll beyond the replica's capacity |
| D6. Statutory rates as data, never code | Rates change often | Needs SME curation and a rule-publishing process | None, permanent principle |
| D7. Ledger-based leave, append-only punches, snapshot-based payroll | Reproducibility and audit | Heavier storage and recompute logic | None |
| D8. Locked runs immutable, corrections as adjustments | Legal and audit integrity | Corrections appear one period later | None |
| D9. File outputs for banks, accounting, and agencies in Release 1 | Faster, avoids per-bank and per-agency API dependencies | Customer uploads manually | Customer demand for direct integrations |
| D10. React + NestJS + PostgreSQL + Redis stack **[A3]** | Matches the earlier recommendation, language is not a constraint for Claude Code | Team must be fluent in TypeScript for review | Block 0 stack confirmation |
| D11. PWA instead of native mobile | One codebase, lower cost | Limited background and device APIs | Customer requirement for native biometrics |
| D12. Singapore region as the reference location **[A4]** | No in-country hyperscaler region assumed | Cross-border transfer obligations under RA 10173 | A customer requiring in-country hosting |
| D13. Manual invoicing, seat metering only | Smallest viable commercial layer | Not self-serve | After the first 10 paying tenants |
| D14. No AI in Release 1 | Payroll and compliance need deterministic logic | Fewer differentiators at launch | After payroll accuracy is proven |

---

## 18. Rollout and change management
- **Pilot:** 1 friendly tenant, ~100 to 200 employees, HR/payroll team of 2 to 4, onboarded by the product owner.
- **Migration:** employee import templates (CSV/XLSX) and a data-cleaning checklist, opening leave balances loaded as ledger `adjustment` entries with reason "opening balance", year-to-date payroll totals loaded for tax annualization.
- **Parallel run:** 2 to 3 consecutive cycles, go-live only after variances are explained and within tolerance (Section 14, AC-27).
- **Training:** 2 sessions for HR/Payroll, 1 for managers, a short video and a guide for employees.
- **Support:** named support owner, email/chat, P1/P2 SLAs per Section 7.4.
- **Go-live criteria:** AC-01 to AC-34 pass (except cut items agreed in writing), security review closed, DR drill passed, DPO sign-off, pilot parallel-run converged.
- **Rollback:** the customer keeps their previous payroll process available until two clean live cycles. Database rollback uses PITR and expand/contract migrations, so application rollback never requires a schema rollback.

---

## 19. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|
| Payroll or tax computation errors | Medium | Critical | Payroll SME, golden datasets, parallel run, immutable locks, variance review | Product owner |
| Statutory rule changes missed | High | High | Country Pack change process, monitor issuances, effective-dated updates, tenant notice | Payroll SME |
| Custom auth vulnerability | Medium | Critical | Security review, pen test, standard libraries, MFA, abstraction for swap | Tech lead |
| Cross-tenant data leak | Low | Critical | App guards plus RLS, automated tests per endpoint, alerts | Tech lead |
| Data privacy breach / NPC non-compliance | Medium | High | Field encryption, DPO, breach runbook, PIA, access logging | DPO |
| Scope creep (multi-year product) | High | High | Phased blocks, cut order, Non-goals | Product owner |
| Consistency drift across Claude Code sessions | Medium | Medium | `CLAUDE.md`, ADRs, per-block tests first, `progress.md` | Tech lead |
| Single cloud provider's service lock-in creeping in | Medium | Medium | Adapter rule and CI lint | Tech lead |
| Adoption / bad migrated data | Medium | Medium | Import dry-run, cleaning checklist, pilot | Customer success |
| Performance at month-end peaks | Low | Medium | Queue-based jobs, replica for reports, load test | Tech lead |
| Key-person dependency on SME | Medium | High | Documented rules with `source_ref`, second reviewer | Product owner |

---

## 20. Out of scope and future work
- **Phase 2:** onboarding/offboarding checklists, compensation and benefits, expense claims, SSO/SAML, calendar integrations.
- **Phase 3:** recruitment/ATS, performance (beyond the KPI scorecards pulled forward in `brs/BRS-addendum-kpi.md`, D304), learning and development.
- **Phase 4:** talent and succession, employee relations, engagement, advanced analytics, AI assistant and screening, additional country packs, direct bank/agency/accounting integrations, native mobile.

**Scales without restructuring:** more tenants (shared schema), more modules (new modules behind events), more countries (new Country Packs), more clouds (new adapters).

**Would force re-architecture:** physical tenant isolation demands, in-country regulated hosting with strict residency, direct real-time bank/agency posting, very large employers (tens of thousands of employees per tenant), real-time device streaming at scale, and native mobile offline-first needs.

---

## Appendix: Assumptions to red-line

| # | Assumption | Default | Confirm at |
|---|---|---|---|
| A1 | Azure is the reference deployment | Azure, AWS second | Block 0 |
| A2 | 500 employees = total across the first tenants | Yes | Block 0 |
| A3 | Stack: React, NestJS, PostgreSQL, Redis, TypeScript | Yes | Block 0 |
| A4 | Singapore region with cross-border safeguards | Yes | Block 0, DPO |
| A5 | Cloud costs quoted from the provider calculator, not hardcoded | Yes | Block 0 |
| A6 | Retention defaults, to be reviewed by counsel | Per Section 8.5 | Block 14 |
| A7 | All statutory numbers sourced and verified at Block 11, none in this BRS | Yes | Block 11 |
| A8 | Payroll SME, labor-law reviewer, DPO: **deferred, not assigned yet**. Build proceeds with fake data. Country Pack rules stay "unverified" and no production use until an SME verifies them | Deferred | Before Block 11 |
| A9 | Build window is not fixed, Release 1 is sequenced by blocks | Yes | Block 0 |
