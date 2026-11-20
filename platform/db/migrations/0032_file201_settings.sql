-- 201 file, Slice 4 (decision D269): each company's reminder and warning settings. No row = the defaults.
--   reminder_days         days after the hire date on which an incomplete file raises a reminder (default 7 and 30)
--   remind_employee       whether the employee gets their own reminder as well as HR (default yes)
--   warn_on_regularization whether regularizing someone with an incomplete file returns a warning (never a block; default yes)

CREATE TABLE file201_settings (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES tenant (id),
  reminder_days          integer[] NOT NULL DEFAULT '{7,30}' CHECK (cardinality(reminder_days) <= 10 AND 1 <= ALL (reminder_days) AND 365 >= ALL (reminder_days)),
  remind_employee        boolean NOT NULL DEFAULT true,
  warn_on_regularization boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);
ALTER TABLE file201_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE file201_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON file201_settings TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER file201_settings_touch BEFORE UPDATE ON file201_settings FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON file201_settings TO northgate_app;
