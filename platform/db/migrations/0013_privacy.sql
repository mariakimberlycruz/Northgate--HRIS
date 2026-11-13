-- Privacy tooling (BRS 7.5, docs/privacy P2 to P6, decisions D142 onward): data subject requests, retention and purge, consent and
-- legal-basis records, the personal data breach register with its 72-hour clock. Nothing here holds a government number, a bank number
-- or a salary: records name fields and counts, never values.

-- ---------------------------------------------------------------------------------------------------------------
-- Who may delete: only a purge run that exists, is an execution, and belongs to the same company. A run is inserted first, in the same
-- transaction as the deletes, and names itself in a transaction-local setting; the guards below check it. Without it nothing can be
-- deleted from the purgeable tables and the protected history cannot be blanked, whatever the application does.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE purge_run (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  data_class     text NOT NULL CHECK (data_class IN ('outbox', 'notifications', 'employee_anonymisation', 'time_attendance', 'payroll', 'audit_log')),
  mode           text NOT NULL CHECK (mode IN ('dry_run', 'execute')),
  -- the date before which records are past their retention period (for an execution, the dry run's date is used again)
  cutoff         date,
  period_text    text NOT NULL,
  -- a class this job never purges, and why
  protected      boolean NOT NULL DEFAULT false,
  protected_why  text,
  eligible_count integer NOT NULL CHECK (eligible_count >= 0),
  purged_count   integer NOT NULL DEFAULT 0 CHECK (purged_count >= 0),
  -- up to 20 ids (never values) of what was or would be purged, so a person can look before approving
  sample_ids     jsonb NOT NULL DEFAULT '[]',
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  requested_by   uuid NOT NULL,
  approved_by    uuid,
  dry_run_id     uuid,
  request_id     uuid,
  policy_confirmed boolean NOT NULL DEFAULT false,
  run_at         timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (mode = 'dry_run' OR purged_count <= eligible_count),
  CHECK (NOT protected OR purged_count = 0),
  UNIQUE (tenant_id, id)
);
CREATE INDEX purge_run_tenant_idx ON purge_run (tenant_id, run_at DESC);
-- a dry run is approved once
CREATE UNIQUE INDEX purge_run_dry_run_used_uq ON purge_run (dry_run_id) WHERE mode = 'execute' AND dry_run_id IS NOT NULL;

CREATE FUNCTION purge_authorised(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM purge_run
     WHERE id = nullif(current_setting('app.purge_run_id', true), '')::uuid AND tenant_id = p_tenant AND mode = 'execute' AND NOT protected
  )
$$;

CREATE FUNCTION purge_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT purge_authorised(OLD.tenant_id) THEN
    RAISE EXCEPTION '% rows are deleted only by an approved purge run', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;

CREATE FUNCTION purge_run_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the purge log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER purge_run_no_change BEFORE UPDATE OR DELETE ON purge_run FOR EACH ROW EXECUTE FUNCTION purge_run_immutable();
CREATE TRIGGER purge_run_no_truncate BEFORE TRUNCATE ON purge_run FOR EACH STATEMENT EXECUTE FUNCTION purge_run_immutable();

-- the three purgeable tables: delivered outbox rows, in-app notices and their email deliveries
CREATE TRIGGER outbox_purge_guard BEFORE DELETE ON outbox FOR EACH ROW EXECUTE FUNCTION purge_delete_guard();
CREATE TRIGGER notification_purge_guard BEFORE DELETE ON notification FOR EACH ROW EXECUTE FUNCTION purge_delete_guard();
CREATE TRIGGER notification_delivery_purge_guard BEFORE DELETE ON notification_delivery FOR EACH ROW EXECUTE FUNCTION purge_delete_guard();
GRANT DELETE ON outbox, notification, notification_delivery TO northgate_app;

-- Compensation history is still never edited. The one exception: an approved erasure may blank the encrypted pay and bank values and the
-- allowances of a person (they identify and describe that person), and nothing else about the row.
CREATE OR REPLACE FUNCTION effective_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  skip text[] := ARRAY['effective_to', 'deleted_at', 'superseded_by', 'updated_at', 'updated_by', 'version'];
  a jsonb := to_jsonb(NEW);
  b jsonb := to_jsonb(OLD);
  k text;
BEGIN
  IF TG_TABLE_NAME = 'employee_compensation' AND purge_authorised(OLD.tenant_id) THEN
    skip := skip || ARRAY['basic_rate_enc', 'bank_account_enc', 'allowances', 'tax_status_flags'];
  END IF;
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

ALTER TABLE employee ADD COLUMN erased_at timestamptz;
-- the pay value can be blanked by an approved erasure (the guard above allows nothing else to change it)
ALTER TABLE employee_compensation ALTER COLUMN basic_rate_enc DROP NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- Retention policy per company and data class. No row means the default (BRS 8.5, assumption A6), which is not a legal finding: a
-- destructive run in production mode needs counsel's confirmation of the period (counsel_confirmed_*), as a statutory rule needs a
-- specialist's verification.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE retention_policy (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  data_class           text NOT NULL CHECK (data_class IN ('outbox', 'notifications', 'employee_anonymisation', 'time_attendance', 'payroll', 'audit_log')),
  -- null means "not set": nothing of that class is purged
  period_value         integer CHECK (period_value IS NULL OR period_value BETWEEN 1 AND 10000),
  period_unit          text CHECK (period_unit IS NULL OR period_unit IN ('days', 'months', 'years')),
  note                 text CHECK (note IS NULL OR length(note) <= 500),
  counsel_confirmed_by uuid,
  counsel_confirmed_at timestamptz,
  counsel_ref          text CHECK (counsel_ref IS NULL OR length(btrim(counsel_ref)) BETWEEN 3 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, version integer NOT NULL DEFAULT 1,
  CHECK ((period_value IS NULL) = (period_unit IS NULL)),
  CHECK ((counsel_confirmed_at IS NULL) = (counsel_confirmed_by IS NULL)),
  UNIQUE (tenant_id, data_class)
);

-- ---------------------------------------------------------------------------------------------------------------
-- Data subject requests: access, correction, erasure. A request has a status, a due date, who handles it, and an append-only
-- timeline. The holds that stop an erasure are written to the request when they are checked.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE privacy_request (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  request_type         text NOT NULL CHECK (request_type IN ('access', 'correction', 'erasure')),
  status               text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'in_progress', 'completed', 'refused', 'withdrawn')),
  channel              text NOT NULL CHECK (channel IN ('self_service', 'email', 'in_person', 'other')),
  received_on          date NOT NULL,
  due_on               date NOT NULL,
  details              text NOT NULL CHECK (length(btrim(details)) BETWEEN 3 AND 2000),
  handler_user_id      uuid,
  identity_verified_at timestamptz,
  identity_verified_by uuid,
  holds                jsonb,
  holds_checked_at     timestamptz,
  decision             text CHECK (decision IN ('fulfilled', 'fulfilled_in_part', 'refused')),
  decision_reason      text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 3 AND 1000),
  decided_by           uuid,
  decided_at           timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, version integer NOT NULL DEFAULT 1,
  CHECK (due_on >= received_on),
  CHECK (status NOT IN ('completed', 'refused') OR (decision IS NOT NULL AND decision_reason IS NOT NULL AND decided_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX privacy_request_tenant_idx ON privacy_request (tenant_id, status, due_on);
CREATE INDEX privacy_request_employee_idx ON privacy_request (tenant_id, employee_id);

CREATE TABLE privacy_request_event (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  request_id  uuid NOT NULL,
  event_type  text NOT NULL CHECK (event_type IN ('received', 'assigned', 'identity_verified', 'note', 'holds_checked', 'export_produced', 'correction_recorded', 'erasure_executed', 'decided', 'withdrawn')),
  note        text CHECK (note IS NULL OR length(note) <= 2000),
  data        jsonb NOT NULL DEFAULT '{}',
  actor_user_id uuid,
  occurred_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy_request (tenant_id, id)
);
CREATE INDEX privacy_request_event_idx ON privacy_request_event (tenant_id, request_id, occurred_at);

-- ---------------------------------------------------------------------------------------------------------------
-- Consent and legal basis: one row per statement, per person and purpose; the history is the table, the current state is the latest row.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE consent_record (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  employee_id  uuid NOT NULL,
  purpose      text NOT NULL CHECK (purpose ~ '^[a-z][a-z_]{2,40}$'),
  legal_basis  text NOT NULL CHECK (legal_basis IN ('consent', 'contract', 'legal_obligation', 'vital_interest', 'public_function', 'legitimate_interest')),
  status       text NOT NULL CHECK (status IN ('given', 'withdrawn', 'not_required')),
  source       text NOT NULL CHECK (source IN ('signed_form', 'in_product', 'verbal_noted', 'contract', 'other')),
  evidence_ref text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 200),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  effective_on date NOT NULL,
  recorded_at  timestamptz NOT NULL,
  recorded_by  uuid NOT NULL,
  CHECK ((legal_basis = 'consent') = (status IN ('given', 'withdrawn'))),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX consent_record_idx ON consent_record (tenant_id, employee_id, purpose, recorded_at DESC);
CREATE FUNCTION consent_record_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'consent records are history and are never changed or deleted (% refused); record a new statement', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER consent_record_no_change BEFORE UPDATE OR DELETE ON consent_record FOR EACH ROW EXECUTE FUNCTION consent_record_immutable();
CREATE TRIGGER consent_record_no_truncate BEFORE TRUNCATE ON consent_record FOR EACH STATEMENT EXECUTE FUNCTION consent_record_immutable();

-- ---------------------------------------------------------------------------------------------------------------
-- Personal data breach register. The clock starts at knowledge or reasonable belief (discovered_at); the Commission is to be notified
-- within 72 hours (NPC Circular 16-03). The timeline is append-only. Descriptions and notes hold no personal data values.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE breach (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  title                text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 200),
  description          text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 4000),
  breach_kind          text NOT NULL CHECK (breach_kind IN ('confidentiality', 'integrity', 'availability')),
  occurred_at          timestamptz,
  discovered_at        timestamptz NOT NULL,
  npc_due_at           timestamptz NOT NULL,
  full_report_due_at   timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assessing', 'contained', 'closed')),
  affected_count       integer CHECK (affected_count IS NULL OR affected_count >= 0),
  data_categories      jsonb NOT NULL DEFAULT '[]',
  sensitive_involved   boolean,
  acquired_by_unauthorised boolean,
  real_risk_serious_harm   boolean,
  notifiable_note      text CHECK (notifiable_note IS NULL OR length(notifiable_note) <= 1000),
  npc_notified_at      timestamptz,
  npc_late_reason      text CHECK (npc_late_reason IS NULL OR length(btrim(npc_late_reason)) BETWEEN 3 AND 1000),
  subjects_notified_at timestamptz,
  full_report_filed_at timestamptz,
  closed_at            timestamptz,
  closed_reason        text CHECK (closed_reason IS NULL OR length(btrim(closed_reason)) BETWEEN 3 AND 1000),
  reported_by          uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, version integer NOT NULL DEFAULT 1,
  CHECK (npc_due_at = discovered_at + interval '72 hours'),
  CHECK (full_report_due_at = discovered_at + interval '5 days'),
  CHECK (occurred_at IS NULL OR occurred_at <= discovered_at),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE INDEX breach_tenant_idx ON breach (tenant_id, status, npc_due_at);

CREATE TABLE breach_event (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  breach_id   uuid NOT NULL,
  event_type  text NOT NULL CHECK (event_type IN ('detected', 'assessed', 'contained', 'remediated', 'npc_notified', 'subjects_notified', 'extension_requested', 'full_report_filed', 'note', 'closed')),
  note        text CHECK (note IS NULL OR length(note) <= 2000),
  happened_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  actor_user_id uuid,
  FOREIGN KEY (tenant_id, breach_id) REFERENCES breach (tenant_id, id)
);
CREATE INDEX breach_event_idx ON breach_event (tenant_id, breach_id, happened_at);

CREATE FUNCTION privacy_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'timelines are append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER privacy_request_event_no_change BEFORE UPDATE OR DELETE ON privacy_request_event FOR EACH ROW EXECUTE FUNCTION privacy_event_immutable();
CREATE TRIGGER privacy_request_event_no_truncate BEFORE TRUNCATE ON privacy_request_event FOR EACH STATEMENT EXECUTE FUNCTION privacy_event_immutable();
CREATE TRIGGER breach_event_no_change BEFORE UPDATE OR DELETE ON breach_event FOR EACH ROW EXECUTE FUNCTION privacy_event_immutable();
CREATE TRIGGER breach_event_no_truncate BEFORE TRUNCATE ON breach_event FOR EACH STATEMENT EXECUTE FUNCTION privacy_event_immutable();

-- never deleted: requests, breaches and policies are records
CREATE FUNCTION privacy_record_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER privacy_request_no_delete BEFORE DELETE ON privacy_request FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();
CREATE TRIGGER breach_no_delete BEFORE DELETE ON breach FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();
CREATE TRIGGER retention_policy_no_delete BEFORE DELETE ON retention_policy FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();

CREATE TRIGGER privacy_request_touch BEFORE UPDATE ON privacy_request FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER breach_touch BEFORE UPDATE ON breach FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER retention_policy_touch BEFORE UPDATE ON retention_policy FOR EACH ROW EXECUTE FUNCTION touch_row();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purge_run', 'retention_policy', 'privacy_request', 'privacy_request_event', 'consent_record', 'breach', 'breach_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON purge_run, privacy_request_event, consent_record, breach_event TO northgate_app;
GRANT SELECT, INSERT, UPDATE ON retention_policy, privacy_request, breach TO northgate_app;
