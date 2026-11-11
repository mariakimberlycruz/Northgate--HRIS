-- Block 8: leave (BRS C8). The balance is never stored: it is the sum of an append-only ledger. This migration holds the
-- framework only. Entitlement amounts are tenant policy data or published rules; none is written here.

-- A kind of leave (vacation, sick...). `day_count` says whether rest days and holidays inside a request are counted.
CREATE TABLE leave_type (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  code              text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  day_count         text NOT NULL CHECK (day_count IN ('working', 'calendar')),
  allow_half_day    boolean NOT NULL DEFAULT false,
  requires_document boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, code)
);

-- Who gets how much of a leave type, and when. Several policies may exist for one type; the one that fits a person with the
-- highest priority applies. The amount per period is either a fixed number or the result of a published rule (days_rule_key).
CREATE TABLE leave_policy (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES tenant (id),
  leave_type_id            uuid NOT NULL,
  name                     text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  priority                 integer NOT NULL DEFAULT 0,
  min_tenure_months        integer NOT NULL DEFAULT 0 CHECK (min_tenure_months BETWEEN 0 AND 600),
  employment_types         text[],
  sexes                    text[],
  schedule                 text NOT NULL CHECK (schedule IN ('monthly', 'anniversary', 'front_loaded')),
  days_per_period          numeric(6,2) CHECK (days_per_period > 0),
  days_rule_key            text,
  accrue_from              date NOT NULL,
  carry_over_max_days      numeric(6,2) CHECK (carry_over_max_days >= 0),
  carry_over_expiry_months integer CHECK (carry_over_expiry_months BETWEEN 1 AND 24),
  max_negative_days        numeric(6,2) NOT NULL DEFAULT 0 CHECK (max_negative_days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES leave_type (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK ((days_per_period IS NOT NULL) <> (days_rule_key IS NOT NULL)),
  CHECK (carry_over_expiry_months IS NULL OR carry_over_max_days IS NOT NULL)
);

-- A request. The days are worked out when it is filed and kept, so later changes to holidays do not alter an old request.
CREATE TABLE leave_request (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  employee_id          uuid NOT NULL,
  leave_type_id        uuid NOT NULL,
  start_date           date NOT NULL,
  end_date             date NOT NULL,
  day_part             text NOT NULL DEFAULT 'full' CHECK (day_part IN ('full', 'am', 'pm')),
  days                 numeric(6,2) NOT NULL CHECK (days > 0),
  reason               text CHECK (reason IS NULL OR length(reason) <= 500),
  document_id          uuid,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
  workflow_instance_id uuid,
  decided_at           timestamptz,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  cancel_reason        text CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  CHECK (end_date >= start_date),
  CHECK (day_part = 'full' OR end_date = start_date),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES leave_type (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX leave_request_employee_idx ON leave_request (tenant_id, employee_id, start_date);
CREATE INDEX leave_request_range_idx ON leave_request (tenant_id, start_date, end_date) WHERE status IN ('pending', 'approved');

-- The ledger (BRS 8.2). Append-only for every role: no update, no delete. Every entry points at what caused it.
CREATE TABLE leave_ledger (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  employee_id    uuid NOT NULL,
  leave_type_id  uuid NOT NULL,
  entry_type     text NOT NULL CHECK (entry_type IN ('accrual', 'use', 'adjustment', 'carry_over', 'expiry', 'conversion', 'reversal')),
  days           numeric(6,2) NOT NULL,
  ref_type       text NOT NULL CHECK (ref_type IN ('leave_request', 'leave_policy', 'adjustment')),
  ref_id         uuid NOT NULL,
  effective_date date NOT NULL,
  -- idempotency key for scheduled entries (accrual, year end expiry): one entry per employee, type, entry type and period
  period_key     text,
  reason         text,
  -- when an entitlement came from a rule: which version and formula produced the figure
  rule_version_id uuid,
  formula_ref    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, leave_type_id) REFERENCES leave_type (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK (days <> 0),
  CHECK (entry_type NOT IN ('use', 'expiry', 'conversion') OR days < 0),
  CHECK (entry_type NOT IN ('accrual', 'carry_over') OR days > 0),
  CHECK (entry_type <> 'adjustment' OR (reason IS NOT NULL AND length(btrim(reason)) > 0))
);
CREATE INDEX leave_ledger_balance_idx ON leave_ledger (tenant_id, employee_id, leave_type_id, effective_date);
CREATE UNIQUE INDEX leave_ledger_period_uq ON leave_ledger (tenant_id, employee_id, leave_type_id, entry_type, period_key) WHERE period_key IS NOT NULL;
-- a request is posted as `use` once and reversed once, however many times the approval event is delivered
CREATE UNIQUE INDEX leave_ledger_request_uq ON leave_ledger (tenant_id, ref_id, entry_type) WHERE ref_type = 'leave_request' AND entry_type IN ('use', 'reversal');

CREATE FUNCTION leave_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'leave_ledger is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER leave_ledger_no_change BEFORE UPDATE OR DELETE ON leave_ledger FOR EACH ROW EXECUTE FUNCTION leave_ledger_append_only();
CREATE TRIGGER leave_ledger_no_truncate BEFORE TRUNCATE ON leave_ledger FOR EACH STATEMENT EXECUTE FUNCTION leave_ledger_append_only();

-- Holidays of a tenant (national ones are added by the platform from official proclamations, local ones by the tenant) and
-- the tenant's weekly rest days. Block 9 reuses both; shifts will refine the rest days.
CREATE TABLE holiday (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  holiday_date date NOT NULL,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  day_type     text NOT NULL CHECK (day_type IN ('regular_holiday', 'special_nonworking', 'special_working')),
  source       text CHECK (source IS NULL OR length(source) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX holiday_date_uq ON holiday (tenant_id, holiday_date) WHERE deleted_at IS NULL;

CREATE TABLE leave_setting (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  -- weekdays that are rest days, 0 = Sunday ... 6 = Saturday
  rest_days  integer[] NOT NULL DEFAULT '{0,6}',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

CREATE TRIGGER leave_type_touch BEFORE UPDATE ON leave_type FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER leave_policy_touch BEFORE UPDATE ON leave_policy FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER leave_request_touch BEFORE UPDATE ON leave_request FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER holiday_touch BEFORE UPDATE ON holiday FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER leave_setting_touch BEFORE UPDATE ON leave_setting FOR EACH ROW EXECUTE FUNCTION touch_row();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['leave_type', 'leave_policy', 'leave_request', 'leave_ledger', 'holiday', 'leave_setting'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON leave_type, leave_policy, leave_request, holiday, leave_setting TO northgate_app;
GRANT SELECT, INSERT ON leave_ledger TO northgate_app;
-- the daily accrual job reads employees across tenants through the worker role, one tenant at a time via withTenant on the app role

-- Defect from Block 7, found while building this block: rule_set names its row counter version_no but used touch_row(), which
-- updates a column called version, so any update of a rule set would have failed. No code updates rule sets yet; fixed now.
CREATE FUNCTION touch_row_no() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN NEW.updated_at := now(); NEW.version_no := OLD.version_no + 1; RETURN NEW; END $$;
DROP TRIGGER rule_set_touch ON rule_set;
CREATE TRIGGER rule_set_touch BEFORE UPDATE ON rule_set FOR EACH ROW EXECUTE FUNCTION touch_row_no();
