# Handling a data subject request (draft procedure)

DRAFT, 2026-11-12, updated 2026-11-13. The customer (employer) answers its employees; Northgate supports the customer. Timelines come from the customer's policy and the law; the DPO confirms them. **The request tooling was built on 2026-11-13 (P2): staff "Privacy > Requests" and the person's own "My data". This procedure says what it does and what is still done by hand.**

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

## What was built (P2), 2026-11-13

- **A request register** (`privacy_request`): who it is about, access / correction / erasure, how it arrived, received and **due date** (default 30 days after receipt, a placeholder: the customer's policy and the law decide, the DPO confirms), a **status** (received, in progress, completed, refused, withdrawn), a **handler**, identity verification (who, when), the decision and its reason. Overdue requests are flagged. A person can open a request for themselves in "My data"; staff can open one on someone's behalf.
- **A timeline** per request that cannot be changed: opened, assigned, identity verified, notes, retention check, export produced, correction recorded, erasure executed, decided.
- **Access:** the person's own export ("My data") is a readable file (text or JSON) with everything the product holds, including their government numbers, bank account and salary, read through the logged reader **as them** with a reason that names the export. An export a staff member produces for a request shows those three only as "on file" and says so; staff never read the values for it. Both are written to the audit log (sections and format, never values).
- **Correction:** HR corrects the record on the profile as before (effective-dated, audited); the request records what was corrected (field names, not values) and the person's own export lists the change history by field name.
- **Erasure:** the system first checks **legal retention** for the person (employee record: life of employment plus the period; locked payroll; time and attendance; the audit log). Anything blocking refuses the erasure and the officer records "refused" or "fulfilled in part" with the reason. When nothing blocks, identity is verified and the officer types the employee number, the person is **anonymised**: name, contact details, birth date, government numbers and their fingerprints, pay and bank values and allowances replaced or blanked, their login disabled and sessions ended, documents archived, notices deleted. It is logged as a purge (class, count, when, why, who) with no value in it. **The retention periods used are the company's policy, which is the BRS default until counsel confirms it** (see retention-schedule.md).
- **Refused before anything else:** every call is checked by permission first (`privacy.read`, `privacy.manage`, `privacy.purge`); a refusal test covers every role that should not have access.

### Still not built, and for the DPO or counsel

1. **Blocking / objection** (hide a person from normal views without deleting): no flag exists. Manual.
2. **Stored document files are removed (2026-11-14).** The object-storage adapter now has a delete (S3-compatible servers, tested against SeaweedFS; the Azure provider is still not implemented at all). Erasure queues each stored file, deletes it after the erasure commits, retries until it works, marks the document record as removed, and logs counts only. Copies kept by the storage provider (versioning, replication) and backups are covered in backups-and-erasure.md.
3. **Backups** hold erased data until they age out (35 days / 90 days / 12 months per the BRS).
4. **Free text:** a request's description and notes, and a breach's text, are typed by staff. The screens tell them not to type values, but the system cannot check.
5. **The audit log keeps the person's id** (never values) for its own retention period; whether that is enough once the record is anonymised is for the DPO.
6. **Whether the 30-day default, the grounds for refusing, and the anonymisation (rather than deletion) of an employee row satisfy the Act and the customer's obligations.**
7. **Portability:** the export is readable text or JSON; a standard portable format is not defined.

## Proposed before it was built (kept for the record)

1. An administrator-only "subject export" that gathers one person's data from every table in the record of processing into an encrypted file, logging the read with the request id as the reason.
2. A "block" flag that hides a person from normal views and exports without deleting.
3. An erasure/anonymisation job that, after legal retention has passed and the DPO approves, replaces identifying fields with irreversible placeholders and leaves payroll totals. Anonymisation of locked payroll data needs care: locked runs are immutable by design, so retention (10 years) must expire first.
4. A request register in the product.

Each of these is a separate piece of work with its own tests and decisions; none is started.
