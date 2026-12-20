-- Settings that make the CGH requests work without waiting for the client's answers (decision D338). Every value has a working default
-- and the company changes it on a screen; nothing here is a statutory figure.
--
-- 1. hr_policy_setting (one row per company): probation length and how early HR and the manager are reminded before it ends; the minimum
--    rest between two shifts of one person (warnings only); the default for when a leave request counts as filed late.
-- 2. leave_type: its own late-filing threshold (empty = the company default) and an optional limit after which late filing is refused.
--    leave_request records whether it was filed late, and how many days after the leave began.
-- 3. OJT: a new employment type 'ojt' and an ojt_profile per trainee (school, course, required hours, dates, supervisor). Rendered hours come
--    from attendance, never typed.
-- 4. pay_component.employment_types: a component applies only to these employment types (empty = everyone), so an OJT allowance can be paid
--    without government deductions, or a deduction kept off some types, by setting, not code.
-- 5. remittance_layout: the company describes an agency's file (columns, order, separator, header and total rows, date and amount format)
--    and the remittance data is written in that layout. No agency layout is built in: the payroll officer copies the agency's current one.

CREATE TABLE hr_policy_setting (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES tenant (id),
  probation_months        integer NOT NULL DEFAULT 6 CHECK (probation_months BETWEEN 1 AND 24),
  probation_reminder_days integer NOT NULL DEFAULT 30 CHECK (probation_reminder_days BETWEEN 0 AND 180),
  min_rest_hours          numeric(4,2) NOT NULL DEFAULT 8 CHECK (min_rest_hours BETWEEN 0 AND 24),
  leave_late_after_days   integer NOT NULL DEFAULT 0 CHECK (leave_late_after_days BETWEEN 0 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

ALTER TABLE leave_type
  ADD COLUMN late_after_days integer CHECK (late_after_days IS NULL OR late_after_days BETWEEN 0 AND 365),
  ADD COLUMN late_max_days   integer CHECK (late_max_days IS NULL OR late_max_days BETWEEN 0 AND 365);
ALTER TABLE leave_request
  ADD COLUMN filed_late boolean NOT NULL DEFAULT false,
  ADD COLUMN late_days  integer CHECK (late_days IS NULL OR late_days >= 0);

ALTER TABLE employment DROP CONSTRAINT IF EXISTS employment_employment_type_check;
ALTER TABLE employment ADD CONSTRAINT employment_employment_type_check CHECK (employment_type IN ('regular', 'probationary', 'project', 'casual', 'contractual', 'ojt'));

CREATE TABLE ojt_profile (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES tenant (id),
  employee_id            uuid NOT NULL,
  school                 text CHECK (school IS NULL OR length(btrim(school)) BETWEEN 1 AND 200),
  course                 text CHECK (course IS NULL OR length(btrim(course)) BETWEEN 1 AND 200),
  required_hours         numeric(7,2) NOT NULL CHECK (required_hours > 0 AND required_hours <= 5000),
  start_date             date NOT NULL,
  end_date               date,
  supervisor_employee_id uuid,
  notes                  text CHECK (notes IS NULL OR length(notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (end_date IS NULL OR end_date >= start_date),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX ojt_profile_employee_uq ON ojt_profile (tenant_id, employee_id) WHERE deleted_at IS NULL;

ALTER TABLE pay_component ADD COLUMN employment_types text[] CHECK (employment_types IS NULL OR (cardinality(employment_types) > 0 AND employment_types <@ ARRAY['regular', 'probationary', 'project', 'casual', 'contractual', 'ojt']));

CREATE TABLE remittance_layout (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  agency     text NOT NULL CHECK (agency IN ('sss', 'philhealth', 'pagibig')),
  layout     jsonb NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX remittance_layout_code_uq ON remittance_layout (tenant_id, code) WHERE deleted_at IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_policy_setting', 'ojt_profile', 'remittance_layout'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO northgate_app', t);
  END LOOP;
END $$;
