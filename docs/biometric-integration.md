# Connecting any network biometric device

Northgate does not depend on one brand. Whatever the device or its software speaks, a scan ends the same way: a `time_log` punch (source `device`), matched to a person by their **biometric ID**, append-only, never doubled. Fingerprint and face templates and photos are never received or stored; only "ID X scanned at time T".

## Ways in

| Way | For | Status |
|---|---|---|
| **ADMS push** (`/iclock/*`) | ZKTeco and the many unbranded clocks that use the same cloud/PUSH setting ("Cloud server" or "ADMS" in the device menu). The device calls Northgate; it must be able to reach the server over HTTP/HTTPS. | Built (D317) |
| **Generic ingest** (`POST /v1/devices/ingest`) | Anything that can send an HTTPS request: a device with an HTTP push, a vendor's software or webhook, a small script, an on-site bridge. JSON in a fixed shape, authenticated by a per-device secret token. | Built (D319) |
| **On-site bridge** (`tools/bridge`) | Devices that only answer when asked, or sit on the client's LAN where a cloud server cannot reach. A small program on a PC at the client reads them (a file the device software exports, or a web API such as Hikvision ISAPI) or runs a custom driver, and posts to the generic endpoint. Configured in a JSON file, hot-reloaded, drivers are plugins. See tools/bridge/README.md. | Built (D321); tested with made-up data only |
| **CSV import** | Devices with no network or software at all, as a last resort. | Not built (BRS integration list) |

"Network capable" is therefore enough only when one of the first three applies: the device pushes, or something at the client can read it and post. A device that can only be read over a LAN needs the bridge; one that speaks only a proprietary binary protocol also needs a custom driver for it (none is shipped).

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
