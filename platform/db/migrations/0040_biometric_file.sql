-- Time clocks with no network at all: the attendance file is carried on a USB stick and imported by HR (decision D325).
-- A device now has a third PROTOCOL, 'file': nothing connects to Northgate, HR uploads the exported file on the Biometric devices screen, and
-- every scan ends as the same time_log row (source 'device') as with the other protocols. Such a device has no token and no serial handshake.

ALTER TABLE biometric_device DROP CONSTRAINT IF EXISTS biometric_device_protocol_check;
ALTER TABLE biometric_device ADD CONSTRAINT biometric_device_protocol_check CHECK (protocol IN ('adms', 'generic', 'file'));
