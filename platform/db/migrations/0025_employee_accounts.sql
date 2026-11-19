-- Sign-in accounts for employees without e-mail (owner request, 2026-11-19). When HR turns it on, every new employee with a work e-mail gets an
-- account at once: the work e-mail is the sign-in name, the role is Employee, and the password is the company's starting password, which HR
-- sets and which is kept only as a one-way hash. The starting password works once: the first sign-in may do nothing but choose a new password.
-- An unused starting password stops working after a time (starting_password_expires_at); HR can give it again.

CREATE TABLE account_setting (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES tenant (id),
  -- create an account for each new employee with a work e-mail
  auto_create             boolean NOT NULL DEFAULT false,
  -- the starting password, hashed like any password (never stored or logged in clear)
  starting_password_hash  text,
  starting_password_set_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id),
  CHECK (NOT auto_create OR starting_password_hash IS NOT NULL)
);
ALTER TABLE account_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON account_setting TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER account_setting_touch BEFORE UPDATE ON account_setting FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON account_setting TO northgate_app;

-- A person signing in with the starting password must choose their own before anything else; until when that starting password works.
ALTER TABLE app_user ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE app_user ADD COLUMN starting_password_expires_at timestamptz;

-- A session that may only change the starting password.
ALTER TABLE auth_session DROP CONSTRAINT auth_session_scope_check;
ALTER TABLE auth_session ADD CONSTRAINT auth_session_scope_check CHECK (scope IN ('full', 'mfa_enrollment', 'password_change'));
