-- Leave rules the company sets per policy, so no figure is built in (decision D340):
--   min_use_days / min_use_action : days of the year's grant a person must use ("VL 10 days, 5 to be used"). 'remind' only reports and reminds;
--                                   'forfeit' also takes the unused part of the required days off on 1 January, before the carry-over cap.
--   convert_max_days / convert_mode: unused days that may be paid out in cash in the run that closes the year (e.g. sick leave). 'automatic' pays
--                                   up to the limit; 'on_request' pays only the days the person or HR recorded in leave_conversion_election.
-- hr_policy_setting.leave_min_use_reminder_days: how many days before 31 December the reminder goes out (0 = off).

ALTER TABLE leave_policy
  ADD COLUMN min_use_days     numeric(6,2) CHECK (min_use_days IS NULL OR min_use_days >= 0),
  ADD COLUMN min_use_action   text NOT NULL DEFAULT 'remind' CHECK (min_use_action IN ('remind', 'forfeit')),
  ADD COLUMN convert_max_days numeric(6,2) CHECK (convert_max_days IS NULL OR convert_max_days >= 0),
  ADD COLUMN convert_mode     text NOT NULL DEFAULT 'automatic' CHECK (convert_mode IN ('automatic', 'on_request'));

ALTER TABLE hr_policy_setting
  ADD COLUMN leave_min_use_reminder_days integer NOT NULL DEFAULT 60 CHECK (leave_min_use_reminder_days BETWEEN 0 AND 365);

CREATE TABLE leave_conversion_election (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  employee_id   uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  days          numeric(6,2) NOT NULL CHECK (days > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES leave_type (tenant_id, id),
  UNIQUE (tenant_id, id)
);
-- saving again for the same person, type and year replaces; asking for nothing removes the row (deleted_at)
CREATE UNIQUE INDEX leave_conversion_election_uq ON leave_conversion_election (tenant_id, employee_id, leave_type_id, year) WHERE deleted_at IS NULL;

ALTER TABLE leave_conversion_election ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_conversion_election FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON leave_conversion_election TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER leave_conversion_election_touch BEFORE UPDATE ON leave_conversion_election FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON leave_conversion_election TO northgate_app;
