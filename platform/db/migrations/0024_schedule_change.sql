-- An employee asks to change their schedule (decision D225), and it goes through the approval workflow like overtime and punch fixes:
-- by default their direct manager (or named approver), then HR. Two kinds:
--   regular: a new regular shift from a date (applied as a shift assignment; the one before it ends the day before), and
--   days:    particular days worked on another shift, or taken as a day off (applied as roster entries, one per day).
-- Nothing changes until the request is approved; applied_at records when the approved change was written to the schedule.

CREATE TABLE schedule_change_request (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('regular', 'days')),
  -- regular: the new shift; days: null (each day carries its own)
  shift_id             uuid,
  -- regular: the date the new shift starts; days: the first day asked for
  effective_from       date NOT NULL,
  -- days: the last day asked for; regular: null
  effective_to         date,
  reason               text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  workflow_instance_id uuid,
  decided_at           timestamptz,
  applied_at           timestamptz,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shift (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'regular') = (shift_id IS NOT NULL)),
  CHECK ((kind = 'days') = (effective_to IS NOT NULL)),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX schedule_change_request_employee_idx ON schedule_change_request (tenant_id, employee_id, effective_from);

-- The days of a 'days' request: the shift worked that day, or null for a day off.
CREATE TABLE schedule_change_day (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  request_id  uuid NOT NULL,
  work_date   date NOT NULL,
  shift_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, request_id) REFERENCES schedule_change_request (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shift (tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, request_id, work_date)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['schedule_change_request', 'schedule_change_day'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON schedule_change_request, schedule_change_day TO northgate_app;
