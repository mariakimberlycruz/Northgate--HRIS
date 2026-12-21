/**
 * Names of the Philippine national holidays, as printed in the proclamations kept in inputs/holidays (Proclamation 1006 s. 2025 for 2026,
 * Proclamation 1189 and 1264 s. 2026 for the two Muslim holidays of 2026, Proclamation 1427 s. 2026 for 2027).
 *
 * Names only. Which dates are holidays and of what kind (regular, special non-working, special working) is Country Pack data (rule
 * ph.holiday_type); this file never decides that. A pack date with no name here is added under a plain fallback name that HR can edit.
 */
export const PH_HOLIDAY_NAMES: Readonly<Record<string, string>> = {
  // 2026
  "2026-01-01": "New Year's Day",
  "2026-02-17": "Chinese New Year",
  "2026-02-25": "EDSA People Power Revolution Anniversary",
  "2026-03-20": "Eid'l Fitr",
  "2026-04-02": "Maundy Thursday",
  "2026-04-03": "Good Friday",
  "2026-04-04": "Black Saturday",
  "2026-04-09": "Araw ng Kagitingan",
  "2026-05-01": "Labor Day",
  "2026-05-27": "Eid'l Adha",
  "2026-06-12": "Independence Day",
  "2026-08-21": "Ninoy Aquino Day",
  "2026-08-31": "National Heroes Day",
  "2026-11-01": "All Saints' Day",
  "2026-11-02": "All Souls' Day",
  "2026-11-30": "Bonifacio Day",
  "2026-12-08": "Feast of the Immaculate Conception of Mary",
  "2026-12-24": "Christmas Eve",
  "2026-12-25": "Christmas Day",
  "2026-12-30": "Rizal Day",
  "2026-12-31": "Last Day of the Year",
  // 2027 (Eid'l Fitr and Eid'l Adha 2027 are proclaimed later)
  "2027-01-01": "New Year's Day",
  "2027-02-06": "Chinese New Year",
  "2027-02-25": "EDSA People Power Revolution Anniversary",
  "2027-03-25": "Maundy Thursday",
  "2027-03-26": "Good Friday",
  "2027-03-27": "Black Saturday",
  "2027-04-09": "Araw ng Kagitingan",
  "2027-05-01": "Labor Day",
  "2027-06-12": "Independence Day",
  "2027-08-21": "Ninoy Aquino Day",
  "2027-08-30": "National Heroes Day",
  "2027-11-01": "All Saints' Day",
  "2027-11-02": "All Souls' Day",
  "2027-11-30": "Bonifacio Day",
  "2027-12-08": "Feast of the Immaculate Conception of Mary",
  "2027-12-24": "Christmas Eve",
  "2027-12-25": "Christmas Day",
  "2027-12-30": "Rizal Day",
  "2027-12-31": "Last Day of the Year",
};
