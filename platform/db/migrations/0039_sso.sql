-- Sign in with Microsoft or Google next to the password (D324). Each company chooses what its people may use:
--   sso_microsoft_enabled / sso_google_enabled : the buttons shown on the sign-in page
--   password_login_enabled                     : whether the e-mail + password form still works
-- A company can never switch everything off (the CHECK below), so nobody is locked out by a settings change.
--   sso_microsoft_directory : the company's Microsoft 365 directory (tenant) id. Required to switch Microsoft on: Microsoft does not
--                             verify the e-mail address it puts in a token, so only people of this directory are let in.
--   sso_google_domain       : optional. When set, only Google accounts of this e-mail domain (a Google Workspace) are let in.
ALTER TABLE tenant
  ADD COLUMN sso_microsoft_enabled   boolean NOT NULL DEFAULT false,
  ADD COLUMN sso_google_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN password_login_enabled  boolean NOT NULL DEFAULT true,
  ADD COLUMN sso_microsoft_directory text,
  ADD COLUMN sso_google_domain       text,
  ADD CONSTRAINT tenant_some_sign_in_way CHECK (password_login_enabled OR sso_microsoft_enabled OR sso_google_enabled),
  ADD CONSTRAINT tenant_sso_microsoft_needs_directory CHECK (NOT sso_microsoft_enabled OR sso_microsoft_directory IS NOT NULL);

-- Which Microsoft / Google account belongs to which person. Linked the first time they sign in with it (matched by e-mail address),
-- and from then on matched by the provider's own account id, so a changed e-mail address does not break or hijack the sign-in.
CREATE TABLE user_identity (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  user_id       uuid NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('microsoft', 'google')),
  issuer        text NOT NULL,
  subject       text NOT NULL,
  email         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX user_identity_subject_uq ON user_identity (tenant_id, provider, issuer, subject);
CREATE UNIQUE INDEX user_identity_user_provider_uq ON user_identity (tenant_id, user_id, provider);
ALTER TABLE user_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_identity FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_identity TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON user_identity TO northgate_app;
-- the company-settings change runs as the platform role and checks that its owner can still get in with Microsoft / Google
CREATE POLICY platform_read ON user_identity FOR SELECT TO northgate_platform USING (true);
GRANT SELECT ON user_identity TO northgate_platform;

-- A session that began with Microsoft or Google. The provider's own sign-in (and its two-step check) stands in for ours, so the
-- "privileged role needs our authenticator app" test on refresh does not apply to it.
ALTER TABLE auth_session ADD COLUMN via_sso text CHECK (via_sso IN ('microsoft', 'google'));

-- Before sign-in nobody is known, so the sign-in page asks this function (like resolve_tenant_by_slug) which buttons to show.
CREATE FUNCTION tenant_sign_in_options(p_slug text) RETURNS TABLE (microsoft boolean, google boolean, password boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS
  $$ SELECT t.sso_microsoft_enabled, t.sso_google_enabled, t.password_login_enabled
       FROM tenant t WHERE lower(t.slug) = lower(p_slug) AND t.deleted_at IS NULL AND t.status = 'active' $$;
REVOKE ALL ON FUNCTION tenant_sign_in_options(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_sign_in_options(text) TO northgate_app;
