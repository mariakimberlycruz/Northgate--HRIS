-- Block 13: reporting and dashboards (C11), the self-service portal's own data (C12) and the integration layer (C13).
-- No statutory data here. Every table carries tenant_id with forced row-level security.

-- ---------------------------------------------------------------------------------------------------------------------
-- Reporting
-- ---------------------------------------------------------------------------------------------------------------------

-- A report with its parameters, saved by a person; shared ones are visible to everyone who may run that report.
CREATE TABLE saved_report (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  owner_user_id uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  report_key    text NOT NULL CHECK (report_key ~ '^[a-z][a-z0-9_]{0,40}$'),
  params        jsonb NOT NULL DEFAULT '{}'::jsonb,
  shared        boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX saved_report_name_uq ON saved_report (tenant_id, owner_user_id, lower(name)) WHERE deleted_at IS NULL;

-- A saved report run on a schedule as the person who scheduled it, with their permissions at the time it runs.
CREATE TABLE report_schedule (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  saved_report_id uuid NOT NULL,
  frequency       text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  next_run_at     timestamptz NOT NULL,
  last_run_at     timestamptz,
  last_error      text,
  active          boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, saved_report_id) REFERENCES saved_report (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX report_schedule_due_idx ON report_schedule (next_run_at) WHERE active AND deleted_at IS NULL;

-- A generated export (CSV or PDF), stored encrypted in object storage with the hash of the plain content. Insert-only.
CREATE TABLE report_export (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  report_key   text NOT NULL,
  format       text NOT NULL CHECK (format IN ('csv', 'pdf')),
  params       jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count    integer NOT NULL,
  storage_key  text NOT NULL,
  size_bytes   integer NOT NULL,
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  owner_user_id uuid NOT NULL,
  schedule_id  uuid,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX report_export_owner_idx ON report_export (tenant_id, owner_user_id, generated_at DESC);

-- ---------------------------------------------------------------------------------------------------------------------
-- Portal: announcements (the directory and the dashboard read tables that already exist)
-- ---------------------------------------------------------------------------------------------------------------------

CREATE TABLE announcement (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  audience    text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'managers')),
  publish_at  timestamptz NOT NULL,
  expires_at  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (expires_at IS NULL OR expires_at > publish_at),
  UNIQUE (tenant_id, id)
);
CREATE INDEX announcement_live_idx ON announcement (tenant_id, publish_at DESC) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- Integration: API clients, tokens, webhooks
-- ---------------------------------------------------------------------------------------------------------------------

-- An integration client. The secret is shown once and only its hash is kept. Scopes decide what the client may do.
CREATE TABLE api_client (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES tenant (id),
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  key_prefix            text NOT NULL CHECK (key_prefix ~ '^[a-f0-9]{12}$'),
  secret_hash           text NOT NULL CHECK (secret_hash ~ '^[a-f0-9]{64}$'),
  scopes                text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 20),
  rate_limit_per_minute integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute BETWEEN 1 AND 10000),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at            timestamptz,
  last_used_at          timestamptz,
  revoked_at            timestamptz,
  revoked_by            uuid,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, key_prefix)
);

-- Short-lived access tokens issued by the OAuth2 client-credentials grant; only a hash is kept.
CREATE TABLE api_client_token (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  client_id  uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, client_id) REFERENCES api_client (tenant_id, id)
);
CREATE INDEX api_client_token_expiry_idx ON api_client_token (expires_at);

CREATE TABLE webhook_endpoint (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  url        text NOT NULL CHECK (length(url) BETWEEN 8 AND 500),
  secret_enc bytea NOT NULL,
  topics     text[] NOT NULL CHECK (cardinality(topics) BETWEEN 1 AND 30),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- One delivery of one event to one endpoint, with the log of every attempt. The same event is never queued twice for an endpoint.
CREATE TABLE webhook_delivery (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  endpoint_id     uuid NOT NULL,
  event_id        uuid NOT NULL,
  topic           text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  last_status     integer,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES webhook_endpoint (tenant_id, id),
  UNIQUE (endpoint_id, event_id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX webhook_delivery_due_idx ON webhook_delivery (next_attempt_at) WHERE status = 'pending';

CREATE TABLE webhook_attempt (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  delivery_id  uuid NOT NULL,
  attempt      integer NOT NULL,
  http_status  integer,
  error        text,
  duration_ms  integer NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES webhook_delivery (tenant_id, id)
);
CREATE INDEX webhook_attempt_delivery_idx ON webhook_attempt (tenant_id, delivery_id, attempt);

-- Where the webhook sweep has read up to in a tenant's audit log (the audit log is the source of events: it is written in the same
-- transaction as every business change).
CREATE TABLE webhook_cursor (
  tenant_id        uuid PRIMARY KEY REFERENCES tenant (id),
  last_occurred_at timestamptz NOT NULL,
  last_audit_id    uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER saved_report_touch BEFORE UPDATE ON saved_report FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER report_schedule_touch BEFORE UPDATE ON report_schedule FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER announcement_touch BEFORE UPDATE ON announcement FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER api_client_touch BEFORE UPDATE ON api_client FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER webhook_endpoint_touch BEFORE UPDATE ON webhook_endpoint FOR EACH ROW EXECUTE FUNCTION touch_row();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saved_report', 'report_schedule', 'report_export', 'announcement', 'api_client', 'api_client_token', 'webhook_endpoint', 'webhook_delivery', 'webhook_attempt', 'webhook_cursor'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON saved_report, report_schedule, announcement, api_client, webhook_endpoint, webhook_delivery, webhook_cursor TO northgate_app;
GRANT SELECT, INSERT ON report_export, webhook_attempt TO northgate_app;
GRANT SELECT, INSERT, DELETE ON api_client_token TO northgate_app;
-- the cursor and expired tokens are housekeeping; no table grants DELETE except the token table
