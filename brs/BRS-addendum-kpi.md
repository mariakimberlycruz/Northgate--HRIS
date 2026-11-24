# BRS Addendum A1 — KPI Scorecards (Performance, Phase 1)

| | |
|---|---|
| **Document** | Addendum to `brs/BRS-northgate-hris.md` (main BRS stays the source of truth; this adds one module) |
| **Version** | 0.2, Fast-mode draft. Assumptions flagged **[AK#]**, red-line these. v0.2: HR decides who self-evaluates (owner red-line 2026-11-23). v0.3: HR sits between every step: self → HR → manager → HR; employees enter their own KPIs with details (owner red-lines 2026-11-24) |
| **Date** | 2026-11-23 |
| **Status** | **Approved 2026-11-24** (owner: "lets start this"); decisions D304–D311; AK1–AK7 accepted as defaults |

---

## 0. Conflict with the main BRS (needs owner decision)

The main BRS §3 lists *"No … performance … modules"* as a Release-1 non-goal and §20 places performance in Phase 3. This addendum asks the owner to **pull a narrow KPI slice forward**. On approval, log a decision in `decisions.md` (proposed text in §10, row DK-1) and amend main BRS §3 and §20 to reference this addendum. Nothing here changes existing modules' behaviour.

---

## 1. Executive summary

**What.** A KPI scorecard module: HR defines review cycles and a KPI library; each employee gets a weighted scorecard (from their job/position template or set by their manager); employee and manager score it at the end of the cycle; HR finalizes and locks it. Web and phone app, ESS/MSS style, same look as the rest of the product.

**Why.** Philippine SMEs commonly track KPIs in spreadsheets emailed between HR and managers: no version control, weights that don't add up, ratings changed after sign-off, no audit. Customers also ask for it at sales demos as the first "beyond payroll" module.

**Reuses.** Workflow engine (C4) for approvals, notifications (C5), org/job data (C7), attendance and leave data (C8/C9) as read-only KPI sources, reporting (C11), audit and access logs (C3). No new infrastructure.

**Not included.** Pay linkage (merit/bonus), 360 feedback, calibration/9-box, OKRs, probationary-regularization evaluation, AI. See §11.

---

## 2. Goals and non-goals

| ID | Goal | Measure |
|---|---|---|
| GK1 | HR can run a review cycle end to end without spreadsheets | A cycle goes draft → goal setting → in progress → assessment → finalized in the app (AC-K01) |
| GK2 | Scorecards are always valid | Weights total exactly 100.00; a scorecard that doesn't cannot be submitted (AC-K02) |
| GK3 | Scores are computed the same way every time | Overall score is deterministic from item scores, weights, and the tenant's rating scale (AC-K04) |
| GK4 | A finalized rating cannot quietly change | Locked scorecards reject edits; changes only via a reopen with reason, audited (AC-K06) |
| GK5 | Ratings are private | Only the employee, their manager chain, and HR with `performance.view_all` can read them; reads of finalized ratings are access-logged (AC-K07) |
| GK6 | Some KPIs fill themselves | Attendance-based KPIs (e.g., tardiness count) pull actuals from existing T&A data (AC-K05) |

**Non-goals (this phase):** no effect on payroll, salary, or bonus computation; no peer or 360 reviews; no forced distribution or calibration; no AI-written assessments; no external sharing.

---

## 3. Users and permissions

New permissions, assigned through the existing role → permission → scope model:

| Permission | Default roles | Scope | Allows |
|---|---|---|---|
| `performance.manage` | Owner, HR Admin | company | Cycles, KPI library, templates, rating scale, finalize, reopen |
| `performance.view_all` | Owner, HR Admin, Auditor (grant) | company | Read any scorecard and rating |
| `performance.review` | Manager | team | Set/approve team goals, score team members |
| `performance.self` | Employee | own | View own scorecard, enter own KPIs with details and files, self-assess (with evidence files), acknowledge |

Rules: a manager cannot score their own scorecard; the reviewer is the employee's manager **at the cycle's assessment start** **[AK1]**; Payroll Officer/Approver get **no** access by default.

---

## 4. Future-state workflow

`Cycle created → Scorecards generated → Goal setting (employee/manager) → Goals approved → Mid-cycle check-ins (optional) → Self-evaluation (only if HR requires it for this person) → HR screening → HR sends to manager → Manager evaluation → HR final review → HR finalize & lock → Employee acknowledges`

**Who self-evaluates is HR's choice.** When creating the cycle, HR sets self-evaluation to one of: *required for everyone*, *not required for anyone*, or *required for selected people* (chosen by department, job, job level, or by name). HR can change it for one person until that person's self-evaluation has started. The setting is stored on each scorecard, so the employee and manager always see whether a self-evaluation is expected.

**The order is fixed, and HR passes the scorecard along at every step:** employee self-evaluation (if required) → **HR** → manager → **HR**. When the employee submits, the scorecard goes to HR, not to the manager. HR checks it and either returns it to the employee (with a reason) or sends it to the manager. The manager can only evaluate after HR sends it. When the manager submits, it goes back to HR for final review. For people HR did not require to self-evaluate, the scorecard starts in HR's queue, and HR sends it to the manager when the assessment period opens. If the employee misses the deadline, HR can waive the self-evaluation (with a reason) and send it to the manager. HR can send many scorecards at once.

| Step | Trigger | Actor | Action | Output | Rule |
|---|---|---|---|---|---|
| 1 | HR action | HR | Create cycle (name, period, phase dates, rating scale, eligible population filter, **self-evaluation setting**) | `review_cycle` draft | Period ≤ 12 months; phase dates in order |
| 2 | HR opens goal setting | System | Generate one scorecard per eligible employee from the job/position template (or empty) | `scorecard` per employee | Eligibility: active, hired ≥ N days before period end **[AK2: N = 30, tenant setting]** |
| 3 | Goal-setting window | Employee / Manager | **Employee enters their own KPIs with details** (pick from the KPI library or write a new one): title, description, how it is measured, measure type, unit, target (number or %), **weight in %**, target date, and optional supporting files. The screen shows the running weight total (e.g. "85% of 100%"). Manager may add or edit too | Draft items | Weights sum = 100%; 1–15 items **[AK3]**; employee-written KPIs need the same goal approval (step 4) |
| 4 | Submit goals | Employee or Manager | Route via workflow `performance.goals` | Approved goals | Default flow: manager approves; tenant may add HR step |
| 5 | Optional | Either | Check-in notes and interim actuals | `scorecard_check_in` | Doesn't change weights or targets |
| 6 | Assessment opens, **only for people HR marked as required** | Employee | Per KPI: enter the **actual result** (number, or **% accomplished** for `percent` KPIs), self-score, comment, and evidence files; the screen shows the computed achievement % and the weighted total as they type; submit | Self-evaluation → HR queue (status `hr_screening`), HR notified | Not shown at all to people HR did not require; missed deadline → only HR can waive (reason required) |
| 7 | Self-evaluation submitted, waived, or not required | HR | Check the scorecard; **return to employee** (reason required) or **send to manager** (single or bulk) | Status `manager_evaluation`, manager notified | Manager cannot open the evaluation before HR sends it |
| 8 | HR sends to manager | Manager | Sees the self-evaluation; enters manager score + comment per item, overall comment, submits | Manager evaluation → HR queue (status `hr_review`), HR notified | Manager score is the one that counts |
| 9 | Manager submits | HR | Final review; either **return to manager** (reason required) or finalize (single or bulk) | Locked scorecard, computed overall score + rating label | Lock is immutable (§7) |
| 10 | Finalized | Employee | Acknowledge (optionally comment) | Acknowledgement timestamp | Acknowledge ≠ agree; employee comment stored |

**Exception paths.** Goal rejected → back to draft with reason. Manager changes mid-cycle → open scorecards move to the new manager, history kept. Employee separated mid-cycle → scorecard closed as `withdrawn`, not scored. Deadline missed → reminder via C5 at T-3 days and T+1; HR can extend per person. Target changed after approval → requires re-approval through the same workflow.

---

## 5. Data model

All tables follow main BRS §8.2 (tenant_id + RLS, UUID v7, soft delete, version, audit columns). Scores and weights are `NUMERIC`, never float. Migration: next free number (`0032_performance_kpi.sql`; see D311).

### 5.1 Source of truth

| Data | Source of truth | System may modify? | Notes |
|---|---|---|---|
| Employee, job, manager | Core HR (C7) | No (read only) | Snapshotted onto scorecard at generation |
| Attendance/leave actuals | T&A (C9), Leave (C8) | No (read only) | Pulled for `system` KPIs at assessment open and on refresh |
| KPI library, templates, rating scale | This module | Yes (HR) | Versioned; cycles reference the version used |
| Scores and ratings | This module | Yes until locked | Locked = immutable |

### 5.2 Entities

```
rating_scale            id, tenant_id, name, is_active
rating_scale_band       id, rating_scale_id, min_score NUMERIC(7,4), max_score NUMERIC(7,4),
                        label text (e.g. "Meets expectations"), sort int
                        -- bands contiguous, non-overlapping, cover scale min..max
kpi_definition          id, tenant_id, code text UNIQUE per tenant, name, description,
                        measure_type CHECK IN ('higher_better','lower_better','percent','binary','scale','system'),
                        unit text (%, count, PHP, days), system_source text NULL
                        (e.g. 'attendance.tardy_count', 'attendance.absence_days', 'leave.unplanned_days'),
                        is_active
kpi_template            id, tenant_id, name, job_id NULL, position_id NULL, is_active
kpi_template_item       id, kpi_template_id, kpi_definition_id, weight NUMERIC(5,2), default_target NUMERIC(18,4) NULL
review_cycle            id, tenant_id, name, period_start date, period_end date,
                        goal_setting_open/close date, assessment_open/close date,
                        rating_scale_id, achievement_cap_pct NUMERIC(6,2),
                        self_eval_mode CHECK IN ('all','none','selected'),
                        self_eval_selection jsonb NULL  -- department/job/job_level/employee ids when 'selected'
                        status CHECK IN ('draft','goal_setting','in_progress','assessment','finalized','cancelled')
scorecard               id, tenant_id, review_cycle_id, employee_id, reviewer_employee_id,
                        job_snapshot jsonb, self_eval_required bool NOT NULL,
                        self_eval_waived_by uuid NULL, self_eval_waive_reason text NULL,
                        status CHECK IN ('draft','goals_submitted','goals_approved',
                        'self_evaluation','hr_screening','manager_evaluation','hr_review',
                        'finalized','withdrawn'),
                        -- only HR moves hr_screening → manager_evaluation and hr_review → finalized
                        overall_score NUMERIC(7,4) NULL, rating_label text NULL,
                        locked_at timestamptz NULL, locked_by uuid NULL,
                        acknowledged_at timestamptz NULL, employee_comment text NULL,
                        UNIQUE (review_cycle_id, employee_id)
scorecard_item          id, scorecard_id, kpi_definition_id NULL (NULL = KPI written by the employee/manager),
                        title, description text NULL, how_measured text NULL, target_date date NULL,
                        created_by_role CHECK IN ('employee','manager','hr','template'), unit,
                        measure_type, weight NUMERIC(5,2), target NUMERIC(18,4) NULL, actual NUMERIC(18,4) NULL,
                        actual_source CHECK IN ('manual','system'), self_score NUMERIC(7,4) NULL,
                        manager_score NUMERIC(7,4) NULL, achievement_pct NUMERIC(7,2) NULL,
                        self_comment, manager_comment, sort int
scorecard_item_file     id, tenant_id, scorecard_item_id, uploaded_by, stage CHECK IN ('goal','evidence'),
                        file_name, content_type, size_bytes, object_key
                        -- same handling as certificate attachments (D284): PDF/PNG/JPEG/.docx checked by
                        -- content, 5 MB each, virus-scanned, encrypted per file, opening logged in access_log
scorecard_check_in      id, scorecard_id, author_id, note text, created_at
scorecard_reopen        id, scorecard_id, reason text NOT NULL, requested_by, approved_by, created_at,
                        previous_overall_score, previous_rating_label
```

### 5.3 Scoring rules (tenant-configurable data, not code constants)

| measure_type | achievement % | Item score |
|---|---|---|
| `higher_better` | actual ÷ target × 100, capped at cycle `achievement_cap_pct` **[AK4: default 120]** | Mapped linearly onto the rating scale's range |
| `lower_better` | target ÷ actual × 100 (actual = 0 → cap), capped | Same |
| `percent` | the % accomplished the employee enters (0 up to the cap), checked by the manager | Same |
| `binary` | met = 100, not met = 0 | Same |
| `scale` | n/a | Manager picks a value within the scale range |
| `system` | As higher/lower per definition, actual pulled from source | Same; manager may override with reason |

Overall score = Σ(item manager_score × weight) ÷ 100, stored to 4 dp, half-up rounding; rating label = band containing the overall score. Self-scores are informational only. Default rating scale seeded per tenant: 1.00–5.00, five bands **[AK5]**; tenants edit freely.

### 5.4 Validation

Weights per scorecard = 100.00 exactly (on submit, not on draft save). Target required for `higher_better`/`lower_better`; must be > 0. Scores within the scale range. `system` KPIs require a valid `system_source`. A cycle can't be finalized while any scorecard has not reached `hr_review` unless HR marks it `withdrawn` with a reason.

### 5.5 Retention

Finalized scorecards kept for employment + **[AK6: 3 years]**, then included in the existing erasure flow (D-series privacy work): comments blanked, scores kept only as anonymized aggregates. Privacy export (existing) includes the person's scorecards.

---

## 6. Component specification — C14 Performance (KPI)

| Aspect | Spec |
|---|---|
| Location | `platform/performance/` (domain + API routes, same layout as `platform/leave`), web `apps/web/src/staff/performance*.tsx` + ESS pages, phone `apps/mobile/src/screens/performance.tsx` |
| API | `/v1/performance/cycles`, `/kpis`, `/templates`, `/rating-scales`, `/scorecards`, `/scorecards/:id/items`, `/:id/submit-goals`, `/:id/self-assess`, `/:id/manager-assess`, `/:id/finalize`, `/:id/reopen`, `/:id/acknowledge`; OpenAPI updated in `docs/openapi` |
| Workflow | Two new workflow types in C4: `performance.goals` (goal approval) and `performance.reopen` (HR head approves reopen); editable in the workflow editor like leave/OT |
| Notifications | New templates in C5, editable in Settings: goals submitted / approved / rejected, assessment open, reminder, finalized (ask to acknowledge) |
| Jobs | Scheduler: phase transitions on dates, reminders, `system` KPI actuals refresh (nightly during assessment) |
| Screens (web) | HR: Cycles, KPI library, Templates, Rating scale, Cycle progress (table: employee, status, score, rating; tabs "To screen" and "Final review"; bulk send to manager, bulk finalize). Manager: Team scorecards. Employee: My scorecard |
| Screens (phone) | Employee: My scorecard (view, self-assess, acknowledge). Manager: approve goals, score team. Library/cycle admin stays web-only |
| Reports (C11) | Cycle completion by department; rating distribution by department; KPI achievement by KPI code. CSV export with `performance.view_all` |
| UI | Design system v2, Tailwind, compact light style, tables-as-cards on phone, existing CSP and contrast tests apply |

---

## 7. Controls and audit

| Control | Spec |
|---|---|
| Audit | Every create/update/submit/approve/finalize/reopen writes to the audit log **in the same transaction** (hash chain, C3) with before/after |
| Access log | Reads of finalized scorecards by anyone other than the employee are written to `access_log` |
| Lock | `finalized` scorecards and their items are immutable at the DB layer (trigger), same pattern as locked payroll runs |
| Reopen | Needs reason + `performance.reopen` workflow approval; previous score and label kept in `scorecard_reopen`; employee notified |
| Separation | Reviewer ≠ employee; finalizer may not finalize their own scorecard |
| Tenant isolation | All tables RLS; added to the AC-01 cross-tenant endpoint list |
| No pay linkage | Module has no write path into payroll; enforced by lint boundary (no import of `platform/payroll` from `platform/performance`) |

---

## 8. Acceptance criteria

| ID | Criterion | Pass condition |
|---|---|---|
| AC-K01 | Full cycle lifecycle | Integration test walks a cycle draft → finalized; each transition audited |
| AC-K02 | Weight validation | Submit with weights ≠ 100.00 → 422; 100.00 accepted; draft save allowed at any total |
| AC-K03 | Goal approval via workflow | Submitted goals create a `performance.goals` request; approve/reject updates the scorecard; rejection needs reason |
| AC-K04 | Deterministic scoring | Table-driven unit tests per measure_type incl. cap, actual = 0, rounding at 4 dp; overall and band match expected |
| AC-K05 | System KPI actuals | Fake attendance data for a test employee produces the expected tardy count on the item; manual override needs reason |
| AC-K06 | Lock is immutable | API and direct SQL update on a finalized scorecard both fail; reopen path works and keeps previous values |
| AC-K07 | Privacy and scope | Employee sees own only; manager sees team only; payroll role refused; other tenant gets 404; finalized-score reads logged |
| AC-K08 | Mid-cycle changes | Manager change moves open scorecards; separated employee's scorecard becomes `withdrawn` |
| AC-K09 | Notifications | Each template fires once at its trigger; respects quiet hours and preferences |
| AC-K11 | HR controls self-evaluation and sits between every step | With mode `selected`, only chosen people get a self-evaluation; employee submit moves the scorecard to `hr_screening` (not to the manager) and notifies HR; manager evaluation is refused until HR sends it; manager submit moves it to `hr_review`; HR "return to employee", "return to manager" and "waive" each need a reason and are audited; HR bulk send works |
| AC-K12 | Employee enters own KPIs with details and percentages | Employee adds a KPI (library or new) with title, description, how measured, measure type, unit, target, weight %, target date and a file; at self-evaluation enters actual or % accomplished and sees the computed achievement % and weighted total; % outside 0..cap refused; it saves as draft, goes through goal approval, and is visible to manager and HR; a wrong file type or oversize file is refused; another employee cannot read it or its file; file opens are access-logged |
| AC-K10 | UI | e2e (web) and phone tests for My scorecard, Team scorecards, Cycle progress; axe clean; no horizontal scroll at 390 px |

All tests use fake data only.

---

## 9. Build plan (runs after the owner approves §0)

| Block | What gets built | Done when |
|---|---|---|
| **K0** | Owner approves scope change and red-lines [AK1–AK7]; decision logged | **Done 2026-11-24**: D304–D311 in `decisions.md` |
| **K1** | Migration, RLS, rating scale + KPI library + templates (API), seed default scale | **Done 2026-11-24** (3449c7a): AC-K02, AC-K04, AC-K07 (data layer) green |
| **K2** | Cycles, scorecard generation, goal setting (employee-entered KPIs with details and files), `performance.goals` workflow, notifications | **Done 2026-11-24** (3449c7a): AC-K01 (to in_progress), AC-K03, AC-K09, AC-K12 green |
| **K3** | Self → HR → manager → HR evaluation order, HR self-evaluation setting and waive, HR screening and final review queues (with bulk send), system KPIs, finalize/lock, reopen, acknowledgement, scheduler jobs | **Done 2026-11-24** (3449c7a): AC-K01 full, AC-K05, AC-K06, AC-K08, AC-K11 green |
| **K4** | Web screens (HR, manager, employee) and reports | **Done 2026-11-24** (a60bc72): AC-K10 (web) green |
| **K5** | Phone screens, privacy export/erasure hooks, docs (data dictionary, OpenAPI, walkthrough) | **Done 2026-11-24** except one pre-existing failure (see progress.md): AC-K10 (phone) green; full suite green |

**Cut order:** (1) check-ins, (2) system KPIs (keep manual), (3) phone manager scoring (keep web), (4) reports beyond completion status.
**Never cut:** weight validation, lock immutability, audit in-transaction, privacy scope, RLS.

---

## 10. Decisions (approved 2026-11-24: DK-1..DK-7 = D304..D310; AK1-AK7 accepted = D311)

| # | Decision | Reason | Trade-off | Revisit trigger |
|---|---|---|---|---|
| DK-1 | Pull a narrow KPI slice forward from Phase 3 | Customer demand; reuses existing engines | Adds scope before pilot | Pilot readiness slips |
| DK-2 | Manager score is the official score; self-score informational | Common SME practice; simple | No blended scoring | Tenants ask for weighted self-score |
| DK-3 | Rating scale and cap are tenant data, not code | Matches rules-as-data doctrine | More setup | — |
| DK-4 | No link to payroll/bonus in this phase | Pay linkage raises labor-law and audit stakes | Customers compute bonus outside | Payroll specialist + labor-law reviewer assigned |
| DK-5 | Finalized scorecards locked like payroll runs; reopen via workflow | Trust in ratings, audit | Small HR friction | — |
| DK-6 | Probationary-regularization evaluation out of scope | Legal standards must be reviewed by labor-law reviewer | Tenants keep their own forms | Labor-law reviewer assigned |
| DK-7 | HR decides who self-evaluates (all / none / selected people); order is always self → HR → manager → HR; employee enters own KPI details incl. weight % and % accomplished | Owner red-lines 2026-11-23 and 2026-11-24 | HR becomes a step in every scorecard (more HR work; bulk send offsets it) | Tenants want the manager to receive self-evaluations directly |

---

## 11. Out of scope and future work

Bonus/merit-increase computation from ratings (needs payroll SME and labor-law review); 360/peer feedback; calibration and 9-box; OKRs and cascading company goals; competency/behavioural ratings; probationary evaluations; development plans (links to future L&D); AI-drafted comments or summaries; HR analytics KPIs (headcount, turnover, absenteeism dashboards) as a separate small addendum if wanted. The schema supports these without re-architecture; pay linkage would be the first item requiring a new controls section.

---

## Appendix: assumptions to red-line

| ID | Assumption |
|---|---|
| AK1 | Reviewer is the manager at assessment start; earlier manager's notes stay visible |
| AK2 | Eligible if hired ≥ 30 days before period end (tenant setting) |
| AK3 | 1–15 KPI items per scorecard |
| AK4 | Achievement cap default 120% (tenant/cycle setting) |
| AK5 | Default rating scale 1.00–5.00 with five bands, editable |
| AK6 | Retain finalized scorecards for employment + 3 years, subject to DPO review |
| AK7 | "KPI" here means employee performance scorecards, not company HR-metrics dashboards |
