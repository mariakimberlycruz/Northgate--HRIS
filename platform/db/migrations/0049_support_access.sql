-- Break-glass support access (decision D345, BRS 4 and 13.1). A vendor support engineer has NO standing access to a company's data. To look at
-- a problem they file a request against the company, quoting a ticket; the company's Owner approves it (for a shorter time or a narrower
-- level if they wish) and can end it at any moment. While a grant is live the engineer gets a read-only session in that one company; every
-- request they make is written to the company's own audit log. This table is the request and the grant in one row; it is visible to the
-- company (row-level security by tenant) and nothing in it is ever deleted.
CREATE TABLE support_access_grant (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  requested_by     uuid NOT NULL,                      -- the vendor's support user (lives in the platform tenant, so no foreign key)
  requester_name   text NOT NULL,
  ticket_ref       text NOT NULL CHECK (ticket_ref ~ '^[A-Za-z0-9._#/-]{3,60}$'),
  reason           text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  level            text NOT NULL CHECK (level IN ('config', 'records')),   -- what is asked for; the Owner may lower it
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480),
  status           text NOT NULL CHECK (status IN ('requested', 'approved', 'denied', 'cancelled', 'revoked', 'expired')),
  granted_level    text CHECK (granted_level IN ('config', 'records')),
  granted_minutes  integer CHECK (granted_minutes BETWEEN 15 AND 480),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_note    text CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  starts_at        timestamptz,
  expires_at       timestamptz,
  ended_at         timestamptz,                        -- revoked, cancelled or expired (the time it was recorded)
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'approved') = (granted_level IS NOT NULL AND granted_minutes IS NOT NULL AND starts_at IS NOT NULL AND expires_at IS NOT NULL AND decided_by IS NOT NULL) OR status IN ('revoked', 'expired'))
);
-- one open request or live grant per engineer per company, so a request cannot be piled up or re-used to stretch the time
CREATE UNIQUE INDEX support_access_grant_open_uq ON support_access_grant (tenant_id, requested_by) WHERE status IN ('requested', 'approved');
CREATE INDEX support_access_grant_tenant_idx ON support_access_grant (tenant_id, created_at DESC);
CREATE INDEX support_access_grant_user_idx ON support_access_grant (requested_by, created_at DESC);

CREATE FUNCTION support_access_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'support_access_grant is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- who asked, for what, and why never change after the request is filed
  IF (NEW.id, NEW.tenant_id, NEW.requested_by, NEW.requester_name, NEW.ticket_ref, NEW.reason, NEW.level, NEW.duration_minutes, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.requested_by, OLD.requester_name, OLD.ticket_ref, OLD.reason, OLD.level, OLD.duration_minutes, OLD.created_at) THEN
    RAISE EXCEPTION 'a support access request cannot be rewritten' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- the only moves: requested -> approved | denied | cancelled | expired, and approved -> revoked | expired
  IF NOT ((OLD.status = 'requested' AND NEW.status IN ('approved', 'denied', 'cancelled', 'expired'))
       OR (OLD.status = 'approved' AND NEW.status IN ('revoked', 'expired'))) THEN
    RAISE EXCEPTION 'a % support access request cannot become %', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- an approved grant keeps what was granted and for how long: the end time can only be brought forward, never moved out
  IF OLD.status = 'approved' AND (NEW.granted_level, NEW.granted_minutes, NEW.starts_at, NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.granted_level, OLD.granted_minutes, OLD.starts_at, OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'a granted support access cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'approved' AND NEW.expires_at > OLD.expires_at THEN
    RAISE EXCEPTION 'a granted support access cannot be extended' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER support_access_grant_no_change BEFORE UPDATE OR DELETE ON support_access_grant FOR EACH ROW EXECUTE FUNCTION support_access_grant_guard();
CREATE TRIGGER support_access_grant_no_truncate BEFORE TRUNCATE ON support_access_grant FOR EACH STATEMENT EXECUTE FUNCTION support_access_grant_guard();

ALTER TABLE support_access_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_access_grant TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON support_access_grant TO northgate_app;
