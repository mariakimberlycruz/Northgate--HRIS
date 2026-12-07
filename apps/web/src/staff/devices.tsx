import { useState } from "react";
import { request } from "../api";
import { AddButton, Confirm, Dialog, Form, IconAction, SelectField, StatusPill, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, PageHeading, useLoad } from "../ui";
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
  protocol: "adms" | "generic";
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

const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso)) : "");
const PROTOCOLS = [
  { value: "adms", label: "Time clock that pushes (ZKTeco and similar, \"Cloud server\" or ADMS setting)" },
  { value: "generic", label: "Any other device, software or on-site bridge (sends through a secret token)" },
];
const MODES = [
  { value: "status", label: "The in/out key on the device decides" },
  { value: "alternate", label: "Alternate in, out through the day (device has no in/out key)" },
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
      <p>
        Copy the secret token now. It is shown this one time: only a code made from it is kept. If it is lost, make a new token for this device (the old one stops working).
      </p>
      <p>
        <code className="wrap">{token}</code>
      </p>
      <p>The device, software or bridge sends scans to this address with the header <code>Authorization: Bearer</code> and the token:</p>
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
  const devices = useLoad(() => request<{ items: Device[] }>("GET", "/v1/attendance/devices"), []);
  const pins = useLoad(() => request<{ items: Pin[] }>("GET", "/v1/attendance/devices/pins"), []);
  const [editing, setEditing] = useState<Device | "new" | null>(null);
  const [assign, setAssign] = useState<{ pin: string } | null>(null);
  const [shown, setShown] = useState<{ device: string; token: string } | null>(null);
  const [adms, setAdms] = useState<Device | null>(null);
  const [rotating, setRotating] = useState<Device | null>(null);
  const act = useAction();
  const reload = () => {
    devices.reload();
    pins.reload();
  };
  const items = devices.data?.items ?? [];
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
                  <td>{d.protocol === "adms" ? "Push (ADMS)" : "Secret token"}</td>
                  <td>
                    <StatusPill status={d.active ? "active" : "disabled"} />
                  </td>
                  <td>{d.lastSeenAt ? when(d.lastSeenAt) : "Never"}</td>
                  <td>{d.lastPunchAt ? when(d.lastPunchAt) : "None yet"}</td>
                  <td>{d.punchesReceived}</td>
                  <td>
                    <div className="row">
                      <IconAction icon="edit" label={`Edit ${d.name}`} tip="Edit" onClick={() => setEditing(d)} />
                      <button
                        type="button"
                        onClick={() => void act.run(async () => { await request("PATCH", `/v1/attendance/devices/${d.id}`, { active: !d.active }); devices.reload(); })}
                        aria-label={`${d.active ? "Switch off" : "Switch on"} ${d.name}`}
                      >
                        {d.active ? "Switch off" : "Switch on"}
                      </button>
                      {d.protocol === "generic" ? (
                        <button type="button" onClick={() => setRotating(d)} aria-label={`New token for ${d.name}`}>
                          New token
                        </button>
                      ) : (
                        <button type="button" onClick={() => setAdms(d)} aria-label={`How to connect ${d.name}`}>
                          How to connect
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}

      <Card title="IDs waiting for a person" info={<p>These IDs scanned on a device but are not any employee's biometric ID yet. Give the ID to a person and their waiting scans become their punches.</p>}>
        {waiting.length === 0 ? (
          <p className="hint">Nothing is waiting.</p>
        ) : (
          <DataTable caption="IDs waiting for a person" filter={false}>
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

      <Card title="Who has which ID" action={<AddButton label="Give an ID to a person" onClick={() => setAssign({ pin: "" })} />}>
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

      {editing ? (
        <DeviceForm
          device={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={(created) => {
            setEditing(null);
            reload();
            if (created?.ingestToken) setShown({ device: created.name, token: created.ingestToken });
            else if (created) setAdms(created);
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
  const act = useAction();
  const minutes = hoursToMinutes(offset);
  const title = device ? "Edit device" : "Add device";
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        label={title}
        onSubmit={async () => {
          if (minutes === null) return;
          if (device) {
            const r = await act.run(() => request("PATCH", `/v1/attendance/devices/${device.id}`, { name: name.trim(), location: location.trim() || null, utcOffsetMinutes: minutes, directionMode: mode }));
            if (r !== undefined) onDone(null);
          } else {
            const r = await act.run(() =>
              request<Device & { ingestToken?: string }>("POST", "/v1/attendance/devices", { serialNo: serial.trim(), name: name.trim(), location: location.trim() || null, protocol, utcOffsetMinutes: minutes, directionMode: mode }),
            );
            if (r) onDone(r);
          }
        }}
      >
        <TextField label="Name" value={name} onChange={setName} hint="For example Main gate" autoComplete="off" required maxLength={80} />
        <TextField label="Where it is" value={location} onChange={setLocation} hint="Optional, for example Head office" autoComplete="off" maxLength={120} />
        {device ? null : (
          <>
            <SelectField label="How it connects" value={protocol} onChange={setProtocol} options={PROTOCOLS} />
            <TextField
              label={protocol === "adms" ? "Serial number" : "Device label"}
              value={serial}
              onChange={setSerial}
              hint={protocol === "adms" ? "As printed on the device or in its system info. Letters, digits, - and _, 4 to 40 characters" : "Any label that is yours, 4 to 40 letters, digits, - or _"}
              autoComplete="off"
              required
              maxLength={40}
            />
          </>
        )}
        <TextField label="Hours from UTC" value={offset} onChange={setOffset} inputMode="decimal" hint="8 for the Philippines. Used when the device sends its own local time" error={minutes === null ? "A number from -12 to 14, in half hours" : null} required />
        <SelectField label="In or out" value={mode} onChange={setMode} options={MODES} />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !name.trim() || (!device && !serial.trim()) || minutes === null}>
            {device ? "Save" : "Add device"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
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
          const r = await act.run(() => request("PUT", "/v1/attendance/devices/pins", { pin: pin.trim(), employeeId }));
          if (r) onDone();
        }}
      >
        <TextField label="ID on the device" value={pin} onChange={setPin} hint="The user number the device shows for this person. Letters and digits, up to 24" autoComplete="off" required maxLength={24} />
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
