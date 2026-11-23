-- Certificates the company defines, and documents attached to certificate requests (decision D284, owner request 2026-11-23).
--
-- 1. certificate_type: a certificate an employee may ask for besides the certificate of employment (which stays built in, its wording in
--    document_settings.coe). Either 'generated' (drawn from the company's own wording on its letterhead, like the certificate of
--    employment) or 'uploaded' (HR attaches the finished file when issuing, e.g. a form signed elsewhere). Each lists the documents the
--    employee must or may attach (requirements, validated JSON). Never deleted: switched off with `active`, since requests point at it.
-- 2. coe_request gains the type it is for (NULL = the certificate of employment, as every request before this) and the type's name and
--    delivery as they were when asked.
-- 3. certificate_attachment: a file on a request, encrypted in object storage like an employee document: one per requirement from the
--    employee, and for an uploaded type the issued file from HR.
-- 4. An erased person's attached files are queued for removal like their documents ('certificate_file').

CREATE TABLE certificate_type (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description   text CHECK (description IS NULL OR length(description) <= 300),
  delivery      text NOT NULL CHECK (delivery IN ('generated', 'uploaded')),
  layout        jsonb NOT NULL DEFAULT '{}'::jsonb,
  requirements  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(requirements) = 'array'),
  active        boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_by    uuid,
  deleted_at    timestamptz,
  version       integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX certificate_type_name_uq ON certificate_type (tenant_id, lower(btrim(name))) WHERE deleted_at IS NULL;

ALTER TABLE coe_request ADD COLUMN certificate_type_id uuid;
ALTER TABLE coe_request ADD CONSTRAINT coe_request_type_fk FOREIGN KEY (tenant_id, certificate_type_id) REFERENCES certificate_type (tenant_id, id);
ALTER TABLE coe_request ADD COLUMN certificate_name text CHECK (certificate_name IS NULL OR length(certificate_name) <= 80);
ALTER TABLE coe_request ADD COLUMN delivery text NOT NULL DEFAULT 'generated' CHECK (delivery IN ('generated', 'uploaded'));
CREATE INDEX coe_request_type_idx ON coe_request (tenant_id, certificate_type_id) WHERE certificate_type_id IS NOT NULL;

CREATE TABLE certificate_attachment (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  request_id       uuid NOT NULL,
  -- 'requirement': a document the employee attached; 'issued': the certificate HR uploaded for an uploaded type
  role             text NOT NULL CHECK (role IN ('requirement', 'issued')),
  requirement_key  text CHECK (requirement_key IS NULL OR requirement_key ~ '^[a-z0-9_]{1,40}$'),
  label            text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  -- the line's place in the type's list when it was attached, so the files are shown in that order
  position         integer NOT NULL DEFAULT 0,
  storage_key      text NOT NULL,
  size_bytes       integer NOT NULL CHECK (size_bytes > 0),
  sha256           text NOT NULL,
  content_type     text NOT NULL,
  original_name    text NOT NULL,
  scan_status      text NOT NULL CHECK (scan_status IN ('clean', 'skipped')),
  uploaded_by      uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  FOREIGN KEY (tenant_id, request_id) REFERENCES coe_request (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK ((role = 'requirement') = (requirement_key IS NOT NULL))
);
CREATE INDEX certificate_attachment_request_idx ON certificate_attachment (tenant_id, request_id);
CREATE UNIQUE INDEX certificate_attachment_requirement_uq ON certificate_attachment (tenant_id, request_id, requirement_key) WHERE role = 'requirement';
CREATE UNIQUE INDEX certificate_attachment_issued_uq ON certificate_attachment (tenant_id, request_id) WHERE role = 'issued';

ALTER TABLE stored_file_removal DROP CONSTRAINT IF EXISTS stored_file_removal_file_kind_check;
ALTER TABLE stored_file_removal ADD CONSTRAINT stored_file_removal_file_kind_check CHECK (file_kind IN ('document', 'payslip', 'report_export', 'certificate_file'));

-- isolation, touch, grants ----------------------------------------------------------------------------------------------------------
ALTER TABLE certificate_type ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_type FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON certificate_type TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE TRIGGER certificate_type_touch BEFORE UPDATE ON certificate_type FOR EACH ROW EXECUTE FUNCTION touch_row();

ALTER TABLE certificate_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON certificate_attachment TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

GRANT SELECT, INSERT, UPDATE ON certificate_type, certificate_attachment TO northgate_app;
