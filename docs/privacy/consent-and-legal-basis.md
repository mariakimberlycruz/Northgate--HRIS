# Consent and legal-basis records

DRAFT, 2026-11-13. Built in the product (staff screen "Privacy → Consent and legal basis"; the person's own view under "My data"). BRS 7.5 asks for "consent and legal-basis records". Not legal advice: the **customer is the controller**, decides the basis for each purpose and documents it; the DPO confirms.

## What is recorded

One **statement** per person and purpose: the legal basis the company relies on, and for consent whether it was **given** or **withdrawn**. A statement is never edited or deleted (the database refuses it, even from the application). A change is a new statement; the **current** state is the latest per purpose; the **history** is every statement, with who recorded it and when, how it was obtained (signed form, in the product, verbal and noted by staff, the contract, other), where the evidence is kept (a reference such as a form number, never the document), and a note.

Rules the system enforces: consent is "given" or "withdrawn"; any other basis is "no consent needed" (the statement records that the company relies on it). Purposes come from a fixed list the product itself processes data for (below); a person with no statement for a purpose is shown as "nothing recorded".

## The purposes, and a suggested basis

The suggested basis is a **starting point for the DPO and the customer**, not a finding. The product does not stop processing when consent is withdrawn: nothing in it consumes these records yet (see "Not built").

| Purpose | Suggested basis |
|---|---|
| Keeping the employee record | contract |
| Paying the employee | contract |
| Statutory reports and contributions | legal obligation |
| Recording working time | contract |
| Administering benefits | contract |
| Listing in the staff directory | legitimate interest |
| Holding an emergency contact | consent |
| Health information and medical documents | consent |
| Optional communications and surveys | consent |

The bases offered are consent, contract, legal obligation, vital interest, public function and legitimate interest. **Counsel or the DPO should confirm that this list matches the grounds the Data Privacy Act (sections 12 and 13) allows for ordinary and for sensitive personal information**, and that "legitimate interest" is acceptable for the directory; the product does not decide it. The NPC's guidelines on consent (Circular 2023-04, listed on the Commission's circulars page) were not read for this block and should be checked by whoever confirms the list.

## The rule that follows a consent withdrawal (built 2026-11-14)

**Always:** a withdrawal is recorded as a new statement (never an edit), with who and when. **Then**, depending on the purpose, one of two things happens, and **nothing is ever deleted**:

- **The product applies it** ("enforced"): where the product itself processes for the purpose and can stop without losing anything. Today that is one purpose, **the staff directory**: from the moment consent for it is withdrawn the person no longer appears in the directory, until consent is given again. The follow-up is recorded as done automatically ("Applied automatically").
- **A person is asked to** ("staff"): a follow-up is raised, visible to the officer and HR (Privacy > Consent, and the officer's overview), with an instruction in words, and stays open until someone records what they did. Giving consent again closes it.

The table shows which purposes **rest on consent** and which on **another basis**. "By default" is the suggested basis above: a company may record consent as the basis for any purpose, and then the rule applies to that purpose too.

| Purpose | Rests on, by default | If consent recorded for it is withdrawn |
|---|---|---|
| Emergency contact | **Consent** | **Staff follow-up:** stop using the contact and take it off call lists (the product holds none: check the HR file). Deleting it is a separate decision (below) |
| Health information and medical documents | **Consent** | **Staff follow-up:** stop using it except where the law requires, restrict who sees it. Deleting it is a separate decision (below) |
| Optional communications and surveys | **Consent** | **Staff follow-up:** take the person off them (the product sends none: check any tool used outside it) |
| Staff directory | Legitimate interest (not consent) | **Enforced** if the company relies on consent for it: the person is hidden from the directory |
| Employee record, pay, statutory reports, working time, benefits | Contract or legal obligation (not consent) | **Staff follow-up that does not stop the processing by itself:** a withdrawal of a consent recorded for these does not end processing that rests on the contract or the law; the officer confirms the real basis and records what was decided |

### Anything that deletes data: decided, none

The rule **does not delete** the emergency contact, the medical documents, or anything else on a withdrawal. Each follow-up's instruction says so. Whether a withdrawal should also **delete** that data (and when, and with what exceptions for sickness records and legal claims) is a decision for the owner and counsel. **Decided by the owner on 2026-11-14: option 1, no deletion on withdrawal (as built).** The options put to the owner were:

1. **No deletion on withdrawal (as built).** Stop using it, restrict it, keep it; delete only through an erasure request or the retention schedule.
2. **Delete the emergency contact on withdrawal** (the product holds none today, so this concerns the HR file and any future field), keeping everything else.
3. **Delete emergency contact and medical documents on withdrawal,** after the officer's confirmation that no law or claim requires them, as a separate approved step with its own log (the same two-person purge pattern).

### Not enforced by the product (flagged for staff)

The product does **not** block access to medical documents after a withdrawal, because those documents may also be needed for leave and legal reasons that do not rest on consent; restricting them is a decision for the owner (it would be built as a restriction flag, not a deletion). Until then, the follow-up tells staff to restrict access themselves.

## Not built

- A withdrawal is acted on only as described in "The rule that follows a consent withdrawal": the directory is enforced; everything else is a follow-up for staff.
- A person cannot withdraw consent themselves in the product. They see their statements in "My data" and can send a request; staff record the withdrawal.
- No in-product privacy notice and acknowledgement (open item P6).
