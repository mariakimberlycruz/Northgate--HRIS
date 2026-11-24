import * as DocumentPicker from "expo-document-picker";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { download, readPicked, request } from "../lib/api";
import { fmtDate } from "../lib/format";
import { actualLabel, managerPayload, MEASURE_LABEL, selfPayload, short, STAGE_LABEL, STAGE_TONE, steps, typesActual, weightsMake100, weightsText, type Draft, type KpiItem, type ScorecardFull } from "../lib/kpi";
import { AddButton, Badge, Body, Button, Card, ErrorNote, Facts, FormSheet, IconButton, Item, List, LoadState, Note, RowWrap, SelectField, T, TextField, useAction, useLoad } from "../ui/kit";

// KPI scorecards on the phone (D304-D312), like the website: the employee enters their own KPIs (what, how measured, type, target,
// weight %, target date), sends them for approval, self-evaluates when HR asks (actual or % accomplished, own score, comment, evidence),
// and acknowledges the result; a manager scores the scorecards HR sends them. HR's queue and setup stay on the website.

interface Summary { id: string; cycleName: string; employeeName: string; status: string; overallScore: string | null; ratingLabel: string | null }
interface LibraryKpi { id: string; code: string; name: string; measureType: string; unit: string | null; description: string | null; howMeasured: string | null }
const TYPES = ["application/pdf", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
const MAX_FILE = 5 * 1024 * 1024;

function KpiSheet({ sc, item, onClose, onSaved }: { sc: ScorecardFull; item: KpiItem | null; onClose: () => void; onSaved: (s: ScorecardFull) => void }) {
  const lib = useLoad(() => request<{ items: LibraryKpi[] }>("GET", "/v1/performance/kpis"), []);
  const [kpiId, setKpiId] = useState(item?.kpiId ?? "");
  const [f, setF] = useState({ title: item?.title ?? "", description: item?.description ?? "", howMeasured: item?.howMeasured ?? "", measureType: item?.measureType ?? "percent", unit: item?.unit ?? "", weight: item ? short(item.weight) : "", target: item?.target ? short(item.target) : "", targetDate: item?.targetDate ?? "" });
  const act = useAction();
  const fromLib = lib.data?.items.find((k) => k.id === kpiId) ?? null;
  const type = fromLib?.measureType ?? f.measureType;
  const needsTarget = ["higher_better", "lower_better", "system"].includes(type);
  const total = weightsText([...sc.items.filter((i) => i.id !== item?.id).map((i) => i.weight), f.weight]);
  async function save() {
    const body = { ...(kpiId ? { kpiId } : { kpiId: null, measureType: f.measureType }), title: f.title.trim() || undefined, description: f.description.trim() || null, howMeasured: f.howMeasured.trim() || null,
      unit: f.unit.trim() || null, weight: f.weight.trim(), target: f.target.trim() || null, targetDate: f.targetDate || null };
    const r = await act.run(() => (item ? request<ScorecardFull>("PUT", `/v1/performance/items/${item.id}`, body) : request<ScorecardFull>("POST", `/v1/performance/scorecards/${sc.id}/items`, body)));
    if (r) onSaved(r);
  }
  return (
    <FormSheet title={item ? "Edit KPI" : "Add a KPI"} submit={item ? "Save KPI" : "Add KPI"} onSubmit={() => void save()} onClose={onClose} busy={act.busy} error={act.error} disabled={!f.weight.trim() || (!kpiId && !f.title.trim()) || (needsTarget && !f.target.trim())}>
      <SelectField label="From the company's list (optional)" value={kpiId} empty="Write my own KPI" options={(lib.data?.items ?? []).map((k) => ({ value: k.id, label: `${k.name} (${k.code})` }))}
        onChange={(v) => { setKpiId(v); const k = lib.data?.items.find((x) => x.id === v); if (k) setF({ ...f, title: k.name, measureType: k.measureType, unit: k.unit ?? "", description: k.description ?? "", howMeasured: k.howMeasured ?? "" }); }} />
      <TextField label="KPI" value={f.title} onChange={(v) => setF({ ...f, title: v })} maxLength={160} hint="What you will achieve" />
      <TextField label="Details (optional)" value={f.description} onChange={(v) => setF({ ...f, description: v })} multiline maxLength={2000} />
      <TextField label="How it is measured (optional)" value={f.howMeasured} onChange={(v) => setF({ ...f, howMeasured: v })} maxLength={1000} />
      {fromLib ? <T v="small">Type: {MEASURE_LABEL[fromLib.measureType]}</T> : (
        <SelectField label="How it is scored" value={f.measureType} onChange={(v) => setF({ ...f, measureType: v })} options={["percent", "higher_better", "lower_better", "binary", "scale"].map((v) => ({ value: v, label: MEASURE_LABEL[v]! }))} />
      )}
      <TextField label="Weight (%)" value={f.weight} onChange={(v) => setF({ ...f, weight: v })} keyboard="decimal-pad" hint={`All KPIs together: ${total} of 100%`} />
      {needsTarget || type === "percent" ? <TextField label={type === "percent" ? "Target % (optional)" : "Target"} value={f.target} onChange={(v) => setF({ ...f, target: v })} keyboard="decimal-pad" /> : null}
      {!fromLib ? <TextField label="Unit (optional)" value={f.unit} onChange={(v) => setF({ ...f, unit: v })} maxLength={20} /> : null}
      <TextField label="Target date (optional)" value={f.targetDate} onChange={(v) => setF({ ...f, targetDate: v })} placeholder="2030-12-31" autoCapitalize="none" />
    </FormSheet>
  );
}

function Reason({ title, submit, onClose, onDone }: { title: string; submit: string; onClose: () => void; onDone: (r: string) => Promise<unknown> }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <FormSheet title={title} submit={submit} onClose={onClose} busy={act.busy} error={act.error} disabled={!reason.trim()} onSubmit={() => void act.run(async () => { await onDone(reason.trim()); onClose(); })}>
      <TextField label="Reason" value={reason} onChange={setReason} multiline maxLength={500} />
    </FormSheet>
  );
}

/** One scorecard on the phone, with what this person may do now. */
export function KpiCard({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const load = useLoad(() => request<ScorecardFull>("GET", `/v1/performance/scorecards/${id}`), [id]);
  const [sc, setSc] = useState<ScorecardFull | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [overall, setOverall] = useState("");
  const [ack, setAck] = useState("");
  const [sheet, setSheet] = useState<KpiItem | "new" | "revise" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const act = useAction();
  useEffect(() => { if (load.data) setSc(load.data); }, [load.data]);
  useEffect(() => { setDraft({}); setOverall(sc?.managerComment ?? ""); }, [sc?.id, sc?.status]);
  if (!sc) return <LoadState l={load} what="the scorecard" />;
  const done = (s: ScorecardFull, m: string) => { setSc(s); setMsg(m); onChanged?.(); };
  const go = async (fn: () => Promise<ScorecardFull>, m: string) => { const r = await act.run(fn); if (r) done(r, m); return r; };
  const post = (path: string, body?: unknown) => request<ScorecardFull>("POST", `/v1/performance/scorecards/${sc.id}${path}`, body ?? {});
  const set = (i: string, k: keyof Draft[string], v: string) => setDraft((d) => ({ ...d, [i]: { ...d[i], [k]: v } }));
  const val = (i: KpiItem, k: keyof Draft[string], from: string | null) => draft[i.id]?.[k] ?? (k.endsWith("Comment") ? (from ?? "") : short(from));
  const range = `${short(sc.scale.min)} to ${short(sc.scale.max)}`;
  async function evidence(i: KpiItem) {
    setFileErr(null);
    const res = await DocumentPicker.getDocumentAsync({ type: TYPES, copyToCacheDirectory: true });
    const a = !res.canceled ? res.assets[0] : undefined;
    if (!a) return;
    if ((a.size ?? 0) > MAX_FILE) return setFileErr(`"${a.name}" is larger than 5 MB.`);
    await go(async () => request<ScorecardFull>("POST", `/v1/performance/items/${i.id}/files`, { filename: a.name, contentType: a.mimeType ?? "application/octet-stream", contentBase64: await readPicked({ uri: a.uri, ...(a.file ? { file: a.file } : {}) }, "base64") }), `${a.name} attached.`);
  }
  return (
    <Card title={`${sc.employeeName} · ${sc.cycleName}`} right={<Badge text={STAGE_LABEL[sc.status] ?? sc.status} tone={STAGE_TONE[sc.status] ?? "muted"} />}>
      <T v="small">{fmtDate(sc.periodStart)} to {fmtDate(sc.periodEnd)}{sc.reviewerName ? ` · Evaluated by ${sc.reviewerName}` : ""}</T>
      {["draft", "goals_submitted"].includes(sc.status) ? null : (
        <RowWrap gap={6}>{steps(sc).map((s) => <Badge key={s.key} text={`${s.state === "done" ? "✓ " : ""}${s.label}`} tone={s.state === "now" ? "accent" : s.state === "done" ? "ok" : "muted"} />)}</RowWrap>
      )}
      {sc.returnedReason && sc.status !== "finalized" ? <Note tone="warn" message={`Sent back: ${sc.returnedReason}`} /> : null}
      {sc.status === "finalized" ? <Facts rows={[["Result", `${Number(sc.overallScore).toFixed(2)} · ${sc.ratingLabel}`], ["Scale", range]]} /> : null}
      <Note message={msg} />
      <ErrorNote error={act.error} />
      <ErrorNote error={fileErr} />
      <RowWrap>
        <Badge text={`Weights: ${weightsText(sc.items.map((i) => i.weight))} of 100%`} tone={weightsMake100(sc.items.map((i) => i.weight)) ? "info" : "warn"} />
        {sc.can.editGoals ? <AddButton label="Add KPI" onPress={() => setSheet("new")} /> : null}
      </RowWrap>
      <List>
        {sc.items.map((i) => (
          <Item key={i.id} title={i.title}
            sub={`${short(i.weight)}% · ${MEASURE_LABEL[i.measureType]}${i.target ? ` · target ${short(i.target)}${i.measureType === "percent" ? "%" : i.unit ? ` ${i.unit}` : ""}` : ""}${i.targetDate ? ` · by ${fmtDate(i.targetDate)}` : ""}`}
            lines={[i.description, i.howMeasured ? `Measured by: ${i.howMeasured}` : null,
              i.actual !== null ? `Actual: ${i.measureType === "percent" ? `${short(i.actual)}%` : short(i.actual)}${i.actualSource === "system" ? " (from attendance)" : ""}${i.achievementPct ? ` · achieved ${short(i.achievementPct)}%` : ""}` : null,
              i.selfScore !== null ? `Own score: ${short(i.selfScore)}${i.selfComment ? ` · ${i.selfComment}` : ""}` : null,
              i.managerScore !== null ? `Manager's score: ${short(i.managerScore)}${i.managerComment ? ` · ${i.managerComment}` : ""}` : null,
              i.files.length ? `Files: ${i.files.map((x) => x.fileName).join(", ")}` : null]}
            right={sc.can.editGoals ? (
              <RowWrap gap={4}>
                <IconButton icon="create-outline" label={`Edit ${i.title}`} onPress={() => setSheet(i)} />
                <IconButton icon="trash-outline" danger label={`Remove ${i.title}`} onPress={() => void go(() => request<ScorecardFull>("POST", `/v1/performance/items/${i.id}/remove`), "KPI removed.")} />
              </RowWrap>
            ) : i.files[0] ? <IconButton icon="download-outline" label={`Download ${i.files[0].fileName}`} onPress={() => void act.run(() => download(`/v1/performance/files/${i.files[0]!.id}`, i.files[0]!.fileName))} /> : null}
            extra={sc.can.selfEvaluate || sc.can.managerEvaluate ? (
              <View style={{ gap: 6, marginTop: 6 }}>
                {sc.can.selfEvaluate && typesActual(i.measureType) ? <TextField label={actualLabel(i)} value={val(i, "actual", i.actual)} onChange={(v) => set(i.id, "actual", v)} keyboard="decimal-pad" /> : null}
                {sc.can.selfEvaluate ? <TextField label={`Your score for ${i.title}`} value={val(i, "selfScore", i.selfScore)} onChange={(v) => set(i.id, "selfScore", v)} keyboard="decimal-pad" placeholder={i.suggestedScore ? short(i.suggestedScore) : range} /> : null}
                {sc.can.selfEvaluate ? <TextField label={`Your comment on ${i.title}`} value={val(i, "selfComment", i.selfComment)} onChange={(v) => set(i.id, "selfComment", v)} maxLength={2000} /> : null}
                {sc.can.managerEvaluate ? <TextField label={`Score for ${i.title}`} value={val(i, "managerScore", i.managerScore)} onChange={(v) => set(i.id, "managerScore", v)} keyboard="decimal-pad" placeholder={i.suggestedScore ? short(i.suggestedScore) : range} /> : null}
                {sc.can.managerEvaluate ? <TextField label={`Comment on ${i.title}`} value={val(i, "managerComment", i.managerComment)} onChange={(v) => set(i.id, "managerComment", v)} maxLength={2000} /> : null}
                <View style={{ alignSelf: "flex-start" }}><IconButton icon="attach-outline" label={`Attach evidence to ${i.title}`} tip="Attach evidence" onPress={() => void evidence(i)} /></View>
              </View>
            ) : undefined}
          />
        ))}
      </List>
      {sc.items.length === 0 ? <T v="small">No KPIs yet.{sc.can.editGoals ? " Add your KPIs with the + button." : ""}</T> : null}
      {sc.can.selfEvaluate || sc.can.managerEvaluate ? <T v="small">Scores go from {range}. The grey number in an empty score box is a suggestion from the % achieved.</T> : null}
      {sc.can.managerEvaluate ? <TextField label="Overall comment (optional)" value={overall} onChange={setOverall} multiline maxLength={2000} /> : sc.managerComment ? <T v="small">Manager's comment: {sc.managerComment}</T> : null}
      <RowWrap>
        {sc.can.submitGoals ? <Button kind="primary" icon="send-outline" label="Send goals for approval" busy={act.busy} disabled={!weightsMake100(sc.items.map((i) => i.weight)) || sc.items.length === 0} onPress={() => void go(() => post("/submit-goals"), "Your goals were sent for approval.")} /> : null}
        {sc.can.reviseGoals ? <Button label="Revise goals" onPress={() => setSheet("revise")} /> : null}
        {sc.can.selfEvaluate ? (
          <>
            <Button label="Save draft" busy={act.busy} onPress={() => void go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc.id}/self`, selfPayload(sc.items, draft)), "Saved.")} />
            <Button kind="primary" label="Submit to HR" busy={act.busy} onPress={() => void (async () => { const r = await go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc.id}/self`, selfPayload(sc.items, draft)), "Saved."); if (r) await go(() => post("/self/submit"), "Your self-evaluation was sent to HR."); })()} />
          </>
        ) : null}
        {sc.can.managerEvaluate ? (
          <>
            <Button label="Save draft" busy={act.busy} onPress={() => void go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc.id}/manager`, managerPayload(sc.items, draft, overall)), "Saved.")} />
            <Button kind="primary" label="Submit to HR" busy={act.busy} onPress={() => void (async () => { const r = await go(() => request<ScorecardFull>("PUT", `/v1/performance/scorecards/${sc.id}/manager`, managerPayload(sc.items, draft, overall)), "Saved."); if (r) await go(() => post("/manager/submit"), "Your evaluation was sent to HR."); })()} />
          </>
        ) : null}
      </RowWrap>
      {sc.can.acknowledge ? (
        <>
          <TextField label="Comment (optional)" value={ack} onChange={setAck} multiline maxLength={2000} hint="Acknowledging means you have seen the result, not that you agree with all of it." />
          <Button kind="primary" label="Acknowledge" busy={act.busy} onPress={() => void go(() => post("/acknowledge", { comment: ack.trim() || null }), "Thank you, acknowledged.")} />
        </>
      ) : sc.acknowledgedAt ? <T v="small">Acknowledged on {fmtDate(sc.acknowledgedAt.slice(0, 10))}.</T> : null}
      {sheet === "new" || (sheet && typeof sheet === "object") ? <KpiSheet sc={sc} item={sheet === "new" ? null : sheet} onClose={() => setSheet(null)} onSaved={(s) => { setSheet(null); done(s, "KPI saved."); }} /> : null}
      {sheet === "revise" ? <Reason title="Revise approved goals" submit="Revise goals" onClose={() => setSheet(null)} onDone={(r) => go(() => post("/revise-goals", { reason: r }), "The goals are a draft again.")} /> : null}
    </Card>
  );
}

export function MyKpiScreen() {
  const list = useLoad(() => request<{ items: Summary[] }>("GET", "/v1/performance/scorecards?view=mine"), []);
  const [chosen, setChosen] = useState<string | null>(null);
  const items = list.data?.items ?? [];
  const open = chosen ?? items.find((s) => !["finalized", "withdrawn"].includes(s.status))?.id ?? items[0]?.id ?? null;
  return (
    <Body>
      <LoadState l={list} what="your scorecards" empty="You have no KPI scorecard yet. HR opens one for you when a review starts." isEmpty={(d) => d.items.length === 0} />
      {items.length > 1 ? (
        <Card title="Your reviews">
          <List>{items.map((s) => <Item key={s.id} title={s.cycleName} sub={s.ratingLabel ? `${Number(s.overallScore).toFixed(2)} · ${s.ratingLabel}` : STAGE_LABEL[s.status] ?? s.status} onPress={() => setChosen(s.id)} a11y={`Open the ${s.cycleName} scorecard`} accent={s.id === open ? "accent" : undefined} />)}</List>
        </Card>
      ) : null}
      {open ? <KpiCard id={open} onChanged={list.reload} /> : null}
    </Body>
  );
}

export function TeamKpiScreen({ initial }: { initial?: string }) {
  const list = useLoad(() => request<{ items: Summary[] }>("GET", "/v1/performance/scorecards?view=team"), []);
  const [chosen, setChosen] = useState<string | null>(initial ?? null);
  const items = list.data?.items ?? [];
  const waiting = items.filter((s) => s.status === "manager_evaluation").length;
  return (
    <Body>
      <Card title={waiting ? `${waiting} waiting for your evaluation` : "Your team"}>
        <LoadState l={list} what="your team's scorecards" empty="No scorecards for your team yet." isEmpty={(d) => d.items.length === 0} />
        <List>{items.map((s) => <Item key={s.id} title={s.employeeName} sub={`${s.cycleName} · ${STAGE_LABEL[s.status] ?? s.status}`} onPress={() => setChosen(s.id)} a11y={`Open ${s.employeeName}'s ${s.cycleName} scorecard`} accent={s.status === "manager_evaluation" ? "warn" : undefined} />)}</List>
      </Card>
      {chosen ? <KpiCard id={chosen} onChanged={list.reload} /> : null}
    </Body>
  );
}

/** HR's KPI queue is on the website; a notice opened on the phone shows the scorecard itself (read only here). */
export function KpiReviewScreen({ scorecard }: { scorecard?: string }) {
  return (
    <Body>
      <Note tone="info" message="Screening, sending to managers and finalizing are on the website (KPI scorecards)." />
      {scorecard ? <KpiCard id={scorecard} /> : null}
    </Body>
  );
}
