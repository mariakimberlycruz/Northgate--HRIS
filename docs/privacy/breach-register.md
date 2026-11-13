# Personal data breach register and the 72-hour clock

DRAFT, 2026-11-13. Built in the product as the **breach register** (staff screen "Privacy → Breach register"). The register keeps the record and the clock. **It sends nothing to the National Privacy Commission (NPC), to a customer or to anyone affected**: a person does that, through the Commission's own channel, and records that they did. Not legal advice; the DPO or counsel confirms the points marked below.

## The deadline, from the Commission's own pages

Checked on **2026-11-13** on the NPC's website (privacy.gov.ph), not from memory:

| What | Says | Source |
|---|---|---|
| Notify the Commission | **Within seventy-two (72) hours** upon knowledge of, or the reasonable belief by the personal information controller or processor that, a personal data breach has occurred | NPC, "Exercising Breach Reporting Procedures": <https://privacy.gov.ph/exercising-breach-reporting-procedures/> (section "Mandatory Notification") |
| Delay | Generally none; only as far as needed to determine the scope, to prevent further disclosure, or to restore reasonable integrity to the systems. **No delay at all** where at least 100 data subjects are affected or disclosure of sensitive personal information will harm them: notify within the 72 hours on the information available | same page |
| Full report | Within **five (5) days** from notification (that page), unless the Commission grants more time | same page |
| Full report, newer text | "within five (5) days **from the date of discovery**", sent to the Commission's breach mailbox with a subject in the form `FBR_NameofPIC_NameofDPO`, while a request for postponement, exemption or alternative notification is pending | NPC Advisory No. 2026-02 (11 May 2026), section 2.C: <https://privacy.gov.ph/wp-content/uploads/2026/05/Advisory-Clarification-on-the-Submission-of-Personal-Data-Breach-Notification-through-DBNMS_11-May-2026.pdf> |
| Operative circular | NPC Circular 16-03, Personal Data Breach Management (15 December 2016), is listed on the Commission's advisories and circulars page **without a note of repeal** (only Circular 16-02 is marked repealed there). Advisory 2026-02 itself cites Circular 16-03 as the rule it clarifies | <https://privacy.gov.ph/pips-and-pics/advisories-circulars/> and the advisory above |
| Submission | Through the Commission's Data Breach Notification and Management System (DBNMS), linked from the NPC site | <https://dbnms.privacy.gov.ph/> (as linked on the NPC advisories page) |
| When notification is required | Only when all three are present: sensitive personal information (or information that may enable identity fraud) is involved; it is reasonably believed to have been acquired by an unauthorised person; and the controller or the Commission believes it is likely to give rise to a real risk of serious harm | NPC, "Exercising Breach Reporting Procedures" |
| Affected people | Notified within 72 hours of knowledge or reasonable belief, on available information if the risk is real; individually, by secure means | same page |
| Annual report | Every security incident and breach is documented, and a summary submitted to the Commission annually | same page |

## What the register does

- **The clock starts at `discovered_at`** (knowledge or reasonable belief; the person reporting sets it, never later than now). The Commission's due time is exactly 72 hours later; the full report is shown due **5 days after discovery**. The two texts above read the 5 days differently (from notification, or from discovery); the register shows the **earlier** one so that no one is lulled. **Counsel to confirm which governs.**
- Shows hours left, or **overdue** once the 72 hours pass without a recorded notification. A breach assessed as not likely notifiable (any of the three conditions answered "no") is not shown as overdue.
- A **timeline** that is append-only (the database refuses changes and deletes, even from the application): detection, assessment, containment, the Commission notified, the people told, the full report filed, notes, closing.
- Recording the Commission's notification **after** the 72 hours needs a stated reason, which stays on the record. A time in the future, or before discovery, is refused.
- A breach that is likely notifiable **cannot be closed** before the Commission's notification is recorded.
- 100 or more people affected is flagged, because the 72 hours then cannot be delayed.
- Descriptions and notes hold words, never personal data values (the screens say so; the audit log refuses sensitive keys).

## What it does not do

- It does not contact the NPC, the customer or the data subjects, and does not prepare their text. The incident runbook lists who does.
- It does not build the **annual security incident report** the Commission asks for (the register's data could feed it; not built).
- It does not decide whether a breach is notifiable. It derives "likely notifiable" from the three answers a person gives; the DPO or counsel decides.
- As the vendor, Northgate is mostly the processor: the customer, as controller, has the duty to notify (the runbook says to tell the customer first). Whether the vendor also notifies, and who owns each customer's register, is for the data processing agreement (open item P1).

## For the DPO or counsel to confirm

1. Which five-day reading governs the full report (from notification, or from discovery).
2. That Circular 16-03 as written is still the operative rule beyond what the pages above say (the pages were read; the circular's PDF could not be read as text here, so its section text is not quoted).
3. That DBNMS and the mailbox in Advisory 2026-02 are the current channel when a real breach occurs.
4. The processor's own duty to the controller and the Commission, in the agreement.
