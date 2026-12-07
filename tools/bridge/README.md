# Northgate on-site bridge

A small program that runs on a computer inside the client's office. It reads biometric devices (or the software that holds their logs) on the local network and sends only **"this ID scanned at this time"** to Northgate over HTTPS. No fingerprints, faces or photos are read or sent. It needs only **Node 22 or newer**; nothing to install.

Use it when a device cannot push to Northgate itself (devices that answer only when asked, or that sit on the office network where the cloud cannot reach). Devices that can push (ZKTeco "cloud server"/ADMS) do not need it.

```
device or its software --(office network)--> bridge --(HTTPS, device token)--> Northgate /v1/devices/ingest
```

## Set up

1. In Northgate: **Time and leave > Biometric devices > Add device**, "How it connects" = *Any other device, software or on-site bridge*. Copy the secret token (shown once).
2. On the office computer, copy this `tools/bridge` folder. Copy `examples/bridge.config.example.json` to `bridge.config.json` and edit it.
3. Put the token (and any device password) in environment variables, not the file: `"token": "${ENV:NORTHGATE_TOKEN_GATE}"`.
4. Look before you send: `node bridge.mjs check --config bridge.config.json` reads each device and prints what it would send. It sends and saves nothing.
5. Run it: `node bridge.mjs run --config bridge.config.json`.
6. In Northgate, give each person their ID on the device (Biometric devices > Who has which ID). Scans from an ID nobody has yet wait there and become punches when the ID is given.

Commands: `run` (keep running), `once` (one pass, for a scheduled task; exit code 1 if something is still queued), `check`, `drivers` (list drivers).

## Keep it running

- **Windows:** a Scheduled Task that runs at startup, "whether the user is logged on or not", action `node.exe` with arguments `C:\northgate-bridge\bridge.mjs run --config C:\northgate-bridge\bridge.config.json`, restart on failure; set the `NORTHGATE_TOKEN_*` variables as system environment variables. Or a service wrapper such as NSSM.
- **Linux:** a systemd unit with `ExecStart=/usr/bin/node /opt/northgate-bridge/bridge.mjs run --config /opt/northgate-bridge/bridge.config.json`, `Restart=always`, and `EnvironmentFile=` holding the tokens (mode 600).

## It is dynamic

- **Everything about a device is config.** Add, remove or change a device, a field mapping, an interval or a token by editing the file. The running bridge notices and applies it (within a second); a broken edit is reported and the old settings keep running.
- **Drivers are plugins.** `file` and `http` are built in. A device that needs real code gets one `.mjs` file in the folder named by `"driversDir"` (see `examples/drivers/example-driver.mjs`); no change to the bridge. After editing a driver file, save the config too so it is reloaded.
- **Any shape of data.** `fields` says where the ID, the time and the in/out are (a column name, a number, a dotted path like `user.id`, or a list such as `["Date","Time"]` that is joined). `timeFormat` is `iso`, `epoch`, `epochMs`, or a pattern like `dd/MM/yyyy hh:mm:ss a`. `directionMap` turns the device's words into `in`/`out`. `stripLeadingZeros` and `pinPrefix` make the ID match what is stored in Northgate.

## Config

| Key | Meaning |
|---|---|
| `server` | Northgate's address. Must be `https` (or localhost for a test). |
| `intervalSeconds` | How often to read each device (default 60, minimum 5). A device can set its own. |
| `batchSize` | Punches per request (default 500, at most 5000). |
| `driversDir` | Optional folder of custom drivers. |
| `stateFile` | Where it remembers its place and the queue (default next to the config). |
| `devices[]` | `name`, `driver`, `token`, `utcOffset` (default `+08:00`; used for times with no zone), `intervalSeconds`, `enabled`, `options` (the driver's). |

**Driver `file`** (a CSV, TSV or JSON-lines file, or a folder of daily files): `path` or `dir` + `pattern`, `format`, `delimiter`, `header`, `fields`. Reads only what was added since last time and only whole lines; a replaced (shorter) file is read from the start.

**Driver `http`** (a device or software with a web API): `url`, `method`, `headers`, `auth` (`none`, `basic`, `bearer`, `digest`), `body` (with `{{from}}`, `{{to}}`, `{{fromOffset}}`, `{{toOffset}}`, `{{fromEpoch}}`, `{{toEpoch}}`), `paging`, `responseType` (`json` or `csv`), `recordsPath`, `fields`, `insecureTls` (accept a device's self-signed certificate), `initialLookbackMinutes` (first run, default 1440), `overlapSeconds` (default 120).

## What it guarantees

- A punch is removed from the queue only after Northgate answers 200. The queue is on disk, so a power cut or an internet outage loses nothing; it is sent later.
- Sending the same punch twice is harmless: Northgate ignores one it already has.
- Each punch is checked here first, because Northgate refuses a whole batch for one bad row. Bad rows are counted and skipped.
- A failing device waits longer each time (up to 15 minutes) and never stops the others. A rejected token waits 10 minutes between tries. A batch Northgate refuses is set aside in `<state file>.rejected.jsonl`.
- Logs are one JSON line per event. Tokens and passwords are never logged.

## Not done, and not proven

- **No driver for devices that speak only a proprietary binary protocol** (for example ZKTeco's port 4370 or a vendor SDK). The plugin interface is ready for one, but it cannot be written honestly without a real device to test against. Most such devices can export a file or push (ADMS), which `file` and the Northgate ADMS address cover.
- **Tested with made-up files and local stand-in servers only** (`tests/bridge/bridge.test.ts`), including Digest sign-in and paging. **Not tried against a real device or a real Northgate.** The example configuration is a starting point (its Hikvision-style fields follow that vendor's documented event search, but field names vary by model and firmware): run `check` and adjust the mapping.
- No installer or Windows service package yet; no automatic update.
