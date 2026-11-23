import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Me } from "../lib/access";
import { download, request } from "../lib/api";
import { fmtDate, fmtInstant, qs, statusLabel } from "../lib/format";
import { go } from "../lib/nav";
import { Badge, Body, Button, Card, Check, Confirm, DateField, Empty, ErrorNote, Facts, FormSheet, Item, List, LoadState, MultiCheck, Note, Pager, RowWrap, SecretBox, Segments, SelectField, Sheet, statusTone, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";
import { Intro } from "../ui/intro";
import { GenericRows } from "./payroll-setup";

// Administration: reports and the dashboard, announcements, company settings, users and roles, rules and the Country Pack, integrations
// (API keys and webhooks), and the audit and access logs. Same API, same rules as the web screens.

// ---------------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------------

interface ReportDef {
  key: string;
  title: string;
  description: string;
  params: Array<{ name: string; description: string }>;
}
interface Result {
  key: string;
  title: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  masked: string[];
  generatedAt: string;
}
interface Saved {
  id: string;
  name: string;
  reportKey: string;
  shared?: boolean;
}

export function ReportsScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("report.manage");
  const cat = useLoad(() => request<{ items: ReportDef[] }>("GET", "/v1/reports"), []);
  const saved = useLoad(() => request<{ items: Saved[] }>("GET", "/v1/reports/saved"), []);
  const schedules = useLoad(() => request<{ items: Array<{ id: string; savedReportId: string; frequency: string }> }>("GET", "/v1/reports/schedules").catch(() => ({ items: [] })), []);
  const exports_ = useLoad(() => request<{ items: Array<{ id: string; reportKey: string; format: string; rowCount: number; generatedAt: string }> }>("GET", "/v1/reports/exports"), []);
  const [open, setOpen] = useState<ReportDef | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [scheduling, setScheduling] = useState<Saved | null>(null);
  const [deleting, setDeleting] = useState<Saved | null>(null);
  const [view, setView] = useState<"reports" | "saved" | "downloads">("reports");
  const act = useAction();
  const titleOf = (key: string) => cat.data?.items.find((r) => r.key === key)?.title ?? key;
  return (
    <Body>
      <T v="muted">Each report shows only what your role may see. A column you may not see is masked, and the report says so.</T>
      <Segments items={[{ key: "reports", label: "Reports" }, { key: "saved", label: "Saved and scheduled" }, { key: "downloads", label: "Recent downloads" }]} value={view} onChange={setView} />
      <ErrorNote error={act.error} />
      {view === "reports" ? (
        <Card>
          <LoadState l={cat} what="reports" />
          <List>
            {cat.data?.items.map((r) => (
              <Item key={r.key} title={r.title} sub={r.description.split(/(?<=\.)\s/)[0]} onPress={() => setOpen(r)} />
            ))}
          </List>
        </Card>
      ) : null}
      {view === "saved" ? (
        <>
          <Card title="Saved reports">
            <LoadState l={saved} what="saved reports" empty="Nothing saved yet." isEmpty={(d) => d.items.length === 0} />
            <List>
              {saved.data?.items.map((s) => (
                <View key={s.id}>
                  <Item title={s.name} sub={`${titleOf(s.reportKey)}${s.shared ? " · shared" : ""}`} />
                  <RowWrap style={{ paddingBottom: 8 }}>
                    <Button small kind="primary" label="Run" a11y={`Run saved report: ${s.name}`} onPress={async () => { const out = await act.run(() => request<Result>("POST", `/v1/reports/saved/${s.id}/run`, {})); if (out && typeof out === "object") setResult(out); }} />
                    {canManage ? <Button small label="Schedule…" onPress={() => setScheduling(s)} /> : null}
                    {canManage ? <IconButton icon="trash-outline" label={`Delete saved report: ${s.name}`} onPress={() => setDeleting(s)} danger /> : null}
                  </RowWrap>
                </View>
              ))}
            </List>
          </Card>
          <Card title="Schedules">
            <T v="small">A scheduled report is run for you and a stored copy appears under Recent downloads.</T>
            {schedules.data?.items.length === 0 ? <Empty text="Nothing is scheduled." /> : null}
            <List>
              {schedules.data?.items.map((s) => (
                <Item key={s.id} title={saved.data?.items.find((x) => x.id === s.savedReportId)?.name ?? "Saved report"} sub={statusLabel(s.frequency)} />
              ))}
            </List>
          </Card>
        </>
      ) : null}
      {view === "downloads" ? (
        <Card title="Recent downloads">
          <LoadState l={exports_} what="downloads" empty="No downloads yet." isEmpty={(d) => d.items.length === 0} />
          <List>
            {exports_.data?.items.map((e) => (
              <Item key={e.id} title={titleOf(e.reportKey)} sub={`${e.format.toUpperCase()} · ${e.rowCount} rows · ${fmtDate(e.generatedAt)}`} right={<IconButton icon="download-outline" label={`Download the stored ${e.format.toUpperCase()} of ${titleOf(e.reportKey)}`} onPress={() => void act.run(() => download(`/v1/reports/exports/${e.id}/download`, `${e.reportKey}.${e.format}`))} />} />
            ))}
          </List>
        </Card>
      ) : null}
      {open ? <ReportSheet def={open} canManage={canManage} onClose={() => setOpen(null)} onResult={(r) => { setOpen(null); setResult(r); }} onChanged={() => { saved.reload(); exports_.reload(); }} /> : null}
      {result ? (
        <Sheet title={result.title} onClose={() => setResult(null)}>
          <T v="muted">{`${result.rowCount} rows, made ${fmtDate(result.generatedAt)}.${result.masked.length > 0 ? ` Masked for your role: ${result.masked.join(", ")}.` : ""}`}</T>
          <GenericRows rows={result.rows.map((row) => Object.fromEntries(result.columns.map((c) => [c.label, row[c.key]])))} />
        </Sheet>
      ) : null}
      {scheduling ? <ScheduleSheet saved={scheduling} onClose={() => setScheduling(null)} onDone={() => { setScheduling(null); schedules.reload(); }} /> : null}
      {deleting ? (
        <Confirm danger title="Delete this saved report?" confirmLabel="Delete saved report" busy={act.busy} error={act.error} onCancel={() => setDeleting(null)} onConfirm={async () => { if (await act.run(() => request("DELETE", `/v1/reports/saved/${deleting.id}`))) { setDeleting(null); saved.reload(); schedules.reload(); } }}>
          {`${deleting.name} and its schedules will be removed. Files already made from it are kept.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

function ReportSheet({ def, canManage, onClose, onResult, onChanged }: { def: ReportDef; canManage: boolean; onClose: () => void; onResult: (r: Result) => void; onChanged: () => void }) {
  const [params, setParams] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const act = useAction();
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v.trim() !== ""));
  return (
    <Sheet title={def.title} onClose={onClose}>
      <T v="muted">{def.description}</T>
      {def.params.map((p) => (
        <TextField key={p.name} label={p.name} hint={p.description} value={params[p.name] ?? ""} onChange={(v) => setParams({ ...params, [p.name]: v })} autoCapitalize="none" />
      ))}
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      <Button kind="primary" label="Run" busy={act.busy} onPress={async () => { const r = await act.run(() => request<Result>("POST", `/v1/reports/${def.key}/run`, { params: clean })); if (r && typeof r === "object") onResult(r); }} />
      <RowWrap>
        {(["csv", "pdf"] as const).map((format) => (
          <Button key={format} icon="download-outline" label={`Download ${format.toUpperCase()}`} busy={act.busy} onPress={() => void act.run(async () => { const e = await request<{ id: string }>("POST", `/v1/reports/${def.key}/export`, { format, params: clean }); await download(`/v1/reports/exports/${e.id}/download`, `${def.key}.${format}`); onChanged(); })} />
        ))}
      </RowWrap>
      {canManage ? (
        saving ? (
          <>
            <TextField label="Name" value={name} onChange={setName} />
            <Check label="Let others who may run this report use it" value={shared} onChange={setShared} />
            <Button label="Save report" busy={act.busy} disabled={!name.trim()} onPress={async () => { if (await act.run(() => request("POST", "/v1/reports/saved", { name: name.trim(), reportKey: def.key, params: clean, shared }), "Saved.")) { setSaving(false); onChanged(); } }} />
          </>
        ) : (
          <Button kind="ghost" label="Save this report…" onPress={() => setSaving(true)} />
        )
      ) : null}
    </Sheet>
  );
}

function ScheduleSheet({ saved, onClose, onDone }: { saved: Saved; onClose: () => void; onDone: () => void }) {
  const [frequency, setFrequency] = useState("weekly");
  const act = useAction();
  return (
    <FormSheet title={`Schedule ${saved.name}`} submit="Schedule it" busy={act.busy} error={act.error} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/reports/schedules", { savedReportId: saved.id, frequency }))) onDone(); }}>
      <SelectField label="How often" value={frequency} onChange={setFrequency} options={[{ value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }, { value: "monthly", label: "Every month" }]} />
    </FormSheet>
  );
}

const UNIT: Record<string, string> = { people: "people", percent: "%", years: "years", pesos: "pesos" };
/** A figure written the way people read it, as on the website (apps/web admin-reports.tsx metricText, D230, D296): display only. */
function metricText(m: { unit: string; value: string | number | null }): string {
  if (m.value === null) return "—";
  const n = Number(m.value);
  if (!Number.isFinite(n)) return `${m.value} ${UNIT[m.unit] ?? m.unit}`;
  if (m.unit === "pesos") return `₱${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (m.unit === "percent") return `${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}%`;
  return `${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })} ${UNIT[m.unit] ?? m.unit}`;
}
export function DashboardScreen() {
  const d = useLoad(() => request<{ asOf: string; people: number; metrics: Array<{ key: string; label: string; definition: string; unit: string; value: string | number | null }> }>("GET", "/v1/dashboard"), []);
  return (
    <Body>
      <LoadState l={d} what="the dashboard" />
      {d.data ? (
        <>
          <T v="muted">{`As of ${fmtDate(d.data.asOf)}, for ${d.data.people} people you may see. Each figure says what it counts.`}</T>
          <RowWrap gap={10} style={{ alignItems: "stretch" }}>
            {d.data.metrics.map((m) => (
              <Card key={m.key} title={m.label} style={{ flexBasis: "47%", flexGrow: 1 }}>
                <T v="big" style={{ fontSize: 22 }}>{metricText(m)}</T>
                <T v="small" numberOfLines={2}>{m.definition}</T>
              </Card>
            ))}
          </RowWrap>
        </>
      ) : null}
    </Body>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Announcements and settings
// ---------------------------------------------------------------------------------------------------------------------

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  audience: string;
  publishAt: string;
  expiresAt: string | null;
}
export function AnnouncementsScreen() {
  const list = useLoad(() => request<{ items: AnnouncementRow[] }>("GET", "/v1/announcements/manage"), []);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AnnouncementRow | null>(null);
  const act = useAction();
  return (
    <Body>
      <T v="muted">Notices that appear on everyone's home page (or only on managers') until they expire.</T>
      <Button kind="primary" icon="megaphone-outline" label="New announcement" onPress={() => setAdding(true)} />
      <Card>
        <LoadState l={list} what="announcements" empty="No announcements." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((a) => (
            <Item key={a.id} title={a.title} sub={`${a.audience === "managers" ? "Managers" : "Everyone"} · ${fmtDate(a.publishAt)} · ${a.expiresAt ? `until ${fmtDate(a.expiresAt)}` : "does not expire"}`} lines={[a.body]} right={<IconButton icon="trash-outline" label={`Delete announcement: ${a.title}`} onPress={() => setRemoving(a)} danger />} />
          ))}
        </List>
      </Card>
      {adding ? <AnnouncementSheet onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} /> : null}
      {removing ? (
        <Confirm danger title="Delete this announcement?" confirmLabel="Delete announcement" busy={act.busy} error={act.error} onCancel={() => setRemoving(null)} onConfirm={async () => { if (await act.run(() => request("DELETE", `/v1/announcements/${removing.id}`))) { setRemoving(null); list.reload(); } }}>
          {`"${removing.title}" disappears from everyone's home page.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

function AnnouncementSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", body: "", audience: "all", expires: "" });
  const act = useAction();
  return (
    <FormSheet title="New announcement" submit="Publish announcement" busy={act.busy} error={act.error} disabled={!f.title.trim() || !f.body.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/announcements", { title: f.title.trim(), body: f.body.trim(), audience: f.audience, ...(f.expires ? { expiresAt: `${f.expires}T23:59:59+08:00` } : {}) }))) onDone(); }}>
      <TextField label="Title" value={f.title} onChange={(v) => setF({ ...f, title: v })} />
      <TextField label="Message" value={f.body} onChange={(v) => setF({ ...f, body: v })} multiline rows={4} />
      <SelectField label="Who sees it" value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={[{ value: "all", label: "Everyone" }, { value: "managers", label: "Managers only" }]} />
      <DateField label="Hide after (optional)" value={f.expires} onChange={(v) => setF({ ...f, expires: v })} optional />
    </FormSheet>
  );
}

interface Template {
  key: string;
  subject: string;
  body: string;
  overridden: boolean;
  variables: string[];
}
export function SettingsScreen({ me }: { me: Me }) {
  const isOwner = me.permissions.includes("tenant.manage");
  const tenant = useLoad(() => request<{ name: string; slug: string; seatLimit: number; region: string; planCode: string; passwordMinLength: number }>("GET", "/v1/tenant"), []);
  const branding = useLoad(() => request<{ displayName: string; primaryColor: string; footerText: string | null }>("GET", "/v1/notifications/branding"), []);
  const templates = useLoad(() => request<{ templates: Template[] }>("GET", "/v1/notifications/templates"), []);
  const [co, setCo] = useState<{ name: string; min: string } | null>(null);
  const [br, setBr] = useState<{ displayName: string; primaryColor: string; footerText: string | null } | null>(null);
  const [edit, setEdit] = useState<Template | null>(null);
  const [reset, setReset] = useState<Template | null>(null);
  const companyAct = useAction();
  const brandAct = useAction();
  const resetAct = useAction();
  useEffect(() => {
    if (tenant.data) setCo({ name: tenant.data.name, min: String(tenant.data.passwordMinLength) });
  }, [tenant.data]);
  useEffect(() => {
    if (branding.data) setBr(branding.data);
  }, [branding.data]);
  return (
    <Body>
      <Card title="Company">
        <LoadState l={tenant} what="the company" />
        {tenant.data && co ? (
          <>
            <Facts rows={[["Company ID (used to sign in)", tenant.data.slug], ["Seats you may use", String(tenant.data.seatLimit)], ["Region", tenant.data.region.toUpperCase()], ["Plan", tenant.data.planCode]]} />
            {isOwner ? (
              <>
                <TextField label="Company name" value={co.name} onChange={(v) => setCo({ ...co, name: v })} />
                <TextField label="Minimum password length" hint="From 8 to 128. It applies to passwords chosen from now on." value={co.min} onChange={(v) => setCo({ ...co, min: v })} keyboard="number-pad" />
                <ErrorNote error={companyAct.error} />
                <Note message={companyAct.done} />
                <Button kind="primary" label="Save company settings" busy={companyAct.busy} disabled={!co.name.trim()} onPress={async () => { if (await companyAct.run(() => request("PATCH", "/v1/tenant", { name: co.name.trim(), passwordMinLength: Number(co.min) }), "Company settings saved.")) tenant.reload(); }} />
              </>
            ) : (
              <T v="small">Only an owner can change these settings.</T>
            )}
          </>
        ) : null}
      </Card>
      <Card title="The look of messages">
        <LoadState l={branding} what="branding" />
        {br ? (
          isOwner ? (
            <>
              <TextField label="Name shown on messages" value={br.displayName} onChange={(v) => setBr({ ...br, displayName: v })} />
              <TextField label="Brand colour" hint="A colour like #1F4E79" value={br.primaryColor} onChange={(v) => setBr({ ...br, primaryColor: v })} autoCapitalize="none" mono />
              <TextField label="Footer text" value={br.footerText ?? ""} onChange={(v) => setBr({ ...br, footerText: v })} />
              <ErrorNote error={brandAct.error} />
              <Note message={brandAct.done} />
              <Button kind="primary" label="Save the look of messages" busy={brandAct.busy} onPress={async () => { if (await brandAct.run(() => request("PUT", "/v1/notifications/branding", { displayName: br.displayName.trim(), primaryColor: br.primaryColor.trim(), footerText: br.footerText?.trim() ? br.footerText.trim() : null }), "Branding saved.")) branding.reload(); }} />
            </>
          ) : (
            <T>{br.displayName}</T>
          )
        ) : null}
      </Card>
      <Card title="Message templates">
        <T v="small">The words of the emails and notices the system sends. Words in double braces are filled in for each message.</T>
        <LoadState l={templates} what="templates" />
        <List>
          {templates.data?.templates.map((t) => (
            <Item key={t.key} title={t.key} sub={t.subject} badge={<Badge text={t.overridden ? "customised" : "standard"} tone={t.overridden ? "warn" : "muted"} />} right={isOwner ? <View style={{ gap: 6 }}><IconButton icon="create-outline" label={`Edit template: ${t.key}`} onPress={() => setEdit(t)} />{t.overridden ? <Button small kind="ghost" label="Reset" a11y={`Reset template: ${t.key}`} onPress={() => setReset(t)} /> : null}</View> : null} />
          ))}
        </List>
      </Card>
      <MyNotificationSettings />
      {edit ? <TemplateSheet t={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); templates.reload(); }} /> : null}
      {reset ? (
        <Confirm title="Reset this template?" confirmLabel="Reset to the standard text" busy={resetAct.busy} error={resetAct.error} onCancel={() => setReset(null)} onConfirm={async () => { if (await resetAct.run(() => request("DELETE", `/v1/notifications/templates${qs({ key: reset.key })}`))) { setReset(null); templates.reload(); } }}>
          {`Your wording for ${reset.key} is replaced by the standard text.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

/** A person's own notification settings (quiet hours, time zone, digest). Also shown on the More screen for everyone. */
export function MyNotificationSettings() {
  const mine = useLoad(() => request<{ quietStart: string | null; quietEnd: string | null; timezone: string; digest: string }>("GET", "/v1/notifications/settings"), []);
  const [my, setMy] = useState<{ quietStart: string | null; quietEnd: string | null; timezone: string; digest: string } | null>(null);
  const act = useAction();
  useEffect(() => {
    if (mine.data) setMy(mine.data);
  }, [mine.data]);
  return (
    <Card title="My notification settings">
      <LoadState l={mine} what="your settings" />
      {my ? (
        <>
          <T v="small">These are for you only. Urgent messages are always delivered at once.</T>
          <DateField mode="time" label="Quiet hours start" value={my.quietStart ?? ""} onChange={(v) => setMy({ ...my, quietStart: v })} />
          <DateField mode="time" label="Quiet hours end" value={my.quietEnd ?? ""} onChange={(v) => setMy({ ...my, quietEnd: v })} />
          <TextField label="Time zone" value={my.timezone} onChange={(v) => setMy({ ...my, timezone: v })} autoCapitalize="none" />
          <SelectField label="Email digest" value={my.digest} onChange={(v) => setMy({ ...my, digest: v })} options={[{ value: "off", label: "Send each email at once" }, { value: "daily", label: "One email a day" }]} />
          <ErrorNote error={act.error} />
          <Note message={act.done} />
          <Button kind="primary" label="Save my notification settings" busy={act.busy} onPress={async () => { if (await act.run(() => request("PUT", "/v1/notifications/settings", { quietStart: my.quietStart || null, quietEnd: my.quietEnd || null, timezone: my.timezone, digest: my.digest }), "Notification settings saved.")) mine.reload(); }} />
        </>
      ) : null}
    </Card>
  );
}

function TemplateSheet({ t, onClose, onDone }: { t: Template; onClose: () => void; onDone: () => void }) {
  const [subject, setSubject] = useState(t.subject);
  const [body, setBody] = useState(t.body);
  const act = useAction();
  return (
    <FormSheet title={`Edit template: ${t.key}`} submit="Save template" busy={act.busy} error={act.error} disabled={!subject.trim() || !body.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("PUT", "/v1/notifications/templates", { key: t.key, subject, body }))) onDone(); }}>
      <TextField label="Subject" value={subject} onChange={setSubject} />
      <TextField label="Message" hint={`Fill-ins you may use: ${t.variables.map((v) => `{{${v}}}`).join(", ")}`} value={body} onChange={setBody} multiline rows={8} />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Users and roles
// ---------------------------------------------------------------------------------------------------------------------

interface UserRow {
  id: string;
  email: string;
  displayName: string;
  status: "invited" | "active" | "disabled";
  roles: string[];
  mfaEnrolled: boolean;
}
interface RoleRow {
  id: string;
  key: string;
  name: string;
}
const PRIVILEGED = ["owner", "hr_admin", "payroll_officer", "payroll_approver", "payroll_specialist"];
const NOT_GRANTABLE = ["integration_client", "platform_super_admin", "payroll_specialist"];
type Action = "disable" | "sessions" | "mfa" | "password" | "resend" | "enable";
const COPY: Record<Action, { title: string; confirm: string; body: (n: string) => string; path: string; done: string }> = {
  disable: { title: "Disable this account?", confirm: "Disable account", body: (n) => `${n} will be signed out everywhere at once and will not be able to sign in. Their seat is freed. This cannot be undone from this screen.`, path: "disable", done: "Account disabled." },
  sessions: { title: "End all sessions?", confirm: "End sessions", body: (n) => `${n} will be signed out of every device now. They can sign in again with their password.`, path: "revoke-sessions", done: "Sessions ended." },
  mfa: { title: "Reset two-step verification?", confirm: "Reset two-step verification", body: (n) => `${n}'s authenticator is removed and every session ends. They must set up two-step verification again when they next sign in.`, path: "reset-mfa", done: "Two-step verification reset." },
  password: { title: "Reset password?", confirm: "Reset password", body: (n) => `${n}'s password stops working now and every session ends. A one-time link to choose a new one is e-mailed to them; it is not shown here.`, path: "reset-password", done: "Reset link e-mailed" },
  resend: { title: "Send the invitation again?", confirm: "Send invitation", body: (n) => `${n} has not set a password yet. A new link is e-mailed to them and the old one stops working.`, path: "resend-invitation", done: "Invitation e-mailed" },
  enable: { title: "Enable this account?", confirm: "Enable account", body: (n) => `${n} will be able to sign in again. Their old sessions stay ended. Only an owner can do this, and it is recorded in the audit log.`, path: "enable", done: "Account enabled" },
};

export function UsersScreen({ me }: { me: Me }) {
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users"), []);
  const roles = useLoad(() => request<{ roles: RoleRow[] }>("GET", "/v1/roles"), []);
  const seats = useLoad(() => request<{ limit: number; used: number; available: number }>("GET", "/v1/tenant/seats").catch(() => null), []);
  const [inviting, setInviting] = useState(false);
  const [open, setOpen] = useState<UserRow | null>(null);
  const [find, setFind] = useState("");
  const [rolesFor, setRolesFor] = useState<UserRow | null>(null);
  const [target, setTarget] = useState<{ user: UserRow; action: Action } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const act = useAction();
  const isOwner = me.roles.includes("owner");
  const canManage = me.permissions.includes("user.manage");
  const roleName = (k: string) => roles.data?.roles.find((r) => r.key === k)?.name ?? statusLabel(k);
  const mayAct = (u: UserRow) => canManage && u.id !== me.userId && (isOwner || !u.roles.some((r) => PRIVILEGED.includes(r)));
  const grantable = (roles.data?.roles ?? []).filter((r) => !NOT_GRANTABLE.includes(r.key) && (isOwner || !PRIVILEGED.includes(r.key)));
  return (
    <Body>
      <Note message={note} />
      <ErrorNote error={problem} />
      {seats.data ? <T v="h3">{`${seats.data.used} of ${seats.data.limit} seats in use (${seats.data.available} free)`}</T> : null}
      {canManage ? <Button kind="primary" icon="person-add-outline" label="Invite a user" onPress={() => setInviting(true)} /> : null}
      <Card title="People who can sign in">
        <LoadState l={users} what="people" />
        {/* finds a person in the loaded list as you type (D296); the list itself is unchanged */}
        {(users.data?.users.length ?? 0) > 8 ? <TextField label="Find a person" value={find} onChange={setFind} placeholder="Name, e-mail or role" autoCapitalize="none" /> : null}
        <List>
          {users.data?.users.filter((u) => !find.trim() || `${u.displayName} ${u.email} ${u.roles.map(roleName).join(" ")}`.toLowerCase().includes(find.trim().toLowerCase())).map((u) => (
            <Item key={u.id} title={u.displayName} sub={u.email} lines={[u.roles.map(roleName).join(", "), u.mfaEnrolled ? null : "Two-step not set up"]} right={<Badge text={u.id === me.userId ? "you" : u.status} tone={statusTone(u.status)} />} onPress={u.id !== me.userId && mayAct(u) ? () => setOpen(u) : undefined} />
          ))}
        </List>
      </Card>
      <Intro v="small" text={"An owner can change anyone except themselves. An HR administrator can manage people who do not hold a privileged role. Disabling a person ends their sessions at once and frees the seat."} />
      {open ? (
        <Sheet title={open.displayName} onClose={() => setOpen(null)}>
          <Facts rows={[["Email", open.email], ["Status", statusLabel(open.status)], ["Roles", open.roles.map(roleName).join(", ")]]} />
          {open.status === "disabled" ? (
            isOwner ? <Button kind="primary" label="Enable…" onPress={() => { setTarget({ user: open, action: "enable" }); setOpen(null); }} /> : <T v="muted">No actions.</T>
          ) : (
            <>
              {open.status === "invited" ? <Button label="Resend invitation…" onPress={() => { setTarget({ user: open, action: "resend" }); setOpen(null); }} /> : null}
              <Button label="Change roles…" onPress={() => { setRolesFor(open); setOpen(null); }} />
              <Button label="End sessions…" onPress={() => { setTarget({ user: open, action: "sessions" }); setOpen(null); }} />
              {open.status === "active" ? <Button label="Reset two-step verification…" onPress={() => { setTarget({ user: open, action: "mfa" }); setOpen(null); }} /> : null}
              {open.status === "active" ? <Button label="Reset password…" onPress={() => { setTarget({ user: open, action: "password" }); setOpen(null); }} /> : null}
              <Button kind="danger" label="Disable…" onPress={() => { setTarget({ user: open, action: "disable" }); setOpen(null); }} />
            </>
          )}
        </Sheet>
      ) : null}
      {inviting && roles.data ? <InviteSheet roles={grantable} onClose={() => setInviting(false)} onDone={(email, name, emailed) => { setInviting(false); users.reload(); seats.reload(); setProblem(null); if (emailed) setNote(`Invitation e-mailed to ${email}.`); else { setNote(null); setProblem(`${name} was invited, but the e-mail could not be sent. Use "Resend invitation" when the mail server is back.`); } }} /> : null}
      {rolesFor ? <RolesSheet user={rolesFor} roles={grantable} onClose={() => setRolesFor(null)} onDone={() => { setRolesFor(null); users.reload(); }} /> : null}
      {target ? (
        <Confirm danger={target.action === "disable"} title={COPY[target.action].title} confirmLabel={COPY[target.action].confirm} busy={act.busy} error={act.error} onCancel={() => setTarget(null)} onConfirm={async () => {
          const c = COPY[target.action];
          const r = await act.run(() => request<{ emailed?: boolean }>("POST", `/v1/users/${target.user.id}/${c.path}`, {}));
          if (!r) return;
          const emailed = typeof r === "object" ? r.emailed : undefined;
          setTarget(null);
          users.reload();
          if (emailed === false) { setNote(null); setProblem(`${c.done.replace(" e-mailed", "")} for ${target.user.displayName}, but the e-mail could not be sent. Use "Resend invitation" when the mail server is back.`); }
          else { setProblem(null); setNote(emailed === true ? `${c.done} to ${target.user.displayName}.` : `${c.done} (${target.user.displayName}).`); }
        }}>
          {COPY[target.action].body(target.user.displayName)}
        </Confirm>
      ) : null}
    </Body>
  );
}

function InviteSheet({ roles, onClose, onDone }: { roles: RoleRow[]; onClose: () => void; onDone: (email: string, name: string, emailed: boolean) => void }) {
  const [f, setF] = useState({ email: "", name: "" });
  const [keys, setKeys] = useState<string[]>([]);
  const act = useAction();
  return (
    <FormSheet title="Invite a user" submit={act.busy ? "Creating…" : "Send invitation"} busy={act.busy} error={act.error} disabled={!f.email.trim() || !f.name.trim() || keys.length === 0} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<{ emailed: boolean }>("POST", "/v1/users", { email: f.email.trim(), displayName: f.name.trim(), roleKeys: keys })); if (r && typeof r === "object") onDone(f.email.trim(), f.name.trim(), r.emailed); }}>
      <TextField label="Work email" value={f.email} onChange={(v) => setF({ ...f, email: v })} keyboard="email-address" autoCapitalize="none" />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} autoCapitalize="words" />
      <MultiCheck legend="Roles" options={roles.map((r) => ({ value: r.key, label: r.name }))} values={keys} onChange={setKeys} />
    </FormSheet>
  );
}

function RolesSheet({ user, roles, onClose, onDone }: { user: UserRow; roles: RoleRow[]; onClose: () => void; onDone: () => void }) {
  const [keys, setKeys] = useState<string[]>(user.roles);
  const act = useAction();
  return (
    <FormSheet title={`Roles of ${user.displayName}`} submit="Save roles" busy={act.busy} error={act.error} disabled={keys.length === 0} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("PUT", `/v1/users/${user.id}/roles`, { roleKeys: keys }))) onDone(); }}>
      <MultiCheck legend="Roles" options={roles.map((r) => ({ value: r.key, label: r.name }))} values={keys} onChange={setKeys} />
      <T v="small">A person must keep at least one role, and a company must keep at least one owner.</T>
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules and the Country Pack
// ---------------------------------------------------------------------------------------------------------------------

interface RuleSet {
  id: string;
  key: string;
  ruleType: string;
  origin: "platform_pack" | "tenant_policy";
  name: string;
  packKey: string | null;
}
interface Version {
  id: string;
  version: number;
  status: string;
  effectiveFrom: string;
  verification: string;
  verifiedAt: string | null;
  sourceRef: string | null;
  packVersion: string | null;
  formula: string;
}
const ORIGIN = { platform_pack: "Country Pack", tenant_policy: "Company policy" } as const;

export function RulesScreen() {
  const sets = useLoad(() => request<{ sets: RuleSet[] }>("GET", "/v1/rules/sets"), []);
  return (
    <Body>
      <Intro v="muted" text={"The rules payroll, leave and attendance use. A Country Pack holds a country's statutory rules as data, installed from official documents and checked by a payroll specialist. Until then a statutory rule is unverified, and payroll output is for development use only."} />
      <Card>
        <LoadState l={sets} what="rules" empty="No rules yet." isEmpty={(d) => d.sets.length === 0} />
        <List>
          {sets.data?.sets.map((s) => (
            <Item key={s.id} title={s.name} sub={`${s.key} · ${statusLabel(s.ruleType)}`} lines={[`${ORIGIN[s.origin]}${s.packKey ? ` (${s.packKey})` : ""}`]} onPress={() => go(`/admin/rules/${s.id}`)} />
          ))}
        </List>
      </Card>
    </Body>
  );
}

export function RuleSetScreen({ me, id }: { me: Me; id: string }) {
  const set = useLoad(() => request<RuleSet & { versions: Version[] }>("GET", `/v1/rules/sets/${id}`), [id]);
  const [step, setStep] = useState<null | { kind: "publish" | "retire"; v: Version }>(null);
  const act = useAction();
  const canPublish = me.permissions.includes("rules.publish");
  return (
    <Body>
      <LoadState l={set} what="the rule" />
      {set.data ? (
        <>
          <T v="h1">{set.data.name}</T>
          <T v="mono">{`${set.data.key} · ${statusLabel(set.data.ruleType)} · ${ORIGIN[set.data.origin]}`}</T>
          <Note tone="info" message="A different person must publish a version than the one who wrote it. Verification of a statutory rule is done by the payroll specialist, not by the company." />
          {set.data.versions.map((v) => (
            <Card key={v.id} title={`Version ${v.version}`} right={<Badge text={v.verification} tone={v.verification === "verified" ? "accent" : "warn"} />}>
              <Facts rows={[["State", statusLabel(v.status)], ["Applies from", fmtDate(v.effectiveFrom)], ["Verified", v.verifiedAt ? fmtDate(v.verifiedAt) : "Not yet"], ["Source", v.sourceRef ?? v.packVersion ?? ""]]} />
              <T v="mono" selectable>{v.formula}</T>
              {canPublish && v.status === "draft" ? <Button kind="primary" label={`Publish version ${v.version}…`} onPress={() => setStep({ kind: "publish", v })} /> : null}
              {canPublish && v.status === "published" ? <Button label={`Retire version ${v.version}…`} onPress={() => setStep({ kind: "retire", v })} /> : null}
            </Card>
          ))}
        </>
      ) : null}
      {step ? (
        <Confirm title={`${step.kind === "publish" ? "Publish" : "Retire"} version ${step.v.version}?`} confirmLabel={step.kind === "publish" ? "Publish version" : "Retire version"} busy={act.busy} error={act.error} onCancel={() => setStep(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/rules/versions/${step.v.id}/${step.kind}`, {}))) { setStep(null); set.reload(); } }}>
          {step.kind === "publish" ? `Version ${step.v.version} starts to apply from ${fmtDate(step.v.effectiveFrom)}. Once published it never changes; a correction is a new version. A statutory rule stays unverified until the payroll specialist checks it.` : `Version ${step.v.version} stops being used for periods after it is retired. Runs already locked keep the version they used.`}
        </Confirm>
      ) : null}
    </Body>
  );
}

export function PlatformPackScreen() {
  const tenants = useLoad(() => request<{ companies: Array<{ id: string; name: string }> }>("GET", "/v1/platform/companies"), []);
  const [company, setCompany] = useState("");
  const [manifest, setManifest] = useState("");
  const [pack, setPack] = useState({ key: "", version: "" });
  const [vid, setVid] = useState("");
  const [note, setNote] = useState("");
  const install = useAction();
  const publish = useAction();
  const verify = useAction();
  const prod = useAction();
  const parsed = (() => {
    try {
      return JSON.parse(manifest) as { packKey?: string; packVersion?: string };
    } catch {
      return {};
    }
  })();
  const key = pack.key || parsed.packKey || "";
  const version = pack.version || parsed.packVersion || "";
  const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(company.trim());
  const rules = useLoad(() => (isId ? request<{ sets: Array<{ key: string; versions: Array<{ id: string; version: number; status: string; verification: string; effectiveFrom: string }> }> }>("GET", `/v1/platform/tenants/${company.trim()}/rules`) : Promise.resolve(null)), [company, isId]);
  const versionOptions = (rules.data?.sets ?? []).flatMap((s) => s.versions.map((v) => ({ value: v.id, label: `${s.key} v${v.version} (${statusLabel(v.status)}, ${v.verification}, from ${fmtDate(v.effectiveFrom)})` })));
  return (
    <Body>
      <Intro v="muted" text={"For the vendor's platform staff. A pack is installed for one company by one administrator and published by a different one. A payroll specialist then verifies the rules one version at a time. Nothing here types or changes a rate, bracket or ceiling."} />
      {tenants.error ? <TextField label="Company id" hint="The company list could not be loaded. Paste the company's id." value={company} onChange={setCompany} autoCapitalize="none" mono /> : <SelectField label="Company" value={company} onChange={setCompany} options={(tenants.data?.companies ?? []).map((t) => ({ value: t.id, label: t.name }))} empty="Choose a company" />}
      <Card title="Install and publish a pack">
        <TextField label="Pack manifest (JSON)" hint="The pack document, as prepared from the official issuances and listed in the sources register." value={manifest} onChange={setManifest} multiline rows={6} autoCapitalize="none" mono />
        <ErrorNote error={install.error} />
        <Note message={install.done} />
        <Button kind="primary" label="Install pack" busy={install.busy} disabled={!company || !manifest.trim()} onPress={async () => {
          let body: unknown;
          try { body = JSON.parse(manifest); } catch { install.setError("The manifest is not valid JSON."); return; }
          const r = await install.run(() => request<{ packKey: string; packVersion: string; rules: number }>("POST", `/v1/platform/tenants/${company}/country-pack`, { manifest: body }));
          if (r && typeof r === "object") { setPack({ key: r.packKey, version: r.packVersion }); install.clear(); setNote(`Installed: pack ${r.packKey} ${r.packVersion}, ${r.rules} rules, as drafts. A different administrator must publish it.`); }
        }} />
        <Note message={note} />
        <TextField label="Pack key" value={key} onChange={(v) => setPack({ ...pack, key: v })} autoCapitalize="none" />
        <TextField label="Pack version" value={version} onChange={(v) => setPack({ ...pack, version: v })} autoCapitalize="none" />
        <ErrorNote error={publish.error} />
        <Note message={publish.done} />
        <Button label="Publish pack" busy={publish.busy} disabled={!company || !key || !version} onPress={() => void publish.run(async () => { const r = await request<{ published: number }>("POST", `/v1/platform/tenants/${company}/country-pack/publish`, { packKey: key, packVersion: version }); return r; }, "Published. The rule versions stay unverified until the payroll specialist checks them.")} />
      </Card>
      <Card title="Verify a rule version">
        <T v="small">Only the payroll specialist can verify. Choose the rule version and say what it was checked against.</T>
        {isId ? <LoadState l={rules} what="the company's rule versions" /> : null}
        <SelectField label="Rule version" value={vid} onChange={setVid} options={versionOptions} empty={isId ? "Choose a rule version" : "Choose a company first"} />
        <VerifyNote onVerify={(n) => verify.run(async () => { const r = await request<{ key: string; version: number }>("POST", `/v1/platform/tenants/${company}/rule-versions/${vid.trim()}/verify`, { note: n.trim() }); rules.reload(); return r; }, "Verified.")} disabled={verify.busy || !company || !vid} />
        <ErrorNote error={verify.error} />
        <Note message={verify.done} />
      </Card>
      <Card title="Production mode">
        <Intro v="small" text={"A company may only run payroll for real once every statutory rule it uses is verified. Turning production mode on is refused, naming the rules, while any is not."} />
        <ErrorNote error={prod.error} />
        <Note message={prod.done} />
        <RowWrap>
          <Button label="Turn on" busy={prod.busy} disabled={!company} onPress={() => void prod.run(() => request("PATCH", `/v1/platform/tenants/${company}/production-mode`, { enabled: true }), "Production mode is on.")} />
          <Button label="Turn off" busy={prod.busy} disabled={!company} onPress={() => void prod.run(() => request("PATCH", `/v1/platform/tenants/${company}/production-mode`, { enabled: false }), "Production mode is off.")} />
        </RowWrap>
      </Card>
    </Body>
  );
}

function VerifyNote({ onVerify, disabled }: { onVerify: (note: string) => void; disabled: boolean }) {
  const [n, setN] = useState("");
  return (
    <>
      <TextField label="Note" hint="What it was checked against, for the record" value={n} onChange={setN} />
      <Button kind="primary" label="Verify rule version" disabled={disabled} onPress={() => onVerify(n)} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------------------------------------------------

function ShownOnce({ title, label, value, onClose }: { title: string; label: string; value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Sheet title={title} onClose={onClose}>
      <T>{`Copy the ${label} now. It is shown this one time: the system does not keep it in a form that can be shown again.`}</T>
      <SecretBox value={value} />
      <Button icon="copy-outline" label={copied ? "Copied" : "Copy"} onPress={() => void Clipboard.setStringAsync(value).then(() => setCopied(true))} />
      <Button kind="primary" label="Close" onPress={onClose} />
    </Sheet>
  );
}

interface Client {
  id: string;
  name: string;
  clientId: string;
  scopes: string[];
  rateLimitPerMinute: number;
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}
interface Endpoint {
  id: string;
  name: string;
  url: string;
  topics: string[];
  active: boolean;
}
interface Delivery {
  id: string;
  endpointId: string;
  topic: string;
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
}

export function IntegrationsScreen({ initial = "keys" }: { initial?: "keys" | "webhooks" }) {
  const [view, setView] = useState<"keys" | "webhooks">(initial);
  return (
    <Body>
      <Segments items={[{ key: "keys", label: "API keys" }, { key: "webhooks", label: "Webhooks" }]} value={view} onChange={setView} />
      {view === "keys" ? <ApiKeys /> : <Webhooks />}
    </Body>
  );
}

function ApiKeys() {
  const clients = useLoad(() => request<{ items: Client[] }>("GET", "/v1/integration/clients"), []);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Client | null>(null);
  const act = useAction();
  return (
    <>
      <Intro v="muted" text={"An API key lets another system read, or read and change, parts of the company's records. A key never sees government numbers, bank accounts or salaries. Give each system its own key and only the scopes it needs."} />
      <Button kind="primary" icon="key-outline" label="New API key" onPress={() => setCreating(true)} />
      <Card>
        <LoadState l={clients} what="API keys" empty="No API keys yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {clients.data?.items.map((c) => (
            <Item key={c.id} title={c.name} sub={c.clientId} lines={[c.scopes.join(", "), `${c.rateLimitPerMinute}/min · expires ${c.expiresAt ? fmtInstant(c.expiresAt) : "never"} · last used ${c.lastUsedAt ? fmtInstant(c.lastUsedAt) : "not yet"}`]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={c.status} tone={statusTone(c.status)} />{c.status === "active" ? <Button small kind="ghost" label="Revoke" a11y={`Revoke ${c.name}`} onPress={() => setRevoking(c)} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {creating ? <NewKey onClose={() => setCreating(false)} onDone={(key) => { setCreating(false); clients.reload(); setShown(key); }} /> : null}
      {shown ? <ShownOnce title="Your new API key" label="key" value={shown} onClose={() => setShown(null)} /> : null}
      {revoking ? (
        <Confirm danger title="Revoke this key?" confirmLabel="Revoke key" busy={act.busy} error={act.error} onCancel={() => setRevoking(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/integration/clients/${revoking.id}/revoke`, {}))) { setRevoking(null); clients.reload(); } }}>
          {`${revoking.name} stops working at once, and its short-lived tokens are removed. This cannot be undone.`}
        </Confirm>
      ) : null}
    </>
  );
}

function NewKey({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const scopes = useLoad(() => request<{ scopes: Array<{ key: string; label: string }> }>("GET", "/v1/integration/scopes"), []);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [rate, setRate] = useState("");
  const [expires, setExpires] = useState("");
  const act = useAction();
  return (
    <FormSheet title="New API key" submit="Create key" busy={act.busy} error={act.error} disabled={!name.trim() || picked.length === 0} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<{ key: string }>("POST", "/v1/integration/clients", { name: name.trim(), scopes: picked, ...(rate.trim() ? { rateLimitPerMinute: Number(rate) } : {}), ...(expires ? { expiresAt: `${expires}T23:59:59+08:00` } : {}) })); if (r && typeof r === "object") onDone(r.key); }}>
      <TextField label="Name" hint="Which system will use it" value={name} onChange={setName} />
      <LoadState l={scopes} what="scopes" />
      <MultiCheck legend="What it may do" options={(scopes.data?.scopes ?? []).map((s) => ({ value: s.key, label: s.label }))} values={picked} onChange={setPicked} />
      <TextField label="Requests allowed per minute" hint="60 if left empty" value={rate} onChange={setRate} keyboard="number-pad" />
      <DateField label="Expires on" hint="Never if left empty" value={expires} onChange={setExpires} optional />
    </FormSheet>
  );
}

function Webhooks() {
  const eps = useLoad(() => request<{ items: Endpoint[] }>("GET", "/v1/integration/webhooks"), []);
  const dels = useLoad(() => request<{ items: Delivery[] }>("GET", "/v1/integration/deliveries"), []);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Endpoint | null>(null);
  const act = useAction();
  const nameOf = (id: string) => eps.data?.items.find((e) => e.id === id)?.name ?? "(removed)";
  return (
    <>
      <Intro v="muted" text={"A webhook tells another system, at an https address you give, when something happens. Each message is signed with the endpoint's secret. A message that fails is tried again after 1, 5, 30 minutes, 2 and 6 hours."} />
      <ErrorNote error={act.error} />
      <Note message={act.done} />
      <Button kind="primary" icon="git-network-outline" label="New webhook" onPress={() => setCreating(true)} />
      <Card title="Endpoints">
        <LoadState l={eps} what="webhooks" empty="No webhooks yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {eps.data?.items.map((e) => (
            <View key={e.id}>
              <Item title={e.name} sub={e.url} lines={[e.topics.join(", ")]} right={<Badge text={e.active ? "active" : "off"} tone={e.active ? "accent" : "muted"} />} />
              <RowWrap style={{ paddingBottom: 8 }}>
                <Button small label={e.active ? "Switch off" : "Switch on"} a11y={`${e.active ? "Switch off" : "Switch on"} ${e.name}`} busy={act.busy} onPress={() => void act.run(async () => { await request("PATCH", `/v1/integration/webhooks/${e.id}`, { active: !e.active }); eps.reload(); })} />
                <IconButton icon="trash-outline" label={`Delete ${e.name}`} onPress={() => setRemoving(e)} danger />
              </RowWrap>
            </View>
          ))}
        </List>
      </Card>
      <Card title="Recent deliveries">
        <LoadState l={dels} what="deliveries" empty="Nothing has been sent yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {dels.data?.items.map((d) => (
            <Item key={d.id} title={d.topic} sub={`${nameOf(d.endpointId)} · ${d.attempts} tries${d.status === "pending" && d.nextAttemptAt ? ` · next ${fmtInstant(d.nextAttemptAt)}` : ""}`} lines={[d.lastError ?? (d.lastStatus ? `HTTP ${d.lastStatus}` : d.deliveredAt ? `Delivered ${fmtInstant(d.deliveredAt)}` : null)]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={d.status} tone={statusTone(d.status)} />{d.status === "failed" ? <Button small label="Send again" a11y={`Send again: ${d.topic}`} onPress={() => void act.run(async () => { await request("POST", `/v1/integration/deliveries/${d.id}/redeliver`, {}); dels.reload(); }, "Queued to be sent again.")} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {creating ? <NewWebhook onClose={() => setCreating(false)} onDone={(secret) => { setCreating(false); eps.reload(); setShown(secret); }} /> : null}
      {shown ? <ShownOnce title="Your webhook's signing secret" label="signing secret" value={shown} onClose={() => setShown(null)} /> : null}
      {removing ? (
        <Confirm danger title="Delete this webhook?" confirmLabel="Delete webhook" busy={act.busy} error={act.error} onCancel={() => setRemoving(null)} onConfirm={async () => { if (await act.run(() => request("DELETE", `/v1/integration/webhooks/${removing.id}`))) { setRemoving(null); eps.reload(); dels.reload(); } }}>
          {`${removing.name} stops receiving messages now, and anything still waiting to be sent to it is dropped. This cannot be undone.`}
        </Confirm>
      ) : null}
    </>
  );
}

function NewWebhook({ onClose, onDone }: { onClose: () => void; onDone: (secret: string) => void }) {
  const [f, setF] = useState({ name: "", url: "", topics: "" });
  const act = useAction();
  const topics = f.topics.split(",").map((t) => t.trim()).filter(Boolean);
  return (
    <FormSheet title="New webhook" submit="Create webhook" busy={act.busy} error={act.error} disabled={!f.name.trim() || !f.url.trim() || topics.length === 0} onClose={onClose} onSubmit={async () => { const r = await act.run(() => request<{ secret: string }>("POST", "/v1/integration/webhooks", { name: f.name.trim(), url: f.url.trim(), topics })); if (r && typeof r === "object") onDone(r.secret); }}>
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <TextField label="Address (https)" value={f.url} onChange={(v) => setF({ ...f, url: v })} keyboard="url" autoCapitalize="none" />
      <TextField label="Events" hint="Comma separated: an action like employee.create, a family like employee.*, or * for everything" value={f.topics} onChange={(v) => setF({ ...f, topics: v })} autoCapitalize="none" />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Audit and access logs
// ---------------------------------------------------------------------------------------------------------------------

const short = (id: string | null) => (id ? id.slice(0, 8) : "");
/** The entry's detail as "Key: value" pairs instead of raw JSON (D296); cut at 140 characters. */
const brief = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s =
    typeof v === "object" && !Array.isArray(v)
      ? Object.entries(v as Record<string, unknown>)
          .map(([k, x]) => `${statusLabel(k.replace(/([A-Z])/g, "_$1").toLowerCase())}: ${x !== null && typeof x === "object" ? JSON.stringify(x) : String(x)}`)
          .join(" · ")
      : JSON.stringify(v);
  return s.length > 140 ? `${s.slice(0, 140)}…` : s;
};

export function AuditScreen() {
  const [f, setF] = useState({ action: "", entity: "", from: "", to: "" });
  const [applied, setApplied] = useState(f);
  const [offset, setOffset] = useState(0);
  const list = useLoad(() => request<{ items: Array<{ id: string; occurredAt: string; action: string; entity: string; entityId: string | null; actorUserId: string | null; actorRole: string | null; reason: string | null; after: unknown }>; total: number }>("GET", `/v1/audit-log${qs({ ...applied, limit: 25, offset })}`), [applied, offset]);
  const chain = useAction();
  const [result, setResult] = useState<{ ok: boolean; months: Array<{ month: string; entries: number; ok: boolean; firstBadSeq: number | null; problem: string | null; lastScheduledCheck: { at: string; status: string } | null }> } | null>(null);
  const [filters, setFilters] = useState(false);
  return (
    <Body>
      <Intro v="muted" text={"Every change and sign-in event in the company, newest first. Append-only, each entry chained to the one before it. It holds who, what and when, never the value of a hidden detail."} />
      <Card title="Is the log intact?">
        <Button icon="shield-checkmark-outline" label="Check the chain" busy={chain.busy} onPress={async () => { const r = await chain.run(() => request<NonNullable<typeof result>>("GET", "/v1/audit-log/verification")); if (r && typeof r === "object") setResult(r); }} />
        <ErrorNote error={chain.error} />
        {result ? (
          <>
            <Note tone={result.ok ? "accent" : "danger"} message={`${result.ok ? "Every month is intact." : "A problem was found."} ${result.months.reduce((n, m) => n + m.entries, 0)} entries checked across ${result.months.length} months.`} />
            <List>
              {result.months.map((m) => (
                <Item key={m.month} title={m.month} sub={`${m.entries} entries · ${m.ok ? "intact" : `problem at entry ${m.firstBadSeq}: ${m.problem ?? ""}`}`} lines={[m.lastScheduledCheck ? `Last scheduled check: ${m.lastScheduledCheck.status === "ok" ? "intact" : "broken"}, ${fmtInstant(m.lastScheduledCheck.at)}` : "Not yet checked by the schedule"]} />
              ))}
            </List>
          </>
        ) : null}
      </Card>
      <Button small kind="ghost" icon="filter-outline" label={filters ? "Hide filters" : "Filter entries"} onPress={() => setFilters(!filters)} />
      {filters ? (
        <Card title="Find entries">
          <TextField label="Action starts with" hint="For example user. or payroll_run." value={f.action} onChange={(v) => setF({ ...f, action: v })} autoCapitalize="none" />
          <TextField label="Kind of record" hint="For example employee" value={f.entity} onChange={(v) => setF({ ...f, entity: v })} autoCapitalize="none" />
          <DateField label="From" value={f.from} onChange={(v) => setF({ ...f, from: v })} optional />
          <DateField label="To" value={f.to} onChange={(v) => setF({ ...f, to: v })} optional />
          <Button kind="primary" label="Search" onPress={() => { setOffset(0); setApplied(f); }} />
        </Card>
      ) : null}
      <Card>
        <LoadState l={list} what="the log" empty="No entries match." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((e) => (
            <Item key={e.id} title={e.action} sub={`${fmtInstant(e.occurredAt)} · ${e.entity} ${short(e.entityId)}`} lines={[`By ${e.actorRole ?? ""} ${short(e.actorUserId)}`, e.reason, brief(e.after) || null]} />
          ))}
        </List>
        {list.data ? <Pager total={list.data.total} limit={25} offset={offset} onOffset={setOffset} /> : null}
      </Card>
    </Body>
  );
}

export function AccessLogScreen() {
  const [f, setF] = useState({ entity: "", from: "", to: "" });
  const [applied, setApplied] = useState(f);
  const [offset, setOffset] = useState(0);
  const list = useLoad(() => request<{ items: Array<{ id: string; occurredAt: string; actorUserId: string; actorRole: string | null; entity: string; entityId: string; fields: string[]; reason: string }>; total: number }>("GET", `/v1/access-log${qs({ ...applied, limit: 25, offset })}`), [applied, offset]);
  return (
    <Body>
      <Intro v="muted" text={"Each time someone showed hidden details (government numbers, bank accounts, salary) or opened a document: who, which fields, and the reason they gave. The values themselves are never recorded."} />
      <Card title="Find entries">
        <TextField label="Kind of record" hint="For example employee" value={f.entity} onChange={(v) => setF({ ...f, entity: v })} autoCapitalize="none" />
        <DateField label="From" value={f.from} onChange={(v) => setF({ ...f, from: v })} optional />
        <DateField label="To" value={f.to} onChange={(v) => setF({ ...f, to: v })} optional />
        <Button kind="primary" label="Search" onPress={() => { setOffset(0); setApplied(f); }} />
      </Card>
      <Card>
        <LoadState l={list} what="the log" empty="No entries match." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((e) => (
            <Item key={e.id} title={e.fields.join(", ")} sub={`${fmtInstant(e.occurredAt)} · ${e.entity} ${short(e.entityId)}`} lines={[`By ${e.actorRole ?? ""} ${short(e.actorUserId)}`, `Reason: ${e.reason}`]} />
          ))}
        </List>
        {list.data ? <Pager total={list.data.total} limit={25} offset={offset} onOffset={setOffset} /> : null}
      </Card>
    </Body>
  );
}
