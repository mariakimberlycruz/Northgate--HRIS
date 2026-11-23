-- Leave in hours, and offset earned from overtime (decision D270, owner request 2026-11-20).
--
-- 1. A leave type is counted in days or in hours (`unit`). The amounts already on file (policy amounts, the ledger's `days` column,
--    a request's `days`) are in the type's own unit; the column names stay as they were. A type changes unit only through the API,
--    which converts its balances and policies with a ledger entry ('unit_change') in the same transaction.
-- 2. A request in an hours type may name a time window on one day (start_min / end_min, minutes from that day's midnight, up to
--    2880 for a shift that runs past midnight). Without a window it is whole days, each worth that day's scheduled hours.
-- 3. One leave type per company may be marked `earned_from_overtime` (the offset type). Approved overtime that a person takes as
--    offset instead of pay is added to it as an 'earned' ledger entry pointing at the overtime request.
-- 4. Each employee has an overtime handling: paid (default, as before), offset (always credited as offset hours, never paid), or
--    choice (the person picks per request). Each overtime request records what it was filed as (`credit_as`).
-- 5. attendance_day.leave_minutes: paid leave minutes on a day that is not a whole day of leave (part-day leave), so payroll can pay
--    them on an hourly basis and late / undertime inside the leave are not deducted.

ALTER TABLE leave_type ADD COLUMN unit text NOT NULL DEFAULT 'days' CHECK (unit IN ('days', 'hours'));
ALTER TABLE leave_type ADD COLUMN earned_from_overtime boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX leave_type_offset_uq ON leave_type (tenant_id) WHERE earned_from_overtime AND deleted_at IS NULL;

ALTER TABLE leave_request ADD COLUMN start_min integer CHECK (start_min BETWEEN 0 AND 2879);
ALTER TABLE leave_request ADD COLUMN end_min integer CHECK (end_min BETWEEN 1 AND 2880);
ALTER TABLE leave_request ADD CONSTRAINT leave_request_window_check
  CHECK ((start_min IS NULL) = (end_min IS NULL) AND (start_min IS NULL OR (end_min > start_min AND end_date = start_date AND day_part = 'full')));

ALTER TABLE leave_ledger DROP CONSTRAINT leave_ledger_entry_type_check;
ALTER TABLE leave_ledger ADD CONSTRAINT leave_ledger_entry_type_check
  CHECK (entry_type IN ('accrual', 'use', 'adjustment', 'carry_over', 'expiry', 'conversion', 'reversal', 'earned', 'unit_change'));
ALTER TABLE leave_ledger ADD CONSTRAINT leave_ledger_earned_check CHECK (entry_type <> 'earned' OR days > 0);
ALTER TABLE leave_ledger DROP CONSTRAINT leave_ledger_ref_type_check;
ALTER TABLE leave_ledger ADD CONSTRAINT leave_ledger_ref_type_check CHECK (ref_type IN ('leave_request', 'leave_policy', 'adjustment', 'overtime_request', 'leave_type'));
-- overtime taken as offset is credited once and taken back once, however many times the approval event is delivered
CREATE UNIQUE INDEX leave_ledger_overtime_uq ON leave_ledger (tenant_id, ref_id, entry_type) WHERE ref_type = 'overtime_request' AND entry_type IN ('earned', 'reversal');
-- a unit change is one entry per person, type change and date (today, and each date leave is booked ahead)
CREATE UNIQUE INDEX leave_ledger_unit_change_uq ON leave_ledger (tenant_id, employee_id, ref_id, effective_date) WHERE entry_type = 'unit_change';

ALTER TABLE employee ADD COLUMN overtime_handling text NOT NULL DEFAULT 'paid' CHECK (overtime_handling IN ('paid', 'offset', 'choice'));
ALTER TABLE overtime_request ADD COLUMN credit_as text NOT NULL DEFAULT 'pay' CHECK (credit_as IN ('pay', 'offset'));

ALTER TABLE attendance_day ADD COLUMN leave_minutes integer NOT NULL DEFAULT 0 CHECK (leave_minutes >= 0);
