import { useState } from "react";
import { request, type Me } from "../api";
import { useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, useLoad } from "../ui";
import { ImportFileDialog } from "./device-import";

// Payroll: read the time clocks just before a run (D329). One button reads every network clock; USB-only clocks are listed with an Import
// file button, since the server cannot reach them. Nothing here sets a device up (that is Biometric devices, behind device.manage): it only
// reads and imports, which is all timeclock.collect allows. The API does the work and decides; this card shows what came back.

interface Status {
  pullEnabled: boolean;
  waitingForAPerson: number;
  devices: Array<{ id: string; name: string; location: string | null; protocol: string; lastReadAt: string | null; lastStatus: string | null; lastError: string | null; lastPunchAt: string | null }>;
}
interface Collected {
  id: string;
  name: string;
  outcome: "read" | "error" | "needs_file" | "not_read";
  read: number;
  added: number;
  message: string | null;
}

const KIND: Record<string, string> = { pull: "Network (IP address)", file: "USB file", adms: "Sends by itself", generic: "Sends by itself" };
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso)) : "Never");

export const canCollectClocks = (me: Me) => me.permissions.includes("timeclock.collect") || me.permissions.includes("device.manage");

export function TimeClockCard() {
  const status = useLoad(() => request<Status>("GET", "/v1/attendance/timeclock"), []);
  const act = useAction();
  const [results, setResults] = useState<Collected[] | null>(null);
  const [importing, setImporting] = useState<{ id: string; name: string } | null>(null);
  const s = status.data;
  const hasPull = (s?.devices ?? []).some((d) => d.protocol === "pull");
  const added = (results ?? []).reduce((n, r) => n + r.added, 0);
  const byId = new Map((results ?? []).map((r) => [r.id, r]));

  async function collect() {
    const r = await act.run(() => request<{ results: Collected[] }>("POST", "/v1/attendance/timeclock/collect", {}));
    if (r) {
      setResults(r.results);
      status.reload();
    }
  }

  return (
    <Card
      title="Time clock data"
      info={<p>Read the time clocks now so the run uses their latest scans. Network clocks are read from here; a clock that only has a USB port needs its exported file imported. Scans already received are never counted twice.</p>}
      action={
        hasPull ? (
          <button type="button" className="primary" disabled={act.busy || s?.pullEnabled === false} onClick={() => void collect()}>
            {act.busy ? "Reading..." : "Get time clock data"}
          </button>
        ) : undefined
      }
    >
      {status.loading ? <Loading what="the time clocks" /> : <ErrorNote error={status.error ?? act.error} />}
      {s ? (
        <>
          {s.devices.length === 0 ? <p>No time clocks are set up yet. Ask whoever sets up the biometric devices.</p> : null}
          {hasPull && !s.pullEnabled ? <p className="hint">Reading by IP address is switched off on this server. Ask the administrator, or import each clock's USB file instead.</p> : null}
          {results ? (
            <p role="status">
              Done. {added === 0 ? "No new scans were found." : `${added} new ${added === 1 ? "scan" : "scans"} added.`} {results.some((r) => r.outcome === "error") ? "Some clocks could not be read, see below." : ""}
            </p>
          ) : null}
          <p className="hint">Then check each person's time in and time out under <a href="#/attendance">Attendance, Time entries</a> before you prepare the run.</p>
          {s.waitingForAPerson > 0 ? <p className="hint">{s.waitingForAPerson} {s.waitingForAPerson === 1 ? "scan is" : "scans are"} waiting for an ID that no one has yet. Ask HR or IT to match {s.waitingForAPerson === 1 ? "it" : "them"}; they are not counted until then.</p> : null}
          {s.devices.length > 0 ? (
            <DataTable caption="Time clocks" filter={false}>
              <thead>
                <tr>
                  <th scope="col">Clock</th>
                  <th scope="col">How it is read</th>
                  <th scope="col">Last scan received</th>
                  <th scope="col">Result</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.devices.map((d) => {
                  const r = byId.get(d.id);
                  const text =
                    r?.outcome === "read" ? `Read ${r.read} scans, ${r.added} new`
                    : r?.outcome === "error" ? (r.message ?? "Could not be read")
                    : d.protocol === "pull" ? (d.lastStatus === "error" ? (d.lastError ?? "Last read failed") : d.lastReadAt ? `Last read ${when(d.lastReadAt)}` : "Not read yet")
                    : d.protocol === "file" ? "Waiting for a file"
                    : "Sends by itself";
                  return (
                    <tr key={d.id}>
                      <th scope="row">
                        {d.name}
                        {d.location ? <span className="hint"> {d.location}</span> : null}
                      </th>
                      <td>{KIND[d.protocol] ?? d.protocol}</td>
                      <td>{when(d.lastPunchAt)}</td>
                      <td>{text}</td>
                      <td>
                        {d.protocol === "file" ? (
                          <button type="button" onClick={() => setImporting({ id: d.id, name: d.name })}>
                            Import file
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          ) : null}
        </>
      ) : null}
      {importing ? (
        <ImportFileDialog deviceId={importing.id} deviceName={importing.name} onClose={() => setImporting(null)} onDone={() => { setImporting(null); status.reload(); }} />
      ) : null}
    </Card>
  );
}
