# Web app screens: HR, payroll and administrator staff (Block 13b)

Plan written 2026-11-13, before the screens, from the existing web app (`apps/web`: hash routes, no router library, `ui.tsx` building blocks, mobile first), the API controllers and the role grants in `platform/identity/src/rbac.ts`. Block 13 built the employee and manager screens; these are the staff screens on the same API. **No statutory rule and no payroll logic changes.**

How the gate works for every screen: the menu and buttons are hidden unless `GET /v1/me` lists the permission, but that is only convenience. Every action is enforced by the API (the service looks the object up, then checks the caller's grant and scope). Each sub-block adds a test that a user without the permission is refused by the API, not only hidden by the screen.

Sign-in first: HR, payroll, owner and approver accounts must enrol in two-step verification, and the Block 13 sign-in only says "ask your administrator". **13b-1 adds the enrolment step** (`POST /v1/auth/mfa/enroll`, `POST /v1/auth/mfa/verify`, recovery codes shown once), otherwise none of these staff could sign in to the screens.

## 13b-1 People and organization

| Screen (route) | Endpoints | Gate |
|---|---|---|
| Employee list `/people` (search, status filter, department filter on the page, pagination) | `GET /v1/employees?q&status&limit&offset` | `employee.read` |
| Employee profile `/people/:id` (tabs: personal, employment history, compensation history, documents) | `GET /v1/employees/:id`, `GET :id/employment`, `GET :id/compensation`, `GET /v1/employees/:id/documents` | `employee.read` (scope decides who); compensation tab `compensation.manage` |
| Create and edit with effective dates | `POST /v1/employees`, `PATCH /v1/employees/:id`, `POST :id/events` (transfer, promotion, status), `POST :id/compensation` | `employee.manage`; compensation `compensation.manage` |
| Separation (also the quick **Make inactive…** button on the Personal tab) | `POST /v1/employees/:id/events` (type separation, with date and reason) | `employee.manage` |
| Fix a wrong separation: **Edit** (date, reason) and **Cancel separation…** (reinstates, needs a free seat) on the entry in Employment history | `POST /v1/employees/:id/separation/correct`, `POST /v1/employees/:id/separation/cancel` | `employee.manage` |
| Reveal government IDs, bank, salary (reason prompt, masked by default) | `POST /v1/employees/:id/reveal` (logged by the sensitive reader; field rules decide) | field rule per role; the API refuses without a reason |
| Organization `/org` (companies, branches, departments, cost centres, job grades, positions, org chart) | `GET /v1/org/chart`, `GET/POST /v1/org/{companies,branches,departments,cost-centers,job-grades,positions}`, `PATCH departments/:id`, `PATCH positions/:id` | `org.read` to view, `org.manage` to change |
| CSV import `/people/import` (dry run, error report download) | `POST /v1/employees/import` `{csv, dryRun}` | `employee.manage` |
| Documents (upload, new version, download) | `GET/POST /v1/employees/:id/documents`, `GET /v1/documents/:id`, `POST /v1/documents/:id/versions`, `POST /v1/documents/:id/download-link`, `GET /v1/documents/download` | `employee.manage` to upload, `employee.read` to view |

## 13b-2 Leave, attendance and approvals

| Screen | Endpoints | Gate |
|---|---|---|
| Leave types and policies `/leave-admin` | `GET/POST /v1/leave/types`, `GET/POST /v1/leave/policies`, `POST /v1/leave/setup`, `GET/POST/DELETE /v1/leave/holidays`, `PUT /v1/leave/rest-days` | `leave.manage` (view `leave.read`) |
| Balances and ledger `/leave-admin/balances` | `GET /v1/leave/employees/:id/balance`, `GET :id/ledger` | `leave.read` |
| Adjustment with required reason | `POST /v1/leave/employees/:id/adjustments` | `leave.manage` |
| Team and company calendar | `GET /v1/leave/calendar` | `leave.read` |
| Shifts and schedules `/attendance` | `GET/POST /v1/attendance/shifts`, `GET/POST employees/:id/assignments`, `PUT employees/:id/roster`, `GET/PUT settings`, `POST setup` | `attendance.manage` (view `attendance.read`) |
| Attendance day view with flags | `GET /v1/attendance/days`, `GET employees/:id/days`, `POST employees/:id/recompute` | `attendance.read`; recompute `attendance.manage` |
| Corrections and overtime | `GET /v1/attendance/corrections`, `GET /v1/attendance/overtime`, cancel calls; approval is a workflow task | `attendance.read`; approving through the inbox |
| Approvals inbox (all workflow types) `/approvals` | `GET /v1/workflows/tasks`, `GET /v1/workflows/instances/:id`, `POST instances/:id/approve`, `POST instances/:id/reject`, `POST instances/:id/cancel`, delegations | any signed-in person with a task; the engine refuses self-approval |
| Workflow definition viewer `/workflows` | `GET /v1/workflows/definitions`, `GET definitions/:id` (read only) | `workflow.manage` |

## 13b-3 Payroll

| Screen | Endpoints | Gate |
|---|---|---|
| Pay groups and members | `GET/POST /v1/payroll/groups`, `GET/POST groups/:id/members` | `payroll.read`; change `payroll.manage` |
| Components | `GET/POST /v1/payroll/components`, `PATCH components/:id` | `payroll.read`; change `payroll.manage` |
| Loans | `GET/POST /v1/payroll/loans`, `GET loans/:id`, `POST loans/:id/cancel` | `payroll.read`; change `payroll.prepare` |
| Adjustments | `GET/POST /v1/payroll/adjustments`, `POST adjustments/:id/cancel` | `payroll.prepare` |
| Opening year-to-date import | `GET/POST /v1/payroll/opening-ytd[/import]` | `payroll.read`; import `payroll.manage` |
| Runs list and start | `GET/POST /v1/payroll/runs` | `payroll.read`; start `payroll.prepare` |
| Run screen: compute, exception queue, exclude/include, per-employee breakdown (rule version and formula on every line), variance, review, approve, lock, mark paid, post, void, verify | `GET runs/:id`, `POST runs/:id/{compute,review,approve,lock,pay,post,void,exclude,include,verify}`, `GET runs/:id/employees`, `GET runs/:id/lines`, `GET /v1/payroll/runs/:id/variance` | prepare steps `payroll.prepare`; approve and lock `payroll.approve`. Separation of duties is enforced by the API; the screen shows who prepared and hides what the viewer may not do. Locked runs read-only |
| Outputs: payslip release, register, bank file, journal, remittance and BIR data, downloads | `POST runs/:id/{payslips,register,bank-file,journal}`, `GET runs/:id/outputs`, `GET /v1/payroll/outputs/:id/download`, `POST /v1/payroll/{remittance,bir-data}`, templates and mappings | `payroll.read` / `payroll.manage` per call |
| Parallel run | `GET/POST /v1/payroll/parallel-imports`, `POST parallel-imports/:id/compare`, `GET groups/:id/convergence` | `payroll.read` / `payroll.manage` |
| **Permanent banner**: Country Pack rules unverified, output development-only | `GET /v1/payroll/components` (rule keys in use), `GET /v1/rules/sets`, `GET /v1/rules/sets/:id` (verification per version) | `rules.read` |

## 13b-4 Administration and reporting

| Screen | Endpoints | Gate |
|---|---|---|
| Users, invitations, roles, seat usage | `GET /v1/users`, `POST /v1/users` (invite), `PUT users/:id/roles`, `GET /v1/roles`, `GET /v1/tenant/seats` | `user.read`; `user.manage` |
| Disable, end sessions, reset two-factor, reset password | `POST /v1/users/:id/{disable,revoke-sessions,reset-mfa,reset-password}` | `user.manage`; owner only for privileged targets; never yourself (API) |
| Country Pack: installed packs, rule versions, publish, verify | `GET /v1/rules/sets[/:id]`, `GET versions/:id`, `POST versions/:id/publish`, `POST versions/:id/verify`; platform admins: `POST /v1/platform/tenants/:id/country-pack`, `.../publish`, `PATCH .../production-mode`, `POST .../rule-versions/:versionId/verify` | `rules.read`; `rules.publish`; `rules.verify` (platform specialist); install and publish need two different platform administrators (API) |
| Reports and dashboards, saved and scheduled reports, exports | `GET /v1/reports`, `POST reports/:id/run`, `POST reports/:id/export`, saved, schedules, exports, `GET /v1/dashboard` | `report.read`; `report.manage` |
| Announcements | `GET /v1/announcements/manage`, `POST`, `PATCH`, `DELETE` | `announcement.manage` |
| Company settings, templates, notification settings | `GET /v1/tenant`, `GET/PUT /v1/notifications/{settings,branding,templates}`, `GET/PUT /v1/attendance/settings` | `tenant.read`; `tenant.manage` |
| Integration (API keys, webhooks, deliveries) | `GET/POST /v1/integration/clients`, `.../revoke`, `GET/POST/PATCH/DELETE webhooks`, `GET deliveries`, `POST deliveries/:id/redeliver` | `integration.manage` |
| **Audit log viewer, access log viewer, chain verification status** | **no endpoint** (see below) | `audit` role / `user.read` tenant scope |

## As built (2026-11-13)

All four sub-blocks are built. The plan above is kept as written; this section says what exists, where, and what was added or left out.

| Area | Screens and routes |
|---|---|
| Sign-in (13b-1) | Two-step verification set-up inside sign-in (setup key, first code, recovery codes shown once); account activation page `#/activate?company=…&token=…` (13b-4) |
| People and organization | `#/people` list, `#/people/new`, `#/people/:id` (personal, `/employment`, `/compensation`, `/documents`), `#/people/import`, `#/org` |
| Time and leave | `#/leave-admin` (types, policies, holidays, rest days), `#/leave-admin/balances`, `#/calendar`, `#/shifts`, `#/attendance`, `#/attendance/requests`, `#/approvals` (inbox for every request type), `#/workflows`, `#/workflows/:id` |
| Payroll | `#/payroll` (runs), `#/payroll/runs/:id` (+ `/outputs`, `/variance`, `/people/:eid`), `#/payroll/groups`, `/components`, `/loans`, `/adjustments`, `/opening-ytd`, `/outputs`, `/parallel`; the unverified-rules banner on all of them |
| Administration | `#/reports`, `#/reports/dashboard`, `#/admin/announcements`, `#/admin/settings`, `#/admin/users`, `#/admin/rules`, `#/admin/rules/:id`, `#/admin/country-pack` (platform staff), `#/admin/audit`, `#/admin/access` |

### Endpoints added at the owner's request (2026-11-13), each with a refusal test

| # | Endpoint | Who | Test |
|---|---|---|---|
| M1 | `GET /v1/audit-log` (filters, paging) | owner and auditor (tenant-wide `user.read`) | `admin-endpoints.test.ts` |
| M2 | `GET /v1/access-log` | owner and auditor | same |
| M3 | `GET /v1/audit-log/verification` (checks every month's chain now, beside the scheduled check's last answer) | owner and auditor | same, including a tampered entry found and then restored |
| M4 | `PATCH /v1/tenant` (name, minimum password length) | owner (`tenant.manage`) | same |
| M5 | `GET /v1/payroll/rules-status` (one call for the banner) | `payroll.read` | same |
| M6 | `GET /v1/leave/rest-days` | anyone who may read leave | same |

### Still missing, to ask about

| # | Needed by | Missing |
|---|---|---|
| M7 (added 2026-11-13, D139: `GET /v1/platform/tenants/:id/rules`; rule versions are now a pick-list; the specialist still pastes the company id) | Country Pack (platform) screen | The payroll specialist cannot list companies (no `platform.tenant.manage`) and no endpoint lists a company's rule versions to platform staff, so the screen takes a pasted company id and a pasted rule version id. A `GET /v1/platform/tenants/:id/rules` for platform staff would turn both into pick-lists. |

### Left out of 13b

Screens for integration (API keys, webhooks, deliveries); an invitation e-mail (invitation and reset links are shown to the administrator once, D41); re-enabling a disabled person; editing workflow definitions (the viewer is read only); creating or editing Country Pack rules by hand (a pack is installed as a document); a CSV upload for opening year to date (a pasted CSV is checked first); a company-wide attendance range view (the API takes one date at a time); employee self-service for anything new.

## Endpoints that did not exist when this was planned (as planned, 2026-11-13)

| # | Needed by | Missing |
|---|---|---|
| M1 | Audit log viewer | `GET /v1/audit-log` with filters (action, entity, actor, date range) and paging |
| M2 | Access log viewer | `GET /v1/access-log` with filters (actor, entity, date range) and paging |
| M3 | Chain-verification status | `GET /v1/audit-log/verification` (the `AuditChainVerifier` service exists, no route exposes it) |
| M4 | Company settings | `PATCH /v1/tenant` for the settings an owner may change (for example the minimum password length); only platform status changes exist today |
| M6 | Leave setup (13b-2) | `GET /v1/leave/rest-days`: the company's rest days can be set (`PUT`) but not read back, so the screen cannot show the saved setting |
| M5 | Payroll banner (optional) | the banner is built from existing calls (components, rule sets, rule versions) at a cost of about ten requests; a single `GET /v1/payroll/rules-status` would be simpler |

13b-1 to 13b-3 need none of these except M6 (rest days, built around in 13b-2 and noted in D127). They are asked about when 13b-4 starts.

## Not planned as screens

Platform administration of other companies (create, suspend: `POST/GET/PATCH /v1/platform/tenants`), the load and operations scripts, and anything that changes a statutory rule or payroll logic.

## Conventions kept

Hash routes with a route table, one `<main>` region, headings that take focus on navigation, `Field` for every input, `DataTable` for tables, polite status and alert regions, 44 px controls, focus always visible, no libraries added. Amounts are shown from the API's exact decimal strings and never converted to floating point. Secrets: government IDs, bank numbers and salary are never put in an address, browser storage, a log line or an error message; revealed values live only in component state and are cleared on navigation and after 60 seconds.

## Privacy screens (Part 2, 2026-11-13)

| Area | Screens and routes | Gate |
|---|---|---|
| Staff | `#/privacy` (requests: list, filters, new request), `#/privacy/requests/:id` (timeline, identity, retention holds, export, correction, decision, withdraw, erase), `#/privacy/retention` (schedule, set a period, counsel's confirmation, dry run, approve a purge, purge log), `#/privacy/consent` (find a person, current basis, history, record a statement), `#/privacy/breaches` (register with the 72-hour clock), `#/privacy/breaches/:id` (assessment, timeline, notified, close) | `privacy.read` to see; `privacy.manage` to act; `privacy.purge` to erase or approve a purge. Roles: owner, HR admin (no purge), auditor (read only), data protection officer |
| Everyone with an employee record | `#/my-data` (download my data, ask about my data, my requests, my consent statements) | any signed-in employee |

API added for them (all in `apps/api/src/controllers/privacy.controller.ts`, each refused by permission before anything else, and by object before the body): `/v1/privacy/people`, `/requests` (+ assign, verify-identity, notes, corrections, holds, export, erase, decision, withdraw), `/retention` (+ set, confirm), `/purge/dry-run`, `/purge/execute`, `/purge-runs`, `/consent` (+ purposes, history), `/breaches` (+ events, notify-npc, notify-subjects, file-report, close), and `/v1/me/privacy-requests`, `/v1/me/consent`, `/v1/me/data-export`.

Added 2026-11-14 to the privacy screens: the officer's overview ("Needs attention", on `#/privacy` and in the retention screen), weekly-check rows in the purge log with "Review…" (anyone with `privacy.manage`) before a different person with `privacy.purge` can approve, and the consent screen's "Withdrawals waiting for a person" with "Record that it was done…". API: `GET /v1/privacy/overview`, `/file-removals`, `/consent/rules`, `/consent-actions` (+ `/:id/resolve`), `POST /v1/privacy/purge-runs/:id/review`.

## Block 13b leftovers (2026-11-14, D162 to D164)

| Area | Screens and calls |
|---|---|
| Integration (owner only) | `#/admin/integrations` (API keys: list, new key with its scopes, revoke) and `#/admin/integrations/webhooks` (endpoints: new, switch off and on, delete; recent deliveries, with "Send again" for a failed one). A key and a signing secret are shown **once**, in a dialog that holds them only while it is open. New call: `GET /v1/integration/scopes` (the scopes in words, owner only) |
| Users and roles | **Invitations and password-reset links are e-mailed to the person and no longer shown or returned** (the screen says "Invitation e-mailed to ..." or, if the mail did not go, says so with the way forward). New: "Resend invitation" (someone who has not activated), "Enable" (an owner brings back a disabled account). New calls: `POST /v1/users/:id/resend-invitation`, `POST /v1/users/:id/enable`. Changed answers: `POST /v1/users` gives `{ userId, emailed }`, `POST /v1/users/:id/reset-password` gives `{ expiresAt, revoked, emailed }`, `POST /v1/platform/tenants` gives `{ tenantId, slug, emailed }`: none carries a token or link |

The link in an invitation opens the web app at `APP_BASE_URL` (set it to where the web app is: `http://localhost:5173` in the local stack). If the e-mail provider is not configured (`EMAIL_PROVIDER=none`), nobody can be invited and a company cannot be created: the API says so (503) before creating anything. Locally, mail goes to Mailpit (http://localhost:8025).

An owner cannot re-enable an account while the company is at or over its seat limit; the dialog says so and what to do (D168).
