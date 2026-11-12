# Handling a data subject request (draft procedure)

DRAFT, 2026-11-12. The customer (employer) answers its employees; Northgate supports the customer. Timelines come from the customer's policy and the law; the DPO confirms them. **Most of the tooling does not exist yet (P2); this procedure says what can be done by hand and what cannot.**

## Intake

A request goes to the customer's DPO (or the vendor's, if the person asks the vendor). Confirm identity through the sign-in the person already has or through HR; do not accept an unverified e-mail asking for pay or ID data. Log the request, the date, the type, the decision, the date answered.

## By request type

| Request | What exists today | What must be done by hand / is missing |
|---|---|---|
| **Access** (a copy of my data) | The person sees their own record, payslips, leave, attendance and notifications through the self-service screens and `GET /v1/me`. HR can see the employee record by role. | No single "export everything about this person" function. A platform administrator would have to assemble it from the tables in record-of-processing.md; every read of sensitive fields is logged with a reason (cite the request). |
| **Correction** | HR corrects the record; effective-dated history is kept and every change is audited. | A person cannot yet request a correction in the product; it goes through HR. |
| **Objection / blocking** | None | No "block this person's data" flag. Manual. |
| **Erasure** | Soft delete exists (`deleted_at`); hard purge only through an approved job (BRS 8.5). | **No purge job.** Erasure must not break legal retention: payroll 10 years, employee record plus 5, audit 7 years. The honest answer to many erasure requests is "kept because the law requires it, and blocked from other use". The audit log is append-only and hash-chained: it holds ids and field names, not values, so the chain does not need rewriting. |
| **Portability** | CSV exports of reports | No standard person export. |
| **Complaint** | n/a | Give the customer DPO and National Privacy Commission details. |

## To build (P2), proposed

1. An administrator-only "subject export" that gathers one person's data from every table in the record of processing into an encrypted file, logging the read with the request id as the reason.
2. A "block" flag that hides a person from normal views and exports without deleting.
3. An erasure/anonymisation job that, after legal retention has passed and the DPO approves, replaces identifying fields with irreversible placeholders and leaves payroll totals. Anonymisation of locked payroll data needs care: locked runs are immutable by design, so retention (10 years) must expire first.
4. A request register in the product.

Each of these is a separate piece of work with its own tests and decisions; none is started.
