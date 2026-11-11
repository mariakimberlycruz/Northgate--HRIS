-- Block 6: org structure, Core HR (employees, effective-dated employment and compensation) and documents.
-- Effective-dated tables are append-only history: a row's content never changes, only its end date, and no two live rows
-- of one employee may cover the same day (enforced by an exclusion constraint, not just by application code).

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------------------------------------------
-- Org structure
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE company (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

CREATE TABLE branch (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  company_id uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, company_id, code)
);

CREATE TABLE department (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  company_id       uuid,
  parent_id        uuid,
  code             text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  head_employee_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES department (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX department_code_uq ON department (tenant_id, code) WHERE deleted_at IS NULL;

CREATE TABLE cost_center (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

CREATE TABLE job_grade (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  rank       integer NOT NULL CHECK (rank >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

CREATE TABLE position (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  department_id uuid,
  job_grade_id uuid,
  -- null = no limit; otherwise the most people who may hold the position at once
  headcount    integer CHECK (headcount IS NULL OR headcount >= 1),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, department_id) REFERENCES department (tenant_id, id),
  FOREIGN KEY (tenant_id, job_grade_id) REFERENCES job_grade (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

-- ---------------------------------------------------------------------------------------------------------------
-- Employees
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE employee_sequence (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  prefix     text NOT NULL DEFAULT 'EMP' CHECK (prefix ~ '^[A-Z]{1,8}$'),
  next_value integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

CREATE TABLE employee (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  employee_no     text NOT NULL CHECK (employee_no ~ '^[A-Za-z0-9-]{1,32}$'),
  company_id      uuid NOT NULL,
  user_id         uuid,
  first_name      text NOT NULL, middle_name text, last_name text NOT NULL,
  birth_date      date NOT NULL,
  sex             text NOT NULL CHECK (sex IN ('M', 'F')),
  civil_status    text CHECK (civil_status IN ('single', 'married', 'widowed', 'separated')),
  email_work      text NOT NULL,
  mobile          text,
  -- government IDs: field-encrypted. The *_fp columns are keyed blind indexes used only to detect duplicates.
  sss_no_enc bytea, philhealth_no_enc bytea, pagibig_no_enc bytea, tin_enc bytea,
  sss_fp text, philhealth_fp text, pagibig_fp text, tin_fp text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('pre_hire', 'active', 'on_leave', 'separated')),
  date_hired      date NOT NULL,
  separated_on    date,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX employee_no_uq ON employee (tenant_id, employee_no) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX employee_email_uq ON employee (tenant_id, lower(email_work)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX employee_user_uq ON employee (tenant_id, user_id) WHERE user_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX employee_name_idx ON employee (tenant_id, lower(last_name), lower(first_name), birth_date);
CREATE INDEX employee_status_idx ON employee (tenant_id, status);
CREATE INDEX employee_sss_fp_idx ON employee (tenant_id, sss_fp) WHERE sss_fp IS NOT NULL;
CREATE INDEX employee_philhealth_fp_idx ON employee (tenant_id, philhealth_fp) WHERE philhealth_fp IS NOT NULL;
CREATE INDEX employee_pagibig_fp_idx ON employee (tenant_id, pagibig_fp) WHERE pagibig_fp IS NOT NULL;
CREATE INDEX employee_tin_fp_idx ON employee (tenant_id, tin_fp) WHERE tin_fp IS NOT NULL;

ALTER TABLE department ADD FOREIGN KEY (tenant_id, head_employee_id) REFERENCES employee (tenant_id, id);

-- ---------------------------------------------------------------------------------------------------------------
-- Effective-dated history. pay_group_id, leave_policy_id and shift_id are plain ids until payroll, leave and
-- attendance exist (Blocks 8 to 10), which add the foreign keys.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE employment (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenant (id),
  employee_id         uuid NOT NULL,
  position_id         uuid, department_id uuid, branch_id uuid, cost_center_id uuid, job_grade_id uuid,
  manager_employee_id uuid,
  employment_type     text NOT NULL CHECK (employment_type IN ('regular', 'probationary', 'project', 'casual', 'contractual')),
  pay_group_id        uuid, leave_policy_id uuid, shift_id uuid,
  event_type          text NOT NULL CHECK (event_type IN ('hire', 'promotion', 'transfer', 'regularization', 'separation', 'correction')),
  effective_from      date NOT NULL,
  effective_to        date,
  reason              text,
  superseded_by       uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES position (tenant_id, id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES department (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branch (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, job_grade_id) REFERENCES job_grade (tenant_id, id),
  FOREIGN KEY (tenant_id, manager_employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, employee_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (deleted_at IS NULL)
);
CREATE INDEX employment_employee_idx ON employment (tenant_id, employee_id, effective_from);
CREATE INDEX employment_manager_idx ON employment (tenant_id, manager_employee_id) WHERE deleted_at IS NULL;
CREATE INDEX employment_position_idx ON employment (tenant_id, position_id) WHERE deleted_at IS NULL;

CREATE TABLE employee_compensation (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES tenant (id),
  employee_id            uuid NOT NULL,
  pay_basis              text NOT NULL CHECK (pay_basis IN ('monthly', 'daily', 'hourly')),
  basic_rate_enc         bytea NOT NULL,
  daily_rate_factor      integer NOT NULL CHECK (daily_rate_factor > 0),
  is_minimum_wage_earner boolean NOT NULL DEFAULT false,
  tax_status_flags       jsonb,
  bank_account_enc       bytea,
  -- [{ "component": "RICE", "amount": "1500" }]: amounts are decimal strings, never floats
  allowances             jsonb,
  effective_from         date NOT NULL,
  effective_to           date,
  reason                 text,
  superseded_by          uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, employee_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (deleted_at IS NULL)
);
CREATE INDEX employee_compensation_employee_idx ON employee_compensation (tenant_id, employee_id, effective_from);

-- History rows can only be closed (effective_to) or superseded (deleted_at, superseded_by). Anything else is refused,
-- for every role, so a figure that payroll once used can always be reproduced.
CREATE FUNCTION effective_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  skip text[] := ARRAY['effective_to', 'deleted_at', 'superseded_by', 'updated_at', 'updated_by', 'version'];
  a jsonb := to_jsonb(NEW);
  b jsonb := to_jsonb(OLD);
  k text;
BEGIN
  FOREACH k IN ARRAY skip LOOP
    a := a - k;
    b := b - k;
  END LOOP;
  IF a IS DISTINCT FROM b THEN
    RAISE EXCEPTION '% rows are history and cannot be edited, only closed or superseded', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER employment_history_guard BEFORE UPDATE ON employment FOR EACH ROW EXECUTE FUNCTION effective_history_guard();
CREATE TRIGGER employee_compensation_history_guard BEFORE UPDATE ON employee_compensation FOR EACH ROW EXECUTE FUNCTION effective_history_guard();

-- A back-dated change asks for the affected attendance days to be recomputed (consumed in Block 10). Durable, in the
-- same transaction as the change; locked payroll is never touched by it.
CREATE TABLE attendance_recompute_request (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  employee_id uuid NOT NULL,
  from_date   date NOT NULL,
  reason      text NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id)
);
CREATE INDEX attendance_recompute_pending_idx ON attendance_recompute_request (tenant_id, employee_id) WHERE status = 'pending';

-- ---------------------------------------------------------------------------------------------------------------
-- Documents: versioned, encrypted, scanned. The bytes live in object storage; the database holds metadata only.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE document (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  employee_id     uuid NOT NULL,
  doc_type        text NOT NULL CHECK (doc_type IN ('contract', 'id_copy', 'certificate', 'medical', 'other')),
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  expires_on      date,
  current_version integer NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX document_employee_idx ON document (tenant_id, employee_id) WHERE deleted_at IS NULL;
CREATE INDEX document_expiry_idx ON document (tenant_id, expires_on) WHERE expires_on IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE document_version (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  document_id   uuid NOT NULL,
  version       integer NOT NULL CHECK (version >= 1),
  storage_key   text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes >= 0),
  -- hash of the plaintext, kept so integrity can be checked after decryption
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type  text NOT NULL,
  original_name text NOT NULL,
  scan_status   text NOT NULL CHECK (scan_status IN ('clean', 'skipped')),
  uploaded_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id),
  UNIQUE (tenant_id, document_id, version),
  UNIQUE (storage_key)
);
CREATE TRIGGER document_version_no_change BEFORE UPDATE OR DELETE ON document_version FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER document_version_no_truncate BEFORE TRUNCATE ON document_version FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------------------------------------------
-- Notifications gain an HR category (document expiry alerts).
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE notification DROP CONSTRAINT notification_category_check;
ALTER TABLE notification ADD CONSTRAINT notification_category_check CHECK (category IN ('workflow', 'hr'));
ALTER TABLE notification_preference DROP CONSTRAINT notification_preference_category_check;
ALTER TABLE notification_preference ADD CONSTRAINT notification_preference_category_check CHECK (category IN ('workflow', 'hr'));

-- ---------------------------------------------------------------------------------------------------------------
-- Row-level security (enabled and forced), touch triggers, grants. No DELETE anywhere.
-- ---------------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company', 'branch', 'department', 'cost_center', 'job_grade', 'position', 'employee_sequence', 'employee',
                           'employment', 'employee_compensation', 'attendance_recompute_request', 'document', 'document_version'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['company', 'branch', 'department', 'cost_center', 'job_grade', 'position', 'employee_sequence', 'employee',
                           'employment', 'employee_compensation', 'attendance_recompute_request', 'document'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON company, branch, department, cost_center, job_grade, position, employee_sequence, employee,
  employment, employee_compensation, attendance_recompute_request, document TO northgate_app;
GRANT SELECT, INSERT ON document_version TO northgate_app;
