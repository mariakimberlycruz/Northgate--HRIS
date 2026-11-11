-- Block 7: rules engine and Country Pack framework (BRS C6). All variable business and statutory rules are DATA: versioned,
-- effective-dated, with a second-person publish step. This migration contains the framework only, never a statutory number.

ALTER TABLE tenant ADD COLUMN production_mode boolean NOT NULL DEFAULT false;

-- A rule (a "rule set"): leave accrual, overtime, a contribution table... Statutory rules come from a country pack installed
-- by the platform (origin platform_pack); a tenant adds its own policy rules (origin tenant_policy, key policy.*).
CREATE TABLE rule_set (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  key          text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$' AND length(key) <= 80),
  rule_type    text NOT NULL CHECK (rule_type IN ('leave_accrual', 'attendance', 'overtime', 'night_differential', 'holiday_pay',
                                                   'contribution_table', 'tax_table', 'rounding', 'other')),
  origin       text NOT NULL CHECK (origin IN ('platform_pack', 'tenant_policy')),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
  pack_key     text,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version_no integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, key),
  CHECK ((origin = 'platform_pack') = (pack_key IS NOT NULL))
);

-- One version of a rule. `body` holds the whole rule as data (variables, parameters, tables, the expression, its examples).
CREATE TABLE rule_version (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  rule_set_id          uuid NOT NULL,
  version              integer NOT NULL CHECK (version >= 1),
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  effective_from       date NOT NULL,
  body                 jsonb NOT NULL,
  -- the citation of the official issuance or policy this comes from (required for statutory rules)
  source_ref           text,
  pack_version         text,
  verification         text NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified', 'verified')),
  verified_by          uuid,
  verified_at          timestamptz,
  verification_note    text,
  published_by         uuid,
  published_at         timestamptz,
  retired_by           uuid,
  retired_at           timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version_no integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, rule_set_id) REFERENCES rule_set (tenant_id, id),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, rule_set_id, version)
);
-- at most one live version of a rule may start on a given day
CREATE UNIQUE INDEX rule_version_effective_uq ON rule_version (tenant_id, rule_set_id, effective_from) WHERE status = 'published';
CREATE INDEX rule_version_resolve_idx ON rule_version (tenant_id, rule_set_id, effective_from) WHERE status = 'published';

-- A published or retired version never changes (only its verification may); statuses only move forward; editing a draft
-- takes away any verification it had, because what was verified is no longer what is there.
CREATE FUNCTION rule_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.body IS DISTINCT FROM OLD.body OR NEW.effective_from <> OLD.effective_from OR NEW.rule_set_id <> OLD.rule_set_id
       OR NEW.version <> OLD.version OR NEW.source_ref IS DISTINCT FROM OLD.source_ref OR NEW.pack_version IS DISTINCT FROM OLD.pack_version) THEN
    RAISE EXCEPTION 'rule_version % is immutable once published', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status = 'published') OR (OLD.status = 'published' AND NEW.status = 'retired')) THEN
    RAISE EXCEPTION 'rule_version status cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'draft' AND NEW.verification = 'verified' AND OLD.verification = 'verified'
     AND (NEW.body IS DISTINCT FROM OLD.body OR NEW.effective_from <> OLD.effective_from OR NEW.source_ref IS DISTINCT FROM OLD.source_ref) THEN
    NEW.verification := 'unverified';
    NEW.verified_by := NULL;
    NEW.verified_at := NULL;
    NEW.verification_note := NULL;
  END IF;
  NEW.updated_at := now();
  NEW.version_no := OLD.version_no + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER rule_version_guard BEFORE UPDATE ON rule_version FOR EACH ROW EXECUTE FUNCTION rule_version_guard();
CREATE TRIGGER rule_set_touch BEFORE UPDATE ON rule_set FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Which country packs a tenant has installed.
CREATE TABLE tenant_country_pack (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  pack_key     text NOT NULL,
  pack_version text NOT NULL,
  country_code text NOT NULL,
  installed_by uuid,
  installed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, pack_key, pack_version)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rule_set', 'rule_version', 'tenant_country_pack'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  EXECUTE 'CREATE TRIGGER tenant_country_pack_touch BEFORE UPDATE ON tenant_country_pack FOR EACH ROW EXECUTE FUNCTION touch_row()';
END $$;

GRANT SELECT, INSERT, UPDATE ON rule_set, rule_version, tenant_country_pack TO northgate_app;
