-- Biometric devices that push punches over the ZKTeco "ADMS" protocol (decision D317, BRS integration "Biometric devices / CSV").
--
-- biometric_device      : a time clock HR registered, by its serial number. The ADMS protocol has no key or password: a device names itself
--                         by serial only. So a serial is registered to one company only (across all companies), an unregistered serial is
--                         refused, HR can switch a device off at once, and a device is never sent a command.
-- biometric_held_punch  : scans from a device ID that is not yet any employee's biometric ID. Kept so nothing is lost; when HR gives the ID
--                         to a person, the held scans become that person's punches and the row is marked resolved (never deleted).
-- employee.biometric_id : the person's ID on the devices (the device's "PIN" or user number). One person per ID in a company.
-- Punches themselves go to time_log with source 'device' and the device's serial in device_id, append-only like every punch.
-- No fingerprint, face or photo is ever received or stored: devices are asked for attendance logs only, and anything else is discarded.

ALTER TABLE employee ADD COLUMN biometric_id text CHECK (biometric_id IS NULL OR biometric_id ~ '^[0-9A-Za-z]{1,24}$');
CREATE UNIQUE INDEX employee_biometric_id_uq ON employee (tenant_id, biometric_id) WHERE biometric_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE biometric_device (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  serial_no          text NOT NULL CHECK (serial_no ~ '^[A-Za-z0-9_-]{4,40}$'),
  name               text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  location           text CHECK (location IS NULL OR length(location) <= 120),
  utc_offset_minutes integer NOT NULL DEFAULT 480 CHECK (utc_offset_minutes BETWEEN -720 AND 840),
  direction_mode     text NOT NULL DEFAULT 'status' CHECK (direction_mode IN ('status', 'alternate')),
  active             boolean NOT NULL DEFAULT true,
  attlog_stamp       text CHECK (attlog_stamp IS NULL OR attlog_stamp ~ '^[0-9A-Za-z]{1,40}$'),
  last_seen_at       timestamptz,
  last_ip            text CHECK (last_ip IS NULL OR length(last_ip) <= 64),
  last_punch_at      timestamptz,
  punches_received   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
-- one company per serial, across all companies (a device cannot prove who it is, so two companies may not claim one serial)
CREATE UNIQUE INDEX biometric_device_serial_uq ON biometric_device (upper(serial_no)) WHERE deleted_at IS NULL;

CREATE TABLE biometric_held_punch (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant (id),
  device_id            uuid NOT NULL,
  pin                  text NOT NULL CHECK (pin ~ '^[0-9A-Za-z]{1,24}$'),
  punched_at           timestamptz NOT NULL,
  status               smallint,
  source_hash          text NOT NULL,
  resolved_at          timestamptz,
  resolved_employee_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, device_id) REFERENCES biometric_device (tenant_id, id),
  UNIQUE (tenant_id, device_id, source_hash)
);
CREATE INDEX biometric_held_punch_open_idx ON biometric_held_punch (tenant_id, pin) WHERE resolved_at IS NULL;

-- isolation, touch, grants ------------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['biometric_device', 'biometric_held_punch'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  -- the owner (who runs the lookup function below) reads devices under forced RLS, like the tenant slug lookup (0001)
  EXECUTE format('CREATE POLICY owner_read ON biometric_device FOR SELECT TO %I USING (true)', current_user);
END $$;
CREATE TRIGGER biometric_device_touch BEFORE UPDATE ON biometric_device FOR EACH ROW EXECUTE FUNCTION touch_row();

GRANT SELECT, INSERT, UPDATE ON biometric_device, biometric_held_punch TO northgate_app;

-- Before the company is known: which company and device a serial belongs to. Returns only ids and whether both are active.
CREATE FUNCTION resolve_biometric_device(p_serial text) RETURNS TABLE (tenant_id uuid, device_id uuid, active boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS
  $$ SELECT d.tenant_id, d.id, (d.active AND t.status = 'active' AND t.deleted_at IS NULL)
       FROM biometric_device d JOIN tenant t ON t.id = d.tenant_id
      WHERE upper(d.serial_no) = upper(p_serial) AND d.deleted_at IS NULL $$;
REVOKE ALL ON FUNCTION resolve_biometric_device(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_biometric_device(text) TO northgate_app;
