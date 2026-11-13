# Record of processing (draft)

DRAFT, 2026-11-12, not reviewed by a DPO. Derived from `docs/data-dictionary.md`, the code and the BRS. The customer (employer) is the controller; Northgate processes on its behalf. Retention values are the BRS defaults (section 8.5, assumption A6, "configurable per tenant, subject to counsel review"): **no retention job exists yet**, so these are targets, not behaviour.

| # | Data | Examples | Whose | Purpose | Basis (for the customer to confirm) | Where it sits | Who can see it | Protection | Default retention (target) |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Identity and contact | name, birth date, sex, work e-mail, employee number | Employees | Employment administration | Employment contract | `employee` | HR by role and scope; the person (own record) | Row-level security; role and field rules | Employment plus 5 years |
| 2 | Government numbers | SSS, PhilHealth, Pag-IBIG, TIN | Employees | Statutory contributions and tax | Legal obligation | `employee` (`*_enc`, with keyed blind index for duplicate detection) | Only roles with the field right, each read logged with a reason | AES-256-GCM per-company key; access log | Employment plus 5 years |
| 3 | Compensation | pay basis, basic rate, allowances, bank account | Employees | Payroll | Employment contract | `employee_compensation` (`basic_rate_enc`, `bank_account_enc`) | Payroll roles; the person for their own payslip | Same | Payroll runs 10 years; compensation with the employee record |
| 4 | Payroll results | gross, deductions, net, payslips, bank files, remittance and tax files | Employees | Payroll, statutory reporting | Legal obligation | `payroll_run` tables, `payroll_output` (encrypted objects) | Payroll roles; the person (own payslip) | Locked runs immutable; outputs encrypted; hash checked | 10 years |
| 5 | Time and attendance | punches, schedules, overtime, leave | Employees | Pay, compliance | Employment contract, legal obligation | attendance and leave tables | HR, managers (team scope), the person | Row-level security; scope rules | 5 years |
| 6 | Documents | contracts, IDs scanned, certificates | Employees | HR records | Contract, legal obligation | Object storage (encrypted) with `document` metadata | HR with the right; the person where allowed | Encrypted, virus scanned, versioned, hash recorded | Per document type (not set) |
| 7 | Sign-in data | e-mail, password hash (Argon2id), MFA secret (encrypted), recovery codes (hashed), sessions, IP and device of sign-ins | Users (employees, staff) | Security | Legitimate interest and contract | `app_user`, `auth_session`, `refresh_token`, `security_event` | The person; platform security; no one sees secrets | Hashing; encryption; revocable sessions | Security events: see audit |
| 8 | Audit and access logs | who did what and when; who read which sensitive fields and why | Users and subjects | Accountability, security | Legal obligation, legitimate interest | `audit_log` (chained), `access_log` | Owner and audit roles; platform security | Append-only, tamper-evident; **no values of sensitive fields** (guard in code) | Audit 7 years |
| 9 | Notifications and outbox | in-app notices, queued messages | Users | Operations | Contract | `notification`, `outbox` | The person | Ids and non-sensitive text only | 90 days after delivery |
| 10 | Reports and exports | saved reports, CSV/PDF exports | Employees (as rows) | Reporting | Customer's purposes | `report_export` (encrypted objects) | The owner of the export | Encrypted, row and field security applied before output | Not set |
| 11 | Integration | API clients, webhooks (signing secrets encrypted), delivery logs | Customer staff | Integration | Contract | `api_client`, `webhook_endpoint`, deliveries | Customer admins | Hashes and encryption | Not set |
| 12 | Vendor-side: customer contacts | owner name and e-mail, invoices | Customer staff | Contract administration | Contract | Platform tenant | Platform staff | As above | Per vendor policy (not written) |

## Recipients and transfers

Sub-processors in the reference deployment: the cloud provider (Azure, Singapore region by default; AWS second), mail relay (not chosen), and nothing else by default. **Hosting in Singapore is a cross-border transfer** (BRS A4): needs a DPA, the impact assessment, and transparency to customers. Not yet arranged. Country Pack data (statutory rates) is not personal data.

## Special categories

Government identifiers, and in some customers' documents possibly health or union data (for example in uploaded documents or leave reasons). The product does not look inside documents. The privacy impact assessment must decide whether to restrict document types.

## Gaps to close

Retention is enforced only for delivered outbox messages, in-app notices (once a period is set) and employees separated beyond their period (P3, 2026-11-13); payroll, time and the audit log are never purged by the job; retention for documents, exports and integration data is not set. Data subject request tooling, consent records and the breach register exist (P2, P4; 2026-11-13) with the limits in their documents.
