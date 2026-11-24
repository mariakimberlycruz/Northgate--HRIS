import { useEffect, useRef, useState } from "react";
import { download, request, type Me } from "./api";
import { AddButton, Dialog, Form, IconAction, SelectField, TextField, useAction } from "./kit";
import { ACCEPT, fileSize } from "./certificates";
import { readBase64 } from "./staff/shared";
import { InfoTip } from "./staff/infotip";
import { Icon } from "./icons";
import { DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "./ui";

// KPI scorecards (BRS addendum A1, D304-D312). The employee enters their own KPIs (what, how measured, target, weight %, target date,
// files), sends them for approval, then evaluates themselves (actual or % accomplished, own score, comment) when HR asks them to. The order
// is fixed: self-evaluation -> HR -> manager -> HR -> final. The server says what this person may do now (`can`); the screen only offers that.

export interface KpiItem {
  id: string; kpiId: string | null; createdByRole: string; title: string; description: string | null; howMeasured: string | null; measureType: string;
  systemSource: string | null; unit: string | null; weight: string; target: string | null; targetDate: string | null; actual: string | null; actualSource: string;
  overrideReason: string | null; achievementPct: string | null; suggestedScore: string | null; selfScore: string | null; selfComment: string | null;
  managerScore: string | null; managerComment: string | null; files: Array<{ id: string; stage: string; fileName: string; contentType: string; sizeBytes: number }>;
}
export interface Scorecard {
  id: string; cycleId: string; cycleName: string; cycleStatus: string; employeeId: string; employeeName: string; employeeNo: string; department: string | null;
  position: string | null; reviewerEmployeeId: string | null; reviewerName: string | null; status: string; selfEvalRequired: boolean; selfEvalWaived: boolean;
  overallScore: string | null; ratingLabel: string | null; acknowledgedAt: string | null;
}
export interface ScorecardFull extends Scorecard {
  periodStart: string; periodEnd: string; assessmentClose: string; capPct: string; scale: { min: string; max: string; bands: Array<{ minScore: string; maxScore: string; label: string }> };
  weightTotal: string; previewScore: string | null; previewLabel: string | null; returnedReason: string | null; managerComment: string | null; employeeComment: string | null;
  withdrawnReason: string | null; selfEvalWaiveReason: string | null; lockedAt: string | null; items: KpiItem[];
  checkIns: Array<{ id: string; authorName: string; note: string; at: string }>; reopen: { status: string; reason: string } | null;
  can: Record<"editGoals" | "submitGoals" | "reviseGoals" | "selfEvaluate" | "managerEvaluate" | "screen" | "review" | "acknowledge" | "reopen" | "withdraw" | "checkIn", boolean>;
}
interface LibraryKpi { id: string; code: string; name: string; description: string | null; howMeasured: string | null; measureType: string; unit: string | null }

export const MEASURE_LABEL: Record<string, string> = {
  higher_better: "Number, higher is better", lower_better: "Number, lower is better", percent: "% accomplished", binary: "Done or not done", scale: "Rated directly", system: "From attendance",
};
/** Where the scorecard is now, in words a person understands. */
export const STAGE_LABEL: Record<string, string> = {
  draft: "Setting goals", goals_submitted: "Goals waiting for approval", goals_approved: "Goals approved", self_evaluation: "Self-evaluation",
  hr_screening: "With HR (after self-evaluation)", manager_evaluation: "With the manager", hr_review: "With HR (final review)", finalized: "Final", withdrawn: "Withdrawn",
};
const TONE: Record<string, string> = { draft: "warn", goals_submitted: "warn", goals_approved: "info", self_evaluation: "info", hr_screening: "warn", manager_evaluation: "warn", hr_review: "warn", finalized: "ok", withdrawn: "muted" };
/** Where a scorecard is, as one coloured pill in words (same colours as StatusPill). */
export function StagePill({ status }: { status: string }) {
  return <span className={`pill pill-${TONE[status] ?? "muted"}`}>{STAGE_LABEL[status] ?? status}</span>;
}
const num = (v: string | null, dp = 2) => (v === null ? "" : String(Number(v).toFixed(dp)).replace(/\.?0+$/, "") || "0");
const pct = (v: string | null) => (v === null ? "—" : `${num(v)}%`);
const MAX_FILE = 5 * 1024 * 1024;

/** The order of the steps, with the current one marked: self-evaluation (when asked) -> HR -> manager -> HR -> final. */
function Steps({ sc }: { sc: ScorecardFull }) {
  const steps = [
    ...(sc.selfEvalRequired && !sc.selfEvalWaived ? [{ key: "self_evaluation", label: "Self-evaluation" }] : []),
    { key: "hr_screening", label: "HR check" }, { key: "manager_evaluation", label: "Manager" }, { key: "hr_review", label: "HR review" }, { key: "finalized", label: "Final" },
  ];
  const order = ["draft", "goals_submitted", "goals_approved", ...steps.map((s) => s.key)];
  const at = order.indexOf(sc.status);
  return (
    <ol className="kpi-steps" aria-label="Evaluation steps">
      {steps.map((s) => {
        const i = order.indexOf(s.key);
        const state = sc.status === "withdrawn" ? "todo" : i < at ? "done" : i === at ? "now" : "todo";
        return (
          <li key={s.key} className={`kpi-step kpi-step-${state}`} aria-current={state === "now" ? "step" : undefined}>
            {s.label}
            {state === "done" ? <span className="sr-only"> (done)</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Attach a file: an icon button with a tooltip that opens the file picker (the picker itself stays hidden). */
function AttachIcon({ label, onPick }: { label: string; onPick: (f: File | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconAction icon="file-add" label={label} tip="Attach evidence" onClick={() => ref.current?.click()} />
      <input ref={ref} type="file" accept={ACCEPT} hidden aria-label={label} onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ""; }} />
    </>
  );
}

/** Adding or editing one KPI while setting goals: from the library or written by the person. */
function KpiDialog({ sc, item, onClose, onSaved }: { sc: ScorecardFull; item: KpiItem | null; onClose: () => void; onSaved: (s: ScorecardFull, msg: string) => void }) {
  const lib = useLoad(() => request<{ items: LibraryKpi[] }>("GET", "/v1/performance/kpis"), []);
  const [kpiId, setKpiId] = useState(item?.kpiId ?? "");
  const [f, setF] = useState({
    title: item?.title ?? "", description: item?.description ?? "", howMeasured: item?.howMeasured ?? "", measureType: item?.measureType ?? "percent",
    unit: item?.unit ?? "", weight: item ? num(item.weight) : "", target: item?.target ? num(item.target, 4) : "", targetDate: item?.targetDate ?? "",
  });
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const act = useAction();
  const fromLib = lib.data?.items.find((k) => k.id === kpiId) ?? null;
  const type = fromLib?.measureType ?? f.measureType;
  const needsTarget = ["higher_better", "lower_better", "system"].includes(type);
  const others = sc.items.filter((i) => i.id !== item?.id).reduce((a, i) => a + Number(i.weight), 0);
  const after = others + (Number(f.weight) || 0);
  async function save() {
    const body = {
      ...(kpiId ? { kpiId } : { kpiId: null, measureType: f.measureType }),
      title: f.title.trim() || undefined, description: f.description.trim() || null, howMeasured: f.howMeasured.trim() || null, unit: f.unit.trim() || null,
      weight: f.weight.trim(), target: needsTarget || f.target.trim() ? f.target.trim() || null : null, targetDate: f.targetDate || null,
    };
    const r = await act.run(async () => {
      let s = item ? await request<ScorecardFull>("PUT", `/v1/performance/items/${item.id}`, body) : await request<ScorecardFull>("POST", `/v1/performance/scorecards/${sc.id}/items`, body);
      if (file) {
        const id = item?.id ?? s.items.find((i) => !sc.items.some((o) => o.id === i.id))!.id;
        s = await request<ScorecardFull>("POST", `/v1/performance/items/${id}/files`, { filename: file.name, contentType: file.type, contentBase64: await readBase64(file) });
      }
      return s;
    });
    if (r) onSaved(r, item ? "KPI saved." : "KPI added.");
  }
  return (
    <Dialog title={item ? "Edit KPI" : "Add a KPI"} onClose={onClose}>
      <Form label={item ? "Edit KPI" : "Add a KPI"} onSubmit={save}>
        <SelectField label="From the company's list (optional)" value={kpiId} onChange={(v) => { setKpiId(v); const k = lib.data?.items.find((x) => x.id === v); if (k) setF({ ...f, title: k.name, description: k.description ?? "", howMeasured: k.howMeasured ?? "", measureType: k.measureType, unit: k.unit ?? "" }); }}
          options={(lib.data?.items ?? []).map((k) => ({ value: k.id, label: `${k.name} (${k.code})` }))} empty="Write my own KPI" />
        <TextField label="KPI" value={f.title} onChange={(v) => setF({ ...f, title: v })} required maxLength={160} hint="What you will achieve, e.g. “Close 120 sales”" />
        <Field label="Details (optional)">{(p) => <textarea {...p} rows={3} maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
        <TextField label="How it is measured (optional)" value={f.howMeasured} onChange={(v) => setF({ ...f, howMeasured: v })} maxLength={1000} hint="e.g. the monthly sales report" />
        {fromLib ? <p className="hint">Type: {MEASURE_LABEL[fromLib.measureType]}</p> : (
          <SelectField label="How it is scored" value={f.measureType} onChange={(v) => setF({ ...f, measureType: v })}
            options={["percent", "higher_better", "lower_better", "binary", "scale"].map((v) => ({ value: v, label: MEASURE_LABEL[v]! }))} />
        )}
        <div className="row kpi-row">
          <TextField label="Weight (%)" value={f.weight} onChange={(v) => setF({ ...f, weight: v })} required inputMode="decimal" hint={`All KPIs together: ${num(String(after))}% of 100%`} />
          {needsTarget || type === "percent" ? <TextField label={type === "percent" ? "Target % (optional)" : "Target"} value={f.target} onChange={(v) => setF({ ...f, target: v })} required={needsTarget} inputMode="decimal" /> : null}
          {!fromLib ? <TextField label="Unit (optional)" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} maxLength={20} hint="e.g. units, %, days" /> : null}
          <TextField label="Target date (optional)" type="date" value={f.targetDate} onChange={(v) => setF({ ...f, targetDate: v })} />
        </div>
        <Field label="Attach a file (optional)" hint="PDF, PNG, JPEG or Word, up to 5 MB." error={fileError}>
          {(p) => <input {...p} type="file" accept={ACCEPT} onChange={(e) => { const x = e.target.files?.[0] ?? null; setFileError(x && x.size > MAX_FILE ? `"${x.name}" is ${fileSize(x.size)}; the limit is 5 MB.` : null); setFile(x && x.size <= MAX_FILE ? x : null); }} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.weight.trim() || (!kpiId && !f.title.trim())}>{act.busy ? "Saving…" : item ? "Save KPI" : "Add KPI"}</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </Form>
    </Dialog>
  );
}

/** A reason before sending something back or reopening: it is shown to the person who gets it. */
function ReasonDialog({ title, label, confirm, onClose, onDone }: { title: string; label: string; confirm: string; onClose: () => void; onDone: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <Form label={title} onSubmit={async () => { const r = await act.run(() => onDone(reason.trim())); if (r !== undefined) onClose(); }}>
        <Field label={label}>{(p) => <textarea {...p} rows={3} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !reason.trim()}>{confirm}</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </Form>
    </Dialog>
  );
}

type Draft = Record<string, { actual?: string; selfScore?: string; selfComment?: string; managerScore?: string; managerComment?: string; overrideReason?: string }>;

/**
 * One scorecard, for whoever is looking: the employee, their manager, or HR. Every button comes from what the server says is allowed now.
 */
export function ScorecardPanel({ id, hr = false, onChanged }: { id: string; hr?: boolean; onChanged?: () => void }) {
  const load = useLoad(() => request<ScorecardFull>("GET", `/v1/performance/scorecards/${id}`), [id]);
  const [sc, setSc] = useState<ScorecardFull | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [overall, setOverall] = useState("");
  const [editing, setEditing] = useState<KpiItem | "new" | null>(null);
  const [ask, setAsk] = useState<null | "revise" | "returnEmp" | "returnMgr" | "waive" | "withdraw" | "reopen">(null);
  const [ackComment, setAckComment] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const act = useAction();
  useEffect(() => { if (load.data) setSc(load.data); }, [load.data]);
  useEffect(() => { setDraft({}); setOverall(sc?.managerComment ?? ""); }, [sc?.id, sc?.status]);
  if (!sc) return load.loading ? <Loading what="the scorecard" /> : <ErrorNote error={load.error} />;

  const updated = (s: ScorecardFull, m: string) => { setSc(s); setMsg(m); onChanged?.(); };
  const go = async (fn: () => Promise<ScorecardFull>, m: string) => { const r = await act.run(fn); if (r) updated(r, m); return r; };
  const post = (path: string, body?: unknown) => request<ScorecardFull>("POST", `/v1/performance/scorecards/${sc.id}${path}`, body ?? {});
  const set = (itemId: string, k: keyof Draft[string], v: string) => setDraft((d) => ({ ...d, [itemId]: { ...d[itemId], [k]: v } }));
  const val = (i: KpiItem, k: keyof Draft[string], from: string | null) => draft[i.id]?.[k] ?? (from === null ? "" : k.endsWith("Score") || k === "actual" ? num(from, 4) : from);
  const selfMode = sc.can.selfEvaluate;
  const mgrMode = sc.can.managerEvaluate;
  const goalMode = sc.can.editGoals;
  const finalized = sc.status === "finalized";
  const weightOk = sc.weightTotal === "100.00";

  async function saveSelf(submit: boolean) {
    const items = sc!.items.map((i) => ({
      itemId: i.id,
      ...(["system", "scale"].includes(i.measureType) || draft[i.id]?.actual === undefined ? {} : { actual: draft[i.id]!.actual!.trim() || null }),
      ...(draft[i.id]?.selfScore !== undefined ? { selfScore: draft[i.id]!.selfScore!.trim() || null } : {}),
      ...(draft[i.id]?.selfComment !== undefined ? { selfComment: draft[i.id]!.selfComment! } : {}),
    }));
    const r = await go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc!.id}/self`, { items }), "Saved.");
    if (r && submit) await go(() => post("/self/submit"), "Your self-evaluation was sent to HR.");
  }
  async function saveManager(submit: boolean) {
    const items = sc!.items.map((i) => {
      const d = draft[i.id] ?? {};
      return {
        itemId: i.id,
        ...(d.managerScore !== undefined ? { managerScore: d.managerScore.trim() || null } : {}),
        ...(d.managerComment !== undefined ? { managerComment: d.managerComment } : {}),
        ...(d.actual !== undefined && d.actual.trim() !== "" && d.actual.trim() !== num(i.actual, 4) ? { actual: d.actual.trim(), overrideReason: d.overrideReason?.trim() || null } : {}),
      };
    });
    const r = await go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc!.id}/manager`, { items, overallComment: overall }), "Saved.");
    if (r && submit) await go(() => post("/manager/submit"), "Your evaluation was sent to HR.");
  }
  async function attachEvidence(item: KpiItem, f: File | undefined) {
    setFileErr(null);
    if (!f) return;
    if (f.size > MAX_FILE) return setFileErr(`"${f.name}" is ${fileSize(f.size)}. Each file can be at most 5 MB.`);
    await go(async () => request<ScorecardFull>("POST", `/v1/performance/items/${item.id}/files`, { filename: f.name, contentType: f.type, contentBase64: await readBase64(f) }), `${f.name} attached.`);
  }

  const showSelf = selfMode || sc.items.some((i) => i.selfScore !== null || i.selfComment !== null);
  const showMgr = mgrMode || sc.items.some((i) => i.managerScore !== null);
  return (
    <div className="kpi-panel">
      <div className="kpi-head">
        <div>
          <h2 className="kpi-title">{sc.employeeName} <span className="muted">· {sc.cycleName}</span></h2>
          <p className="muted kpi-sub">
            {fmtDate(sc.periodStart)} to {fmtDate(sc.periodEnd)}
            {sc.position ? ` · ${sc.position}` : ""}
            {sc.reviewerName ? ` · Evaluated by ${sc.reviewerName}` : ""}
            {sc.selfEvalRequired ? (sc.selfEvalWaived ? " · Self-evaluation waived" : " · Self-evaluation asked") : " · No self-evaluation"}
          </p>
        </div>
        <StagePill status={sc.status} />
      </div>
      {["draft", "goals_submitted"].includes(sc.status) ? null : <Steps sc={sc} />}
      {sc.returnedReason && !finalized ? <p className="note note-warn" role="note">Sent back: {sc.returnedReason}</p> : null}
      {sc.selfEvalWaiveReason ? <p className="muted">Self-evaluation waived: {sc.selfEvalWaiveReason}</p> : null}
      {sc.withdrawnReason ? <p className="muted">Withdrawn: {sc.withdrawnReason}</p> : null}
      {finalized ? (
        <div className="kpi-result" role="group" aria-label="Final result">
          <span className="kpi-result-score">{num(sc.overallScore, 2)}</span>
          <span><strong>{sc.ratingLabel}</strong><br /><span className="muted">on a scale of {num(sc.scale.min)} to {num(sc.scale.max)}</span></span>
        </div>
      ) : sc.previewScore ? <p className="muted">Score so far from the manager's ratings: {num(sc.previewScore, 2)} ({sc.previewLabel})</p> : null}
      <Status message={msg} />
      <ErrorNote error={act.error} />
      <ErrorNote error={fileErr} />

      <div className="kpi-bar">
        <span className="kpi-bar-left">
          <span className={`badge ${weightOk ? "badge-info" : "badge-warn"}`}>Weights: {num(sc.weightTotal)}% of 100%</span>
          {/* how scoring works, behind an "i" instead of a sentence under the table */}
          <InfoTip label="About the scores">
            <p>Scores go from {num(sc.scale.min)} to {num(sc.scale.max)}{sc.scale.bands.length ? `: ${sc.scale.bands.map((b) => `${num(b.minScore)} ${b.label}`).join(", ")}` : ""}.</p>
            <p>The grey number in an empty score box is a suggestion from the % achieved. The manager's scores, weighted, make the final result.</p>
          </InfoTip>
        </span>
        {goalMode ? <AddButton label="Add KPI" onClick={() => setEditing("new")} /> : null}
      </div>
      <DataTable caption={`KPIs of ${sc.employeeName}`} filter={false}>
        <thead>
          <tr>
            <th scope="col">KPI</th>
            <th scope="col">Weight</th>
            <th scope="col">Target</th>
            <th scope="col">Actual</th>
            <th scope="col">Achieved</th>
            {showSelf ? <th scope="col">Own score</th> : null}
            {showMgr ? <th scope="col">Manager's score</th> : null}
            {goalMode ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {sc.items.length === 0 ? (
            <tr><td colSpan={8}>No KPIs yet.{goalMode ? " Add your KPIs with the + button." : ""}</td></tr>
          ) : sc.items.map((i) => (
            <tr key={i.id}>
              <th scope="row" className="kpi-cell-title">
                <span>{i.title}</span>
                <span className="muted kpi-meta">{MEASURE_LABEL[i.measureType]}{i.unit && i.measureType !== "percent" ? ` · ${i.unit}` : ""}{i.targetDate ? ` · by ${fmtDate(i.targetDate)}` : ""}</span>
                {i.description ? <span className="kpi-desc">{i.description}</span> : null}
                {i.howMeasured ? <span className="muted kpi-meta">Measured by: {i.howMeasured}</span> : null}
                {i.files.length || selfMode || mgrMode ? (
                  <span className="kpi-files">
                    {i.files.map((f) => (
                      <button key={f.id} type="button" className="kpi-chip" onClick={() => void act.run(() => download(`/v1/performance/files/${f.id}`, f.fileName))} aria-label={`Download ${f.fileName}`} title={f.fileName}>
                        <Icon name="download" />
                        <span>{f.fileName}</span>
                      </button>
                    ))}
                    {selfMode || mgrMode ? <AttachIcon label={`Attach evidence to ${i.title}`} onPick={(f) => void attachEvidence(i, f)} /> : null}
                  </span>
                ) : null}
              </th>
              <td>{num(i.weight)}%</td>
              <td>{i.target === null ? "—" : i.measureType === "percent" ? `${num(i.target)}%` : `${num(i.target, 4)}${i.unit ? ` ${i.unit}` : ""}`}</td>
              <td>
                {selfMode && !["system", "scale"].includes(i.measureType) ? (
                  <input aria-label={i.measureType === "percent" ? `% accomplished for ${i.title}` : i.measureType === "binary" ? `Done for ${i.title} (1 yes, 0 no)` : `Actual for ${i.title}`}
                    className="kpi-num" inputMode="decimal" value={val(i, "actual", i.actual)} onChange={(e) => set(i.id, "actual", e.target.value)} />
                ) : mgrMode && i.measureType !== "scale" ? (
                  <span className="kpi-stack">
                    <input aria-label={`Actual for ${i.title}`} className="kpi-num" inputMode="decimal" value={val(i, "actual", i.actual)} onChange={(e) => set(i.id, "actual", e.target.value)} />
                    {draft[i.id]?.actual !== undefined && draft[i.id]!.actual!.trim() !== num(i.actual, 4) ? (
                      <input aria-label={`Reason for changing the actual of ${i.title}`} placeholder="Reason for the change" value={draft[i.id]?.overrideReason ?? ""} onChange={(e) => set(i.id, "overrideReason", e.target.value)} />
                    ) : null}
                  </span>
                ) : i.actual === null ? "—" : (
                  <>
                    {i.measureType === "percent" ? `${num(i.actual)}%` : i.measureType === "binary" ? (Number(i.actual) >= 1 ? "Done" : "Not done") : num(i.actual, 4)}
                    {i.actualSource === "system" ? <span className="muted kpi-meta">from attendance</span> : i.actualSource === "override" ? <span className="muted kpi-meta">changed by the manager{i.overrideReason ? `: ${i.overrideReason}` : ""}</span> : null}
                  </>
                )}
              </td>
              <td>{pct(i.achievementPct)}</td>
              {showSelf ? (
                <td>
                  {selfMode ? (
                    <span className="kpi-stack">
                      <input aria-label={`Your score for ${i.title}`} className="kpi-num" inputMode="decimal" placeholder={i.suggestedScore ? num(i.suggestedScore) : `${num(sc.scale.min)}–${num(sc.scale.max)}`} value={val(i, "selfScore", i.selfScore)} onChange={(e) => set(i.id, "selfScore", e.target.value)} />
                      <input aria-label={`Your comment on ${i.title}`} placeholder="Comment" value={val(i, "selfComment", i.selfComment)} onChange={(e) => set(i.id, "selfComment", e.target.value)} />
                    </span>
                  ) : (
                    <>{i.selfScore === null ? "—" : num(i.selfScore)}{i.selfComment ? <span className="kpi-meta">{i.selfComment}</span> : null}</>
                  )}
                </td>
              ) : null}
              {showMgr ? (
                <td>
                  {mgrMode ? (
                    <span className="kpi-stack">
                      <input aria-label={`Score for ${i.title}`} className="kpi-num" inputMode="decimal" placeholder={i.suggestedScore ? num(i.suggestedScore) : `${num(sc.scale.min)}–${num(sc.scale.max)}`} value={val(i, "managerScore", i.managerScore)} onChange={(e) => set(i.id, "managerScore", e.target.value)} />
                      <input aria-label={`Comment on ${i.title}`} placeholder="Comment" value={val(i, "managerComment", i.managerComment)} onChange={(e) => set(i.id, "managerComment", e.target.value)} />
                    </span>
                  ) : (
                    <>{i.managerScore === null ? "—" : num(i.managerScore)}{i.managerComment ? <span className="kpi-meta">{i.managerComment}</span> : null}</>
                  )}
                </td>
              ) : null}
              {goalMode ? (
                <td>
                  <IconAction icon="edit" tip="Edit" label={`Edit ${i.title}`} onClick={() => setEditing(i)} />
                  <IconAction icon="trash" tip="Remove" danger label={`Remove ${i.title}`} onClick={() => void go(() => request<ScorecardFull>("POST", `/v1/performance/items/${i.id}/remove`), "KPI removed.")} />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </DataTable>
      {mgrMode ? <Field label="Overall comment (optional)">{(p) => <textarea {...p} rows={2} maxLength={2000} value={overall} onChange={(e) => setOverall(e.target.value)} />}</Field> : sc.managerComment ? <p><strong>Manager's comment:</strong> {sc.managerComment}</p> : null}
      {sc.employeeComment ? <p><strong>Employee's comment:</strong> {sc.employeeComment}</p> : null}

      <div className="row kpi-actions">
        {sc.can.submitGoals ? <button type="button" className="primary" disabled={act.busy || !weightOk || sc.items.length === 0} onClick={() => void go(() => post("/submit-goals"), "Your goals were sent for approval.")}>Send goals for approval</button> : null}
        {sc.can.submitGoals && !weightOk && sc.items.length > 0 ? <span className="hint">The weights must add up to exactly 100%.</span> : null}
        {sc.can.reviseGoals ? <button type="button" onClick={() => setAsk("revise")}>Revise goals</button> : null}
        {selfMode ? <><button type="button" onClick={() => void saveSelf(false)} disabled={act.busy}>Save draft</button><button type="button" className="primary" onClick={() => void saveSelf(true)} disabled={act.busy}>Submit to HR</button></> : null}
        {mgrMode ? <><button type="button" onClick={() => void saveManager(false)} disabled={act.busy}>Save draft</button><button type="button" className="primary" onClick={() => void saveManager(true)} disabled={act.busy}>Submit to HR</button></> : null}
        {hr && sc.can.screen ? <><button type="button" className="primary" disabled={act.busy} onClick={() => void act.run(async () => { await request("POST", "/v1/performance/send-to-manager", { ids: [sc.id] }); const s = await request<ScorecardFull>("GET", `/v1/performance/scorecards/${sc.id}`); updated(s, "Sent to the manager."); })}>Send to manager</button>
          {sc.selfEvalRequired && !sc.selfEvalWaived ? <button type="button" onClick={() => setAsk("returnEmp")}>Return to employee</button> : null}</> : null}
        {hr && sc.status === "self_evaluation" ? <button type="button" onClick={() => setAsk("waive")}>Waive self-evaluation</button> : null}
        {hr && ["draft", "goals_submitted", "goals_approved"].includes(sc.status) ? (
          <button type="button" onClick={() => void go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc.id}/self-eval-setting`, { required: !sc.selfEvalRequired }), sc.selfEvalRequired ? "No self-evaluation for this person." : "This person will self-evaluate.")}>
            {sc.selfEvalRequired ? "Skip self-evaluation" : "Ask for a self-evaluation"}
          </button>
        ) : null}
        {hr && sc.can.review ? <><button type="button" className="primary" disabled={act.busy} onClick={() => void act.run(async () => { await request("POST", "/v1/performance/finalize", { ids: [sc.id] }); const s = await request<ScorecardFull>("GET", `/v1/performance/scorecards/${sc.id}`); updated(s, "Finalized and locked."); })}>Finalize</button>
          <button type="button" onClick={() => setAsk("returnMgr")}>Return to manager</button></> : null}
        {hr && sc.can.reopen ? <button type="button" onClick={() => setAsk("reopen")}>Ask to reopen</button> : null}
        {/* the destructive action apart from the rest, as an outline (not a second solid button beside the main one) */}
        {hr && sc.can.withdraw ? <button type="button" className="kpi-danger" onClick={() => setAsk("withdraw")}>Withdraw</button> : null}
      </div>
      {sc.reopen?.status === "pending" ? <p className="muted">A request to reopen is waiting for approval: {sc.reopen.reason}</p> : null}

      {sc.can.acknowledge ? (
        <section className="kpi-ack" aria-labelledby={`ack-${sc.id}`}>
          <h3 id={`ack-${sc.id}`}>Acknowledge your result</h3>
          <Field label="Comment (optional)" hint="Acknowledging means you have seen the result, not that you agree with all of it.">{(p) => <textarea {...p} rows={2} maxLength={2000} value={ackComment} onChange={(e) => setAckComment(e.target.value)} />}</Field>
          <button type="button" className="primary" disabled={act.busy} onClick={() => void go(() => post("/acknowledge", { comment: ackComment.trim() || null }), "Thank you, acknowledged.")}>Acknowledge</button>
        </section>
      ) : sc.acknowledgedAt ? <p className="muted">Acknowledged on {fmtDate(sc.acknowledgedAt.slice(0, 10))}.</p> : null}

      {sc.checkIns.length || sc.can.checkIn ? (
        <section className="kpi-checkins" aria-labelledby={`ci-${sc.id}`}>
          <h3 id={`ci-${sc.id}`}>Check-ins</h3>
          {sc.checkIns.length ? <ul>{sc.checkIns.map((c) => <li key={c.id}><strong>{c.authorName}</strong> <span className="muted">{fmtDate(c.at.slice(0, 10))}</span><br />{c.note}</li>)}</ul> : null}
          {sc.can.checkIn ? (
            <Form label="Add a check-in note" onSubmit={async () => { const r = await go(() => post("/check-ins", { note: note.trim() }), "Note added."); if (r) setNote(""); }}>
              {/* one line until something is typed (it grows then), instead of a big empty box */}
              <div className="kpi-note">
                <label htmlFor={`note-${sc.id}`} className="sr-only">Add a note</label>
                <textarea id={`note-${sc.id}`} rows={note ? 3 : 1} maxLength={2000} placeholder="Add a note…" value={note} onChange={(e) => setNote(e.target.value)} />
                <button type="submit" disabled={act.busy || !note.trim()}>Add note</button>
              </div>
            </Form>
          ) : null}
        </section>
      ) : null}

      {editing ? <KpiDialog sc={sc} item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(s, m) => { setEditing(null); updated(s, m); }} /> : null}
      {ask === "revise" ? <ReasonDialog title="Revise approved goals" label="Why change the goals?" confirm="Revise goals" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/revise-goals", { reason: r }), "The goals are a draft again; send them for approval when done.")} /> : null}
      {ask === "returnEmp" ? <ReasonDialog title="Return to the employee" label="What should they change?" confirm="Return to employee" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/return-to-employee", { reason: r }), "Sent back to the employee.")} /> : null}
      {ask === "returnMgr" ? <ReasonDialog title="Return to the manager" label="What should they change?" confirm="Return to manager" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/return-to-manager", { reason: r }), "Sent back to the manager.")} /> : null}
      {ask === "waive" ? <ReasonDialog title="Waive the self-evaluation" label="Reason" confirm="Waive" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/waive-self", { reason: r }), "Self-evaluation waived; it is now with HR.")} /> : null}
      {ask === "withdraw" ? <ReasonDialog title="Withdraw this scorecard" label="Reason" confirm="Withdraw" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/withdraw", { reason: r }), "Withdrawn.")} /> : null}
      {ask === "reopen" ? <ReasonDialog title="Ask to reopen" label="Why reopen this final scorecard?" confirm="Ask to reopen" onClose={() => setAsk(null)} onDone={(r) => go(() => post("/reopen", { reason: r }), "Your request to reopen was sent for approval.")} /> : null}
    </div>
  );
}

/** A list of scorecards to choose from (newest cycle first), with the chosen one open below. */
function ScorecardChooser({ items, chosen, onChoose, showPerson }: { items: Scorecard[]; chosen: string | null; onChoose: (id: string) => void; showPerson: boolean }) {
  return (
    <DataTable caption={showPerson ? "Scorecards of your team" : "All your scorecards"}>
      <thead>
        <tr>
          {showPerson ? <th scope="col">Employee</th> : null}
          <th scope="col">Review</th>
          <th scope="col">Where it is</th>
          <th scope="col">Result</th>
          <th scope="col"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {items.map((s) => (
          <tr key={s.id} aria-selected={s.id === chosen}>
            {showPerson ? <th scope="row">{s.employeeName}</th> : null}
            {showPerson ? <td>{s.cycleName}</td> : <th scope="row">{s.cycleName}</th>}
            <td><StagePill status={s.status} /></td>
            <td>{s.ratingLabel ? `${num(s.overallScore, 2)} · ${s.ratingLabel}` : "—"}</td>
            <td><button type="button" className="small" onClick={() => onChoose(s.id)} aria-label={`Open ${showPerson ? `${s.employeeName}'s` : "the"} ${s.cycleName} scorecard`}>Open</button></td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

/** My KPIs: the employee's own scorecards (goal setting, self-evaluation, result). */
export function MyKpiPage({ me }: { me: Me }) {
  const list = useLoad(() => request<{ items: Scorecard[] }>("GET", "/v1/performance/scorecards?view=mine"), []);
  const [chosen, setChosen] = useState<string | null>(null);
  const items = list.data?.items ?? [];
  const open = chosen ?? items.find((s) => !["finalized", "withdrawn"].includes(s.status))?.id ?? items[0]?.id ?? null;
  return (
    <>
      <PageHeading info={<p>Enter your KPIs for each review: what you will achieve, how it is measured, the target and its weight (all together 100%). Your manager approves them. When the review closes, HR may ask you for a self-evaluation: the result or % you reached, your own score and a comment. It then goes to HR, your manager, and HR again before it is final.</p>}>My KPIs</PageHeading>
      {list.loading ? <Loading what="your scorecards" /> : <ErrorNote error={list.error} />}
      {list.data && items.length === 0 ? <section className="card"><p className="muted">You have no KPI scorecard yet. HR opens one for you when a review starts{me.employee ? "" : " (your login is not linked to an employee record)"}.</p></section> : null}
      {items.length > 1 ? <section className="card" aria-label="Your scorecards"><ScorecardChooser items={items} chosen={open} onChoose={setChosen} showPerson={false} /></section> : null}
      {open ? <section className="card"><ScorecardPanel id={open} onChanged={list.reload} /></section> : null}
    </>
  );
}

/** Team KPIs: the scorecards of the people the manager evaluates or who report to them. */
export function TeamKpiPage({ initial }: { initial?: string | null }) {
  const list = useLoad(() => request<{ items: Scorecard[] }>("GET", "/v1/performance/scorecards?view=team"), []);
  const [chosen, setChosen] = useState<string | null>(initial ?? null);
  // a link to another scorecard (a notice) while this page is open opens that one
  useEffect(() => { if (initial) setChosen(initial); }, [initial]);
  const items = list.data?.items ?? [];
  const waiting = items.filter((s) => s.status === "manager_evaluation").length;
  return (
    <>
      <PageHeading info={<p>Approve your team's goals in Approvals. When HR sends you a scorecard, give each KPI a score and a comment and submit it: it goes back to HR. You can also add check-in notes during the period.</p>}>Team KPIs</PageHeading>
      {list.loading ? <Loading what="your team's scorecards" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <section className="card" aria-labelledby="team-kpi-h">
          <h2 id="team-kpi-h">{waiting ? `${waiting} waiting for your evaluation` : "Your team"}</h2>
          {items.length === 0 ? <p className="muted">No scorecards for your team yet.</p> : <ScorecardChooser items={items} chosen={chosen} onChoose={setChosen} showPerson />}
        </section>
      ) : null}
      {chosen ? <section className="card"><ScorecardPanel id={chosen} onChanged={list.reload} /></section> : null}
    </>
  );
}
