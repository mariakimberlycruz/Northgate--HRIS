-- 13th month pay, final pay and the year-to-date figures they need (decision D336). No statutory figure is here: the amounts come from the
-- Country Pack rules ph.thirteenth_month_pay and ph.thirteenth_month_taxable_excess, through pay components that point at them.
--
-- 1. A pay component can play a SPECIAL part the engine knows how to time and split:
--    'thirteenth_month'          the 13th month pay itself (rule asks for basic_salary_earned_in_year); paid in a run whose pay date is in
--                                December on or before the 24th, in the run that closes the year, and at separation; each time only what
--                                is due and not yet paid (cumulative), so paying it early and topping it up never pays twice.
--    'thirteenth_month_taxable'  the part of 13th month pay and other benefits over the exemption ceiling (rule asks for benefits_total);
--                                it never adds money, it moves that part of the 13th month line into a taxable line.
--    At most one active component per special part.
-- 2. Opening year-to-date figures can also carry the basic salary earned and the 13th month already paid before the cut-over, so a company
--    that starts mid-year pays the right 13th month. Both optional; both under the same lock guard as the other figures.
-- 3. A leave type can be converted to cash at separation (final pay). The conversion is written to the leave ledger when the run locks,
--    pointing at the run (ref_type 'payroll_run').

ALTER TABLE pay_component ADD COLUMN special text CHECK (special IS NULL OR special IN ('thirteenth_month', 'thirteenth_month_taxable'));
ALTER TABLE pay_component ADD CONSTRAINT pay_component_special_is_rule_earning CHECK (special IS NULL OR (source = 'rule' AND kind = 'earning' AND monthly_basis = 'whole' AND apply_when = 'always'));
CREATE UNIQUE INDEX pay_component_special_uq ON pay_component (tenant_id, special) WHERE special IS NOT NULL AND active AND deleted_at IS NULL;

ALTER TABLE payroll_opening_ytd
  ADD COLUMN basic_earned    numeric(18,4) CHECK (basic_earned IS NULL OR basic_earned >= 0),
  ADD COLUMN thirteenth_paid numeric(18,4) CHECK (thirteenth_paid IS NULL OR thirteenth_paid >= 0);

CREATE OR REPLACE FUNCTION payroll_opening_ytd_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  emp uuid;
  yr  integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'opening year-to-date figures are never deleted; a correction replaces them' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  emp := NEW.employee_id;
  yr := NEW.tax_year;
  IF TG_OP = 'UPDATE' THEN
    -- only the soft delete of a replaced row, and the bookkeeping columns, may change
    IF NEW.employee_id <> OLD.employee_id OR NEW.tax_year <> OLD.tax_year OR NEW.through_date <> OLD.through_date
       OR NEW.taxable_income <> OLD.taxable_income OR NEW.tax_withheld <> OLD.tax_withheld
       OR NEW.basic_earned IS DISTINCT FROM OLD.basic_earned OR NEW.thirteenth_paid IS DISTINCT FROM OLD.thirteenth_paid THEN
      IF EXISTS (SELECT 1 FROM payroll_run_employee e JOIN payroll_run r ON r.id = e.run_id
                  WHERE e.employee_id = OLD.employee_id AND r.status IN ('locked', 'paid', 'posted') AND extract(year FROM r.period_end) = OLD.tax_year) THEN
        RAISE EXCEPTION 'this person has a locked payroll run in that tax year, so the opening figures can no longer change' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND EXISTS (
         SELECT 1 FROM payroll_run_employee e JOIN payroll_run r ON r.id = e.run_id
          WHERE e.employee_id = OLD.employee_id AND r.status IN ('locked', 'paid', 'posted') AND extract(year FROM r.period_end) = OLD.tax_year) THEN
      RAISE EXCEPTION 'this person has a locked payroll run in that tax year, so the opening figures can no longer change' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM payroll_run_employee e JOIN payroll_run r ON r.id = e.run_id
              WHERE e.employee_id = emp AND r.status IN ('locked', 'paid', 'posted') AND extract(year FROM r.period_end) = yr) THEN
    RAISE EXCEPTION 'this person has a locked payroll run in that tax year, so opening figures cannot be added' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE leave_type ADD COLUMN convert_on_separation boolean NOT NULL DEFAULT false;

ALTER TABLE leave_ledger DROP CONSTRAINT leave_ledger_ref_type_check;
ALTER TABLE leave_ledger ADD CONSTRAINT leave_ledger_ref_type_check CHECK (ref_type IN ('leave_request', 'leave_policy', 'adjustment', 'overtime_request', 'leave_type', 'payroll_run'));
-- one conversion per person, leave type and run, however often the lock is retried
CREATE UNIQUE INDEX leave_ledger_payroll_conversion_uq ON leave_ledger (tenant_id, employee_id, leave_type_id, ref_id) WHERE ref_type = 'payroll_run';

-- a final-pay leave conversion line points at the leave type it converts
ALTER TABLE payroll_line DROP CONSTRAINT payroll_line_ref_type_check;
ALTER TABLE payroll_line ADD CONSTRAINT payroll_line_ref_type_check CHECK (ref_type IN ('payroll_adjustment', 'loan_installment', 'employee_pay_item', 'leave_type'));
