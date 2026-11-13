-- Privacy follow-ups (decisions D151 onward): the removal of an erased person's stored document files, the rule that follows a consent
-- withdrawal, and the weekly retention check that is a dry run only. Nothing here holds a government number, a bank number or a salary.

-- ---------------------------------------------------------------------------------------------------------------
-- Scheduled dry runs: the system runs them, no one asked for them, so they have no requester. A purge still needs two PEOPLE: one reviews
-- the scheduled dry run (purge_review, insert-only) and a different one approves the purge.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE purge_run ALTER COLUMN requested_by DROP NOT NULL;
ALTER TABLE purge_run ADD COLUMN scheduled boolean NOT NULL DEFAULT false;
ALTER TABLE purge_run ADD CONSTRAINT purge_run_actor_chk CHECK (requested_by IS NOT NULL OR (scheduled AND mode = 'dry_run'));

CREATE TABLE purge_review (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  purge_run_id uuid NOT NULL,
  reviewed_by  uuid NOT NULL,
  reviewed_at  timestamptz NOT NULL,
  note         text CHECK (note IS NULL OR length(note) <= 500),
  FOREIGN KEY (tenant_id, purge_run_id) REFERENCES purge_run (tenant_id, id),
  UNIQUE (tenant_id, purge_run_id, reviewed_by)
);
CREATE TRIGGER purge_review_no_change BEFORE UPDATE OR DELETE ON purge_review FOR EACH ROW EXECUTE FUNCTION privacy_event_immutable();
CREATE TRIGGER purge_review_no_truncate BEFORE TRUNCATE ON purge_review FOR EACH STATEMENT EXECUTE FUNCTION privacy_event_immutable();

-- ---------------------------------------------------------------------------------------------------------------
-- Removal of stored document files. The document_version rows are immutable by design, so the removal is recorded beside them: one row
-- per stored version, queued in the same transaction as the erasure or purge, worked off after it commits, retried until it succeeds.
-- The document row says when all of its files are gone.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE document ADD COLUMN files_removed_at timestamptz;

CREATE TABLE document_file_removal (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenant (id),
  employee_id         uuid NOT NULL,
  document_id         uuid NOT NULL,
  document_version_id uuid NOT NULL REFERENCES document_version (id),
  storage_key         text NOT NULL,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'removed')),
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error          text CHECK (last_error IS NULL OR length(last_error) <= 300),
  purge_run_id        uuid NOT NULL,
  requested_at        timestamptz NOT NULL,
  last_attempt_at     timestamptz,
  removed_at          timestamptz,
  CHECK ((status = 'removed') = (removed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id),
  FOREIGN KEY (tenant_id, purge_run_id) REFERENCES purge_run (tenant_id, id),
  UNIQUE (tenant_id, document_version_id)
);
CREATE INDEX document_file_removal_pending_idx ON document_file_removal (tenant_id, requested_at) WHERE status = 'pending';
CREATE TRIGGER document_file_removal_no_delete BEFORE DELETE ON document_file_removal FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();

ALTER TABLE privacy_request_event DROP CONSTRAINT privacy_request_event_event_type_check;
ALTER TABLE privacy_request_event ADD CONSTRAINT privacy_request_event_event_type_check
  CHECK (event_type IN ('received', 'assigned', 'identity_verified', 'note', 'holds_checked', 'export_produced', 'correction_recorded', 'erasure_executed', 'files_removed', 'decided', 'withdrawn'));

-- ---------------------------------------------------------------------------------------------------------------
-- What follows a consent withdrawal. One row per withdrawal that needs something done: either the product applies it by itself
-- ('enforced': the person is hidden from the staff directory) or a person has to stop the processing ('staff'). Nothing here deletes data.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE consent_action (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  employee_id       uuid NOT NULL,
  purpose           text NOT NULL CHECK (purpose ~ '^[a-z][a-z_]{2,40}$'),
  consent_record_id uuid NOT NULL,
  handling          text NOT NULL CHECK (handling IN ('enforced', 'staff')),
  instruction       text NOT NULL CHECK (length(btrim(instruction)) BETWEEN 3 AND 500),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at        timestamptz NOT NULL,
  resolved_by       uuid,
  resolved_at       timestamptz,
  resolved_note     text CHECK (resolved_note IS NULL OR length(resolved_note) <= 500),
  CHECK ((status = 'done') = (resolved_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id),
  FOREIGN KEY (tenant_id, consent_record_id) REFERENCES consent_record (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX consent_action_open_idx ON consent_action (tenant_id, created_at) WHERE status = 'open';
CREATE TRIGGER consent_action_no_delete BEFORE DELETE ON consent_action FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purge_review', 'document_file_removal', 'consent_action'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON purge_review TO northgate_app;
GRANT SELECT, INSERT, UPDATE ON document_file_removal, consent_action TO northgate_app;
