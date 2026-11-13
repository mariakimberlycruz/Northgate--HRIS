-- The erasure ledger (decision D159): a record of every completed erasure and purge that lives OUTSIDE the main tables, in object storage,
-- so that it survives a restore of the database from an earlier backup and can be replayed. Identifiers and timestamps only: never a
-- name, a number or a value. The database holds only the intent to write an entry (erasure_ledger_pending), committed in the same transaction
-- as the erasure itself, so an entry exists to be written if and only if the erasure committed.

CREATE TABLE erasure_ledger_pending (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  -- kind, data class, ids, the request and the purge run: identifiers only
  payload     jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'written')),
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error  text CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_at  timestamptz NOT NULL,
  written_at  timestamptz,
  storage_key text,
  CHECK ((status = 'written') = (written_at IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE INDEX erasure_ledger_pending_idx ON erasure_ledger_pending (tenant_id, created_at) WHERE status = 'pending';
CREATE TRIGGER erasure_ledger_pending_no_delete BEFORE DELETE ON erasure_ledger_pending FOR EACH ROW EXECUTE FUNCTION privacy_record_no_delete();

ALTER TABLE erasure_ledger_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE erasure_ledger_pending FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON erasure_ledger_pending TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON erasure_ledger_pending TO northgate_app;

-- A replay after a restore is an execution that no person asked for in the moment: the ledger entry it replays is its authority.
ALTER TABLE purge_run ADD COLUMN ledger_entry_id uuid;
ALTER TABLE purge_run DROP CONSTRAINT purge_run_actor_chk;
ALTER TABLE purge_run ADD CONSTRAINT purge_run_actor_chk
  CHECK (requested_by IS NOT NULL OR (scheduled AND mode = 'dry_run') OR (ledger_entry_id IS NOT NULL AND mode = 'execute'));
