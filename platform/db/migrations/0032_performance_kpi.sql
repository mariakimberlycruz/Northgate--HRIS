-- KPI scorecards (decisions D304-D311, brs/BRS-addendum-kpi.md). Numbered 0032: 0030 is used twice and 0031 is left free (D311).
--
-- perf_rating_scale / perf_rating_band : the company's rating scale (e.g. 1.00-5.00) and its labelled bands. Tenant data, not code (D306).
-- perf_kpi                             : the KPI library HR maintains.
-- perf_template / perf_template_item   : KPI sets HR prepares, optionally for one position; copied onto scorecards when a cycle opens.
-- perf_cycle                           : a review period with its phase dates, scale, achievement cap and who self-evaluates (D310).
-- perf_scorecard                       : one per employee per cycle. Status runs
--                                         draft -> goals_submitted -> goals_approved -> self_evaluation -> hr_screening
--                                         -> manager_evaluation -> hr_review -> finalized  (or withdrawn)
--                                        A person HR does not ask to self-evaluate goes from goals_approved straight to hr_screening.
-- perf_item                            : the KPIs on a scorecard, entered by the employee (or manager / HR / a template), with weight %,
--                                        target, actual or % accomplished, self and manager scores and comments.
-- perf_item_file                       : files on a KPI (goal-setting support or evidence), encrypted in object storage like documents.
-- perf_check_in                        : notes during the cycle.
-- perf_reopen                          : a request to reopen a finalized scorecard (approved through the workflow engine) and the values
--                                        it had when locked.
-- A finalized scorecard, its KPIs and files cannot change (trigger), except the employee's acknowledgement; an approved reopen sets
-- app.perf_reopen to the scorecard id for its own transaction only.

CREATE TABLE perf_rating_scale (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  min_score   numeric(7,4) NOT NULL,
  max_score   numeric(7,4) NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (min_score >= 0 AND max_score > min_score AND max_score <= 100),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX perf_rating_scale_default_uq ON perf_rating_scale (tenant_id) WHERE is_default AND deleted_at IS NULL;

CREATE TABLE perf_rating_band (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  scale_id    uuid NOT NULL,
  min_score   numeric(7,4) NOT NULL,
  max_score   numeric(7,4) NOT NULL,
  label       text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  sort        integer NOT NULL CHECK (sort BETWEEN 0 AND 99),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (max_score > min_score),
  FOREIGN KEY (tenant_id, scale_id) REFERENCES perf_rating_scale (tenant_id, id),
  UNIQUE (tenant_id, scale_id, sort)
);

CREATE TABLE perf_kpi (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  code          text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_-]{0,31}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description   text CHECK (description IS NULL OR length(description) <= 1000),
  how_measured  text CHECK (how_measured IS NULL OR length(how_measured) <= 500),
  measure_type  text NOT NULL CHECK (measure_type IN ('higher_better', 'lower_better', 'percent', 'binary', 'scale', 'system')),
  unit          text CHECK (unit IS NULL OR length(unit) <= 20),
  -- for 'system': where the actual comes from, and whether more is better
  system_source text CHECK (system_source IS NULL OR system_source IN ('attendance.late_days', 'attendance.late_minutes', 'attendance.absent_days', 'attendance.undertime_minutes')),
  direction     text CHECK (direction IS NULL OR direction IN ('higher_better', 'lower_better')),
  active        boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK ((measure_type = 'system') = (system_source IS NOT NULL AND direction IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX perf_kpi_code_uq ON perf_kpi (tenant_id, code) WHERE deleted_at IS NULL;

CREATE TABLE perf_template (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  position_id  uuid,
  active       boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, position_id) REFERENCES position (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX perf_template_position_uq ON perf_template (tenant_id, position_id) WHERE position_id IS NOT NULL AND active AND deleted_at IS NULL;

CREATE TABLE perf_template_item (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  template_id     uuid NOT NULL,
  kpi_id          uuid NOT NULL,
  weight          numeric(5,2) NOT NULL CHECK (weight > 0 AND weight <= 100),
  default_target  numeric(18,4),
  sort            integer NOT NULL DEFAULT 0,
  FOREIGN KEY (tenant_id, template_id) REFERENCES perf_template (tenant_id, id),
  FOREIGN KEY (tenant_id, kpi_id) REFERENCES perf_kpi (tenant_id, id)
);

CREATE TABLE perf_cycle (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  period_start         date NOT NULL,
  period_end           date NOT NULL,
  goal_setting_open    date NOT NULL,
  goal_setting_close   date NOT NULL,
  assessment_open      date NOT NULL,
  assessment_close     date NOT NULL,
  rating_scale_id      uuid NOT NULL,
  achievement_cap_pct  numeric(6,2) NOT NULL DEFAULT 120 CHECK (achievement_cap_pct BETWEEN 100 AND 300),
  eligibility_days     integer NOT NULL DEFAULT 30 CHECK (eligibility_days BETWEEN 0 AND 365),
  self_eval_mode       text NOT NULL DEFAULT 'all' CHECK (self_eval_mode IN ('all', 'none', 'selected')),
  -- {"departmentIds":[],"positionIds":[],"jobGradeIds":[],"employeeIds":[]} when 'selected'
  self_eval_selection  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(self_eval_selection) = 'object'),
  default_template_id  uuid,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'goal_setting', 'in_progress', 'assessment', 'finalized', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (period_end >= period_start AND period_end <= period_start + 366),
  CHECK (goal_setting_close >= goal_setting_open AND assessment_open >= goal_setting_close AND assessment_close >= assessment_open),
  FOREIGN KEY (tenant_id, rating_scale_id) REFERENCES perf_rating_scale (tenant_id, id),
  FOREIGN KEY (tenant_id, default_template_id) REFERENCES perf_template (tenant_id, id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE perf_scorecard (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES tenant (id),
  cycle_id               uuid NOT NULL,
  employee_id            uuid NOT NULL,
  reviewer_employee_id   uuid,
  job_snapshot           jsonb NOT NULL DEFAULT '{}'::jsonb,
  self_eval_required     boolean NOT NULL,
  self_eval_waived_by    uuid,
  self_eval_waive_reason text CHECK (self_eval_waive_reason IS NULL OR length(btrim(self_eval_waive_reason)) BETWEEN 1 AND 500),
  status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'goals_submitted', 'goals_approved', 'self_evaluation', 'hr_screening',
                                                                          'manager_evaluation', 'hr_review', 'finalized', 'withdrawn')),
  goals_instance_id      uuid,
  goals_approved_at      timestamptz,
  self_submitted_at      timestamptz,
  manager_submitted_at   timestamptz,
  manager_comment        text CHECK (manager_comment IS NULL OR length(manager_comment) <= 2000),
  -- the last reason HR or the approver gave when sending it back (shown to whoever has it now)
  returned_reason        text CHECK (returned_reason IS NULL OR length(returned_reason) <= 500),
  overall_score          numeric(7,4),
  rating_label           text,
  locked_at              timestamptz,
  locked_by              uuid,
  acknowledged_at        timestamptz,
  employee_comment       text CHECK (employee_comment IS NULL OR length(employee_comment) <= 2000),
  withdrawn_reason       text CHECK (withdrawn_reason IS NULL OR length(withdrawn_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, cycle_id) REFERENCES perf_cycle (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, reviewer_employee_id) REFERENCES employee (tenant_id, id),
  CHECK (reviewer_employee_id IS NULL OR reviewer_employee_id <> employee_id),
  CHECK ((status = 'finalized') = (locked_at IS NOT NULL AND overall_score IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cycle_id, employee_id)
);
CREATE INDEX perf_scorecard_employee_idx ON perf_scorecard (tenant_id, employee_id);
CREATE INDEX perf_scorecard_reviewer_idx ON perf_scorecard (tenant_id, reviewer_employee_id);
CREATE INDEX perf_scorecard_cycle_status_idx ON perf_scorecard (tenant_id, cycle_id, status);

CREATE TABLE perf_item (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  scorecard_id     uuid NOT NULL,
  kpi_id           uuid,
  created_by_role  text NOT NULL CHECK (created_by_role IN ('employee', 'manager', 'hr', 'template')),
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description      text CHECK (description IS NULL OR length(description) <= 2000),
  how_measured     text CHECK (how_measured IS NULL OR length(how_measured) <= 1000),
  measure_type     text NOT NULL CHECK (measure_type IN ('higher_better', 'lower_better', 'percent', 'binary', 'scale', 'system')),
  system_source    text,
  direction        text CHECK (direction IS NULL OR direction IN ('higher_better', 'lower_better')),
  unit             text CHECK (unit IS NULL OR length(unit) <= 20),
  weight           numeric(5,2) NOT NULL CHECK (weight > 0 AND weight <= 100),
  target           numeric(18,4),
  target_date      date,
  actual           numeric(18,4),
  actual_source    text NOT NULL DEFAULT 'manual' CHECK (actual_source IN ('manual', 'system', 'override')),
  override_reason  text CHECK (override_reason IS NULL OR length(btrim(override_reason)) BETWEEN 1 AND 500),
  achievement_pct  numeric(7,2),
  self_score       numeric(7,4),
  self_comment     text CHECK (self_comment IS NULL OR length(self_comment) <= 2000),
  manager_score    numeric(7,4),
  manager_comment  text CHECK (manager_comment IS NULL OR length(manager_comment) <= 2000),
  sort             integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES perf_scorecard (tenant_id, id),
  FOREIGN KEY (tenant_id, kpi_id) REFERENCES perf_kpi (tenant_id, id),
  CHECK (measure_type NOT IN ('higher_better', 'lower_better') OR (target IS NOT NULL AND target > 0)),
  CHECK ((actual_source = 'override') = (override_reason IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE INDEX perf_item_scorecard_idx ON perf_item (tenant_id, scorecard_id) WHERE deleted_at IS NULL;

CREATE TABLE perf_item_file (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  item_id        uuid NOT NULL,
  stage          text NOT NULL CHECK (stage IN ('goal', 'evidence')),
  storage_key    text NOT NULL,
  size_bytes     integer NOT NULL CHECK (size_bytes > 0),
  sha256         text NOT NULL,
  content_type   text NOT NULL,
  original_name  text NOT NULL,
  scan_status    text NOT NULL CHECK (scan_status IN ('clean', 'skipped')),
  uploaded_by    uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  FOREIGN KEY (tenant_id, item_id) REFERENCES perf_item (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX perf_item_file_item_idx ON perf_item_file (tenant_id, item_id);

CREATE TABLE perf_check_in (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  scorecard_id  uuid NOT NULL,
  author_id     uuid NOT NULL,
  note          text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES perf_scorecard (tenant_id, id)
);

CREATE TABLE perf_reopen (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES tenant (id),
  scorecard_id            uuid NOT NULL,
  reason                  text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  requested_by            uuid NOT NULL,
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  workflow_instance_id    uuid,
  decided_by              uuid,
  decided_at              timestamptz,
  previous_overall_score  numeric(7,4) NOT NULL,
  previous_rating_label   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, scorecard_id) REFERENCES perf_scorecard (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX perf_reopen_pending_uq ON perf_reopen (tenant_id, scorecard_id) WHERE status = 'pending';

-- the lock (D308) ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION perf_reopening(p_scorecard uuid) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.perf_reopen', true), '') = p_scorecard::text $$;

CREATE FUNCTION perf_scorecard_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'perf_scorecard rows are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'finalized' AND NOT perf_reopening(OLD.id) THEN
    -- only the employee's acknowledgement may be added to a locked scorecard
    IF (to_jsonb(NEW) - ARRAY['acknowledged_at', 'employee_comment', 'updated_at', 'updated_by', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['acknowledged_at', 'employee_comment', 'updated_at', 'updated_by', 'version'])
       OR (OLD.acknowledged_at IS NOT NULL AND (NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at OR NEW.employee_comment IS DISTINCT FROM OLD.employee_comment)) THEN
      RAISE EXCEPTION 'scorecard % is finalized and locked', OLD.id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER perf_scorecard_lock BEFORE UPDATE OR DELETE ON perf_scorecard FOR EACH ROW EXECUTE FUNCTION perf_scorecard_lock();

CREATE FUNCTION perf_child_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sc uuid; st text;
BEGIN
  IF TG_TABLE_NAME = 'perf_item' THEN
    sc := CASE WHEN TG_OP = 'INSERT' THEN NEW.scorecard_id ELSE OLD.scorecard_id END;
  ELSE
    SELECT i.scorecard_id INTO sc FROM perf_item i WHERE i.id = CASE WHEN TG_OP = 'INSERT' THEN NEW.item_id ELSE OLD.item_id END;
  END IF;
  SELECT s.status INTO st FROM perf_scorecard s WHERE s.id = sc;
  IF st = 'finalized' AND NOT perf_reopening(sc) THEN
    RAISE EXCEPTION 'scorecard % is finalized and locked', sc USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER perf_item_lock BEFORE INSERT OR UPDATE OR DELETE ON perf_item FOR EACH ROW EXECUTE FUNCTION perf_child_lock();
CREATE TRIGGER perf_item_file_lock BEFORE INSERT OR UPDATE OR DELETE ON perf_item_file FOR EACH ROW EXECUTE FUNCTION perf_child_lock();

-- erased people's KPI files are removed like their documents
ALTER TABLE stored_file_removal DROP CONSTRAINT IF EXISTS stored_file_removal_file_kind_check;
ALTER TABLE stored_file_removal ADD CONSTRAINT stored_file_removal_file_kind_check CHECK (file_kind IN ('document', 'payslip', 'report_export', 'certificate_file', 'kpi_file'));

-- isolation, touch, grants ------------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['perf_rating_scale', 'perf_rating_band', 'perf_kpi', 'perf_template', 'perf_template_item', 'perf_cycle', 'perf_scorecard',
                           'perf_item', 'perf_item_file', 'perf_check_in', 'perf_reopen'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['perf_rating_scale', 'perf_kpi', 'perf_template', 'perf_cycle', 'perf_scorecard', 'perf_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON perf_rating_scale, perf_kpi, perf_template, perf_cycle, perf_scorecard, perf_item, perf_item_file, perf_reopen TO northgate_app;
GRANT SELECT, INSERT ON perf_check_in TO northgate_app;
-- bands and template lines are replaced as a set when HR edits a scale or a template
GRANT SELECT, INSERT, DELETE ON perf_rating_band, perf_template_item TO northgate_app;
