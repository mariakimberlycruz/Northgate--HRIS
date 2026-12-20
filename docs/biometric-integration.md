# Connecting any network biometric device

Northgate does not depend on one brand. Whatever the device or its software speaks, a scan ends the same way: a `time_log` punch (source `device`), matched to a person by their **biometric ID**, append-only, never doubled. Fingerprint and face templates and photos are never received or stored; only "ID X scanned at time T".

## Ways in

| Way | For | Status |
|---|---|---|
| **ADMS push** (`/iclock/*`) | ZKTeco and the many unbranded clocks that use the same cloud/PUSH setting ("Cloud server" or "ADMS" in the device menu). The device calls Northgate; it must be able to reach the server over HTTP/HTTPS. | Built (D317) |
| **Generic ingest** (`POST /v1/devices/ingest`) | Anything that can send an HTTPS request: a device with an HTTP push, a vendor's software or webhook, a small script, an on-site bridge. JSON in a fixed shape, authenticated by a per-device secret token. | Built (D319) |
| **On-site bridge** (`tools/bridge`) | Devices that only answer when asked, or sit on the client's LAN where a cloud server cannot reach. A small program on a PC at the client reads them (a file the device software exports, or a web API such as Hikvision ISAPI) or runs a custom driver, and posts to the generic endpoint. Configured in a JSON file, hot-reloaded, drivers are plugins. See tools/bridge/README.md. | Built (D321); tested with made-up data only |
| **Pull by IP address** (device type "IP address (pulled)") | A network clock the HRIS server can reach (same LAN or VPN). HR saves its IPv4 address and port (4370 on most), and the server reads the attendance log every N minutes, or when HR presses **Pull now** (which first shows what it would do). Read only. The operator must set `DEVICE_PULL_ENABLED=true` and `DEVICE_PULL_ALLOWED_CIDRS` (the address ranges the server may connect to; default the private LAN ranges): HR cannot aim the server anywhere else. Speaks the ZK-family TCP protocol; a clock with a communication key is refused for now. | Built (D326); tested against a simulator only, no real device |
| **USB file import** (device type "USB file") | Devices with no network at all (for example the Nideka X639U in standalone mode). HR saves the attendance file from the device to a USB stick and uploads it on the Biometric devices screen (**Import file**). The layout (separator, columns, date order) is detected and shown for correction; a dry run shows the counts before anything is stored; the same file or an overlapping longer one never doubles a punch. | Built (D325); tested with made-up layouts only, no real export seen yet |

"Network capable" is therefore enough only when one of the first three applies (a device that is not network capable uses the USB file import): the device pushes, or something at the client can read it and post. A device that can only be read over a LAN needs the bridge; one that speaks only a proprietary binary protocol also needs a custom driver for it (none is shipped).

## Setting up one device

1. HR registers the device on the Biometric devices screen (API: `POST /v1/attendance/devices`): `serialNo` (for ADMS, the number on the device; for generic, any label you choose), `name`, `protocol` (`adms` or `generic`), the clock's UTC offset (Manila `480`) and `directionMode`.
2. A generic device returns an `ingestToken` **once**. Store it in the bridge or vendor webhook settings. Lost it: `POST /v1/attendance/devices/:id/token` makes a new one and the old one stops working at once.
3. HR gives each person their ID on the device (`PUT /v1/attendance/devices/pins`). Scans from an ID nobody has yet are held and become that person's punches when HR assigns the ID.

## The generic request

```
POST /v1/devices/ingest
Authorization: Bearer ngd_...
Content-Type: application/json

{"punches":[{"pin":"101","time":"2026-11-27T08:01:12+08:00","direction":"in"}]}
```

- `pin`: the person's ID on the device (letters and digits, up to 24).
- `time`: ISO 8601 with an offset or `Z`, or the device's own local time `2026-11-27 08:01:12` (the device's UTC offset then applies).
- `direction`: optional `in` or `out`; without it the person's scans in a day alternate in, out.
- Up to 5000 punches per request. Reply: `{received, stored, duplicates, held, skipped, bad}`. Send the same punch twice and the second counts as a duplicate, so a bridge can safely resend after a failure. A wrong, replaced or switched-off token gets 401.

## Not yet done

- The HR screen is **Time and leave > Biometric devices** (`#/attendance/devices`, needs attendance.manage): add or edit a device, switch it off or on, make a new token, give an ID to a person, and see IDs waiting for a person. It was written and type-checked, but its end-to-end test (`apps/web/e2e/devices.test.tsx`) has not been run (needs the test Postgres), and it has not been checked in a browser.
- Neither path has been tried against a real device. The ADMS reader follows the published protocol and the generic path follows this document; both are tested with made-up data only.
- The integration tests for the generic path (`tests/integration/biometric-devices.test.ts`) need the test Postgres to run.

**Before a pay run (D329).** On a draft or computed pay run, a payroll officer (permission `timeclock.collect`) sees a "Time clock data" card: **Get time clock data** reads every network clock, and USB-only clocks get an **Import file** button. This only reads and imports; adding or changing devices still needs `device.manage`.

## Biometric IDs in bulk, and web plus clock punches (D332)

Give people their IDs in the employee import (`biometric_id` column) or, for people already on file, with **Import IDs** on Biometric devices (`employee_no,biometric_id`). Scans the clock held for those IDs become punches.

When a person clocks on the web and on a clock, the day keeps the **earliest in** and the **latest out** of the two. Two readings count as one event when one is from a clock and one is not, they point the same way (both in, or both out) and they are within 2 hours. Two scans from the same source are not merged: a double in from one source still shows as a missing punch for HR to fix.

## Checking the in and out before payroll (D333)

Attendance, **Time entries**: choose a person and a period. Each day shows the time in and time out used, the hours, the status and flags. Open a day to see every punch with its source. A punch from the web and one from a fingerprint clock for the same arrival are both listed; the other is marked "Not counted". A missing time out or time in is flagged; fix it with a punch correction under Time requests, then recompute the days.

## Test connection (D335)
On the device form for a network clock, **Test connection** tries the IP address and port typed there before the device is saved. It connects, asks how many records the device holds, and disconnects. No scan is read and nothing is stored (only an audit line). Repeat it until it says Connected. Common answers: "Could not connect ... (ECONNREFUSED / no answer)": wrong address or port, the clock is off, or a firewall blocks port 4370; "wants a communication key": clear the connection password on the clock or use the USB import; "outside the address ranges": ask the administrator to add the range (DEVICE_PULL_ALLOWED_CIDRS).
