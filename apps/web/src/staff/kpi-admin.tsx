import { useEffect, useState } from "react";
import { download, request, type Me } from "../api";
import { AddButton, Dialog, Form, IconAction, SelectField, SubNav, TextField, useAction } from "../kit";
import { MEASURE_LABEL, ScorecardPanel, StagePill, type Scorecard } from "../kpi";
import { DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";
import { EmployeePicker, usePeople, useOrg, orgLabel } from "./shared";

// HR's KPI screens (BRS addendum A1, D310): the review queue (screen self-evaluations and send them to managers; review and finalize), the
// cycle's report and export, and the setup (cycles, the KPI library, templates, the rating scale).

interface Cycle {
  id: string; name: string; periodStart: string; periodEnd: string; goalSettingOpen: string; goalSettingClose: string; assessmentOpen: string; assessmentClose: string;
  ratingScaleId: string; achievementCapPct: string; eligibilityDays: number; status: string; defaultTemplateId: string | null; counts: Record<string, number>;
  selfEval: { mode: "all" | "none" | "selected"; departmentIds: string[]; positionIds: string[]; jobGradeIds: string[]; employeeIds: string[] };
}
interface LibKpi { id: string; code: string; name: string; description: string | null; howMeasured: string | null; measureType: string; unit: string | null; systemSource: string | null; direction: string | null; active: boolean }
interface Template { id: string; name: string; positionId: string | null; active: boolean; items: Array<{ kpiId: string; kpiCode: string; kpiName: string; weight: string; defaultTarget: string | null }> }
interface Scale { id: string; name: string; minScore: string; maxScore: string; isDefault: boolean; active: boolean; bands: Array<{ minScore: string; maxScore: string; label: string }> }
interface Report {
  byDepartment: Array<{ department: string; total: number; finalized: number; withdrawn: number; open: number }>;
  distribution: Array<{ label: string; count: number }>; kpis: Array<{ code: string; name: string; items: number; averageAchievementPct: string | null }>;
}

const CYCLE_STATUS: Record<string, string> = { draft: "Draft", goal_setting: "Goal setting", in_progress: "In progress", assessment: "Assessment", finalized: "Closed", cancelled: "Cancelled" };
const n2 = (v: string | null) => (v === null ? "—" : String(Number(v)));

function useCycles() {
  return useLoad(() => request<{ items: Cycle[] }>("GET", "/v1/performance/cycles"), []);
}

/** KPI scorecards: the HR queue. "To screen" = after the self-evaluation; "Final review" = after the manager. */
export function KpiReviewPage({ initial }: { initial?: string | null }) {
  const cycles = useCycles();
  const [cycleId, setCycleId] = useState<string>("");
  const [tab, setTab] = useState<"screen" | "review" | "all">("screen");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(initial ?? null);
  // a link to another scorecard (a notice) while this page is open opens that one
  useEffect(() => { if (initial) setOpen(initial); }, [initial]);
  const [msg, setMsg] = useState<string | null>(null);
  const act = useAction();
  const cycle = cycles.data?.items.find((c) => c.id === cycleId) ?? cycles.data?.items.find((c) => !["finalized", "cancelled", "draft"].includes(c.status)) ?? cycles.data?.items[0] ?? null;
  const list = useLoad(() => (cycle ? request<{ items: Scorecard[] }>("GET", `/v1/performance/scorecards?view=all&cycleId=${cycle.id}`) : Promise.resolve({ items: [] })), [cycle?.id]);
  const report = useLoad(() => (cycle ? request<Report>("GET", `/v1/performance/cycles/${cycle.id}/report`) : Promise.resolve(null)), [cycle?.id, list.data]);
  const all = list.data?.items ?? [];
  const shown = tab === "screen" ? all.filter((s) => s.status === "hr_screening") : tab === "review" ? all.filter((s) => s.status === "hr_review") : all;
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function bulk(path: string, done: (r: { sent?: string[]; finalized?: string[]; skipped: Array<{ id: string; reason: string }> }) => string) {
    const r = await act.run(() => request<{ sent?: string[]; finalized?: string[]; skipped: Array<{ id: string; reason: string }> }>("POST", path, { ids: [...picked] }));
    if (r) { setMsg(done(r)); setPicked(new Set()); list.reload(); }
  }
  const count = (st: string) => all.filter((s) => s.status === st).length;
  return (
    <>
      <PageHeading info={<p>Self-evaluations come to HR first: check them and send them to the manager (or back to the employee). The manager's evaluation comes back to HR: review it and finalize, which locks the scorecard. Every step is recorded.</p>}>KPI scorecards</PageHeading>
      {cycles.loading ? <Loading what="the reviews" /> : <ErrorNote error={cycles.error} />}
      {cycles.data && cycles.data.items.length === 0 ? <section className="card"><p className="muted">No review yet. Create one in <a href="#/kpi/setup">KPI setup</a>.</p></section> : null}
      {cycle ? (
        <>
          <section className="card" aria-labelledby="kpi-q-h">
            <h2 id="kpi-q-h" className="sr-only">Review queue</h2>
            {/* one toolbar row (D315): the review, which list, and the export as an icon */}
            <div className="kpi-toolbar">
              <div className="kpi-toolbar-pick">
                <SelectField label="Review" value={cycle.id} onChange={(v) => { setCycleId(v); setPicked(new Set()); setOpen(null); }} options={(cycles.data?.items ?? []).map((c) => ({ value: c.id, label: `${c.name} (${CYCLE_STATUS[c.status]})` }))} />
              </div>
              <div className="tabs-inline" role="group" aria-label="Show">
                {([["screen", `To screen (${count("hr_screening")})`], ["review", `Final review (${count("hr_review")})`], ["all", `All (${all.length})`]] as const).map(([k, l]) => (
                  <button key={k} type="button" className={`small${tab === k ? " is-on" : ""}`} aria-pressed={tab === k} onClick={() => { setTab(k); setPicked(new Set()); }}>{l}</button>
                ))}
              </div>
              <span className="kpi-toolbar-end">
                <IconAction icon="download" label={`Export ${cycle.name} as CSV`} tip="Export CSV" onClick={() => void act.run(() => download(`/v1/performance/cycles/${cycle.id}/export`, `kpi-${cycle.name.replace(/W+/g, "-")}.csv`))} />
              </span>
            </div>
            <Status message={msg} />
            <ErrorNote error={act.error} />
            {list.loading ? <Loading what="the scorecards" /> : <ErrorNote error={list.error} />}
            {list.data ? (
              <DataTable caption={`Scorecards in ${cycle.name}`}>
                <thead>
                  <tr>
                    {tab !== "all" ? <th scope="col"><span className="sr-only">Select</span></th> : null}
                    <th scope="col">Employee</th>
                    <th scope="col">Department</th>
                    <th scope="col">Evaluated by</th>
                    <th scope="col">Where it is</th>
                    <th scope="col">Result</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? <tr><td colSpan={7}>{tab === "screen" ? "Nothing to screen." : tab === "review" ? "Nothing to review." : "No scorecards."}</td></tr> : shown.map((s) => (
                    <tr key={s.id}>
                      {tab !== "all" ? <td><input type="checkbox" aria-label={`Select ${s.employeeName}`} checked={picked.has(s.id)} onChange={() => toggle(s.id)} /></td> : null}
                      <th scope="row">{s.employeeName} <span className="muted">{s.employeeNo}</span></th>
                      <td>{s.department ?? "—"}</td>
                      <td>{s.reviewerName ?? <span className="badge badge-warn">No manager set</span>}</td>
                      <td><StagePill status={s.status} /></td>
                      <td>{s.ratingLabel ? `${Number(s.overallScore).toFixed(2)} · ${s.ratingLabel}` : "—"}</td>
                      <td><button type="button" className="small" onClick={() => setOpen(s.id)} aria-label={`Open ${s.employeeName}'s scorecard`}>Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : null}
            {tab === "screen" && picked.size ? <button type="button" className="primary" disabled={act.busy} onClick={() => void bulk("/v1/performance/send-to-manager", (r) => `${r.sent?.length ?? 0} sent to their managers${r.skipped.length ? `; ${r.skipped.length} not sent: ${r.skipped.map((x) => x.reason).join(" ")}` : "."}`)}>Send {picked.size} to managers</button> : null}
            {tab === "review" && picked.size ? <button type="button" className="primary" disabled={act.busy} onClick={() => void bulk("/v1/performance/finalize", (r) => `${r.finalized?.length ?? 0} finalized and locked${r.skipped.length ? `; ${r.skipped.length} not finalized: ${r.skipped.map((x) => x.reason).join(" ")}` : "."}`)}>Finalize {picked.size}</button> : null}
          </section>
          {open ? <section className="card"><ScorecardPanel id={open} hr onChanged={list.reload} /></section> : null}
          {report.data ? (
            <section className="card" aria-labelledby="kpi-rep-h">
              <h2 id="kpi-rep-h">Report</h2>
              <div className="kpi-report">
                <DataTable caption="Completion by department" filter={false} cards={false}>
                  <thead><tr><th scope="col">Department</th><th scope="col">Final</th><th scope="col">Open</th></tr></thead>
                  <tbody>{report.data.byDepartment.map((d) => <tr key={d.department}><th scope="row">{d.department}</th><td>{d.finalized} of {d.total - d.withdrawn}{d.withdrawn ? <span className="kpi-meta">{d.withdrawn} withdrawn</span> : null}</td><td>{d.open}</td></tr>)}</tbody>
                </DataTable>
                <DataTable caption="Ratings" filter={false} cards={false}>
                  <thead><tr><th scope="col">Rating</th><th scope="col">People</th></tr></thead>
                  <tbody>{report.data.distribution.map((d) => <tr key={d.label}><th scope="row">{d.label}</th><td>{d.count}</td></tr>)}</tbody>
                </DataTable>
              </div>
              {report.data.kpis.length ? (
                <DataTable caption="Achievement by KPI (final scorecards)" filter={false}>
                  <thead><tr><th scope="col">KPI</th><th scope="col">On scorecards</th><th scope="col">Average achieved</th></tr></thead>
                  <tbody>{report.data.kpis.map((k) => <tr key={k.code}><th scope="row">{k.name || k.code}</th><td>{k.items}</td><td>{k.averageAchievementPct === null ? "—" : `${Number(k.averageAchievementPct)}%`}</td></tr>)}</tbody>
                </DataTable>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </>
  );
}

// -- setup --------------------------------------------------------------------------------------------------------------------------

/** KPI setup: cycles, the KPI library, templates and the rating scale, one tab each. */
export function KpiSetupPage({ me, tab }: { me: Me; tab: string }) {
  const t = ["cycles", "library", "templates", "scale"].includes(tab) ? tab : "cycles";
  return (
    <>
      <PageHeading info={<p>A review (cycle) has a period and phase dates. When you open goal setting, everyone eligible gets a scorecard (from their position's template, if there is one) and is told to enter their KPIs. You choose who does a self-evaluation: everyone, no one, or selected departments, positions, levels or people.</p>}>KPI setup</PageHeading>
      <SubNav label="KPI setup" current={t} items={[
        { key: "cycles", label: "Reviews", href: "#/kpi/setup?tab=cycles" }, { key: "library", label: "KPI library", href: "#/kpi/setup?tab=library" },
        { key: "templates", label: "Templates", href: "#/kpi/setup?tab=templates" }, { key: "scale", label: "Rating scale", href: "#/kpi/setup?tab=scale" },
      ]} />
      {t === "cycles" ? <CyclesTab me={me} /> : t === "library" ? <LibraryTab /> : t === "templates" ? <TemplatesTab /> : <ScaleTab />}
    </>
  );
}

function CyclesTab({ me }: { me: Me }) {
  const cycles = useCycles();
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const act = useAction();
  async function step(c: Cycle, path: string, done: string, body?: unknown) {
    const r = await act.run(() => request<Cycle & { created?: number }>("POST", `/v1/performance/cycles/${c.id}/${path}`, body ?? {}));
    if (r) { setMsg(r.created !== undefined ? `${done} ${r.created} scorecard${r.created === 1 ? "" : "s"} made.` : done); cycles.reload(); }
  }
  return (
    <section className="card" aria-labelledby="kpi-cyc-h">
      <h2 id="kpi-cyc-h">Reviews</h2>
      <div className="card-act"><AddButton label="New review" onClick={() => setAdding(true)} /></div>
      <Status message={msg} />
      <ErrorNote error={act.error} />
      {cycles.loading ? <Loading what="the reviews" /> : <ErrorNote error={cycles.error} />}
      {cycles.data ? (
        <DataTable caption="All reviews">
          <thead><tr><th scope="col">Review</th><th scope="col">Period</th><th scope="col">Self-evaluation</th><th scope="col">Status</th><th scope="col">Scorecards</th><th scope="col">Next step</th></tr></thead>
          <tbody>
            {cycles.data.items.length === 0 ? <tr><td colSpan={6}>No reviews yet.</td></tr> : cycles.data.items.map((c) => {
              const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
              return (
                <tr key={c.id}>
                  <th scope="row">{c.name}</th>
                  <td>{fmtDate(c.periodStart)} to {fmtDate(c.periodEnd)}</td>
                  <td>{c.selfEval.mode === "all" ? "Everyone" : c.selfEval.mode === "none" ? "No one" : "Selected people"}</td>
                  <td>{CYCLE_STATUS[c.status]}</td>
                  <td>{total ? `${c.counts["finalized"] ?? 0} final of ${total - (c.counts["withdrawn"] ?? 0)}` : "—"}</td>
                  <td>
                    <NextSteps c={c} run={step} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      ) : null}
      {me.permissions.includes("workflow.manage") ? <p className="hint">Who approves goals and reopenings: <a href="#/workflows">Approval workflows</a> (Performance goals, Performance reopen).</p> : null}
      {adding ? <CycleDialog onClose={() => setAdding(false)} onSaved={(c) => { setAdding(false); setMsg(`${c.name} created. Open goal setting when you are ready.`); cycles.reload(); }} /> : null}
    </section>
  );
}

/** A review's next step as one button; the other steps it allows now in a small "More" menu (D315, the app's D230 pattern). */
function NextSteps({ c, run }: { c: Cycle; run: (c: Cycle, path: string, done: string) => Promise<void> }) {
  const steps: Array<[string, string, string]> = [
    ...(c.status === "draft" ? [["open-goal-setting", "Open goal setting", "Goal setting is open."] as [string, string, string]] : []),
    ...(c.status === "goal_setting" ? [["start", "Close goal setting", "The review is in progress."] as [string, string, string]] : []),
    ...(["goal_setting", "in_progress"].includes(c.status) ? [["open-assessment", "Open assessment", "The assessment is open."] as [string, string, string], ["add-eligible", "Add new hires", "New people added:"] as [string, string, string]] : []),
    ...(c.status === "assessment" ? [["close", "Close review", "The review is closed."] as [string, string, string]] : []),
  ];
  if (steps.length === 0) return <span className="muted">—</span>;
  const [[path, label, done], ...rest] = steps as [[string, string, string], ...Array<[string, string, string]>];
  return (
    <span className="kpi-steps-cell">
      <button type="button" className="small" onClick={() => void run(c, path, done)}>{label}</button>
      {rest.length ? (
        <details className="more-menu">
          <summary aria-label={`More steps for ${c.name}`}>More</summary>
          <div className="more-items" onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}>
            {rest.map(([p, l, d]) => <button key={p} type="button" onClick={() => void run(c, p, d)}>{l}</button>)}
          </div>
        </details>
      ) : null}
    </span>
  );
}

function MultiPick({ label, options, value, onChange }: { label: string; options: Array<{ value: string; label: string }>; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="kpi-multi">
      <legend>{label}</legend>
      {options.length === 0 ? <span className="muted">None set up.</span> : options.map((o) => (
        <label key={o.value} className="check"><input type="checkbox" checked={value.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))} /> {o.label}</label>
      ))}
    </fieldset>
  );
}

function CycleDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (c: Cycle) => void }) {
  const year = new Date().getFullYear();
  const [f, setF] = useState({ name: `${year} annual review`, periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, goalSettingOpen: `${year}-01-01`, goalSettingClose: `${year}-01-31`, assessmentOpen: `${year}-12-01`, assessmentClose: `${year}-12-31`, achievementCapPct: "120", ratingScaleId: "", defaultTemplateId: "" });
  const [mode, setMode] = useState<"all" | "none" | "selected">("all");
  const [sel, setSel] = useState({ departmentIds: [] as string[], positionIds: [] as string[], jobGradeIds: [] as string[], employeeIds: [] as string[] });
  const [person, setPerson] = useState("");
  const org = useOrg();
  const people = usePeople();
  const scales = useLoad(() => request<{ items: Scale[] }>("GET", "/v1/performance/rating-scales"), []);
  const templates = useLoad(() => request<{ items: Template[] }>("GET", "/v1/performance/templates"), []);
  const act = useAction();
  const up = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  async function save() {
    const r = await act.run(() => request<Cycle>("POST", "/v1/performance/cycles", {
      name: f.name.trim(), periodStart: f.periodStart, periodEnd: f.periodEnd, goalSettingOpen: f.goalSettingOpen, goalSettingClose: f.goalSettingClose,
      assessmentOpen: f.assessmentOpen, assessmentClose: f.assessmentClose, achievementCapPct: f.achievementCapPct, ratingScaleId: f.ratingScaleId || null,
      defaultTemplateId: f.defaultTemplateId || null, selfEval: mode === "selected" ? { mode, ...sel } : { mode },
    }));
    if (r) onSaved(r);
  }
  const pickedPeople = people.list.filter((p) => sel.employeeIds.includes(p.id)).map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}` }));
  return (
    <Dialog title="New review" onClose={onClose}>
      <Form label="New review" onSubmit={save}>
        <TextField label="Name" value={f.name} onChange={up("name")} required maxLength={120} />
        <div className="row kpi-row">
          <TextField label="Period from" type="date" value={f.periodStart} onChange={up("periodStart")} required />
          <TextField label="Period to" type="date" value={f.periodEnd} onChange={up("periodEnd")} required />
        </div>
        <div className="row kpi-row">
          <TextField label="Goal setting opens" type="date" value={f.goalSettingOpen} onChange={up("goalSettingOpen")} required />
          <TextField label="Goal setting closes" type="date" value={f.goalSettingClose} onChange={up("goalSettingClose")} required />
        </div>
        <div className="row kpi-row">
          <TextField label="Assessment opens" type="date" value={f.assessmentOpen} onChange={up("assessmentOpen")} required />
          <TextField label="Assessment closes" type="date" value={f.assessmentClose} onChange={up("assessmentClose")} required />
        </div>
        <SelectField label="Who does a self-evaluation?" value={mode} onChange={(v) => setMode(v as typeof mode)} options={[{ value: "all", label: "Everyone" }, { value: "none", label: "No one (straight to HR)" }, { value: "selected", label: "Only the people I choose" }]}
          hint="After the self-evaluation it goes to HR, then the manager, then HR again." />
        {mode === "selected" ? (
          <div className="kpi-select">
            <MultiPick label="Departments" options={(org.data?.departments ?? []).map((d) => ({ value: d.id, label: orgLabel(d) }))} value={sel.departmentIds} onChange={(v) => setSel({ ...sel, departmentIds: v })} />
            <MultiPick label="Positions" options={(org.data?.positions ?? []).map((d) => ({ value: d.id, label: orgLabel(d) }))} value={sel.positionIds} onChange={(v) => setSel({ ...sel, positionIds: v })} />
            <MultiPick label="Job levels" options={(org.data?.["job-grades"] ?? []).map((d) => ({ value: d.id, label: orgLabel(d) }))} value={sel.jobGradeIds} onChange={(v) => setSel({ ...sel, jobGradeIds: v })} />
            <div className="row kpi-row">
              <EmployeePicker label="Add a person" value={person} onChange={setPerson} people={people.list} />
              <button type="button" className="small" disabled={!person} onClick={() => { if (!sel.employeeIds.includes(person)) setSel({ ...sel, employeeIds: [...sel.employeeIds, person] }); setPerson(""); }}>Add</button>
            </div>
            {pickedPeople.length ? <ul className="kpi-chips">{pickedPeople.map((p) => <li key={p.id}>{p.name} <IconAction icon="x" label={`Remove ${p.name}`} onClick={() => setSel({ ...sel, employeeIds: sel.employeeIds.filter((x) => x !== p.id) })} /></li>)}</ul> : null}
          </div>
        ) : null}
        <div className="row kpi-row">
          <SelectField label="Rating scale" value={f.ratingScaleId} onChange={up("ratingScaleId")} options={(scales.data?.items ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))} empty="The default scale" />
          <TextField label="Achievement counts up to (%)" value={f.achievementCapPct} onChange={up("achievementCapPct")} inputMode="decimal" hint="From 100 to 300" />
        </div>
        <SelectField label="KPIs for people whose position has no template (optional)" value={f.defaultTemplateId} onChange={up("defaultTemplateId")} options={(templates.data?.items ?? []).filter((x) => x.active).map((x) => ({ value: x.id, label: x.name }))} empty="None: they start empty" />
        <ErrorNote error={act.error} />
        <div className="row"><button type="submit" className="primary" disabled={act.busy || !f.name.trim()}>Create review</button><button type="button" onClick={onClose}>Cancel</button></div>
      </Form>
    </Dialog>
  );
}

function LibraryTab() {
  const kpis = useLoad(() => request<{ items: LibKpi[] }>("GET", "/v1/performance/kpis"), []);
  const [edit, setEdit] = useState<LibKpi | "new" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card" aria-labelledby="kpi-lib-h">
      <h2 id="kpi-lib-h">KPI library</h2>
      <div className="card-act"><AddButton label="Add KPI" onClick={() => setEdit("new")} /></div>
      <Status message={msg} />
      {kpis.loading ? <Loading what="the KPIs" /> : <ErrorNote error={kpis.error} />}
      {kpis.data ? (
        <DataTable caption="KPIs in the library">
          <thead><tr><th scope="col">Code</th><th scope="col">KPI</th><th scope="col">Scored as</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {kpis.data.items.length === 0 ? <tr><td colSpan={5}>No KPIs yet. Employees can still write their own.</td></tr> : kpis.data.items.map((k) => (
              <tr key={k.id}>
                <th scope="row">{k.code}</th>
                <td>{k.name}{k.description ? <span className="kpi-meta">{k.description}</span> : null}</td>
                <td>{MEASURE_LABEL[k.measureType]}{k.unit ? ` · ${k.unit}` : ""}</td>
                <td>{k.active ? "Active" : "Off"}</td>
                <td><IconAction icon="edit" tip="Edit" label={`Edit ${k.name}`} onClick={() => setEdit(k)} /></td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {edit ? <LibKpiDialog kpi={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={(k) => { setEdit(null); setMsg(`${k.name} saved.`); kpis.reload(); }} /> : null}
    </section>
  );
}

const SOURCES = [
  { value: "attendance.late_days", label: "Days late" }, { value: "attendance.late_minutes", label: "Minutes late" },
  { value: "attendance.absent_days", label: "Days absent" }, { value: "attendance.undertime_minutes", label: "Minutes of undertime" },
];
function LibKpiDialog({ kpi, onClose, onSaved }: { kpi: LibKpi | null; onClose: () => void; onSaved: (k: LibKpi) => void }) {
  const [f, setF] = useState({ code: kpi?.code ?? "", name: kpi?.name ?? "", description: kpi?.description ?? "", howMeasured: kpi?.howMeasured ?? "", measureType: kpi?.measureType ?? "higher_better", unit: kpi?.unit ?? "", systemSource: kpi?.systemSource ?? "attendance.late_days", direction: kpi?.direction ?? "lower_better", active: kpi?.active ?? true });
  const act = useAction();
  const up = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  async function save() {
    const body = { code: f.code.trim().toUpperCase(), name: f.name.trim(), description: f.description.trim() || null, howMeasured: f.howMeasured.trim() || null, measureType: f.measureType, unit: f.unit.trim() || null,
      ...(f.measureType === "system" ? { systemSource: f.systemSource, direction: f.direction } : {}), active: f.active };
    const r = await act.run(() => (kpi ? request<LibKpi>("PUT", `/v1/performance/kpis/${kpi.id}`, body) : request<LibKpi>("POST", "/v1/performance/kpis", body)));
    if (r) onSaved(r);
  }
  return (
    <Dialog title={kpi ? "Edit KPI" : "Add a KPI to the library"} onClose={onClose}>
      <Form label="KPI" onSubmit={save}>
        <div className="row kpi-row">
          <TextField label="Code" value={f.code} onChange={up("code")} required maxLength={32} hint="Capital letters, e.g. SALES" />
          <TextField label="Name" value={f.name} onChange={up("name")} required maxLength={120} />
        </div>
        <Field label="Description (optional)">{(p) => <textarea {...p} rows={2} maxLength={1000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
        <TextField label="How it is measured (optional)" value={f.howMeasured} onChange={up("howMeasured")} maxLength={500} />
        <div className="row kpi-row">
          <SelectField label="Scored as" value={f.measureType} onChange={up("measureType")} options={Object.entries(MEASURE_LABEL).map(([value, label]) => ({ value, label }))} />
          <TextField label="Unit (optional)" value={f.unit} onChange={up("unit")} maxLength={20} />
        </div>
        {f.measureType === "system" ? (
          <div className="row kpi-row">
            <SelectField label="Read from" value={f.systemSource} onChange={up("systemSource")} options={SOURCES} />
            <SelectField label="Better when" value={f.direction} onChange={up("direction")} options={[{ value: "lower_better", label: "Lower" }, { value: "higher_better", label: "Higher" }]} />
          </div>
        ) : null}
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Employees can pick it</label>
        <ErrorNote error={act.error} />
        <div className="row"><button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim()}>Save</button><button type="button" onClick={onClose}>Cancel</button></div>
      </Form>
    </Dialog>
  );
}

function TemplatesTab() {
  const templates = useLoad(() => request<{ items: Template[] }>("GET", "/v1/performance/templates"), []);
  const kpis = useLoad(() => request<{ items: LibKpi[] }>("GET", "/v1/performance/kpis"), []);
  const org = useOrg();
  const [edit, setEdit] = useState<Template | "new" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const posName = (id: string | null) => (id ? orgLabel((org.data?.positions ?? []).find((p) => p.id === id) ?? { id, code: "", name: "a position" }) : "Any (cycle default)");
  return (
    <section className="card" aria-labelledby="kpi-tpl-h">
      <h2 id="kpi-tpl-h">Templates</h2>
      <div className="card-act"><AddButton label="New template" onClick={() => setEdit("new")} /></div>
      <p className="hint">A template is a ready set of KPIs and weights. A position's template is copied onto the scorecard of everyone in that position when goal setting opens; they can then change it before sending it for approval.</p>
      <Status message={msg} />
      {templates.loading ? <Loading what="the templates" /> : <ErrorNote error={templates.error} />}
      {templates.data ? (
        <DataTable caption="All templates">
          <thead><tr><th scope="col">Template</th><th scope="col">For</th><th scope="col">KPIs</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {templates.data.items.length === 0 ? <tr><td colSpan={4}>No templates yet.</td></tr> : templates.data.items.map((t) => (
              <tr key={t.id}>
                <th scope="row">{t.name}{t.active ? null : <span className="muted"> (off)</span>}</th>
                <td>{posName(t.positionId)}</td>
                <td>{t.items.map((i) => `${i.kpiName} ${Number(i.weight)}%`).join(", ") || "—"}</td>
                <td><IconAction icon="edit" tip="Edit" label={`Edit ${t.name}`} onClick={() => setEdit(t)} /></td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {edit ? <TemplateDialog tpl={edit === "new" ? null : edit} kpis={(kpis.data?.items ?? []).filter((k) => k.active)} positions={(org.data?.positions ?? []).map((p) => ({ value: p.id, label: orgLabel(p) }))}
        onClose={() => setEdit(null)} onSaved={(t) => { setEdit(null); setMsg(`${t.name} saved.`); templates.reload(); }} /> : null}
    </section>
  );
}

function TemplateDialog({ tpl, kpis, positions, onClose, onSaved }: { tpl: Template | null; kpis: LibKpi[]; positions: Array<{ value: string; label: string }>; onClose: () => void; onSaved: (t: Template) => void }) {
  const [name, setName] = useState(tpl?.name ?? "");
  const [positionId, setPositionId] = useState(tpl?.positionId ?? "");
  const [rows, setRows] = useState(tpl?.items.map((i) => ({ kpiId: i.kpiId, weight: String(Number(i.weight)), target: i.defaultTarget === null ? "" : String(Number(i.defaultTarget)) })) ?? [{ kpiId: "", weight: "", target: "" }]);
  const act = useAction();
  const total = rows.reduce((a, r) => a + (Number(r.weight) || 0), 0);
  async function save() {
    const body = { name: name.trim(), positionId: positionId || null, items: rows.filter((r) => r.kpiId).map((r) => ({ kpiId: r.kpiId, weight: r.weight.trim(), defaultTarget: r.target.trim() || null })) };
    const r = await act.run(() => (tpl ? request<Template>("PUT", `/v1/performance/templates/${tpl.id}`, body) : request<Template>("POST", "/v1/performance/templates", body)));
    if (r) onSaved(r);
  }
  return (
    <Dialog title={tpl ? "Edit template" : "New template"} onClose={onClose}>
      <Form label="Template" onSubmit={save}>
        <TextField label="Name" value={name} onChange={setName} required maxLength={120} />
        <SelectField label="For position (optional)" value={positionId} onChange={setPositionId} options={positions} empty="No position: use it as a cycle's default" />
        {rows.map((r, i) => (
          <div key={i} className="row kpi-row">
            <SelectField label={`KPI ${i + 1}`} value={r.kpiId} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, kpiId: v } : x)))} options={kpis.map((k) => ({ value: k.id, label: k.name }))} empty="Choose" />
            <TextField label={`Weight % (KPI ${i + 1})`} value={r.weight} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, weight: v } : x)))} inputMode="decimal" />
            <TextField label={`Target (KPI ${i + 1})`} value={r.target} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, target: v } : x)))} inputMode="decimal" />
            <IconAction icon="trash" danger label={`Remove KPI ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div className="row"><button type="button" className="small" onClick={() => setRows([...rows, { kpiId: "", weight: "", target: "" }])} disabled={rows.length >= 15}>Add a line</button><span className={`badge ${Math.abs(total - 100) < 0.001 ? "badge-info" : "badge-warn"}`}>Weights: {total}% of 100%</span></div>
        <ErrorNote error={act.error} />
        <div className="row"><button type="submit" className="primary" disabled={act.busy || !name.trim()}>Save</button><button type="button" onClick={onClose}>Cancel</button></div>
      </Form>
    </Dialog>
  );
}

function ScaleTab() {
  const scales = useLoad(() => request<{ items: Scale[] }>("GET", "/v1/performance/rating-scales"), []);
  const [edit, setEdit] = useState<Scale | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card" aria-labelledby="kpi-scale-h">
      <h2 id="kpi-scale-h">Rating scale</h2>
      <p className="hint">The overall score is the weighted average of the manager's scores; the band it falls in is the rating. A score on a boundary belongs to the higher band.</p>
      <Status message={msg} />
      {scales.loading ? <Loading what="the scales" /> : <ErrorNote error={scales.error} />}
      {scales.data?.items.map((s) => (
        <div key={s.id} className="kpi-scale">
          <h3>{s.name} {s.isDefault ? <span className="badge badge-info">Default</span> : null} <IconAction icon="edit" tip="Edit" label={`Edit ${s.name}`} onClick={() => setEdit(s)} /></h3>
          <DataTable caption={`Bands of ${s.name}`} filter={false}>
            <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Rating</th></tr></thead>
            <tbody>{s.bands.map((b) => <tr key={b.label}><td>{n2(b.minScore)}</td><td>{n2(b.maxScore)}</td><th scope="row">{b.label}</th></tr>)}</tbody>
          </DataTable>
        </div>
      ))}
      {edit ? <ScaleDialog scale={edit} onClose={() => setEdit(null)} onSaved={(s) => { setEdit(null); setMsg(`${s.name} saved.`); scales.reload(); }} /> : null}
    </section>
  );
}

function ScaleDialog({ scale, onClose, onSaved }: { scale: Scale; onClose: () => void; onSaved: (s: Scale) => void }) {
  const [name, setName] = useState(scale.name);
  const [bands, setBands] = useState(scale.bands.map((b) => ({ minScore: n2(b.minScore), maxScore: n2(b.maxScore), label: b.label })));
  const act = useAction();
  async function save() {
    const r = await act.run(() => request<Scale>("PUT", `/v1/performance/rating-scales/${scale.id}`, { name: name.trim(), minScore: bands[0]?.minScore ?? scale.minScore, maxScore: bands[bands.length - 1]?.maxScore ?? scale.maxScore, bands, isDefault: scale.isDefault, active: scale.active }));
    if (r) onSaved(r);
  }
  return (
    <Dialog title="Edit rating scale" onClose={onClose}>
      <Form label="Rating scale" onSubmit={save}>
        <TextField label="Name" value={name} onChange={setName} required maxLength={80} />
        {bands.map((b, i) => (
          <div key={i} className="row kpi-row">
            <TextField label={`From (band ${i + 1})`} value={b.minScore} onChange={(v) => setBands(bands.map((x, j) => (j === i ? { ...x, minScore: v } : x)))} inputMode="decimal" />
            <TextField label={`To (band ${i + 1})`} value={b.maxScore} onChange={(v) => setBands(bands.map((x, j) => (j === i ? { ...x, maxScore: v } : x)))} inputMode="decimal" />
            <TextField label={`Rating (band ${i + 1})`} value={b.label} onChange={(v) => setBands(bands.map((x, j) => (j === i ? { ...x, label: v } : x)))} maxLength={60} />
          </div>
        ))}
        <p className="hint">Once a review using this scale has started, only the name and the rating words can change.</p>
        <ErrorNote error={act.error} />
        <div className="row"><button type="submit" className="primary" disabled={act.busy}>Save</button><button type="button" onClick={onClose}>Cancel</button></div>
      </Form>
    </Dialog>
  );
}
