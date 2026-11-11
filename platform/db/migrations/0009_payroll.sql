-- Block 10: payroll engine core (BRS C10). Pay groups, pay components, runs with a state machine, per-employee results and lines,
-- adjustments and loans. A locked run is immutable (BRS G6, AC-25), enforced here by triggers as well as in the application.
-- This migration holds the framework only: no statutory rate, bracket or ceiling. Statutory and policy figures are published
-- rules (Blocks 7 and 11) that pay components point at.

-- A pay group: who is paid together, how often, and the length of their working day. hours_per_day is tenant policy and is
-- required, never defaulted.
CREATE TABLE pay_group (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  code          text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  frequency     text NOT NULL CHECK (frequency IN ('monthly', 'semi_monthly')),
  hours_per_day numeric(4,2) NOT NULL CHECK (hours_per_day > 0 AND hours_per_day <= 24),
  active        boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

-- Membership of a pay group, dated; a person is in one group at a time.
CREATE TABLE pay_group_member (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  pay_group_id   uuid NOT NULL,
  employee_id    uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to   date,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (tenant_id, pay_group_id) REFERENCES pay_group (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, employee_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (deleted_at IS NULL)
);

-- A pay component: a line a run can produce. `source` rule: the amount is the result of a published rule (statutory or policy);
-- `allowance`: the amount comes from the employee's compensation record (a monthly amount, split over the periods of the month).
CREATE TABLE pay_component (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  kind       text NOT NULL CHECK (kind IN ('earning', 'deduction', 'employer_contribution', 'tax')),
  source     text NOT NULL CHECK (source IN ('rule', 'allowance')),
  rule_key   text,
  -- earnings: counts toward taxable income. deductions: reduces taxable income (mandatory contributions and the like)
  taxable    boolean NOT NULL DEFAULT true,
  pre_tax    boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 100,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code),
  CHECK ((source = 'rule') = (rule_key IS NOT NULL)),
  CHECK (source <> 'allowance' OR kind = 'earning'),
  CHECK (NOT pre_tax OR kind = 'deduction')
);

-- A pay run for one pay group and period. Prepared by one person, approved by another (AC-26).
CREATE TABLE payroll_run (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  pay_group_id         uuid NOT NULL,
  period_start         date NOT NULL,
  period_end           date NOT NULL,
  pay_date             date NOT NULL,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'computed', 'reviewed', 'approved', 'locked', 'paid', 'posted', 'voided')),
  -- reproducibility: the rule versions the run used, the pack versions behind them, and a hash of every input
  country_pack_version text,
  rule_snapshot        jsonb,
  input_hash           text,
  prepared_by          uuid NOT NULL,
  computed_by          uuid,
  computed_at          timestamptz,
  reviewed_by          uuid,
  reviewed_at          timestamptz,
  review_comment       text,
  approved_by          uuid,
  approved_at          timestamptz,
  locked_by            uuid,
  locked_at            timestamptz,
  paid_at              timestamptz,
  paid_by              uuid,
  payment_reference    text,
  posted_at            timestamptz,
  posted_by            uuid,
  voided_by            uuid,
  voided_at            timestamptz,
  void_reason          text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (period_end >= period_start),
  FOREIGN KEY (tenant_id, pay_group_id) REFERENCES pay_group (tenant_id, id),
  UNIQUE (tenant_id, id),
  -- separation of duties, in the database too: whoever prepared or computed a run can neither approve nor lock it
  CHECK (approved_by IS NULL OR (approved_by IS DISTINCT FROM prepared_by AND approved_by IS DISTINCT FROM computed_by)),
  CHECK (locked_by IS NULL OR (locked_by IS DISTINCT FROM prepared_by AND locked_by IS DISTINCT FROM computed_by)),
  -- a pay group has at most one live run for any day (BRS 8.4)
  EXCLUDE USING gist (tenant_id WITH =, pay_group_id WITH =, daterange(period_start, period_end, '[]') WITH &&) WHERE (status <> 'voided' AND deleted_at IS NULL)
);

-- One employee's result in a run. `status` excluded carries a reason; error carries the message (the run continues).
CREATE TABLE payroll_run_employee (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  run_id           uuid NOT NULL,
  employee_id      uuid NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'computed', 'error', 'excluded')),
  gross            numeric(18,4) NOT NULL DEFAULT 0,
  total_deductions numeric(18,4) NOT NULL DEFAULT 0,
  net              numeric(18,4) NOT NULL DEFAULT 0,
  employer_cost    numeric(18,4) NOT NULL DEFAULT 0,
  error            text,
  exclusion_reason text,
  -- flags that need a person's attention at review (a deduction was deferred to keep net pay above zero...)
  review_flags     jsonb NOT NULL DEFAULT '[]',
  input_hash       text,
  computed_at      timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_run (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, run_id, employee_id),
  CHECK (status <> 'excluded' OR (exclusion_reason IS NOT NULL AND length(btrim(exclusion_reason)) > 0))
);

-- A line of a payslip. Each carries where it came from: the rule version and formula, or the adjustment or loan installment.
CREATE TABLE payroll_line (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  run_id          uuid NOT NULL,
  run_employee_id uuid NOT NULL,
  employee_id     uuid NOT NULL,
  seq             integer NOT NULL,
  component_code  text NOT NULL,
  description     text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('earning', 'deduction', 'employer_contribution', 'tax', 'adjustment')),
  -- money is NUMERIC(18,4); engine lines are rounded half-up to 2 decimals. Earnings that reduce pay (an absence) are negative.
  amount          numeric(18,4) NOT NULL,
  quantity        numeric(18,4),
  rate            numeric(18,4),
  taxable         boolean NOT NULL DEFAULT false,
  pre_tax         boolean NOT NULL DEFAULT false,
  formula_ref     text,
  rule_version_id uuid,
  ref_type        text CHECK (ref_type IN ('payroll_adjustment', 'loan_installment')),
  ref_id          uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_run (tenant_id, id),
  FOREIGN KEY (tenant_id, run_employee_id) REFERENCES payroll_run_employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX payroll_line_run_employee_idx ON payroll_line (tenant_id, run_employee_id, seq);

-- A manual adjustment, or the correction of a locked run, carried into the next run it can join. Positive adds to pay, negative takes from it.
CREATE TABLE payroll_adjustment (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  employee_id    uuid NOT NULL,
  description    text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  amount         numeric(18,4) NOT NULL CHECK (amount <> 0),
  taxable        boolean NOT NULL DEFAULT true,
  effective_date date NOT NULL,
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  corrects_run_id uuid,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'cancelled')),
  applied_run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, corrects_run_id) REFERENCES payroll_run (tenant_id, id),
  FOREIGN KEY (tenant_id, applied_run_id) REFERENCES payroll_run (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX payroll_adjustment_pending_idx ON payroll_adjustment (tenant_id, employee_id) WHERE status = 'pending';

-- A loan and its amortization schedule. An installment is deducted in the first run whose period reaches its due date.
CREATE TABLE loan (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  employee_id   uuid NOT NULL,
  description   text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  principal     numeric(18,4) NOT NULL CHECK (principal > 0),
  periodic_rate numeric(10,8) NOT NULL DEFAULT 0 CHECK (periodic_rate >= 0 AND periodic_rate < 1),
  installments  integer NOT NULL CHECK (installments BETWEEN 1 AND 360),
  first_due     date NOT NULL,
  -- when pay would go below zero, deductions with the highest number are deferred first
  priority      integer NOT NULL DEFAULT 100,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE TABLE loan_installment (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  loan_id        uuid NOT NULL,
  seq            integer NOT NULL,
  due_date       date NOT NULL,
  principal_part numeric(18,4) NOT NULL,
  interest_part  numeric(18,4) NOT NULL,
  amount         numeric(18,4) NOT NULL,
  status         text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'deducted', 'cancelled')),
  run_id         uuid,
  deducted_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loan (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_run (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, loan_id, seq)
);

-- ---------------------------------------------------------------------------------------------------------------
-- Immutability. Once a run is locked (and after: paid, posted) or voided, nothing about it can change except the forward
-- steps locked -> paid -> posted. Not by the application, not by SQL, not by the owner role.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION payroll_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payroll_run % cannot be deleted', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('locked', 'paid', 'posted', 'voided') THEN
    IF OLD.status = 'voided' THEN
      RAISE EXCEPTION 'payroll_run % is voided and cannot change', OLD.id USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- only the forward step, and only the columns that step sets
    IF NOT ((OLD.status = 'locked' AND NEW.status = 'paid') OR (OLD.status = 'paid' AND NEW.status = 'posted') OR NEW.status = OLD.status) THEN
      RAISE EXCEPTION 'payroll_run % is locked and cannot go from % to %', OLD.id, OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.pay_group_id, NEW.period_start, NEW.period_end, NEW.pay_date, NEW.country_pack_version, NEW.rule_snapshot, NEW.input_hash, NEW.prepared_by, NEW.computed_by,
        NEW.computed_at, NEW.reviewed_by, NEW.reviewed_at, NEW.review_comment, NEW.approved_by, NEW.approved_at, NEW.locked_by, NEW.locked_at)
       IS DISTINCT FROM
       (OLD.pay_group_id, OLD.period_start, OLD.period_end, OLD.pay_date, OLD.country_pack_version, OLD.rule_snapshot, OLD.input_hash, OLD.prepared_by, OLD.computed_by,
        OLD.computed_at, OLD.reviewed_by, OLD.reviewed_at, OLD.review_comment, OLD.approved_by, OLD.approved_at, OLD.locked_by, OLD.locked_at) THEN
      RAISE EXCEPTION 'payroll_run % is locked and cannot change', OLD.id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status IN ('paid', 'posted') AND (NEW.paid_at, NEW.paid_by, NEW.payment_reference) IS DISTINCT FROM (OLD.paid_at, OLD.paid_by, OLD.payment_reference) THEN
      RAISE EXCEPTION 'payroll_run % is paid and cannot change', OLD.id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'posted' AND (NEW.posted_at, NEW.posted_by) IS DISTINCT FROM (OLD.posted_at, OLD.posted_by) THEN
      RAISE EXCEPTION 'payroll_run % is posted and cannot change', OLD.id USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_run_guard BEFORE UPDATE OR DELETE ON payroll_run FOR EACH ROW EXECUTE FUNCTION payroll_run_guard();

-- The children of a run follow it: no insert, update or delete once the run is locked or voided.
CREATE FUNCTION payroll_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  st text;
  rid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN rid := OLD.run_id; ELSE rid := NEW.run_id; END IF;
  SELECT status INTO st FROM payroll_run WHERE id = rid;
  IF st IN ('locked', 'paid', 'posted', 'voided') THEN
    RAISE EXCEPTION '% of payroll run % is immutable (run is %)', TG_TABLE_NAME, rid, st USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_run_employee_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_run_employee FOR EACH ROW EXECUTE FUNCTION payroll_child_guard();
CREATE TRIGGER payroll_line_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_line FOR EACH ROW EXECUTE FUNCTION payroll_child_guard();
CREATE TRIGGER payroll_run_no_truncate BEFORE TRUNCATE ON payroll_run FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER payroll_line_no_truncate BEFORE TRUNCATE ON payroll_line FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Adjustments and installments applied to a locked run stay applied.
CREATE FUNCTION payroll_applied_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('applied', 'deducted') AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.amount IS DISTINCT FROM OLD.amount) THEN
    RAISE EXCEPTION '% % was applied to a locked run and cannot change', TG_TABLE_NAME, OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_adjustment_guard BEFORE UPDATE ON payroll_adjustment FOR EACH ROW EXECUTE FUNCTION payroll_applied_guard();
CREATE TRIGGER loan_installment_guard BEFORE UPDATE ON loan_installment FOR EACH ROW EXECUTE FUNCTION payroll_applied_guard();

CREATE TRIGGER pay_group_touch BEFORE UPDATE ON pay_group FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER pay_group_member_touch BEFORE UPDATE ON pay_group_member FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER pay_component_touch BEFORE UPDATE ON pay_component FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER payroll_run_employee_touch BEFORE UPDATE ON payroll_run_employee FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER loan_touch BEFORE UPDATE ON loan FOR EACH ROW EXECUTE FUNCTION touch_row();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pay_group', 'pay_group_member', 'pay_component', 'payroll_run', 'payroll_run_employee', 'payroll_line', 'payroll_adjustment', 'loan', 'loan_installment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON pay_group, pay_group_member, pay_component, payroll_run, payroll_adjustment, loan, loan_installment TO northgate_app;
-- results are rebuilt on recompute while the run is open (the triggers stop it once locked); no run is ever deleted
GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_run_employee, payroll_line TO northgate_app;
