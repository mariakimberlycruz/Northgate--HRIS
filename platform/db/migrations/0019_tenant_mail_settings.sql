-- A company's own mail server (decision D188). With a row that is enabled, every e-mail the company sends (approval notifications,
-- invitations, password resets) goes out through it, from its own address. With no row, or a disabled one, the system's mail server is
-- used (EMAIL_PROVIDER / SMTP_URL; Mailpit in development). The password is encrypted with the company's data key and is never returned.

CREATE TABLE tenant_mail_settings (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  enabled         boolean NOT NULL DEFAULT false,
  host            text NOT NULL CHECK (host ~ '^[A-Za-z0-9.-]{1,253}$'),
  port            integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  security        text NOT NULL CHECK (security IN ('ssl', 'starttls', 'none')),
  username        text CHECK (username IS NULL OR length(username) <= 254),
  password_enc    bytea,
  from_address    text NOT NULL CHECK (length(from_address) BETWEEN 3 AND 254),
  from_name       text CHECK (from_name IS NULL OR length(from_name) <= 100),
  last_test_at    timestamptz,
  last_test_ok    boolean,
  last_test_error text CHECK (last_test_error IS NULL OR length(last_test_error) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_by      uuid,
  deleted_at      timestamptz,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

ALTER TABLE tenant_mail_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_mail_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_mail_settings TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER tenant_mail_settings_touch BEFORE UPDATE ON tenant_mail_settings FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON tenant_mail_settings TO northgate_app;
