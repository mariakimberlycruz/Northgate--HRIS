# Runbook: incident response and personal data breach

**DRAFT.** No DPO or security lead is assigned yet; the roles below must be filled before a pilot. Nothing here is legal advice; a lawyer or the DPO must confirm the notification duties before this is relied on.

## Severity and response (BRS 7.4)

| Level | Examples | Who | Respond within |
|---|---|---|---|
| P1 | API 5xx above 5% for 5 minutes, database down, backup failed, payroll job stuck over 30 minutes, **suspected data breach** | On-call engineer (pager) | 15 minutes |
| P2 | p95 latency above 1.5 s for 15 minutes, queue above 1,000, disk above 80% | On-call | 1 hour |
| P3 | Certificate under 30 days, high dependency CVE | Team | Next business day |

## First hour (any incident)

1. **Write down the time and what was seen**, in a private incident note (not in a ticket others can see, not in chat with data in it).
2. **Contain**: revoke API keys or OAuth clients (`POST /v1/integration/clients/:id/revoke`), suspend the company (`PATCH /v1/platform/tenants/:id`, status), or change the JWT signing secret to end **every** session (key-rotation.md, section 2). For one person: `POST /v1/users/:id/disable`, `/revoke-sessions`, `/reset-mfa` or `/reset-password` (key-rotation.md section 5). Stopping the `api` service is acceptable if data is leaving.
3. **Preserve evidence**: do not delete logs; export the audit log for the window; keep the database backup from before and after.
4. **Look in the right places**: `audit_log` (hash-chained: the worker's audit-chain verification shows if rows were altered), `access_log` (every read of salary, bank and government numbers: who, which fields, reason), `security_event` (sign-ins, failures, lockouts, token reuse), outbox and webhook delivery logs.

## Is it a personal data breach?

Yes if personal data (employee names, government IDs, bank numbers, pay, documents, contact details) was **accessed, disclosed, altered, lost or destroyed** without authority. Examples: a cross-company read, a leaked backup, a stolen laptop with a dump, a key or token leak with proof of use, a misdirected export or payslip.

## Notification (Philippine Data Privacy Act, RA 10173) [to be confirmed by the DPO or counsel]

The BRS sets the procedure to **notify within 72 hours** of knowledge of a notifiable breach (the Act's implementing rules require notice to the National Privacy Commission and to the affected people when sensitive personal information or information enabling identity fraud is likely involved and there is a real risk of serious harm). Because this product mostly **processes data for its customers** (the employers), the customer is the controller: the first duty is to **tell the customer promptly** so they can meet their own duty. Contract terms (DPA) decide the timeline: the draft should say "without undue delay and within 24 hours of confirmation" **[proposal, needs approval]**.

**The Commission's deadline, from its own pages (checked 2026-11-13; sources and the points counsel must confirm are in [docs/privacy/breach-register.md](../privacy/breach-register.md)):** notify the Commission within **72 hours** of knowledge or reasonable belief that a breach occurred (no delay when 100 or more people are affected), the people affected within the same 72 hours, and file the full report within **5 days** (from notification per one page, from discovery per Advisory 2026-02; treat discovery as the clock). Record the breach in the product's **breach register** (Privacy > Breach register) the moment it is known: it starts the clock, keeps the timeline, and refuses to close a likely-notifiable breach before the Commission's notification is recorded. The register sends nothing.

Drafts only: every notice to a customer, the NPC or affected people is a **draft that the owner or DPO approves**; nothing is sent automatically or by the builder. Draft content: what happened, what data and how many people, when, what was done, what the person should do, who to contact.

## After

Root cause; fix with a test; update this runbook; record in `decisions.md` if a rule changes; tell the DPO; keep the incident note and the notifications for the retention period in docs/privacy/retention-schedule.md.

## Contacts (to be filled by the owner)

On-call: ____ DPO: ____ (not assigned) Security lead: ____ Legal: ____ NPC breach reporting channel: the Commission's Data Breach Notification and Management System (DBNMS, linked from privacy.gov.ph) and, for the full report, the mailbox named in NPC Advisory No. 2026-02 (11 May 2026), as read on the NPC's own site on 2026-11-13. **Confirm both when a real breach occurs; the channel may change.**
