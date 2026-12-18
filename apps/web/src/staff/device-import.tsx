import { useState } from "react";
import { request } from "../api";
import { Dialog, SelectField, useAction } from "../kit";
import { DataTable, ErrorNote, Field } from "../ui";

// Import the attendance file a time clock exported to a USB stick (D325). The file's layout is detected and shown back (first lines, which
// column is the ID, the date and time, how the dates are written) so HR can fix a wrong guess; nothing is stored until a dry run has shown the
// exact counts and HR presses Import. The API reads the file and decides; this screen only sends the text and the choices.

type Role = "" | "pin" | "datetime" | "date" | "time" | "direction";
interface Counts {
  received: number;
  stored: number;
  duplicates: number;
  held: number;
  skipped: number;
  bad: number;
}
interface Columns {
  pin?: number;
  datetime?: number;
  date?: number;
  time?: number;
  direction?: number;
}
interface Options {
  delimiter?: string;
  hasHeader?: boolean;
  dateOrder?: string;
  columns?: Columns;
}
interface Result {
  ready: boolean;
  dryRun: boolean;
  delimiter: string;
  hasHeader: boolean;
  headers: string[];
  columns: Columns;
  dateOrder: string | null;
  dateOrderChoices: string[];
  sample: string[][];
  lines: number;
  problems: Array<{ line: number; message: string }>;
  needs: string[];
  counts: Counts | null;
  first: string | null;
  last: string | null;
}

const ROLES: Array<{ value: string; label: string }> = [
  { value: "", label: "Not used" },
  { value: "pin", label: "ID on the device" },
  { value: "datetime", label: "Date and time" },
  { value: "date", label: "Date" },
  { value: "time", label: "Time" },
  { value: "direction", label: "In / out" },
];
const DELIMITERS = [
  { value: "\t", label: "Tab" },
  { value: ",", label: "Comma" },
  { value: ";", label: "Semicolon" },
  { value: "|", label: "Bar |" },
  { value: " ", label: "Spaces" },
];
const ORDERS: Record<string, string> = { ymd: "Year / month / day (like 26/11/27)", dmy: "Day / month / year (like 27/11/26)", mdy: "Month / day / year (like 11/27/26)" };
const MAX_BYTES = 8 * 1024 * 1024;

const rolesOf = (c: Columns): Record<number, Role> => {
  const r: Record<number, Role> = {};
  for (const k of ["pin", "datetime", "date", "time", "direction"] as const) if (c[k] !== undefined) r[c[k]!] = k;
  return r;
};
const columnsOf = (r: Record<number, Role>): Columns => {
  const c: Columns = {};
  for (const [i, role] of Object.entries(r)) if (role) c[role] = Number(i);
  return c;
};
/** The file's text. FileReader is the fallback for environments whose File has no text(). */
const readText = (f: File): Promise<string> =>
  typeof f.text === "function"
    ? f.text()
    : new Promise((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => no(r.error);
        r.readAsText(f);
      });
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso)) : "");

export function ImportFileDialog({ deviceId, deviceName, onClose, onDone }: { deviceId: string; deviceName: string; onClose: () => void; onDone: () => void }) {
  const [fileName, setFileName] = useState("");
  const [text, setText] = useState("");
  const [options, setOptions] = useState<Options>({});
  const [res, setRes] = useState<Result | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [done, setDone] = useState<Counts | null>(null);
  const act = useAction();

  const check = async (t: string, o: Options) => {
    const r = await act.run(() => request<Result>("POST", `/v1/attendance/devices/${deviceId}/import`, { text: t, dryRun: true, options: o }));
    if (r) setRes(r);
  };
  const pick = async (f: File | undefined) => {
    setRes(null);
    setDone(null);
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setFileError(`"${f.name}" is too large (limit 8 MB). Export a shorter period from the device.`);
      return;
    }
    const t = await readText(f);
    setFileName(f.name);
    setText(t);
    setOptions({});
    await check(t, {});
  };
  const change = (o: Options) => {
    setOptions(o);
    void check(text, o);
  };
  const roles = res ? rolesOf(options.columns ?? res.columns) : {};
  const width = res ? Math.max(res.headers.length, ...res.sample.map((r) => r.length), 0) : 0;
  const setRole = (i: number, role: Role) => {
    const next = { ...roles };
    // a role belongs to one column; picking a date and time (together) replaces a datetime column and the other way round
    for (const k of Object.keys(next)) if (role && next[Number(k)] === role) next[Number(k)] = "";
    if (role === "datetime") for (const k of Object.keys(next)) if (next[Number(k)] === "date" || next[Number(k)] === "time") next[Number(k)] = "";
    if (role === "date" || role === "time") for (const k of Object.keys(next)) if (next[Number(k)] === "datetime") next[Number(k)] = "";
    next[i] = role;
    change({ ...options, columns: columnsOf(next) });
  };
  const c = res?.counts;

  return (
    <Dialog title={`Import a file into ${deviceName}`} onClose={onClose}>
      {done ? (
        <>
          <p role="status">
            Imported. {done.stored} new {done.stored === 1 ? "scan" : "scans"} stored{done.duplicates ? `, ${done.duplicates} already there` : ""}
            {done.held ? `, ${done.held} waiting for an ID to be given to a person` : ""}
            {done.skipped ? `, ${done.skipped} skipped (people who do not clock in and out)` : ""}
            {done.bad ? `, ${done.bad} could not be used` : ""}. Attendance for those days is being worked out now.
          </p>
          <button type="button" className="primary" onClick={onDone}>
            Close
          </button>
        </>
      ) : (
        <>
          <p>Plug the USB stick into this computer, save the attendance file from the time clock on it, and choose that file here. You will see what it holds before anything is stored.</p>
          <Field label="Attendance file" hint="Text or CSV file exported by the time clock, up to 8 MB." error={fileError}>
            {(p) => <input {...p} type="file" accept=".dat,.txt,.csv,.tsv,.log,text/plain,text/csv" onChange={(e) => void pick(e.target.files?.[0])} />}
          </Field>
          <ErrorNote error={act.error} />
          {res ? (
            <>
              <p className="hint">
                {fileName}: {res.lines} lines.
              </p>
              <div className="row">
                <SelectField label="Cells are separated by" value={options.delimiter ?? res.delimiter} onChange={(v) => change({ ...options, delimiter: v })} options={DELIMITERS} />
                <SelectField label="First line is" value={String(options.hasHeader ?? res.hasHeader)} onChange={(v) => change({ ...options, hasHeader: v === "true" })} options={[{ value: "true", label: "Column names" }, { value: "false", label: "A scan" }]} />
              </div>
              {res.sample.length > 0 ? (
                <DataTable caption="First lines of the file" filter={false}>
                  <thead>
                    <tr>
                      {Array.from({ length: width }, (_, i) => (
                        <th scope="col" key={i}>
                          <SelectField label={`Column ${i + 1}${res.hasHeader && res.headers[i] ? ` (${res.headers[i]})` : ""}`} value={roles[i] ?? ""} onChange={(v) => setRole(i, v as Role)} options={ROLES} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {res.sample.map((r, ri) => (
                      <tr key={ri}>
                        {Array.from({ length: width }, (_, i) => (
                          <td key={i}>{r[i] ?? ""}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              ) : null}
              {res.dateOrderChoices.length > 1 || options.dateOrder ? (
                <SelectField
                  label="Dates are written as"
                  value={options.dateOrder ?? res.dateOrder ?? ""}
                  onChange={(v) => change({ ...options, dateOrder: v })}
                  empty={res.dateOrder ? undefined : "Choose…"}
                  options={(res.dateOrderChoices.length > 1 ? res.dateOrderChoices : Object.keys(ORDERS)).map((o) => ({ value: o, label: ORDERS[o]! }))}
                  hint="The Nideka X639U shows its dates as YY/MM/DD."
                />
              ) : null}
              {res.needs.length > 0 ? (
                <ul role="alert">
                  {res.needs.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : null}
              {res.problems.length > 0 ? (
                <details>
                  <summary>{res.problems.length >= 25 ? "25 or more" : res.problems.length} lines cannot be read and will be skipped</summary>
                  <ul>
                    {res.problems.map((p) => (
                      <li key={p.line}>
                        Line {p.line}: {p.message}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {res.ready && c ? (
                <p role="status">
                  <strong>{c.stored}</strong> new {c.stored === 1 ? "scan" : "scans"} would be stored
                  {c.duplicates ? `, ${c.duplicates} already there` : ""}
                  {c.held ? `, ${c.held} from IDs not given to anyone yet (kept until you give them to a person)` : ""}
                  {c.skipped ? `, ${c.skipped} skipped` : ""}
                  {c.bad ? `, ${c.bad} unusable` : ""}. Scans run from {when(res.first)} to {when(res.last)}. Nothing is stored yet.
                </p>
              ) : null}
            </>
          ) : null}
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={act.busy || !res?.ready || !c || c.stored + c.held === 0}
              onClick={async () => {
                const r = await act.run(() => request<Result>("POST", `/v1/attendance/devices/${deviceId}/import`, { text, dryRun: false, options }));
                if (r?.counts) setDone(r.counts);
              }}
            >
              Import
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
