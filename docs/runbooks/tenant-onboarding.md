# Runbook: onboard a customer company

Who: a platform administrator. Real customer data only after the go-live criteria in the BRS are met (security review closed, DR drill passed in the real environment, DPO sign-off, payroll specialist verification). Until then: fake data.

## Before

1. A signed agreement and a data processing agreement are in place; the privacy impact assessment covers this customer's data and region (docs/privacy/). Decide the region (default `sg`; the BRS notes Singapore hosting is a cross-border transfer under RA 10173).
2. Agree the seat limit (users, not employees) and the owner's name and work email.

## Steps

1. Create the company: `POST /v1/platform/tenants` with `name`, `slug`, `seatLimit`, `ownerEmail`, `ownerName` as a platform administrator. This also creates the company's first data key, the default roles, and an owner invitation (the invitation token is returned once). **Send the invitation by an approved channel** (invite e-mail is not wired to a production mail service yet: decision D41; until it is, hand over the link securely and do not paste it in chat).
2. The owner activates (`/v1/auth/activate`), chooses a password of the required length (`password_min_length`), and enrols in two-factor sign-in at first sign-in (mandatory for owner, HR admin, payroll officer, payroll approver).
3. Install and publish the Country Pack (publish-country-pack.md). Production mode stays **off** (and is refused) while any rule is unverified.
4. The owner invites HR admin, payroll officer and approver; sets up pay groups, components, leave types and policies, shifts, approval workflows (the setup endpoints in the API; HR screens are not built: Block 13b).
5. **A company that starts part-way through a year** loads each person's year to date from its previous payroll, before the first run: `POST /v1/payroll/opening-ytd/import` (payroll officer). Body: `source` (where the figures came from, for the audit trail), optional `dryRun: true`, and `rows` of `employeeNo`, `taxYear`, `throughDate` (the last day the previous payroll covers, in the tax year), `taxableIncome` (taxable earnings less pre-tax deductions such as employee SSS, PhilHealth and Pag-IBIG contributions, as text like `600000.00`) and `taxWithheld`. All or nothing: a bad row is named (row number and reason) and nothing is loaded; run it with `dryRun` first. The first run's period must start **after** the cut-over date, or that person's run shows an error rather than counting pay twice. Figures can be replaced until the person has a locked run in that year; after that, not at all. Have the payroll specialist confirm what goes into `taxableIncome` for the previous provider's register before loading real figures. `GET /v1/payroll/opening-ytd?taxYear=2025` lists what is loaded.
6. Check isolation as a final step: sign in as the owner and confirm `GET /v1/me` shows only that company, and run a payroll in a draft state with two fake employees.
7. Record: date, seat limit, region, who approved, in the platform's own audit log (automatic) and the customer file.

## Seats

Seat limit counts active user accounts; inviting beyond it returns 409 `seat_limit_exceeded` (as the load test showed). Raise with `PATCH /v1/platform/tenants/:id`.

## Offboarding

Suspend with `PATCH /v1/platform/tenants/:id` (status). Deleting a company's data is a **data retention job and a data subject matter**, not built yet: see docs/privacy/retention-schedule.md. Export first.
