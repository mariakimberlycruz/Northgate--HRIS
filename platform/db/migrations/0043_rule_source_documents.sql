-- The official documents behind statutory rules, uploaded in the system (decision D337). A Country Pack rule cites its source as
-- "inputs/<path> | <where> | effective <date>". On a deployment in the client's own cloud the payroll head uploads that document (a circular,
-- advisory or proclamation) here, against the path the rule cites, and checks the rule against it before signing it off. One upload covers
-- every rule that cites the same document. Files are virus-scanned, encrypted and stored like other uploads; a new upload for the same path
-- replaces the current one (the old row is kept, marked replaced). No figure is read from the file by the system.
CREATE TABLE rule_source_document (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  cited_path    text NOT NULL CHECK (cited_path ~ '^[A-Za-z0-9._/-]{3,200}$'),
  storage_key   text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type  text NOT NULL,
  original_name text NOT NULL,
  scan_status   text NOT NULL CHECK (scan_status IN ('clean', 'skipped')),
  uploaded_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  replaced_at   timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX rule_source_document_current_uq ON rule_source_document (tenant_id, cited_path) WHERE replaced_at IS NULL;

CREATE FUNCTION rule_source_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- only marking a current upload as replaced, once; nothing else ever changes, and nothing is deleted
  IF TG_OP = 'UPDATE' AND OLD.replaced_at IS NULL AND NEW.replaced_at IS NOT NULL
     AND (NEW.id, NEW.tenant_id, NEW.cited_path, NEW.storage_key, NEW.size_bytes, NEW.sha256, NEW.content_type, NEW.original_name, NEW.scan_status, NEW.uploaded_by, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.cited_path, OLD.storage_key, OLD.size_bytes, OLD.sha256, OLD.content_type, OLD.original_name, OLD.scan_status, OLD.uploaded_by, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'rule_source_document is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER rule_source_document_no_change BEFORE UPDATE OR DELETE ON rule_source_document FOR EACH ROW EXECUTE FUNCTION rule_source_document_guard();
CREATE TRIGGER rule_source_document_no_truncate BEFORE TRUNCATE ON rule_source_document FOR EACH STATEMENT EXECUTE FUNCTION rule_source_document_guard();

ALTER TABLE rule_source_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_source_document FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rule_source_document TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON rule_source_document TO northgate_app;
