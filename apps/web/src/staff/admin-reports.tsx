import { useState } from "react";
import { download, request, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, statusLabel, useAction, IconAction } from "../kit";
import { DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";
import { Icon } from "../icons";
import { InfoTip } from "./infotip";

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
/** Readable names for report options; dates get a date picker and limits a number pad (the API still checks every value). */
const PARAM_LABEL: Record<string, string> = { from: "From", to: "To", asOf: "As of", groupBy: "Group by", maxTimes: "Times late allowed", maxMinutes: "Late minutes allowed", year: "Year", department: "Department", employmentType: "Employment type" };
const DATE_PARAMS = new Set(["from", "to", "asOf"]);
const NUMBER_PARAMS = new Set(["maxTimes", "maxMinutes", "year"]);
/** Short, plain help under each option (the API's own descriptions are for developers). */
const PARAM_HINT: Record<string, string> = { asOf: "Empty: today", from: "Empty: the usual start", to: "Empty: today", maxTimes: "Empty: no limit", maxMinutes: "Empty: no limit" };
/** Choices the API accepts, shown as a picker instead of free text. */
const GROUP_BY = [
  { value: "department", label: "Department" },
  { value: "status", label: "Status" },
  { value: "employment_type", label: "Employment type" },
  { value: "company", label: "Company" },
  { value: "branch", label: "Branch" },
];
/** A small picture per report, so the tiles are easy to tell apart (D227). */
const REPORT_ICON: Record<string, string> = { headcount: "people", roster: "directory", employee_roster: "directory", statutory_benefits: "directory", turnover: "swap", attendance_summary: "clock", late_beyond_limit: "alert", lates: "alert", leave_summary: "leave" };
const iconFor = (r: ReportDef): string =>
  REPORT_ICON[r.key] ?? (/late/i.test(r.title) ? "alert" : /leave/i.test(r.title) ? "leave" : /attend/i.test(r.title) ? "clock" : /turnover/i.test(r.title) ? "swap" : /roster/i.test(r.title) ? "directory" : /head/i.test(r.title) ? "people" : "chart");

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
  const [panel, setPanel] = useState<"saved" | "schedules" | "downloads" | null>(null);
  const act = useAction();
  const titleOf = (key: string) => cat.data?.items.find((r) => r.key === key)?.title ?? key;
  const paramsOf = (r: ReportDef): Record<string, string | boolean> =>
    Object.fromEntries(Object.entries(params[r.key] ?? {}).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, k === "includeSeparated" || k === "loanOnly" ? v === "true" : v]));

  async function run(r: ReportDef) {
    const out = await act.run(() => request<Result>("POST", `/v1/reports/${r.key}/run`, { params: paramsOf(r) }));
    if (out) setResult(out);
  }
  /** Downloads the result on screen, with the very options it was run with (a tile's or a saved report's). */
  async function exportIt(res: Result, format: "csv" | "pdf") {
    await act.run(async () => {
      const e = await request<ExportRow>("POST", `/v1/reports/${res.key}/export`, { format, params: res.params });
      await download(`/v1/reports/exports/${e.id}/download`, `${res.key}.${format}`);
      exports_.reload();
    });
  }

  return (
    <>
      <div className="rp-top">
        <PageHeading info={<p>Each report shows only what your role may see. A column you may not see is masked, and the report says so.</p>}>Reports</PageHeading>
        {/* saved reports, schedules and stored downloads sit behind icons beside the title and open in a window, so the page is the reports */}
        <div className="rp-tools" role="toolbar" aria-label="Report lists">
          {(
            [
              ["saved", "Saved reports", "inbox", saved.data?.items.length],
              ["schedules", "Schedules", "calendar", schedules.data?.items.length],
              ["downloads", "Recent downloads", "download", exports_.data?.items.length],
            ] as const
          ).map(([key, label, icon, count]) => (
            <button key={key} type="button" className="rp-tool" onClick={() => setPanel(key)} aria-label={label} title={label}>
              <Icon name={icon} />
              {count ? (
                <span className="rp-count" aria-hidden="true">
                  {count > 99 ? "99+" : count}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={act.error} />
      {cat.loading ? <Loading what="reports" /> : <ErrorNote error={cat.error} />}
      <ul className="plain rp-grid">
        {cat.data?.items.map((r) => {
          const set = (name: string, v: string) => setParams({ ...params, [r.key]: { ...params[r.key], [name]: v } });
          const val = (name: string) => params[r.key]?.[name] ?? "";
          return (
            <li key={r.key} className="rp-tile" aria-labelledby={`rp-${r.key}`}>
              <div className="rp-head">
                <span className="rp-ic" aria-hidden="true">
                  <Icon name={iconFor(r)} />
                </span>
                <div className="rp-title">
                  {/* one line of description on the tile; the whole text and what an empty option means behind the "i" (D291) */}
                  <div className="rp-title-row">
                    <h2 id={`rp-${r.key}`}>{r.title}</h2>
                    <InfoTip label={`About ${r.title}`}>
                      <p>{r.description}</p>
                      {r.params.some((p) => PARAM_HINT[p.name]) ? (
                        <ul>
                          {r.params
                            .filter((p) => PARAM_HINT[p.name])
                            .map((p) => (
                              <li key={p.name}>
                                {PARAM_LABEL[p.name] ?? statusLabel(p.name)}: {PARAM_HINT[p.name]!.replace(/^Empty: /, "left empty means ")}
                              </li>
                            ))}
                        </ul>
                      ) : null}
                    </InfoTip>
                  </div>
                  <p className="rp-desc">{r.description}</p>
                </div>
              </div>
              {r.params.length > 0 ? (
                <fieldset className="rp-opts">
                  <legend className="sr-only">Options for {r.title}</legend>
                  {r.params.map((p) =>
                    p.name === "groupBy" ? (
                      <SelectField key={p.name} label="Group by" value={val(p.name) || "department"} onChange={(v) => set(p.name, v === "department" ? "" : v)} options={GROUP_BY} />
                    ) : p.name === "includeSeparated" ? (
                      <label key={p.name} className="check rp-check">
                        <input type="checkbox" checked={val(p.name) === "true"} onChange={(e) => set(p.name, e.target.checked ? "true" : "")} /> Include people who have left
                      </label>
                    ) : p.name === "onlyShort" ? (
                      <label key={p.name} className="check rp-check">
                        <input type="checkbox" checked={val(p.name) === "true"} onChange={(e) => set(p.name, e.target.checked ? "true" : "")} /> Only people with days still to use
                      </label>
                    ) : p.name === "loanOnly" ? (
                      <label key={p.name} className="check rp-check">
                        <input type="checkbox" checked={val(p.name) === "true"} onChange={(e) => set(p.name, e.target.checked ? "true" : "")} /> Only people with an active loan
                      </label>
                    ) : (
                      <TextField
                        key={p.name}
                        label={PARAM_LABEL[p.name] ?? statusLabel(p.name)}
                        {...(DATE_PARAMS.has(p.name) ? { type: "date" } : {})}
                        {...(NUMBER_PARAMS.has(p.name) ? { inputMode: "numeric" as const } : {})}
                        value={val(p.name)}
                        onChange={(v) => set(p.name, NUMBER_PARAMS.has(p.name) ? v.replace(/\D/g, "") : v)}
                      />
                    ),
                  )}
                </fieldset>
              ) : null}
              <div className="rp-actions">
                <button type="button" className="primary" onClick={() => void run(r)} disabled={act.busy} aria-label={`Run ${r.title}`}>
                  <Icon name="chart" />
                  Run report
                </button>
                {canManage ? (
                  <button type="button" className="ghost rp-save" onClick={() => setSaving(r)} aria-label={`Save ${r.title}…`}>
                    Save…
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {/* the result opens in a window over the tiles instead of below them, so it is seen without scrolling down */}
      {result ? (
        <Dialog title={`Result: ${result.title}`} onClose={() => setResult(null)}>
          <div className="rp-result">
            <p className="muted">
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
          </div>
          <ErrorNote error={act.error} />
          <div className="row rp-foot">
            <div className="rp-dl" role="group" aria-label={`Download ${result.title}`}>
              <Icon name="download" />
              <button type="button" onClick={() => void exportIt(result, "csv")} disabled={act.busy} aria-label={`Export ${result.title} as CSV`}>
                CSV
              </button>
              <button type="button" onClick={() => void exportIt(result, "pdf")} disabled={act.busy} aria-label={`Export ${result.title} as PDF`}>
                PDF
              </button>
            </div>
            <button type="button" onClick={() => setResult(null)}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {panel === "saved" ? (
        <Dialog title="Saved reports" onClose={() => setPanel(null)}>
          <div className="rp-panel">
            <p className="muted">Reports saved with their options, ready to run again.</p>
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
                                setPanel(null);
                                const out = await act.run(() => request<Result>("POST", `/v1/reports/saved/${s.id}/run`, {}));
                                if (out) setResult(out);
                              }}
                            >
                              Run
                            </button>
                            {canManage ? (
                              <>
                                <button type="button" onClick={() => { setPanel(null); setScheduling(s); }} aria-label={`Schedule ${s.name}`}>
                                  Schedule…
                                </button>
                                <button type="button" onClick={() => { setPanel(null); setDeleting(s); }} aria-label={`Delete saved report: ${s.name}`}>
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
          </div>
          <div className="row">
            <button type="button" onClick={() => setPanel(null)}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {panel === "schedules" ? (
        <Dialog title="Schedules" onClose={() => setPanel(null)}>
          <div className="rp-panel">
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
          </div>
          <div className="row">
            <button type="button" onClick={() => setPanel(null)}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {panel === "downloads" ? (
        <Dialog title="Recent downloads" onClose={() => setPanel(null)}>
          <div className="rp-panel">
            <p className="muted">Stored copies of the reports you exported, kept encrypted.</p>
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
                          <IconAction icon="download" tip="Download" label={`Download the stored ${e.format.toUpperCase()} of ${titleOf(e.reportKey)}`} onClick={() => void act.run(() => download(`/v1/reports/exports/${e.id}/download`, `${e.reportKey}.${e.format}`))} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </DataTable>
            ) : null}
          </div>
          <div className="row">
            <button type="button" onClick={() => setPanel(null)}>
              Close
            </button>
          </div>
        </Dialog>
      ) : null}

      {saving ? <SaveDialog def={saving} params={paramsOf(saving)} onClose={() => setSaving(null)} onDone={() => { setSaving(null); saved.reload(); setPanel("saved"); }} /> : null}
      {scheduling ? <ScheduleDialog saved={scheduling} onClose={() => { setScheduling(null); setPanel("saved"); }} onDone={() => { setScheduling(null); schedules.reload(); setPanel("schedules"); }} /> : null}
      {deleting ? (
        <Confirm
          title="Delete this saved report?"
          confirmLabel="Delete saved report"
          busy={act.busy}
          error={act.error}
          onCancel={() => { setDeleting(null); setPanel("saved"); }}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("DELETE", `/v1/reports/saved/${deleting.id}`);
              return true;
            });
            if (ok) {
              setDeleting(null);
              saved.reload();
              schedules.reload();
              setPanel("saved");
            }
          }}
        >
          <p>{deleting.name} and its schedules will be removed. Files already made from it are kept.</p>
        </Confirm>
      ) : null}
    </>
  );
}

function SaveDialog({ def, params, onClose, onDone }: { def: ReportDef; params: Record<string, string | boolean>; onClose: () => void; onDone: () => void }) {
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
const METRIC_ICON: Record<string, string> = { people: "people", percent: "chart", years: "award", pesos: "wallet" };
/** A figure written the way people read it: ₱1,423,313.14, 23.95%, 3.32 years, 14 people (D230). */
function metricText(m: Metric): string {
  if (m.value === null) return "Not available";
  const n = Number(m.value);
  if (!Number.isFinite(n)) return `${m.value} ${UNIT[m.unit] ?? m.unit}`;
  if (m.unit === "pesos") return `₱${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (m.unit === "percent") return `${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}%`;
  return `${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })} ${UNIT[m.unit] ?? m.unit}`;
}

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
          <ul className="plain mx-grid">
            {d.data.metrics.map((m) => (
              <li key={m.key} className="mx-tile">
                <div className="mx-top">
                  <span className="rp-ic" aria-hidden="true">
                    <Icon name={METRIC_ICON[m.unit] ?? "chart"} />
                  </span>
                  <h2>{m.label}</h2>
                </div>
                <p className="mx-value">{metricText(m)}</p>
                <p className="mx-def">{m.definition}</p>
              </li>
            ))}
          </ul>
          <Status message={null} />
        </>
      ) : null}
    </>
  );
}
