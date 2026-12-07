-- Vendor-neutral biometric devices (decision D319). 0034 knew one protocol (ZKTeco ADMS push). A device now has a PROTOCOL:
--   adms    the device pushes by the ZKTeco/iclock protocol and names itself by serial number (as in 0034)
--   generic any device, middleware, vendor webhook or on-site bridge posts normalized punches (JSON) to /v1/devices/ingest with a
--           per-device secret token. Northgate stores only a hash of the token; it is shown once, when made or replaced.
-- Either way a scan ends as the same time_log row (source 'device'); nothing below the punch (templates, photos) is ever received.

ALTER TABLE biometric_device ADD COLUMN protocol text NOT NULL DEFAULT 'adms' CHECK (protocol IN ('adms', 'generic'));
ALTER TABLE biometric_device ADD COLUMN ingest_token_hash text CHECK (ingest_token_hash IS NULL OR ingest_token_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE biometric_device ADD COLUMN ingest_token_rotated_at timestamptz;
CREATE UNIQUE INDEX biometric_device_token_uq ON biometric_device (ingest_token_hash) WHERE ingest_token_hash IS NOT NULL AND deleted_at IS NULL;

-- Before the company is known: which company and device a token belongs to (the hash is computed by the caller).
CREATE FUNCTION resolve_biometric_device_by_token(p_hash text) RETURNS TABLE (tenant_id uuid, device_id uuid, active boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS
  $$ SELECT d.tenant_id, d.id, (d.active AND t.status = 'active' AND t.deleted_at IS NULL)
       FROM biometric_device d JOIN tenant t ON t.id = d.tenant_id
      WHERE d.ingest_token_hash = p_hash AND d.protocol = 'generic' AND d.deleted_at IS NULL $$;
REVOKE ALL ON FUNCTION resolve_biometric_device_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_biometric_device_by_token(text) TO northgate_app;
