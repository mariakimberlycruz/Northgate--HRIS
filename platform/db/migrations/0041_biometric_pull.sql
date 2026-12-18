-- Time clocks the server reaches over the network and PULLS the attendance log from, by IP address (decision D326).
-- A device gets a fourth PROTOCOL, 'pull', plus where to reach it (an IPv4 address and a port) and how often to read it. Which addresses the
-- server may connect to is an operator setting (DEVICE_PULL_ALLOWED_CIDRS), not data, so one company's HR cannot aim the server at another network.
-- Whatever is pulled ends as the same time_log row (source 'device') as with every other protocol.

ALTER TABLE biometric_device DROP CONSTRAINT IF EXISTS biometric_device_protocol_check;
ALTER TABLE biometric_device ADD CONSTRAINT biometric_device_protocol_check CHECK (protocol IN ('adms', 'generic', 'file', 'pull'));

ALTER TABLE biometric_device
  ADD COLUMN host                  text CHECK (host IS NULL OR host ~ '^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$'),
  ADD COLUMN port                  integer NOT NULL DEFAULT 4370 CHECK (port BETWEEN 1 AND 65535),
  ADD COLUMN pull_enabled          boolean NOT NULL DEFAULT false,
  ADD COLUMN pull_interval_minutes integer NOT NULL DEFAULT 15 CHECK (pull_interval_minutes BETWEEN 1 AND 1440),
  ADD COLUMN last_pull_at          timestamptz,
  ADD COLUMN last_pull_ok_at       timestamptz,
  ADD COLUMN last_pull_status      text CHECK (last_pull_status IS NULL OR last_pull_status IN ('ok', 'error')),
  ADD COLUMN last_pull_error       text CHECK (last_pull_error IS NULL OR length(last_pull_error) <= 300),
  ADD COLUMN pull_cursor_at        timestamptz,
  ADD CONSTRAINT biometric_device_pull_needs_host CHECK (NOT pull_enabled OR (protocol = 'pull' AND host IS NOT NULL));
