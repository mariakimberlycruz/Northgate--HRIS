-- Documents and pay items (decisions D180 to D182).
--  1. document_settings: each company's own letterhead (logo, legal name, address, registration line, colour, footer, signatory) and the
--     layout of its payslips, certificates of employment and report PDFs, as data. No row = the built-in defaults.
--  2. Pay items HR creates: a pay component with source 'item' is an earning or a deduction the company defines itself (transport
--     allowance, HMO share, canteen, bonus, commission, cash advance...). It is given to a person either as a recurring amount every pay
--     (employee_pay_item) or once, through a payroll adjustment that now names the component.
--  3. coe_request: an employee's request for a certificate of employment, and what was certified when HR issued it.

-- 1 -------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE document_settings (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  legal_name        text CHECK (legal_name IS NULL OR length(btrim(legal_name)) BETWEEN 1 AND 150),
  address           text CHECK (address IS NULL OR length(address) <= 300),
  registration_line text CHECK (registration_line IS NULL OR length(registration_line) <= 200),
  primary_color     text NOT NULL DEFAULT '#0F1B33' CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  footer_text       text CHECK (footer_text IS NULL OR length(footer_text) <= 300),
  signatory_name    text CHECK (signatory_name IS NULL OR length(signatory_name) <= 120),
  signatory_title   text CHECK (signatory_title IS NULL OR length(signatory_title) <= 120),
  logo              bytea CHECK (logo IS NULL OR octet_length(logo) <= 524288),
  logo_type         text CHECK (logo_type IS NULL OR logo_type IN ('png', 'jpeg')),
  logo_sha256       text,
  payslip           jsonb NOT NULL DEFAULT '{}'::jsonb,
  coe               jsonb NOT NULL DEFAULT '{}'::jsonb,
  report            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_by        uuid,
  deleted_at        timestamptz,
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id),
  CHECK ((logo IS NULL) = (logo_type IS NULL))
);

-- 2 -------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE pay_component DROP CONSTRAINT pay_component_source_check;
ALTER TABLE pay_component ADD CONSTRAINT pay_component_source_check CHECK (source IN ('rule', 'allowance', 'item'));
ALTER TABLE pay_component ADD CONSTRAINT pay_component_item_kind CHECK (source <> 'item' OR kind IN ('earning', 'deduction'));

-- A recurring amount given to one person every pay, from start_date to end_date. Rows are never edited in place: a new amount is a new
-- row, and stopping one sets stopped_at (and stopped_from), so a locked run can always be recomputed from the rows as they were then.
CREATE TABLE employee_pay_item (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  employee_id   uuid NOT NULL,
  component_id  uuid NOT NULL,
  amount        numeric(18,4) NOT NULL CHECK (amount > 0),
  start_date    date NOT NULL,
  end_date      date,
  note          text CHECK (note IS NULL OR length(note) <= 200),
  stopped_at    timestamptz,
  stopped_from  date,
  stopped_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_by    uuid,
  deleted_at    timestamptz,
  version       integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES pay_component (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK ((stopped_at IS NULL) = (stopped_from IS NULL))
);
CREATE INDEX employee_pay_item_employee_idx ON employee_pay_item (tenant_id, employee_id);

CREATE FUNCTION employee_pay_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employee_id IS DISTINCT FROM OLD.employee_id OR NEW.component_id IS DISTINCT FROM OLD.component_id OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.start_date IS DISTINCT FROM OLD.start_date OR NEW.end_date IS DISTINCT FROM OLD.end_date OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A pay item is not edited in place: stop it and add a new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.stopped_at IS NOT NULL AND (NEW.stopped_at IS DISTINCT FROM OLD.stopped_at OR NEW.stopped_from IS DISTINCT FROM OLD.stopped_from) THEN
    RAISE EXCEPTION 'A stopped pay item stays stopped' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER employee_pay_item_guard BEFORE UPDATE ON employee_pay_item FOR EACH ROW EXECUTE FUNCTION employee_pay_item_guard();

-- a payroll line can point at the recurring item it came from
ALTER TABLE payroll_line DROP CONSTRAINT payroll_line_ref_type_check;
ALTER TABLE payroll_line ADD CONSTRAINT payroll_line_ref_type_check CHECK (ref_type IN ('payroll_adjustment', 'loan_installment', 'employee_pay_item'));

-- a one-off payment or deduction can name the pay component it is (bonus, commission, cash advance...)
ALTER TABLE payroll_adjustment ADD COLUMN component_id uuid;
ALTER TABLE payroll_adjustment ADD CONSTRAINT payroll_adjustment_component_fk FOREIGN KEY (tenant_id, component_id) REFERENCES pay_component (tenant_id, id);

-- 3 -------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE coe_request (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  employee_id     uuid NOT NULL,
  requested_by    uuid NOT NULL,
  purpose         text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 200),
  include_salary  boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'rejected', 'cancelled')),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  -- what was certified, frozen when issued (the PDF is drawn from it on each download); the salary, if certified, is encrypted
  snapshot        jsonb,
  salary_enc      bytea,
  reference_no    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_by      uuid,
  deleted_at      timestamptz,
  version         integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference_no),
  -- an issued certificate keeps its snapshot, unless the person was erased (then the row keeps only that a certificate existed)
  CHECK (status <> 'issued' OR snapshot IS NOT NULL OR purpose = '[erased]'),
  CHECK (status = 'issued' OR (snapshot IS NULL AND salary_enc IS NULL))
);
CREATE INDEX coe_request_employee_idx ON coe_request (tenant_id, employee_id);
CREATE INDEX coe_request_pending_idx ON coe_request (tenant_id) WHERE status = 'pending';

-- isolation, touch, grants ----------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_settings', 'employee_pay_item', 'coe_request'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON document_settings, employee_pay_item, coe_request TO northgate_app;
