-- HR fixes a time card directly, and some people's punch corrections go to HR (decision D343).
--   time_log.source 'manual'  : a punch HR entered for someone (with a reason on the audit record). Still append-only.
--   time_log_void             : HR takes a wrong punch out of the hours. The punch itself is never edited or deleted; a void row says it no longer counts,
--                               who did it and why. Append-only like the punches.
--   hr_policy_setting.correction_hr_types : employment types whose punch corrections follow the "attendance_correction_hr" approval (HR by default)
--                               instead of the usual one. Default only OJT trainees; empty = nobody (everyone uses the usual approval).
--   hr_policy_setting.hr_punch_entry      : whether HR may enter and void punches directly.
--   hr_policy_setting.hr_punch_max_days_back : how far back HR may fix a day (payroll-locked days are refused whatever this says).

ALTER TABLE time_log DROP CONSTRAINT IF EXISTS time_log_source_check;
ALTER TABLE time_log ADD CONSTRAINT time_log_source_check CHECK (source IN ('web', 'device', 'import', 'api', 'correction', 'manual'));

CREATE TABLE time_log_void (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  time_log_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, time_log_id) REFERENCES time_log (tenant_id, id),
  UNIQUE (tenant_id, time_log_id)
);
CREATE INDEX time_log_void_employee_idx ON time_log_void (tenant_id, employee_id);

ALTER TABLE time_log_void ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_log_void FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON time_log_void TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER time_log_void_no_change BEFORE UPDATE OR DELETE ON time_log_void FOR EACH ROW EXECUTE FUNCTION time_log_append_only();
CREATE TRIGGER time_log_void_no_truncate BEFORE TRUNCATE ON time_log_void FOR EACH STATEMENT EXECUTE FUNCTION time_log_append_only();
GRANT SELECT, INSERT ON time_log_void TO northgate_app;

ALTER TABLE hr_policy_setting
  ADD COLUMN correction_hr_types text[] NOT NULL DEFAULT ARRAY['ojt'] CHECK (correction_hr_types <@ ARRAY['regular', 'probationary', 'project', 'casual', 'contractual', 'ojt']),
  ADD COLUMN hr_punch_entry boolean NOT NULL DEFAULT true,
  ADD COLUMN hr_punch_max_days_back integer NOT NULL DEFAULT 62 CHECK (hr_punch_max_days_back BETWEEN 1 AND 366);
