-- Where the person was when they clocked in or out on the web or the phone (decision D355). The browser or phone asks the person for
-- permission and sends its position with the punch; it is optional, so a person who says no, or a device with no GPS, still punches.
-- Location is personal data (DPO sign-off before production). Punches stay append-only: these are written once with the punch.
ALTER TABLE time_log
  ADD COLUMN latitude  numeric(9,6) CHECK (latitude  IS NULL OR latitude  BETWEEN -90  AND 90),
  ADD COLUMN longitude numeric(9,6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  ADD COLUMN accuracy_m integer CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 100000),
  ADD COLUMN location_status text CHECK (location_status IS NULL OR location_status IN ('captured', 'denied', 'unavailable')),
  ADD CONSTRAINT time_log_location_pair CHECK ((latitude IS NULL) = (longitude IS NULL));
