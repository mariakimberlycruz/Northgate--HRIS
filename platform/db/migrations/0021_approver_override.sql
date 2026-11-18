-- A named approver for one employee (decision D199). Where an approval step says "direct manager", this person approves the employee's
-- requests instead of their manager: for every kind of request (workflow_key NULL) or for one kind (leave_request, overtime_request,
-- attendance_correction). Escalation from them climbs THEIR reporting line. Removing one sets deleted_at; the history stays.

CREATE TABLE approver_override (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  employee_id       uuid NOT NULL,
  approver_user_id  uuid NOT NULL,
  workflow_key      text CHECK (workflow_key IS NULL OR workflow_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  note              text CHECK (note IS NULL OR length(note) <= 200),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_by        uuid,
  deleted_at        timestamptz,
  version           integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, approver_user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, id)
);
-- one live override per employee and kind of request ('*' = all kinds)
CREATE UNIQUE INDEX approver_override_one_live ON approver_override (tenant_id, employee_id, COALESCE(workflow_key, '*')) WHERE deleted_at IS NULL;

ALTER TABLE approver_override ENABLE ROW LEVEL SECURITY;
ALTER TABLE approver_override FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON approver_override TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER approver_override_touch BEFORE UPDATE ON approver_override FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON approver_override TO northgate_app;
