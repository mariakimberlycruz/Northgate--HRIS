-- Block 3: hash-chained audit log, access log, transactional outbox, and the worker database role.
-- Replaces the interim security_event table (decision D19).

-- ---------------------------------------------------------------------------------------------------------------
-- Worker role: serves every tenant, so it sees queue and audit rows across tenants, but by grant it has no access to
-- HR or identity tables and cannot change audit rows. NOLOGIN here; the migrate job sets the password.
-- ---------------------------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'northgate_worker') THEN
    CREATE ROLE northgate_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO northgate_worker;
GRANT EXECUTE ON FUNCTION app_tenant_id() TO northgate_worker;

-- Shared guard for append-only tables. Fires for every role, including the table owner.
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- audit_log: append-only, one hash chain per tenant per (UTC) month.
--   hash = SHA256(prev_hash || canonical_json(entry))   (BRS C3)
-- The chain is computed by a trigger inside the database, so callers cannot skip, reorder or forge links, and every
-- writer (app role, platform role) gets the same behaviour. canonical_json is the jsonb text form, which is
-- deterministic (sorted keys, fixed spacing). Entries hold ids, field names and masked values, never plaintext
-- sensitive values.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE audit_log (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  chain_month    date NOT NULL,
  seq            integer NOT NULL,
  actor_user_id  uuid,
  actor_role     text,
  action         text NOT NULL,
  entity         text NOT NULL,
  entity_id      uuid,
  before         jsonb,
  after          jsonb,
  reason         text,
  ip             text,
  request_id     text,
  occurred_at    timestamptz NOT NULL,
  prev_hash      text NOT NULL,
  hash           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, chain_month, seq)
);
CREATE INDEX audit_log_entity_idx ON audit_log (tenant_id, entity, entity_id);
CREATE INDEX audit_log_action_idx ON audit_log (tenant_id, action, occurred_at);

CREATE FUNCTION audit_entry_hash(p_prev text, r audit_log) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(p_prev || jsonb_build_object(
    'id', r.id, 'tenant_id', r.tenant_id, 'chain_month', r.chain_month, 'seq', r.seq,
    'actor_user_id', r.actor_user_id, 'actor_role', r.actor_role, 'action', r.action,
    'entity', r.entity, 'entity_id', r.entity_id, 'before', r.before, 'after', r.after,
    'reason', r.reason, 'ip', r.ip, 'request_id', r.request_id,
    'occurred_at', to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::text, 'UTF8')), 'hex')
$$;

-- Runs as the owner so it can read the chain under forced RLS whichever role is writing (security definer).
CREATE FUNCTION audit_log_chain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  last_seq  integer;
  last_hash text;
BEGIN
  NEW.chain_month := date_trunc('month', NEW.occurred_at AT TIME ZONE 'UTC')::date;
  -- serialise writers of one chain; held until the surrounding transaction ends
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || NEW.chain_month::text, 727));
  SELECT a.seq, a.hash INTO last_seq, last_hash
    FROM audit_log a WHERE a.tenant_id = NEW.tenant_id AND a.chain_month = NEW.chain_month
   ORDER BY a.seq DESC LIMIT 1;
  NEW.seq       := COALESCE(last_seq, 0) + 1;
  NEW.prev_hash := COALESCE(last_hash, repeat('0', 64));
  NEW.hash      := audit_entry_hash(NEW.prev_hash, NEW);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION audit_log_chain() FROM PUBLIC;

CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_chain();
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Recomputes one chain. Returns ok, or the first sequence number that does not check out.
CREATE FUNCTION audit_chain_verify(p_tenant uuid, p_month date)
RETURNS TABLE (ok boolean, row_count integer, last_seq integer, last_hash text, first_bad_seq integer, problem text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  r             audit_log;
  expected_prev text := repeat('0', 64);
  expected_seq  integer := 1;
  n             integer := 0;
  ls            integer;
  lh            text;
BEGIN
  FOR r IN SELECT * FROM audit_log a WHERE a.tenant_id = p_tenant AND a.chain_month = p_month ORDER BY a.seq LOOP
    IF r.seq <> expected_seq THEN
      RETURN QUERY SELECT false, n, ls, lh, expected_seq, format('sequence gap: expected %s, found %s', expected_seq, r.seq);
      RETURN;
    END IF;
    IF r.prev_hash <> expected_prev THEN
      RETURN QUERY SELECT false, n, ls, lh, r.seq, 'prev_hash does not link to the previous entry';
      RETURN;
    END IF;
    IF r.hash <> audit_entry_hash(r.prev_hash, r) THEN
      RETURN QUERY SELECT false, n, ls, lh, r.seq, 'hash mismatch: the entry content was changed';
      RETURN;
    END IF;
    expected_prev := r.hash;
    expected_seq := expected_seq + 1;
    n := n + 1;
    ls := r.seq;
    lh := r.hash;
  END LOOP;
  RETURN QUERY SELECT true, n, ls, lh, NULL::integer, NULL::text;
END $$;

-- Result and checkpoint of the last verification of each chain. The checkpoint is what makes a deleted tail or a
-- deleted month detectable: a chain must still contain the entry the previous successful run ended on.
CREATE TABLE audit_chain_check (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  chain_month    date NOT NULL,
  status         text NOT NULL CHECK (status IN ('ok', 'broken')),
  row_count      integer NOT NULL DEFAULT 0,
  last_seq       integer,
  last_hash      text,
  first_bad_seq  integer,
  problem        text,
  checked_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  deleted_at     timestamptz,
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, chain_month)
);

-- ---------------------------------------------------------------------------------------------------------------
-- access_log: one row per read of salary, ID or bank fields (BRS C3, 13.1). Append-only. Never holds the values.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE access_log (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  actor_user_id  uuid NOT NULL,
  actor_role     text,
  entity         text NOT NULL,
  entity_id      uuid NOT NULL,
  fields         text[] NOT NULL CHECK (cardinality(fields) > 0),
  reason         text NOT NULL CHECK (length(btrim(reason)) > 0),
  ip             text,
  request_id     text,
  occurred_at    timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_log_entity_idx ON access_log (tenant_id, entity, entity_id, occurred_at);
CREATE INDEX access_log_actor_idx ON access_log (tenant_id, actor_user_id, occurred_at);
CREATE TRIGGER access_log_no_change BEFORE UPDATE OR DELETE ON access_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON access_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------------------------------------------
-- outbox: written in the same transaction as the business change; delivered by the worker (BRS C5).
-- A claimed message carries a lease (locked_until); a worker that dies mid-delivery loses the lease and the message is
-- retried, so delivery is at-least-once and handlers must be idempotent. Payloads must not hold sensitive values.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE outbox (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  topic            text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}',
  dedupe_key       text,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL,
  locked_until     timestamptz,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_by       uuid,
  deleted_at       timestamptz,
  version          integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX outbox_dedupe_uq ON outbox (tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX outbox_due_idx ON outbox (next_attempt_at) WHERE status = 'pending';
CREATE TRIGGER outbox_touch BEFORE UPDATE ON outbox FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER audit_chain_check_touch BEFORE UPDATE ON audit_chain_check FOR EACH ROW EXECUTE FUNCTION touch_row();

-- ---------------------------------------------------------------------------------------------------------------
-- Row-level security (enabled and forced) and grants.
-- ---------------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_log', 'audit_chain_check', 'access_log', 'outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  -- the migrating owner must be able to read the chain from the security-definer trigger when it is not a superuser
  EXECUTE format('CREATE POLICY owner_read ON audit_log FOR SELECT TO %I USING (true)', current_user);
END $$;

-- platform role: may append audit entries for tenant lifecycle events; the trigger computes the chain.
CREATE POLICY platform_write_audit ON audit_log FOR INSERT TO northgate_platform WITH CHECK (true);

-- worker role: cross-tenant, but only the rows and columns its jobs need.
CREATE POLICY worker_read ON tenant FOR SELECT TO northgate_worker USING (true);
CREATE POLICY worker_read ON audit_log FOR SELECT TO northgate_worker USING (true);
CREATE POLICY worker_all ON audit_chain_check TO northgate_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_queue ON outbox FOR SELECT TO northgate_worker USING (true);
CREATE POLICY worker_queue_update ON outbox FOR UPDATE TO northgate_worker USING (true) WITH CHECK (true);

-- No DELETE or UPDATE on audit_log or access_log for anyone; TRUNCATE is not granted.
GRANT SELECT, INSERT ON audit_log, access_log TO northgate_app;
GRANT INSERT ON audit_log TO northgate_platform;
GRANT SELECT ON audit_chain_check TO northgate_app;
GRANT SELECT, INSERT ON outbox TO northgate_app;

GRANT SELECT ON tenant, audit_log TO northgate_worker;
GRANT SELECT, INSERT, UPDATE ON audit_chain_check TO northgate_worker;
GRANT SELECT ON outbox TO northgate_worker;
GRANT UPDATE (status, attempts, next_attempt_at, locked_until, last_error, delivered_at, updated_at, version)
  ON outbox TO northgate_worker;
GRANT EXECUTE ON FUNCTION audit_chain_verify(uuid, date), audit_entry_hash(text, audit_log) TO northgate_worker;
GRANT EXECUTE ON FUNCTION audit_entry_hash(text, audit_log) TO northgate_app, northgate_platform;

-- ---------------------------------------------------------------------------------------------------------------
-- The interim table is gone. Dev-only data: nothing to carry over (no production data exists before Block 14).
-- ---------------------------------------------------------------------------------------------------------------
DROP TABLE security_event;
