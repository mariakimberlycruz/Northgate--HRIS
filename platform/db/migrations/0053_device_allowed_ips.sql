-- Device IP allow-list (D354). A time clock that pushes by ZKTeco ADMS names itself by serial number only, and a serial is printed on the
-- device, so anyone who learns it could post fake punches. When this list is not empty, the device (and a generic ingest token) is only
-- answered from these IPv4 addresses or ranges (for example 203.0.113.7 or 192.168.1.0/24). Empty means no restriction, as before.
ALTER TABLE biometric_device ADD COLUMN allowed_ips text[] NOT NULL DEFAULT '{}' CHECK (cardinality(allowed_ips) <= 20);
