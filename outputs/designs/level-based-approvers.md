# Proposal: approvers chosen by level

Status: **accepted by the owner on 2026-11-19 and built as D260**, with the defaults below (named approvers win; group with an optional number; combines with step conditions). The new step type is available on every kind of request; no existing workflow was switched to it.
Date: 2026-11-19. Builds on D199 (named approver), D242 (approver chain), D249 (position level), D253/D254 (levels and approvers by upload).

## The problem

Today a request goes to one of these:

- **the manager**: the direct manager, the 2nd manager up, and so on (`direct_manager`, `n_level_manager`);
- **a department head**;
- **anyone with a role**, e.g. HR admin;
- **one named person**;
- **or a named chain set per employee** (D242). That chain is now uploadable in bulk (D253, D254), but HR still has to write it out for every person.

Approval policies in Philippine companies are usually written by level, not by name: *"leave is approved by a supervisor, then a manager"*, *"overtime over 4 hours needs a managerial approver"*. With levels on positions (D249), the system can follow such a rule by itself. Then HR only maintains the reporting lines and the levels, and the right approvers follow automatically when someone is promoted or moves.

## What it would look like

A new kind of approval step: **"the first person above them at level X or higher"**.

In the workflow editor, a step's approver gets one more choice:

> Approver: **First manager up the line who is** [Supervisory ▾] **or above** (optional: level number at least [ 3 ])

How the system finds the approver: start at the requester and walk up the reporting line (manager, the manager's manager, ...). Stop at the first person whose position is at that level group or higher (rank and file < supervisory < managerial < executive). If a level number is given, it must be at least that too.

Example. Juan (Rank and file 1) → reports to Maria (Supervisory 3) → reports to Ron (Managerial 5).

| Leave workflow step | Who gets it |
|---|---|
| Step 1: first Supervisory or above | Maria |
| Step 2: first Managerial or above | Ron |

If Maria is promoted to Managerial, step 1 and step 2 would both find Maria. The rule below makes step 2 move on to Ron.

## Rules that keep it predictable

1. **The same person never approves the same request twice.** A later step skips anyone who already approved and keeps climbing.
2. **Nobody at that level above them:** the existing "nobody available" routing applies. The request goes to HR, the same as when a manager is missing today, and the approval tree shows it in red.
3. **The requester is never their own approver.** A Managerial employee asking for leave goes to the next qualifying person above them.
4. **Named approvers still win.** If HR set a chain for a person (D242 / the upload), it is used instead of the level rule for that person. This is how exceptions are handled. *(Question 2 below.)*
5. **Each step looks up the reporting line when it starts.** A promotion between step 1 and step 2 is seen by step 2. Decisions already made stand.
6. **The approval tree** (D245) shows the person each rule finds today, so HR can check the outcome before turning a rule on.

## Effort and risk

- Engine: one new approver rule type, `manager_at_level { min_category, min_rank? }`, plus a lookup that walks up the reporting line comparing levels. It goes in the existing `OrgResolver`, so the workflow package still never reads HR tables directly.
- The editor, the approval tree preview and plain-word labels.
- Tests: walking up the line, skipping duplicates, nobody qualifying, a promotion between steps, named chain precedence.
- **No change to pay, overtime pay or leave balances.** It only decides *who approves*.
- About one working session, similar in size to D242.

## Questions for the owner

1. **Which requests first?** All kinds (leave, overtime, punch fixes, schedule changes, offsets), or start with leave and overtime?
2. **Named chain vs level rule:** should a person's named approvers (from the upload) always override the level rule (proposed), or only fill in when the rule finds nobody?
3. **Levels with the same group:** is "Supervisory or above" enough, or do you also need level numbers (e.g. "Supervisory 3 or above")? The design allows both. Numbers add one more field to fill in.
4. **Thresholds:** do you want conditions like "overtime more than 4 hours → add a Managerial step"? Steps can already apply only sometimes (e.g. "only when days more than 5"). Combining that with levels would cover this, so it only needs confirming.

## Not in this proposal

- Anything that treats Supervisory or Managerial staff differently in pay, overtime eligibility or leave. In the Philippines that is a labor-law question (e.g. managerial employees and overtime). It waits for the labor-law reviewer, who is not assigned yet.
