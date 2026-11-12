-- Block 12: wiring statutory rules into payroll runs (D92), and payroll outputs: payslips, register, bank file, journal, remittance
-- data, parallel-run import (BRS C10, 12). Outputs are generated from locked runs, stored encrypted with a hash, and never the
-- source of anything: they can always be regenerated. No statutory figure is stored here.

-- When a component applies, how a monthly figure is spread over a semi-monthly month, and which agency a component is remitted to.
ALTER TABLE pay_component
  ADD COLUMN apply_when    text NOT NULL DEFAULT 'always' CHECK (apply_when IN ('always', 'year_end', 'not_year_end')),
  ADD COLUMN monthly_basis text NOT NULL DEFAULT 'whole' CHECK (monthly_basis IN ('whole', 'split', 'last_period')),
  ADD COLUMN remit_agency  text CHECK (remit_agency IN ('sss', 'philhealth', 'pagibig', 'bir')),
  ADD COLUMN remit_part    text CHECK (remit_part IN ('employee', 'employer', 'ec', 'tax')),
  ADD CONSTRAINT pay_component_remit_pair CHECK ((remit_agency IS NULL) = (remit_part IS NULL)),
  ADD CONSTRAINT pay_component_remit_kind CHECK (remit_part IS NULL
    OR (remit_part = 'employee' AND kind = 'deduction') OR (remit_part IN ('employer', 'ec') AND kind = 'employer_contribution') OR (remit_part = 'tax' AND kind = 'tax'));

-- A generated output. Append-only for every role; a regenerated output is a new row. Payslips, the register, bank files and the
-- journal need a run that is locked, paid or posted (BRS 12: reports derive only from locked runs); remittance and BIR data are
-- built from the locked runs of a period; a parallel-run comparison may use a computed run.
CREATE TABLE payroll_output (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  run_id       uuid,
  kind         text NOT NULL CHECK (kind IN ('payslip', 'register', 'bank_file', 'journal', 'remittance', 'bir_data', 'parallel_comparison')),
  employee_id  uuid,
  label        text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
  content_type text NOT NULL,
  storage_key  text NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes >= 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  params       jsonb NOT NULL DEFAULT '{}'::jsonb,
  generated_by uuid,
  generated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_run (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'payslip') = (employee_id IS NOT NULL)),
  -- remittance and BIR data span the locked runs of a period (the service checks that), so they belong to no single run
  CHECK ((kind IN ('remittance', 'bir_data')) = (run_id IS NULL))
);
CREATE INDEX payroll_output_run_idx ON payroll_output (tenant_id, run_id, kind, generated_at DESC);
CREATE INDEX payroll_output_employee_idx ON payroll_output (tenant_id, employee_id, kind, generated_at DESC) WHERE employee_id IS NOT NULL;

CREATE FUNCTION payroll_output_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'payroll_output is append-only' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.kind IN ('payslip', 'register', 'bank_file', 'journal') THEN
    SELECT status INTO s FROM payroll_run WHERE id = NEW.run_id;
    IF s IS NULL OR s NOT IN ('locked', 'paid', 'posted') THEN
      RAISE EXCEPTION 'this output can only be generated from a locked, paid or posted run' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_output_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_output FOR EACH ROW EXECUTE FUNCTION payroll_output_guard();

-- A bank's file layout, uploaded as data by the tenant (BRS 11: no bank API). The layout is JSON checked by the application.
CREATE TABLE bank_file_template (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  layout     jsonb NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);
CREATE TRIGGER bank_file_template_touch BEFORE UPDATE ON bank_file_template FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Which account a payroll component posts to in the journal file. `account` is debited for an earning or an employer
-- contribution and credited for a deduction or tax; an employer contribution also needs `counter_account` (the liability).
-- The code NET_PAY is the account credited with net pay.
CREATE TABLE journal_mapping (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  code            text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  account         text NOT NULL CHECK (length(btrim(account)) BETWEEN 1 AND 50),
  counter_account text CHECK (counter_account IS NULL OR length(btrim(counter_account)) BETWEEN 1 AND 50),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);
CREATE TRIGGER journal_mapping_touch BEFORE UPDATE ON journal_mapping FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Parallel run (AC-27): the customer's current payroll results, imported per person and component for a period, to compare with a run.
CREATE TABLE parallel_import (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  pay_group_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end   date NOT NULL,
  label        text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),
  source_hash  text NOT NULL,
  row_count    integer NOT NULL CHECK (row_count > 0),
  imported_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  FOREIGN KEY (tenant_id, pay_group_id) REFERENCES pay_group (tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, pay_group_id, period_start, period_end, source_hash)
);
CREATE TABLE parallel_import_row (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  import_id      uuid NOT NULL,
  employee_no    text NOT NULL,
  component_code text NOT NULL,
  amount         numeric(18,4) NOT NULL,
  FOREIGN KEY (tenant_id, import_id) REFERENCES parallel_import (tenant_id, id),
  UNIQUE (import_id, employee_no, component_code)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payroll_output', 'bank_file_template', 'journal_mapping', 'parallel_import', 'parallel_import_row'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON payroll_output, parallel_import, parallel_import_row TO northgate_app;
GRANT SELECT, INSERT, UPDATE ON bank_file_template, journal_mapping TO northgate_app;
