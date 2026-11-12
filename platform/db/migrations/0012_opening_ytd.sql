-- Opening year-to-date figures (go-live gate gap, D118): a company that starts part-way through a year brings, for each person, the
-- taxable income and the tax already withheld by its previous payroll up to a cut-over date, so annualised withholding is right from
-- the first run. Figures are loaded by a payroll officer from the previous provider's register; nothing here is a statutory figure.
--
-- Taxable income means what this system calls it for a run: taxable earnings less pre-tax deductions (the same definition the year to
-- date is built from, so the two can be added). One current row per person and tax year; a correction replaces it (the old row is kept
-- as history, soft-deleted). Once the person has a locked, paid or posted run in that tax year the row can no longer change, because that
-- run's result depends on it and locked runs are immutable (the recompute check would otherwise stop matching).
CREATE TABLE payroll_opening_ytd (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  employee_id    uuid NOT NULL,
  tax_year       integer NOT NULL CHECK (tax_year BETWEEN 2000 AND 2100),
  through_date   date NOT NULL,
  taxable_income numeric(18,4) NOT NULL CHECK (taxable_income >= 0),
  tax_withheld   numeric(18,4) NOT NULL CHECK (tax_withheld >= 0),
  source         text NOT NULL CHECK (length(btrim(source)) BETWEEN 3 AND 200),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  deleted_at     timestamptz,
  version        integer NOT NULL DEFAULT 1,
  CHECK (extract(year FROM through_date) = tax_year),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX payroll_opening_ytd_current_uq ON payroll_opening_ytd (tenant_id, employee_id, tax_year) WHERE deleted_at IS NULL;

CREATE FUNCTION payroll_opening_ytd_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
       OR NEW.taxable_income <> OLD.taxable_income OR NEW.tax_withheld <> OLD.tax_withheld THEN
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
CREATE TRIGGER payroll_opening_ytd_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_opening_ytd FOR EACH ROW EXECUTE FUNCTION payroll_opening_ytd_guard();
CREATE TRIGGER payroll_opening_ytd_touch BEFORE UPDATE ON payroll_opening_ytd FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER payroll_opening_ytd_no_truncate BEFORE TRUNCATE ON payroll_opening_ytd FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

ALTER TABLE payroll_opening_ytd ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_opening_ytd FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_opening_ytd TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON payroll_opening_ytd TO northgate_app;
