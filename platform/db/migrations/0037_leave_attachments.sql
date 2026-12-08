-- Files on a leave request (D322). Each leave type now says whether people may attach a file when filing it:
--   off      : no attachment box on the form, and files sent anyway are refused
--   optional : the box is shown, a file may be attached
--   required : the box is shown and filing is refused without a file
-- Companies choose per type, so they can ask for a medical certificate on sick leave and nothing on vacation.
-- `requires_document` stays (older clients read it) and always equals (attachment = 'required').
ALTER TABLE leave_type ADD COLUMN attachment text NOT NULL DEFAULT 'off' CHECK (attachment IN ('off', 'optional', 'required'));
UPDATE leave_type SET attachment = 'required' WHERE requires_document;
ALTER TABLE leave_type ADD CONSTRAINT leave_type_attachment_sync CHECK (requires_document = (attachment = 'required'));

-- The files themselves: encrypted in object storage like employee documents and KPI evidence. Never changed or deleted
-- after filing, so what an approver saw is what stays on record. The one exception is erasing a person (privacy): then the
-- name is blanked and the row marked removed, and the stored file is queued for removal like every other kind of file.
CREATE TABLE leave_request_file (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  request_id    uuid NOT NULL,
  storage_key   text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  content_type  text NOT NULL,
  original_name text NOT NULL,
  scan_status   text NOT NULL CHECK (scan_status IN ('clean', 'skipped')),
  uploaded_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  FOREIGN KEY (tenant_id, request_id) REFERENCES leave_request (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX leave_request_file_request_idx ON leave_request_file (tenant_id, request_id);

CREATE FUNCTION leave_request_file_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- erasing a person: only the name and the removed mark may change, and only once
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.original_name = '[erased]'
     AND (NEW.id, NEW.tenant_id, NEW.request_id, NEW.storage_key, NEW.size_bytes, NEW.sha256, NEW.content_type, NEW.scan_status, NEW.uploaded_by, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.request_id, OLD.storage_key, OLD.size_bytes, OLD.sha256, OLD.content_type, OLD.scan_status, OLD.uploaded_by, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'leave_request_file is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER leave_request_file_no_change BEFORE UPDATE OR DELETE ON leave_request_file FOR EACH ROW EXECUTE FUNCTION leave_request_file_append_only();
CREATE TRIGGER leave_request_file_no_truncate BEFORE TRUNCATE ON leave_request_file FOR EACH STATEMENT EXECUTE FUNCTION leave_request_file_append_only();

ALTER TABLE leave_request_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_request_file FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON leave_request_file TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON leave_request_file TO northgate_app;

-- an erased person's leave files are removed from storage like their documents
ALTER TABLE stored_file_removal DROP CONSTRAINT IF EXISTS stored_file_removal_file_kind_check;
ALTER TABLE stored_file_removal ADD CONSTRAINT stored_file_removal_file_kind_check CHECK (file_kind IN ('document', 'payslip', 'report_export', 'certificate_file', 'kpi_file', 'leave_file'));
