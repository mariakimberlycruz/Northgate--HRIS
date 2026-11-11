-- Block 9: time and attendance (BRS C9). Raw punches are append-only and never edited; the day's figures are computed from them,
-- the schedule, approvals and the holiday calendar, and can always be recomputed. No statutory figure is stored here.

-- A shift. Times are minutes after local midnight; a night shift has end_min above 1440 (22:00 to 06:00 is 1320 to 1800).
CREATE TABLE shift (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  code         text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  kind         text NOT NULL CHECK (kind IN ('fixed', 'flexible')),
  start_min    integer NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min      integer NOT NULL,
  break_min    integer NOT NULL DEFAULT 0 CHECK (break_min BETWEEN 0 AND 240),
  grace_min    integer NOT NULL DEFAULT 0 CHECK (grace_min BETWEEN 0 AND 120),
  -- flexible shifts: the minutes that must be worked in a day
  required_min integer CHECK (required_min BETWEEN 1 AND 1440),
  -- weekdays that are rest days under this shift (0 = Sunday); null means the tenant's rest days apply
  rest_days    integer[],
  active       boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code),
  CHECK (end_min > start_min AND end_min <= start_min + 1440),
  CHECK ((kind = 'flexible') = (required_min IS NOT NULL))
);

-- Which shift a person works, from a date to a date. No two assignments of one person overlap.
CREATE TABLE shift_assignment (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  employee_id    uuid NOT NULL,
  shift_id       uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to   date,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shift (tenant_id, id),
  UNIQUE (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, employee_id WITH =, daterange(effective_from, effective_to, '[]') WITH &&) WHERE (deleted_at IS NULL)
);

-- A rotating roster: one day's shift for one person, overriding their assignment. A null shift is a day off.
CREATE TABLE roster_entry (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  employee_id uuid NOT NULL,
  work_date   date NOT NULL,
  shift_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shift (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, employee_id, work_date)
);

-- Raw punches (BRS 8.2): append-only for every role, never edited. A correction is a new punch with source 'correction'.
-- `source_hash` is the dedupe key: the same punch imported twice is stored once.
CREATE TABLE time_log (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  employee_id uuid NOT NULL,
  punched_at  timestamptz NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('in', 'out')),
  source      text NOT NULL CHECK (source IN ('web', 'device', 'import', 'api', 'correction')),
  device_id   text CHECK (device_id IS NULL OR length(device_id) <= 100),
  source_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, employee_id, source_hash)
);
CREATE INDEX time_log_employee_idx ON time_log (tenant_id, employee_id, punched_at);

CREATE FUNCTION time_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'time_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER time_log_no_change BEFORE UPDATE OR DELETE ON time_log FOR EACH ROW EXECUTE FUNCTION time_log_append_only();
CREATE TRIGGER time_log_no_truncate BEFORE TRUNCATE ON time_log FOR EACH STATEMENT EXECUTE FUNCTION time_log_append_only();

-- The computed day. Recomputed in place when its inputs change, except once payroll has locked it.
CREATE TABLE attendance_day (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  work_date            date NOT NULL,
  shift_id             uuid,
  scheduled_minutes    integer NOT NULL DEFAULT 0,
  worked_minutes       integer NOT NULL DEFAULT 0,
  late_minutes         integer NOT NULL DEFAULT 0,
  undertime_minutes    integer NOT NULL DEFAULT 0,
  ot_minutes_available integer NOT NULL DEFAULT 0,
  ot_minutes_approved  integer NOT NULL DEFAULT 0,
  nd_minutes           integer NOT NULL DEFAULT 0,
  day_type             text NOT NULL CHECK (day_type IN ('ordinary', 'rest_day', 'regular_holiday', 'special_nonworking', 'special_working')),
  rest_day             boolean NOT NULL DEFAULT false,
  status               text NOT NULL CHECK (status IN ('present', 'absent', 'leave', 'holiday', 'restday', 'incomplete')),
  -- the tenant settings (night window) the figures were computed under, and a hash of every input, so a result can be explained
  settings_version     integer NOT NULL,
  inputs_hash          text NOT NULL,
  computed_at          timestamptz NOT NULL,
  locked_at            timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, employee_id, work_date)
);
CREATE INDEX attendance_day_date_idx ON attendance_day (tenant_id, work_date);

-- Payroll (a later block) locks days by setting locked_at; a locked day can never change again.
CREATE FUNCTION attendance_day_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.locked_at IS NOT NULL THEN
    RAISE EXCEPTION 'attendance_day % is locked by payroll', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_day_guard BEFORE UPDATE OR DELETE ON attendance_day FOR EACH ROW EXECUTE FUNCTION attendance_day_guard();

-- Overtime is paid only when approved: a request through the workflow engine, before or after the work.
CREATE TABLE overtime_request (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  work_date            date NOT NULL,
  minutes              integer NOT NULL CHECK (minutes BETWEEN 1 AND 720),
  reason               text CHECK (reason IS NULL OR length(reason) <= 500),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  workflow_instance_id uuid,
  decided_at           timestamptz,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX overtime_request_employee_idx ON overtime_request (tenant_id, employee_id, work_date);

-- A missing or wrong punch is never edited: the employee asks for a correction, and an approved one adds a new punch.
CREATE TABLE attendance_correction (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  work_date            date NOT NULL,
  direction            text NOT NULL CHECK (direction IN ('in', 'out')),
  corrected_at         timestamptz NOT NULL,
  reason               text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  workflow_instance_id uuid,
  time_log_id          uuid,
  decided_at           timestamptz,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX attendance_correction_employee_idx ON attendance_correction (tenant_id, employee_id, work_date);

-- Tenant settings. The night window is minutes after local midnight; the BRS gives 22:00 to 06:00 as the default and calls it
-- configurable. `version` rises on every change and is stored on each computed day.
CREATE TABLE attendance_setting (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  nd_start_min integer NOT NULL DEFAULT 1320 CHECK (nd_start_min BETWEEN 0 AND 1439),
  nd_end_min   integer NOT NULL DEFAULT 360 CHECK (nd_end_min BETWEEN 0 AND 1439),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shift', 'shift_assignment', 'roster_entry', 'time_log', 'attendance_day', 'overtime_request', 'attendance_correction', 'attendance_setting'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['shift', 'shift_assignment', 'roster_entry', 'overtime_request', 'attendance_correction', 'attendance_setting'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON shift, shift_assignment, roster_entry, attendance_day, overtime_request, attendance_correction, attendance_setting TO northgate_app;
GRANT SELECT, INSERT ON time_log TO northgate_app;
-- a computed day with nothing left to show (a holiday that was removed, say) is deleted on recompute; a locked one cannot be
GRANT DELETE ON attendance_day TO northgate_app;
