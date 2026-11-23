-- Payslip release e-mails (decision D285, owner request 2026-11-23).
--
-- payslip_release_notice: one row per person per run once that person has been told their payslip is out (the run is paid or posted and
-- the pay date has come, D94). The release job inserts the row and queues the notice in the same transaction, so a person is told once,
-- however often the job runs. It holds no pay figure, only who was told about which run, and when. Append-only: never changed or deleted.

CREATE TABLE payslip_release_notice (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  run_id       uuid NOT NULL,
  employee_id  uuid NOT NULL,
  user_id      uuid NOT NULL,
  notified_at  timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_run (tenant_id, id),
  UNIQUE (tenant_id, run_id, employee_id)
);
CREATE INDEX payslip_release_notice_employee_idx ON payslip_release_notice (tenant_id, employee_id);

ALTER TABLE payslip_release_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE payslip_release_notice FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payslip_release_notice TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON payslip_release_notice TO northgate_app;
