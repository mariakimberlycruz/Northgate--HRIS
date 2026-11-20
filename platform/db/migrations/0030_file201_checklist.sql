-- 201 file, Slice 2 (decision D269): HR verification of documents, and requests that let an employee upload into their own file.
--
-- 1. document.verified_version / verified_at / verified_by: HR checked this version of the document. A newer version is not
--    verified until HR checks it again (verified_version <> current_version). Only a verified document counts toward completion.
-- 2. document_request: HR asks an employee for one type of document. While it is open, the employee may upload that one document
--    themself; the upload fulfils the request and still waits for HR's verification. One open request per person and type.

ALTER TABLE document ADD COLUMN verified_version integer CHECK (verified_version IS NULL OR verified_version >= 1);
ALTER TABLE document ADD COLUMN verified_at timestamptz;
ALTER TABLE document ADD COLUMN verified_by uuid;
ALTER TABLE document ADD CONSTRAINT document_verified_check CHECK ((verified_version IS NULL) = (verified_at IS NULL) AND (verified_at IS NULL) = (verified_by IS NULL));
CREATE INDEX document_employee_type_idx ON document (tenant_id, employee_id, doc_type) WHERE deleted_at IS NULL;

CREATE TABLE document_request (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  employee_id      uuid NOT NULL,
  document_type_id uuid NOT NULL,
  note             text CHECK (note IS NULL OR length(note) <= 500),
  due_on           date,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'cancelled')),
  document_id      uuid,
  requested_by     uuid,
  closed_at        timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, document_type_id) REFERENCES document_type (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK (status <> 'fulfilled' OR document_id IS NOT NULL),
  CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX document_request_open_uq ON document_request (tenant_id, employee_id, document_type_id) WHERE status = 'open' AND deleted_at IS NULL;
CREATE INDEX document_request_employee_idx ON document_request (tenant_id, employee_id);

ALTER TABLE document_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_request FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_request TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER document_request_touch BEFORE UPDATE ON document_request FOR EACH ROW EXECUTE FUNCTION touch_row();
GRANT SELECT, INSERT, UPDATE ON document_request TO northgate_app;
