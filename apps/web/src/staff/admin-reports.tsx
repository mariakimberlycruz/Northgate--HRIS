import { useState } from "react";
import { download, request, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction } from "../kit";
import { Card, DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// 13b-4: reports and the dashboard, over the reporting layer. What a person sees is decided by the API from their role: rows they may not
// see are not returned, and a column they may not see comes back masked (the screen says which). Saved reports, schedules and exports use
// the same layer; an export is stored encrypted and downloaded through the session.

interface ReportDef {
  key: string;
  title: string;
  description: string;
  params: Array<{ name: string; description: string }>;
  columns: Array<{ key: string; label: string; type: string; visible: boolean }>;
}
interface Result {
  key: string;
  title: string;
  columns: Array<{ key: string; label: string; type: string }>;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  masked: string[];
  params: Record<string, unknown>;
  generatedAt: string;
}
interface Saved {
  id: string;
  name: string;
  reportKey: string;
  params?: Record<string, unknown>;
  shared?: boolean;
}
interface Schedule {
  id: string;
  savedReportId: string;
  frequency: string;
  active?: boolean;
}
interface ExportRow {
  id: string;
  reportKey: string;
  format: string;
  rowCount: number;
  generatedAt: string;
}

const cellText = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

export function ReportsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("report.manage");
  const cat = useLoad(() => request<{ items: ReportDef[] }>("GET", "/v1/reports"), []);
  const saved = useLoad(() => request<{ items: Saved[] }>("GET", "/v1/reports/saved"), []);
  const schedules = useLoad(() => request<{ items: Schedule[] }>("GET", "/v1/reports/schedules").catch(() => ({ items: [] as Schedule[] })), []);
  const exports_ = useLoad(() => request<{ items: ExportRow[] }>("GET", "/v1/reports/exports"), []);
  const [params, setParams] = useState<Record<string, Record<string, string>>>({});
  const [result, setResult] = useState<Result | null>(null);
  const [saving, setSaving] = useState<ReportDef | null>(null);
  const [scheduling, setScheduling] = useState<Saved | null>(null);
  const [deleting, setDeleting] = useState<Saved | null>(null);
  const act = useAction();
  const titleOf = (key: string) => cat.data?.items.find((r) => r.key === key)?.title ?? key;
  const paramsOf = (r: ReportDef): Record<string, string> => Object.fromEntries(Object.entries(params[r.key] ?? {}).filter(([, v]) => v.trim() !== ""));

  async function run(r: ReportDef) {
    const out = await act.run(() => request<Result>("POST", `/v1/reports/${r.key}/run`, { params: paramsOf(r) }));
    if (out) setResult(out);
  }
  async function exportIt(r: ReportDef, format: "csv" | "pdf") {
    await act.run(async () => {
      const e = await request<ExportRow>("POST", `/v1/reports/${r.key}/export`, { format, params: paramsOf(r) });
      await download(`/v1/reports/exports/${e.id}/download`, `${r.key}.${format}`);
      exports_.reload();
    });
  }

  return (
    <>
      <PageHeading>Reports</PageHeading>
      <p className="muted">Each report shows only what your role may see. A column you may not see is masked, and the report says so.</p>
      <ErrorNote error={act.error} />
      {cat.loading ? <Loading what="reports" /> : <ErrorNote error={cat.error} />}
      <ul className="plain cards tiles">
        {cat.data?.items.map((r) => (
          <li key={r.key} className="card">
            <h2 className="h3">{r.title}</h2>
            <p>{r.description}</p>
            {r.params.length > 0 ? (
              <div className="row top">
                {r.params.map((p) => (
                  <TextField key={p.name} label={`${r.title}: ${p.name}`} value={params[r.key]?.[p.name] ?? ""} onChange={(v) => setParams({ ...params, [r.key]: { ...params[r.key], [p.name]: v } })} hint={p.description} />
                ))}
              </div>
            ) : null}
            <div className="row">
              <button type="button" className="primary" onClick={() => void run(r)} disabled={act.busy} aria-label={`Run ${r.title}`}>
                Run
              </button>
              <button type="button" onClick={() => void exportIt(r, "csv")} disabled={act.busy} aria-label={`Export ${r.title} as CSV`}>
                Download CSV
              </button>
              <button type="button" onClick={() => void exportIt(r, "pdf")} disabled={act.busy} aria-label={`Export ${r.title} as PDF`}>
                Download PDF
              </button>
              {canManage ? (
                <button type="button" onClick={() => setSaving(r)} aria-label={`Save ${r.title}…`}>
                  Save…
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      {result ? (
        <Card title={`Result: ${result.title}`}>
          <p>
            {result.rowCount} rows, made {fmtDate(result.generatedAt)}.{result.masked.length > 0 ? ` Masked for your role: ${result.masked.join(", ")}.` : ""}
          </p>
          <DataTable caption={`${result.title} rows`}>
            <thead>
              <tr>
                {result.columns.map((c) => (
                  <th key={c.key} scope="col">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(1, result.columns.length)}>No rows.</td>
                </tr>
              ) : (
                result.rows.map((row, i) => (
                  <tr key={i}>
                    {result.columns.map((c, j) => (j === 0 ? <th key={c.key} scope="row">{cellText(row[c.key])}</th> : <td key={c.key}>{cellText(row[c.key])}</td>))}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        </Card>
      ) : null}

      <Card title="Saved reports">
        {saved.loading ? <Loading what="saved reports" /> : <ErrorNote error={saved.error} />}
        {saved.data ? (
          <DataTable caption="Saved reports you may run">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Report</th>
                <th scope="col">Shared</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {saved.data.items.length === 0 ? (
                <tr>
                  <td colSpan={4}>Nothing saved yet.</td>
                </tr>
              ) : (
                saved.data.items.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">{s.name}</th>
                    <td>{titleOf(s.reportKey)}</td>
                    <td>{s.shared ? "Yes" : "No"}</td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          aria-label={`Run saved report: ${s.name}`}
                          onClick={async () => {
                            const out = await act.run(() => request<Result>("POST", `/v1/reports/saved/${s.id}/run`, {}));
                            if (out) setResult(out);
                          }}
                        >
                          Run
                        </button>
                        {canManage ? (
                          <>
                            <button type="button" onClick={() => setScheduling(s)} aria-label={`Schedule ${s.name}`}>
                              Schedule…
                            </button>
                            <button type="button" onClick={() => setDeleting(s)} aria-label={`Delete saved report: ${s.name}`}>
                              Delete
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      <Card title="Schedules">
        <p className="muted">A scheduled report is run for you on its own and a stored copy appears under Recent downloads.</p>
        {schedules.data ? (
          <DataTable caption="Report schedules">
            <thead>
              <tr>
                <th scope="col">Report</th>
                <th scope="col">How often</th>
              </tr>
            </thead>
            <tbody>
              {schedules.data.items.length === 0 ? (
                <tr>
                  <td colSpan={2}>Nothing is scheduled.</td>
                </tr>
              ) : (
                schedules.data.items.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">{saved.data?.items.find((x) => x.id === s.savedReportId)?.name ?? "Saved report"}</th>
                    <td>{statusLabel(s.frequency)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      <Card title="Recent downloads">
        {exports_.data ? (
          <DataTable caption="Stored copies of reports you exported">
            <thead>
              <tr>
                <th scope="col">Report</th>
                <th scope="col">Format</th>
                <th scope="col">Rows</th>
                <th scope="col">Made</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {exports_.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No downloads yet.</td>
                </tr>
              ) : (
                exports_.data.items.map((e) => (
                  <tr key={e.id}>
                    <th scope="row">{titleOf(e.reportKey)}</th>
                    <td>{e.format.toUpperCase()}</td>
                    <td>{e.rowCount}</td>
                    <td>{fmtDate(e.generatedAt)}</td>
                    <td>
                      <button type="button" aria-label={`Download the stored ${e.format.toUpperCase()} of ${titleOf(e.reportKey)}`} onClick={() => void act.run(() => download(`/v1/reports/exports/${e.id}/download`, `${e.reportKey}.${e.format}`))}>
                        Download
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {saving ? <SaveDialog def={saving} params={paramsOf(saving)} onClose={() => setSaving(null)} onDone={() => { setSaving(null); saved.reload(); }} /> : null}
      {scheduling ? <ScheduleDialog saved={scheduling} onClose={() => setScheduling(null)} onDone={() => { setScheduling(null); schedules.reload(); }} /> : null}
      {deleting ? (
        <Confirm
          title="Delete this saved report?"
          confirmLabel="Delete saved report"
          busy={act.busy}
          error={act.error}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("DELETE", `/v1/reports/saved/${deleting.id}`);
              return true;
            });
            if (ok) {
              setDeleting(null);
              saved.reload();
              schedules.reload();
            }
          }}
        >
          <p>{deleting.name} and its schedules will be removed. Files already made from it are kept.</p>
        </Confirm>
      ) : null}
    </>
  );
}

function SaveDialog({ def, params, onClose, onDone }: { def: ReportDef; params: Record<string, string>; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const act = useAction();
  return (
    <Dialog title={`Save ${def.title}`} onClose={onClose}>
      <Form label="Save the report" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/reports/saved", { name: name.trim(), reportKey: def.key, params, shared })); if (r !== undefined) onDone(); }}>
        <TextField label="Name" value={name} onChange={setName} required autoComplete="off" />
        <label className="check">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          Let others who may run this report use it
        </label>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !name.trim()}>
            Save report
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function ScheduleDialog({ saved, onClose, onDone }: { saved: Saved; onClose: () => void; onDone: () => void }) {
  const [frequency, setFrequency] = useState("weekly");
  const act = useAction();
  return (
    <Dialog title={`Schedule ${saved.name}`} onClose={onClose}>
      <Form label="Schedule the report" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/reports/schedules", { savedReportId: saved.id, frequency })); if (r !== undefined) onDone(); }}>
        <SelectField label="How often" value={frequency} onChange={setFrequency} options={[{ value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }, { value: "monthly", label: "Every month" }]} />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Schedule it
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------------------------------

interface Metric {
  key: string;
  label: string;
  definition: string;
  unit: string;
  value: string | number | null;
}
const UNIT: Record<string, string> = { people: "people", percent: "%", years: "years", pesos: "pesos" };

export function DashboardPage() {
  const d = useLoad(() => request<{ asOf: string; people: number; metrics: Metric[] }>("GET", "/v1/dashboard"), []);
  return (
    <>
      <PageHeading>Dashboard</PageHeading>
      {d.loading ? <Loading what="the dashboard" /> : <ErrorNote error={d.error} />}
      {d.data ? (
        <>
          <p className="muted">
            As of {fmtDate(d.data.asOf)}, for {d.data.people} people you may see. Each figure says what it counts.
          </p>
          <ul className="plain cards tiles">
            {d.data.metrics.map((m) => (
              <li key={m.key} className="card">
                <h2 className="h3">{m.label}</h2>
                <p className="big">
                  {m.value === null ? "Not available" : `${m.value} ${UNIT[m.unit] ?? m.unit}`}
                </p>
                <p className="muted">{m.definition}</p>
              </li>
            ))}
          </ul>
          <Status message={null} />
        </>
      ) : null}
    </>
  );
}
