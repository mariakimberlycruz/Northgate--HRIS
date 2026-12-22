import { useState } from "react";
import { request, saveText } from "../api";
import { AddButton, Confirm, Dialog, Form, IconAction, SelectField, StatusPill, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, PageHeading, useLoad } from "../ui";
import { ImportFileDialog } from "./device-import";
import { ImportModal } from "./importmodal";
import { EmployeePicker, usePeople } from "./shared";

// Biometric devices (D317, D319). HR registers each time clock, connects it by the way it speaks (it pushes by the ZKTeco/ADMS protocol, or
// anything else posts through the generic address with a secret token), and gives each person their ID on the devices. Scans from an ID nobody
// has yet are held here until HR gives that ID to a person. No fingerprint or face is ever received. The API decides who may do what.

interface Unmatched {
  pin: string;
  count: number;
  first: string;
  last: string;
}
interface Device {
  id: string;
  serialNo: string;
  name: string;
  location: string | null;
  utcOffsetMinutes: number;
  directionMode: "status" | "alternate";
  protocol: "adms" | "generic" | "file" | "pull";
  host: string | null;
  port: number;
  pullEnabled: boolean;
  pullIntervalMinutes: number;
  allowedIps?: string[];
  lastPullAt: string | null;
  lastPullOkAt: string | null;
  lastPullStatus: "ok" | "error" | null;
  lastPullError: string | null;
  active: boolean;
  lastSeenAt: string | null;
  lastIp: string | null;
  lastPunchAt: string | null;
  punchesReceived: number;
  unmatched: Unmatched[];
}
interface Pin {
  pin: string;
  employeeId: string;
  employeeNo: string;
  name: string;
}

const when = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-PH", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Manila",
      }).format(new Date(iso))
    : "";
const PROTOCOLS = [
  {
    value: "adms",
    label: 'Time clock that pushes (ZKTeco and similar, "Cloud server" or ADMS setting)',
  },
  {
    value: "generic",
    label: "Any other device, software or on-site bridge (sends through a secret token)",
  },
  {
    value: "file",
    label: "USB stick only (no network): HR imports the file the device exports",
  },
  {
    value: "pull",
    label: "Network time clock with an IP address (the server reads its log)",
  },
];
// The setup guide shown under "How it connects" (new devices only), one per way of connecting. Menu names differ by model, so the steps say what
// to look for rather than exact buttons.
const SETUP_GUIDE: Record<string, { title: string; get: string[]; steps: string[]; note: string }> = {
  adms: {
    get: [
      "Serial number: on the sticker at the back or bottom of the device, or on the device at Menu > System info > Device info (it may be called SN or Serial No.). Copy it exactly.",
      "Server address and port: this screen shows them after you press Add device. You only type them into the device.",
      "Network: the device needs a cable or Wi-Fi connection that can reach this server (internet or your VPN).",
    ],
    title: "Time clock that pushes",
    steps: [
      "Fill in this form with the serial number printed on the device (or in its System info) and press Add device.",
      "This screen then shows the server address, port and serial number to type into the device.",
      "On the device open Menu > Comm. (or Communication) > Cloud server (ADMS), then enter the address and port and turn it on.",
      'Within a minute or two "Last contact" on the device list shows the time. Scans arrive by themselves after that.',
    ],
    note: "Needs the device to reach this server over the internet or your VPN.",
  },
  generic: {
    get: [
      "A label: any name that is yours, such as the location. No serial number is needed.",
      "The token: made by this screen when you press Add device and shown only once, so copy it then.",
      "Who sets up the software or bridge: usually IT or the device vendor.",
    ],
    title: "Any other device, software or bridge",
    steps: [
      "Fill in this form with a label of your own and press Add device.",
      "A secret token is shown once. Copy it and give it to whoever sets up the device software or the on-site bridge.",
      "That software sends each scan to this server with the token. If the token is lost, use Rotate token on the device row.",
    ],
    note: "For IT: the bridge sends the scans over HTTPS. See the biometric integration guide for the format.",
  },
  file: {
    get: [
      "A USB stick: an ordinary one, formatted FAT32 if the device does not recognise it.",
      "The export file: made by the device itself, see the steps below. Do not open and re-save it in Excel; use the file as it came out.",
      "A label: any name that is yours, such as the location of the unit.",
    ],
    title: "USB stick only (no network)",
    steps: [
      "Fill in this form with a label (for example the unit's location) and press Add device.",
      "At the device, plug in a USB stick and export the attendance log: Menu > USB manager (or Data) > Download attendance data. Keep the file as it is, in .csv, .txt or .xls.",
      "Bring the stick to a computer, open this screen and press Import file on the device row, then choose the file.",
      "You get a preview first: how many scans are new, repeated, or from IDs no one has yet. Nothing is saved until you confirm.",
      "Repeat each payday or as often as you like. Scans already imported are never counted twice.",
    ],
    note: "If the file shows a date or an in/out column the screen cannot be sure about, it asks you instead of guessing.",
  },
  pull: {
    get: [
      "IP address: on the device at Menu > Comm. (or Network) > Ethernet > IP address, or ask IT. A fixed address is best, because a changing one stops the pull.",
      "Port: on the same screen. 4370 on most time clocks.",
      "Connection: the device must be on the same network or VPN as the server. Ask IT to confirm, and to allow the address in the server settings.",
      "Communication key: if the device asks for one (Comm. > Connection password), it is not supported yet. Leave that password empty.",
    ],
    title: "Network time clock with an IP address",
    steps: [
      "On the device open Menu > Comm. > Ethernet and note its IP address. Give it a fixed address if you can. Also note the port, usually 4370.",
      "Make sure this server can reach that address: same office network or VPN. Ask IT if you are not sure.",
      "Fill in this form with the label, the IP address and the port. Choose whether to read it on a schedule or only when you press Pull now.",
      "Press Test connection. It reaches the device, asks how many records it holds and disconnects. It reads no scans and saves nothing, so it is safe to repeat until it says Connected.",
      "Press Add device, then Pull now on the device row to test. The result shows how many scans were read.",
      "If it says pulling is switched off, IT must turn it on for the server and list the address ranges it may connect to (settings DEVICE_PULL_ENABLED and DEVICE_PULL_ALLOWED_CIDRS).",
    ],
    note: "Only the log is read. Nothing on the device is changed or erased, and units that need a communication key are not supported yet.",
  },
};
const PROTOCOL_NAME: Record<string, string> = {
  adms: "Push (ADMS)",
  generic: "Secret token",
  file: "USB file",
  pull: "IP address (pulled)",
};
const MODES = [
  { value: "status", label: "The in/out key on the device decides" },
  {
    value: "alternate",
    label: "Alternate in, out through the day (device has no in/out key)",
  },
];
/** Hours from UTC as people say it ("8" for Manila) to the API's minutes, and back. */
const hoursToMinutes = (h: string): number | null => {
  const n = Number(h);
  return h.trim() !== "" && Number.isFinite(n) && n >= -12 && n <= 14 && Math.round(n * 60) === n * 60 ? Math.round(n * 60) : null;
};
const minutesToHours = (m: number) => String(m / 60);

/** A secret shown once, in a dialog that holds it only while it is open. */
function ShownOnce({ device, token, onClose }: { device: string; token: string; onClose: () => void }) {
  const base = typeof location === "undefined" ? "" : location.origin;
  return (
    <Dialog title={`Connect ${device}`} onClose={onClose}>
      <p>Copy the secret token now. It is shown this one time: only a code made from it is kept. If it is lost, make a new token for this device (the old one stops working).</p>
      <p>
        <code className="wrap">{token}</code>
      </p>
      <p>
        The device, software or bridge sends scans to this address with the header <code>Authorization: Bearer</code> and the token:
      </p>
      <p>
        <code className="wrap">{base}/v1/devices/ingest</code>
      </p>
      <button type="button" className="primary" onClick={onClose}>
        Close
      </button>
    </Dialog>
  );
}

export function DevicesPage() {
  const devices = useLoad(
    () =>
      request<{
        items: Device[];
        pull: { enabled: boolean; allowedRanges: string[] };
      }>("GET", "/v1/attendance/devices"),
    [],
  );
  const pins = useLoad(() => request<{ items: Pin[] }>("GET", "/v1/attendance/devices/pins"), []);
  const [editing, setEditing] = useState<Device | "new" | null>(null);
  const [assign, setAssign] = useState<{ pin: string } | null>(null);
  const [shown, setShown] = useState<{ device: string; token: string } | null>(null);
  const [adms, setAdms] = useState<Device | null>(null);
  const [rotating, setRotating] = useState<Device | null>(null);
  const [importing, setImporting] = useState<Device | null>(null);
  const [pulling, setPulling] = useState<Device | null>(null);
  const [importingIds, setImportingIds] = useState(false);
  const act = useAction();
  const reload = () => {
    devices.reload();
    pins.reload();
  };
  const items = devices.data?.items ?? [];
  const pullInfo = devices.data?.pull;
  const waiting = items.flatMap((d) => d.unmatched.map((u) => ({ ...u, device: d.name })));
  const base = typeof location === "undefined" ? "" : location.origin;

  return (
    <>
      <div className="page-head">
        <PageHeading
          info={
            <>
              <p>A time clock sends only who scanned and when. Fingerprints and faces stay on the device and never reach the system.</p>
              <p>Register the device, connect it, then give each person their ID on the device. Until an ID belongs to someone, its scans wait under "IDs waiting for a person".</p>
            </>
          }
        >
          Biometric devices
        </PageHeading>
        <AddButton label="Add device" onClick={() => setEditing("new")} />
      </div>
      {pullInfo && !pullInfo.enabled && items.some((d) => d.protocol === "pull") ? (
        <p role="status" className="hint">
          Reading devices by IP address is switched off on this server, so nothing is pulled. The administrator turns it on and says which address ranges it may reach.
        </p>
      ) : null}
      {devices.loading ? <Loading what="devices" /> : <ErrorNote error={devices.error} />}
      <ErrorNote error={act.error} />
      {devices.data ? (
        <DataTable caption="Devices">
          <thead>
            <tr>
              <th scope="col">Device</th>
              <th scope="col">Where</th>
              <th scope="col">Connects by</th>
              <th scope="col">Status</th>
              <th scope="col">Last contact</th>
              <th scope="col">Last scan</th>
              <th scope="col">Scans</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={8}>No devices yet. Add one to start receiving time clock scans.</td>
              </tr>
            ) : (
              items.map((d) => (
                <tr key={d.id}>
                  <th scope="row">
                    {d.name}
                    <br />
                    <small className="muted">{d.serialNo}</small>
                  </th>
                  <td>{d.location ?? ""}</td>
                  <td>
                    {PROTOCOL_NAME[d.protocol]}
                    {d.protocol === "pull" ? (
                      <>
                        <br />
                        <small className="muted">
                          {d.host}:{d.port}, {d.pullEnabled ? `every ${d.pullIntervalMinutes} min` : "automatic pull off"}
                        </small>
                        {d.lastPullStatus === "error" ? (
                          <>
                            <br />
                            <small role="status">Last read failed: {d.lastPullError}</small>
                          </>
                        ) : null}
                      </>
                    ) : null}
                  </td>
                  <td>
                    <StatusPill status={d.active ? "active" : "disabled"} />
                  </td>
                  <td>{d.lastSeenAt ? when(d.lastSeenAt) : "Never"}</td>
                  <td>{d.lastPunchAt ? when(d.lastPunchAt) : "None yet"}</td>
                  <td>{d.punchesReceived}</td>
                  <td>
                    <div className="row-actions device-actions">
                      <IconAction icon="edit" label={`Edit ${d.name}`} tip="Edit" onClick={() => setEditing(d)} />
                      <button
                        type="button"
                        onClick={() =>
                          void act.run(async () => {
                            await request("PATCH", `/v1/attendance/devices/${d.id}`, { active: !d.active });
                            devices.reload();
                          })
                        }
                        aria-label={`${d.active ? "Switch off" : "Switch on"} ${d.name}`}
                      >
                        {d.active ? "Switch off" : "Switch on"}
                      </button>
                      {d.active && d.protocol !== "pull" ? (
                        <button type="button" onClick={() => setImporting(d)} aria-label={`Import a file into ${d.name}`}>
                          Import file
                        </button>
                      ) : null}
                      {d.protocol === "pull" && d.active ? (
                        <button type="button" onClick={() => setPulling(d)} aria-label={`Pull now from ${d.name}`}>
                          Pull now
                        </button>
                      ) : null}
                      {d.protocol === "generic" ? (
                        <button type="button" onClick={() => setRotating(d)} aria-label={`New token for ${d.name}`}>
                          New token
                        </button>
                      ) : d.protocol === "adms" ? (
                        <button type="button" onClick={() => setAdms(d)} aria-label={`How to connect ${d.name}`}>
                          How to connect
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}

      <Card
        title="IDs waiting for a person"
        info={<p>These IDs scanned on a device but are not any employee's biometric ID yet. Give the ID to a person and their waiting scans become their punches.</p>}
      >
        {waiting.length === 0 ? (
          <p className="hint">Nothing is waiting.</p>
        ) : (
          <DataTable caption="Scans waiting for an ID" filter={false}>
            <thead>
              <tr>
                <th scope="col">ID on the device</th>
                <th scope="col">Device</th>
                <th scope="col">Scans</th>
                <th scope="col">Last scan</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {waiting.map((w) => (
                <tr key={`${w.device}-${w.pin}`}>
                  <th scope="row">{w.pin}</th>
                  <td>{w.device}</td>
                  <td>{w.count}</td>
                  <td>{when(w.last)}</td>
                  <td>
                    <button type="button" onClick={() => setAssign({ pin: w.pin })} aria-label={`Give ID ${w.pin} to a person`}>
                      Give to a person
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Card>

      <Card
        title="Who has which ID"
        action={
          <div className="row">
            <button type="button" onClick={() => setImportingIds(true)}>
              Import IDs
            </button>
            <AddButton label="Give an ID to a person" onClick={() => setAssign({ pin: "" })} />
          </div>
        }
      >
        {pins.loading ? <Loading what="IDs" /> : <ErrorNote error={pins.error} />}
        {pins.data ? (
          <DataTable caption="Biometric IDs">
            <thead>
              <tr>
                <th scope="col">ID on the device</th>
                <th scope="col">Employee</th>
                <th scope="col">Employee no.</th>
              </tr>
            </thead>
            <tbody>
              {pins.data.items.length === 0 ? (
                <tr>
                  <td colSpan={3}>No one has an ID yet. A person with no ID is matched by employee number.</td>
                </tr>
              ) : (
                pins.data.items.map((p) => (
                  <tr key={p.pin}>
                    <th scope="row">{p.pin}</th>
                    <td>{p.name}</td>
                    <td>{p.employeeNo}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {importingIds ? (
        <ImportModal<PinImport>
          title="Import biometric IDs"
          prepare={
            <>
              Fill in the template: <code>employee_no</code> and <code>biometric_id</code>, one row per person already on file. The ID is the number on the fingerprint clock.{" "}
              <button type="button" className="linkish" onClick={() => saveText("biometric-ids-template.csv", "employee_no,biometric_id\nEMP-000001,101\nEMP-000002,102\n")}>
                Download the template
              </button>
            </>
          }
          fileLabel="Biometric ID file"
          pasteLabel="Biometric ID CSV text"
          run={(csv, dryRun) => request<PinImport>("POST", "/v1/attendance/devices/pins/import", { csv, dryRun })}
          report={(r) => (
            <>
              <p>
                <strong>{r.dryRun ? "Check finished." : "Changes applied."}</strong> {r.total} rows read, {r.dryRun ? `${r.imported} would be mapped` : `${r.imported} mapped`}, {r.rejected} with problems
                {!r.dryRun && r.released ? `; ${r.released} waiting ${r.released === 1 ? "scan" : "scans"} became punches` : ""}.
              </p>
              {r.rows.length > 0 ? (
                <DataTable caption="ID rows with problems" filter={false}>
                  <thead>
                    <tr>
                      <th scope="col">Line</th>
                      <th scope="col">Employee number</th>
                      <th scope="col">Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.map((x) => (
                      <tr key={x.line}>
                        <td>{x.line}</td>
                        <td>{x.employeeNo ?? ""}</td>
                        <td>{x.errors.join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              ) : null}
            </>
          )}
          onApplied={(r) => {
            pins.reload();
            devices.reload();
            return `${r.imported} mapped, ${r.rejected} with problems, of ${r.total} rows.`;
          }}
          onClose={() => setImportingIds(false)}
        />
      ) : null}
      {editing ? (
        <DeviceForm
          device={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={(created) => {
            setEditing(null);
            reload();
            if (created?.ingestToken) setShown({ device: created.name, token: created.ingestToken });
            else if (created && created.protocol === "adms") setAdms(created);
          }}
        />
      ) : null}
      {assign ? (
        <AssignPin
          pin={assign.pin}
          onClose={() => setAssign(null)}
          onDone={() => {
            setAssign(null);
            reload();
          }}
        />
      ) : null}
      {pulling ? (
        <PullDialog
          device={pulling}
          people={pins.data?.items ?? []}
          onClose={() => setPulling(null)}
          onDone={() => {
            setPulling(null);
            reload();
          }}
        />
      ) : null}
      {importing ? (
        <ImportFileDialog
          deviceId={importing.id}
          deviceName={importing.name}
          onClose={() => setImporting(null)}
          onDone={() => {
            setImporting(null);
            reload();
          }}
        />
      ) : null}
      {shown ? <ShownOnce device={shown.device} token={shown.token} onClose={() => setShown(null)} /> : null}
      {rotating ? (
        <Confirm
          title="Make a new token?"
          confirmLabel="Make new token"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRotating(null)}
          onConfirm={async () => {
            const r = await act.run(() => request<{ ingestToken: string }>("POST", `/v1/attendance/devices/${rotating.id}/token`, {}));
            if (r) {
              setShown({ device: rotating.name, token: r.ingestToken });
              setRotating(null);
            }
          }}
        >
          <p>{rotating.name} stops sending scans until its software or bridge is given the new token. The old token stops working at once.</p>
        </Confirm>
      ) : null}
      {adms ? (
        <Dialog title={`Connect ${adms.name}`} onClose={() => setAdms(null)}>
          <p>On the device, open its communication or cloud settings and turn on the cloud server (ADMS) option:</p>
          <ol>
            <li>
              Server address: <code>{base.replace(/^https?:\/\//, "")}</code>
            </li>
            <li>Port: 443 for a secure address (80 if the device cannot use HTTPS and the host allows it).</li>
            <li>
              Serial number: <code>{adms.serialNo}</code> (it must match the number on the device exactly).
            </li>
          </ol>
          <p>Within a minute or two "Last contact" on this screen should show the time. Menu names differ by model.</p>
          <button type="button" className="primary" onClick={() => setAdms(null)}>
            Close
          </button>
        </Dialog>
      ) : null}
    </>
  );
}

function DeviceForm({ device, onClose, onDone }: { device: Device | null; onClose: () => void; onDone: (created: (Device & { ingestToken?: string }) | null) => void }) {
  const [name, setName] = useState(device?.name ?? "");
  const [location, setLocation] = useState(device?.location ?? "");
  const [protocol, setProtocol] = useState<string>(device?.protocol ?? "adms");
  const [serial, setSerial] = useState(device?.serialNo ?? "");
  const [offset, setOffset] = useState(minutesToHours(device?.utcOffsetMinutes ?? 480));
  const [mode, setMode] = useState<string>(device?.directionMode ?? "status");
  const [host, setHost] = useState(device?.host ?? "");
  const [port, setPort] = useState(String(device?.port ?? 4370));
  const [pullOn, setPullOn] = useState(device?.pullEnabled ?? false);
  const [every, setEvery] = useState(String(device?.pullIntervalMinutes ?? 15));
  const [allowed, setAllowed] = useState((device?.allowedIps ?? []).join(", "));
  const allowedList = allowed.split(/[\s,;]+/).filter(Boolean);
  const isPull = (device?.protocol ?? protocol) === "pull";
  const portN = Number(port);
  const everyN = Number(every);
  const pullOk = !isPull || (host.trim() !== "" && Number.isInteger(portN) && portN >= 1 && portN <= 65535 && Number.isInteger(everyN) && everyN >= 1 && everyN <= 1440);
  const pullBody = isPull
    ? {
        host: host.trim() || null,
        port: portN,
        pullEnabled: pullOn,
        pullIntervalMinutes: everyN,
      }
    : {};
  const [guide, setGuide] = useState(false);
  // "Test connection": tries the address typed here (before it is saved); reads no scans and saves nothing
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ ok: boolean; message: string } | null>(null);
  const addressOk = host.trim() !== "" && Number.isInteger(portN) && portN >= 1 && portN <= 65535;
  const testConnection = async () => {
    setTesting(true);
    setTested(null);
    try {
      const r = await request<{ ok: boolean; message: string }>("POST", "/v1/attendance/devices/test-connection", { host: host.trim(), port: portN });
      setTested({ ok: r.ok, message: r.message });
    } catch (e) {
      setTested({ ok: false, message: e instanceof Error ? e.message : "The test could not be run." });
    } finally {
      setTesting(false);
    }
  };
  const act = useAction();
  const minutes = hoursToMinutes(offset);
  const title = device ? "Edit device" : "Add device";
  const g = SETUP_GUIDE[protocol];
  return (
    <>
      <Dialog title={guide && g ? `How to set this up: ${g.title}` : title} onClose={onClose}>
        {guide && g ? (
          <>
            <h3 className="dv-guide-h dv-guide-h-first">What you need and where to find it</h3>
            <ul>
              {g.get.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <h3 className="dv-guide-h">Setup, step by step</h3>
            <ol>
              {g.steps.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
            <p className="hint">{g.note}</p>
            <button type="button" className="primary" onClick={() => setGuide(false)}>
              Back to the form
            </button>
          </>
        ) : (
          <Form
            label={title}
            onSubmit={async () => {
              if (minutes === null) return;
              if (device) {
                const r = await act.run(() =>
                  request("PATCH", `/v1/attendance/devices/${device.id}`, {
                    name: name.trim(),
                    location: location.trim() || null,
                    utcOffsetMinutes: minutes,
                    directionMode: mode,
                    allowedIps: allowedList,
                    ...pullBody,
                  }),
                );
                if (r !== undefined) onDone(null);
              } else {
                const r = await act.run(() =>
                  request<Device & { ingestToken?: string }>("POST", "/v1/attendance/devices", {
                    serialNo: serial.trim(),
                    name: name.trim(),
                    location: location.trim() || null,
                    protocol,
                    utcOffsetMinutes: minutes,
                    directionMode: mode,
                    allowedIps: allowedList,
                    ...pullBody,
                  }),
                );
                if (r) onDone(r);
              }
            }}
          >
            <TextField label="Name" value={name} onChange={setName} hint="For example Main gate" autoComplete="off" required maxLength={80} />
            <TextField label="Where it is" value={location} onChange={setLocation} hint="Optional, for example Head office" autoComplete="off" maxLength={120} />
            {isPull || protocol === "file" ? null : <TextField label="Allowed IP addresses" value={allowed} onChange={setAllowed} hint="Optional but recommended: the office's public IP or range, like 203.0.113.7 or 192.168.1.0/24. Separate with commas. Empty means any address." autoComplete="off" maxLength={400} />}
            {device ? null : (
              <>
                <SelectField
                  label="How it connects"
                  value={protocol}
                  onChange={(v) => {
                    setProtocol(v);
                    if (v === "file") setMode("alternate");
                    if (v === "pull") setMode("status");
                  }}
                  options={PROTOCOLS}
                />
                <div className="row">
                  <button type="button" onClick={() => setGuide(true)}>
                    Setup guide
                  </button>
                </div>
                <TextField
                  label={protocol === "adms" ? "Serial number" : "Device label"}
                  value={serial}
                  onChange={setSerial}
                  hint={
                    protocol === "adms"
                      ? "As printed on the device or in its system info. Letters, digits, - and _, 4 to 40 characters"
                      : "Any label that is yours (for a USB unit, its location or serial), 4 to 40 letters, digits, - or _"
                  }
                  autoComplete="off"
                  required
                  maxLength={40}
                />
              </>
            )}
            {isPull ? (
              <>
                <TextField
                  label="IP address"
                  value={host}
                  onChange={(v) => {
                    setHost(v);
                    setTested(null);
                  }}
                  hint="The device's address on the network, like 192.168.1.50. Names are not accepted, and the server connects only to the address ranges its administrator allows"
                  autoComplete="off"
                  required
                  maxLength={15}
                  inputMode="decimal"
                />
                <TextField label="Port" value={port} onChange={(v) => { setPort(v); setTested(null); }} hint="4370 on most time clocks" inputMode="numeric" required maxLength={5} />
                <div className="row">
                  <button type="button" onClick={() => void testConnection()} disabled={testing || !addressOk}>
                    {testing ? "Testing..." : "Test connection"}
                  </button>
                </div>
                {tested ? (
                  <p role={tested.ok ? "status" : "alert"} className={tested.ok ? "note note-ok" : "note note-error"}>
                    {tested.ok ? "Connected. " : "Not connected. "}
                    {tested.message.replace(/^Connected\.\s*/, "")}
                  </p>
                ) : null}
                <SelectField
                  label="Read it automatically"
                  value={pullOn ? "yes" : "no"}
                  onChange={(v) => setPullOn(v === "yes")}
                  options={[
                    { value: "yes", label: "Yes, on a schedule" },
                    { value: "no", label: "No, only when I press Pull now" },
                  ]}
                />
                {pullOn ? <TextField label="Read every (minutes)" value={every} onChange={setEvery} hint="1 to 1440" inputMode="numeric" required maxLength={4} /> : null}
              </>
            ) : null}
            <TextField
              label="Hours from UTC"
              value={offset}
              onChange={setOffset}
              inputMode="decimal"
              hint="8 for the Philippines. Used when the device sends its own local time"
              error={minutes === null ? "A number from -12 to 14, in half hours" : null}
              required
            />
            <SelectField label="In or out" value={mode} onChange={setMode} options={MODES} />
            <ErrorNote error={act.error} />
            <div className="row">
              <button type="submit" className="primary" disabled={act.busy || !name.trim() || (!device && !serial.trim()) || minutes === null || !pullOk}>
                {device ? "Save" : "Add device"}
              </button>
              <button type="button" onClick={onClose}>
                Cancel
              </button>
            </div>
          </Form>
        )}
      </Dialog>
    </>
  );
}

function AssignPin({ pin: initial, onClose, onDone }: { pin: string; onClose: () => void; onDone: () => void }) {
  const people = usePeople();
  const [pin, setPin] = useState(initial);
  const [employeeId, setEmployeeId] = useState("");
  const act = useAction();
  return (
    <Dialog title="Give an ID to a person" onClose={onClose}>
      <Form
        label="Give an ID to a person"
        onSubmit={async () => {
          const r = await act.run(() =>
            request("PUT", "/v1/attendance/devices/pins", {
              pin: pin.trim(),
              employeeId,
            }),
          );
          if (r) onDone();
        }}
      >
        <TextField
          label="ID on the device"
          value={pin}
          onChange={setPin}
          hint="The user number the device shows for this person. Letters and digits, up to 24"
          autoComplete="off"
          required
          maxLength={24}
        />
        {people.loading ? <Loading what="people" /> : <ErrorNote error={people.error} />}
        <EmployeePicker value={employeeId} onChange={setEmployeeId} people={people.list} />
        <p className="hint">If the person already has another ID, this replaces it. Scans waiting for this ID become their punches.</p>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !pin.trim() || !employeeId}>
            Save ID
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

interface PinImport {
  dryRun: boolean;
  total: number;
  imported: number;
  rejected: number;
  released: number;
  rows: Array<{ line: number; employeeNo?: string; errors: string[] }>;
}

interface Pulled {
  dryRun: boolean;
  read: number;
  counts: {
    received: number;
    stored: number;
    duplicates: number;
    held: number;
    skipped: number;
    bad: number;
  } | null;
  first: string | null;
  last: string | null;
  leftOut?: number;
}

/**
 * Reads one network device now. It first only looks (a dry run) and shows the counts; the log is stored when HR presses Pull.
 * HR can read everything new, or only chosen dates and/or chosen people (D331); the people are chosen from a checklist with Select all.
 */
function PullDialog({ device, people, onClose, onDone }: { device: Device; people: Pin[]; onClose: () => void; onDone: () => void }) {
  const [look, setLook] = useState<Pulled | null>(null);
  const [done, setDone] = useState<Pulled | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(people.map((p) => p.employeeId)));
  const [find, setFind] = useState("");
  const act = useAction();
  const everyone = chosen.size === people.length;
  const shown = people.filter((p) => `${p.name} ${p.employeeNo} ${p.pin}`.toLowerCase().includes(find.trim().toLowerCase()));
  const problem = !narrow ? null : from && to && from > to ? "The first date is after the last date." : chosen.size === 0 ? "Choose at least one person." : null;
  const run = (dryRun: boolean) =>
    act.run(() =>
      request<Pulled>("POST", `/v1/attendance/devices/${device.id}/pull`, {
        dryRun,
        ...(narrow && from ? { from } : {}),
        ...(narrow && to ? { to } : {}),
        ...(narrow && !everyone ? { employeeIds: [...chosen] } : {}),
      }),
    );
  const change = () => {
    setLook(null);
    setDone(null);
  };
  const c = (done ?? look)?.counts;
  const left = (done ?? look)?.leftOut;
  return (
    <Dialog title={`Pull from ${device.name}`} onClose={done ? onDone : onClose}>
      <p>
        The server reads the attendance log of {device.host}:{device.port}. Nothing is changed on the device, and nothing is stored until you press Pull.
      </p>
      {!done ? (
        <>
          <SelectField
            label="What to pull"
            value={narrow ? "some" : "new"}
            onChange={(v) => {
              setNarrow(v === "some");
              change();
            }}
            options={[
              { value: "new", label: "Everything new since the last read" },
              { value: "some", label: "Only certain dates and people" },
            ]}
          />
          {narrow ? (
            <>
              <div className="pull-dates">
                <TextField label="From date" type="date" value={from} onChange={(v) => { setFrom(v); change(); }} hint="Leave empty for the earliest" />
                <TextField label="To date" type="date" value={to} onChange={(v) => { setTo(v); change(); }} hint="Leave empty for the latest" />
              </div>
              <fieldset className="pull-people">
                <legend>
                  People ({chosen.size} of {people.length} chosen)
                </legend>
                {people.length === 0 ? (
                  <p className="hint">Nobody has a biometric ID yet. Give IDs under Who has which ID first.</p>
                ) : (
                  <>
                    <div className="row">
                      <label>
                        <input
                          type="checkbox"
                          checked={everyone}
                          onChange={(e) => {
                            setChosen(e.target.checked ? new Set(people.map((p) => p.employeeId)) : new Set());
                            change();
                          }}
                        />{" "}
                        Select all
                      </label>
                      <input type="search" aria-label="Find a person" placeholder="Find a person" value={find} onChange={(e) => setFind(e.target.value)} />
                    </div>
                    <ul className="pull-list">
                      {shown.map((p) => (
                        <li key={p.employeeId}>
                          <label>
                            <input
                              type="checkbox"
                              checked={chosen.has(p.employeeId)}
                              onChange={(e) => {
                                const next = new Set(chosen);
                                if (e.target.checked) next.add(p.employeeId);
                                else next.delete(p.employeeId);
                                setChosen(next);
                                change();
                              }}
                            />{" "}
                            {p.name} <small>(ID {p.pin})</small>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </fieldset>
            </>
          ) : null}
        </>
      ) : null}
      {problem ? <p role="alert" className="error">{problem}</p> : null}
      <ErrorNote error={act.error} />
      {done && c ? (
        <p role="status">
          Pulled: {c.stored} new {c.stored === 1 ? "scan" : "scans"} stored
          {c.duplicates ? `, ${c.duplicates} already there` : ""}
          {c.held ? `, ${c.held} from IDs not given to anyone yet` : ""}
          {c.skipped ? `, ${c.skipped} skipped` : ""}
          {c.bad ? `, ${c.bad} unusable` : ""}
          {left ? `, ${left} outside your dates or people` : ""}.
        </p>
      ) : look && c ? (
        <p role="status">
          The device holds {look.read} {look.read === 1 ? "scan" : "scans"}: <strong>{c.stored}</strong> would be new
          {c.duplicates ? `, ${c.duplicates} already there` : ""}
          {c.held ? `, ${c.held} from IDs not given to anyone yet` : ""}
          {c.skipped ? `, ${c.skipped} skipped` : ""}
          {c.bad ? `, ${c.bad} unusable` : ""}
          {left ? `, ${left} outside your dates or people` : ""}. Nothing is stored yet.
        </p>
      ) : null}
      <div className="row">
        {done ? (
          <button type="button" className="primary" onClick={onDone}>
            Close
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={act.busy || !!problem}
              onClick={async () => {
                const r = await run(true);
                if (r) setLook(r);
              }}
            >
              Check the device
            </button>
            <button
              type="button"
              className="primary"
              disabled={act.busy || !look || !!problem}
              onClick={async () => {
                const r = await run(false);
                if (r) setDone(r);
              }}
            >
              Pull
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}
