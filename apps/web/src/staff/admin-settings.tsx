import { useEffect, useState } from "react";
import { HrPolicyCard } from "./hr-policy";
import { request, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, useAction, IconAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// 13b-4: company settings (name, minimum password length), the look of outgoing messages, message templates, a person's own notification
// settings, and company announcements. The seat limit, plan, region and status are the vendor's and are shown, not edited.

interface Tenant {
  name: string;
  slug: string;
  seatLimit: number;
  region: string;
  planCode: string;
  status: string;
  passwordMinLength: number;
  signIn: { password: boolean; microsoft: boolean; google: boolean; microsoftDirectory: string | null; googleDomain: string | null };
  /** Which of Microsoft / Google this server has credentials for. */
  ssoAvailable: string[];
}
interface Branding {
  displayName: string;
  primaryColor: string;
  footerText: string | null;
}
interface Template {
  key: string;
  category: string;
  subject: string;
  body: string;
  overridden: boolean;
  variables: string[];
}
interface NotifySettings {
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
  digest: string;
}

/** Readable names for the message templates (D230); the technical key is still shown, small, under each. */
const TEMPLATE_NAME: Record<string, string> = {
  "workflow.task_assigned": "Approval needed",
  "workflow.reminder": "Approval reminder",
  "workflow.escalated": "Approval passed up",
  "workflow.step_approved": "Approved by one approver, waiting for the next",
  "workflow.approved": "Request approved",
  "workflow.rejected": "Request declined",
  "workflow.cancelled": "Request cancelled",
  "workflow.expired": "Request expired",
  "document.expiring": "Document expiring",
  "announcement.published": "New announcement",
  "employee.probation_ending": "Probation ending",
  "leave.min_use_reminder": "Leave still to be used",
  "support.access_requested": "Support access requested",
};

export function SettingsPage({ me }: { me: Me }) {
  const isOwner = me.permissions.includes("tenant.manage");
  const tenant = useLoad(() => request<Tenant>("GET", "/v1/tenant"), []);
  const branding = useLoad(() => request<Branding>("GET", "/v1/notifications/branding"), []);
  const templates = useLoad(() => request<{ templates: Template[] }>("GET", "/v1/notifications/templates"), []);
  const mine = useLoad(() => request<NotifySettings>("GET", "/v1/notifications/settings"), []);
  const [co, setCo] = useState<{ name: string; min: string } | null>(null);
  const [br, setBr] = useState<Branding | null>(null);
  const [my, setMy] = useState<NotifySettings | null>(null);
  const [edit, setEdit] = useState<Template | null>(null);
  const [reset, setReset] = useState<Template | null>(null);
  const companyAct = useAction();
  const brandAct = useAction();
  const myAct = useAction();
  const resetAct = useAction();
  useEffect(() => {
    if (tenant.data) setCo({ name: tenant.data.name, min: String(tenant.data.passwordMinLength) });
  }, [tenant.data]);
  useEffect(() => {
    if (branding.data) setBr(branding.data);
  }, [branding.data]);
  useEffect(() => {
    if (mine.data) setMy(mine.data);
  }, [mine.data]);

  return (
    <>
      <PageHeading>Company settings</PageHeading>
      {/* the three short forms side by side, the templates table full width under them (D279) */}
      <div className="settings-grid">
      <HrPolicyCard me={me} />
      <Card title="Company">
        {tenant.loading ? <Loading what="the company" /> : <ErrorNote error={tenant.error} />}
        {tenant.data && co ? (
          <>
            <dl className="facts">
              <div>
                <dt>Company ID (used to sign in)</dt>
                <dd>{tenant.data.slug}</dd>
              </div>
              <div>
                <dt>Seats you may use</dt>
                <dd>{tenant.data.seatLimit}</dd>
              </div>
              <div>
                <dt>Region</dt>
                <dd>{tenant.data.region.toUpperCase()}</dd>
              </div>
              <div>
                <dt>Plan</dt>
                <dd>{tenant.data.planCode}</dd>
              </div>
            </dl>
            {isOwner ? (
              <Form
                label="Company settings"
                onSubmit={async () => {
                  const ok = await companyAct.run(() => request("PATCH", "/v1/tenant", { name: co.name.trim(), passwordMinLength: Number(co.min) }), "Company settings saved.");
                  if (ok) tenant.reload();
                }}
              >
                <TextField label="Company name" value={co.name} onChange={(v) => setCo({ ...co, name: v })} required />
                <TextField label="Minimum password length" value={co.min} onChange={(v) => setCo({ ...co, min: v })} inputMode="numeric" hint="From 8 to 128. Longer is safer. It applies to passwords chosen from now on." />
                <ErrorNote error={companyAct.error} />
                <Status message={companyAct.done} />
                <button type="submit" className="primary" disabled={companyAct.busy || !co.name.trim()}>
                  Save company settings
                </button>
              </Form>
            ) : (
              <p className="muted">Only an owner can change these settings.</p>
            )}
          </>
        ) : null}
      </Card>

      <SignInCard tenant={tenant.data} isOwner={isOwner} onSaved={() => tenant.reload()} />

      <Card title="The look of messages">
        {branding.loading ? <Loading what="branding" /> : <ErrorNote error={branding.error} />}
        {br ? (
          isOwner ? (
            <Form
              label="The look of messages"
              onSubmit={async () => {
                const ok = await brandAct.run(() => request("PUT", "/v1/notifications/branding", { displayName: br.displayName.trim(), primaryColor: br.primaryColor.trim(), footerText: br.footerText?.trim() ? br.footerText.trim() : null }), "Branding saved.");
                if (ok !== undefined) branding.reload();
              }}
            >
              <TextField label="Name shown on messages" value={br.displayName} onChange={(v) => setBr({ ...br, displayName: v })} required />
              <TextField label="Brand colour" value={br.primaryColor} onChange={(v) => setBr({ ...br, primaryColor: v })} hint="A colour like #1F4E79" />
              <TextField label="Footer text" value={br.footerText ?? ""} onChange={(v) => setBr({ ...br, footerText: v })} />
              <ErrorNote error={brandAct.error} />
              <Status message={brandAct.done} />
              <button type="submit" className="primary" disabled={brandAct.busy}>
                Save the look of messages
              </button>
            </Form>
          ) : (
            <p>{br.displayName}</p>
          )
        ) : null}
      </Card>

      <Card title="My notification settings">
        {mine.loading ? <Loading what="your settings" /> : <ErrorNote error={mine.error} />}
        {my ? (
          <Form
            label="My notification settings"
            onSubmit={async () => {
              const ok = await myAct.run(() => request("PUT", "/v1/notifications/settings", { quietStart: my.quietStart || null, quietEnd: my.quietEnd || null, timezone: my.timezone, digest: my.digest }), "Notification settings saved.");
              if (ok !== undefined) mine.reload();
            }}
          >
            <p className="muted">These are for you only. Urgent messages are always delivered at once.</p>
            <div className="row settings-pair">
              <TextField label="Quiet hours start" type="time" value={my.quietStart ?? ""} onChange={(v) => setMy({ ...my, quietStart: v })} />
              <TextField label="Quiet hours end" type="time" value={my.quietEnd ?? ""} onChange={(v) => setMy({ ...my, quietEnd: v })} />
            </div>
            <TextField label="Time zone" value={my.timezone} onChange={(v) => setMy({ ...my, timezone: v })} />
            <SelectField label="Email digest" value={my.digest} onChange={(v) => setMy({ ...my, digest: v })} options={[{ value: "off", label: "Send each email at once" }, { value: "daily", label: "One email a day" }]} />
            <ErrorNote error={myAct.error} />
            <Status message={myAct.done} />
            <button type="submit" className="primary" disabled={myAct.busy}>
              Save my notification settings
            </button>
          </Form>
        ) : null}
      </Card>
      </div>

      <Card
        title="Message templates"
        info={<p>The words of the emails and notices the system sends. Words in double braces are filled in for each message. A changed template can be reset to the standard text.</p>}
      >
        {templates.loading ? <Loading what="templates" /> : <ErrorNote error={templates.error} />}
        {templates.data ? (
          <DataTable caption="Message templates in use">
            <thead>
              <tr>
                <th scope="col">Template</th>
                <th scope="col">Subject</th>
                <th scope="col">State</th>
                {isOwner ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {templates.data.templates.map((t) => (
                <tr key={t.key}>
                  <th scope="row">
                    <span className="tpl-name">{TEMPLATE_NAME[t.key] ?? t.key}</span>
                    <code className="tpl-key">{t.key}</code>
                  </th>
                  <td>{t.subject}</td>
                  <td>{t.overridden ? "Customised" : "Standard"}</td>
                  {isOwner ? (
                    <td>
                      <div className="row">
                        <IconAction icon="edit" tip="Edit" label={`Edit template: ${t.key}`} onClick={() => setEdit(t)} />
                        {t.overridden ? (
                          <button type="button" onClick={() => setReset(t)} aria-label={`Reset template: ${t.key}`}>
                            Reset
                          </button>
                        ) : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {edit ? <TemplateDialog t={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); templates.reload(); }} /> : null}
      {reset ? (
        <Confirm
          title="Reset this template?"
          confirmLabel="Reset to the standard text"
          busy={resetAct.busy}
          error={resetAct.error}
          onCancel={() => setReset(null)}
          onConfirm={async () => {
            const ok = await resetAct.run(async () => {
              await request("DELETE", `/v1/notifications/templates?key=${encodeURIComponent(reset.key)}`);
              return true;
            });
            if (ok) {
              setReset(null);
              templates.reload();
            }
          }}
        >
          <p>Your wording for {reset.key} is replaced by the standard text.</p>
        </Confirm>
      ) : null}
    </>
  );
}

function TemplateDialog({ t, onClose, onDone }: { t: Template; onClose: () => void; onDone: () => void }) {
  const [subject, setSubject] = useState(t.subject);
  const [body, setBody] = useState(t.body);
  const act = useAction();
  return (
    <Dialog title={`Edit template: ${t.key}`} onClose={onClose}>
      <Form label="Edit template" onSubmit={async () => { const r = await act.run(() => request("PUT", "/v1/notifications/templates", { key: t.key, subject, body })); if (r !== undefined) onDone(); }}>
        <TextField label="Subject" value={subject} onChange={setSubject} required />
        <Field label="Message" hint={`Fill-ins you may use: ${t.variables.map((v) => `{{${v}}}`).join(", ")}`}>
          {(p) => <textarea {...p} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !subject.trim() || !body.trim()}>
            Save template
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
// Announcements
// ---------------------------------------------------------------------------------------------------------------------

interface Announcement {
  id: string;
  title: string;
  body: string;
  audience: string;
  publishAt: string;
  expiresAt: string | null;
  postedBy?: { name: string; position: string | null } | null;
}

/** "Posted by Liza Ramos, HR Manager" (D197). */
export const posterText = (p: { name: string; position: string | null } | null | undefined): string | null => (p ? (p.position ? `${p.name}, ${p.position}` : p.name) : null);

export function AnnouncementsPage() {
  const list = useLoad(() => request<{ items: Announcement[] }>("GET", "/v1/announcements/manage"), []);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Announcement | null>(null);
  const act = useAction();
  return (
    <>
      <div className="page-head">
        <PageHeading info={<p>Notices that appear on everyone's home page (or only on managers') until they expire.</p>}>Announcements</PageHeading>
        <AddButton label="New announcement" onClick={() => setAdding(true)} />
      </div>
      {list.loading ? <Loading what="announcements" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption="Announcements, newest first">
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Posted by</th>
              <th scope="col">For</th>
              <th scope="col">Published</th>
              <th scope="col">Expires</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={6}>No announcements.</td>
              </tr>
            ) : (
              list.data.items.map((a) => (
                <tr key={a.id}>
                  <th scope="row">{a.title}</th>
                  <td>{posterText(a.postedBy) ?? ""}</td>
                  <td>{a.audience === "managers" ? "Managers" : "Everyone"}</td>
                  <td>{fmtDate(a.publishAt)}</td>
                  <td>{a.expiresAt ? fmtDate(a.expiresAt) : "Does not expire"}</td>
                  <td>
                    <IconAction icon="trash" tip="Delete" label={`Delete announcement: ${a.title}`} onClick={() => setRemoving(a)} danger />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {adding ? <AnnouncementDialog onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} /> : null}
      {removing ? (
        <Confirm
          title="Delete this announcement?"
          confirmLabel="Delete announcement"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("DELETE", `/v1/announcements/${removing.id}`);
              return true;
            });
            if (ok) {
              setRemoving(null);
              list.reload();
            }
          }}
        >
          <p>"{removing.title}" disappears from everyone's home page.</p>
        </Confirm>
      ) : null}
    </>
  );
}

/** Ready-made starting points HR can pick and then edit (D197). Plain examples, no statutory figures: the dates are left for HR to fill in. */
export const ANNOUNCEMENT_SAMPLES: Array<{ key: string; label: string; title: string; body: string; audience: "all" | "managers" }> = [
  { key: "holiday", label: "Holiday: office closed", title: "Office closed for the holiday", body: "The office is closed on [date] for [holiday]. Work resumes on [date]. If you are scheduled to work, your manager will confirm your shift.", audience: "all" },
  { key: "cutoff", label: "Payroll cut-off reminder", title: "Payroll cut-off on [date]", body: "Please file leave, overtime and punch fixes on or before [date] so they are included in this pay. Requests filed after the cut-off go to the next pay.", audience: "all" },
  { key: "approve", label: "Managers: approve before cut-off", title: "Please clear your approvals by [date]", body: "Payroll closes on [date]. Please approve or decline your team's leave, overtime and punch fixes in Approvals before then.", audience: "managers" },
  { key: "policy", label: "Policy update", title: "Updated [policy name]", body: "We have updated the [policy name], effective [date]. The main change: [summary]. The full policy is with HR; ask us if you have questions.", audience: "all" },
  { key: "welcome", label: "Welcome a new colleague", title: "Please welcome [name]", body: "[Name] joins us as [position] in [department] on [date]. Say hello when you see them!", audience: "all" },
  { key: "event", label: "Company event", title: "[Event] on [date]", body: "Join us for [event] on [date] at [time], [place]. Please tell HR by [date] if you can come.", audience: "all" },
];

export function AnnouncementDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", body: "", audience: "all", expires: "" });
  const [sample, setSample] = useState("");
  const act = useAction();
  // a sample's [placeholders] must be filled in before it can be published
  const unfilled = /\[[^\]]+\]/.test(f.title + f.body);
  const pick = (key: string) => {
    setSample(key);
    const s = ANNOUNCEMENT_SAMPLES.find((x) => x.key === key);
    if (s) setF({ ...f, title: s.title, body: s.body, audience: s.audience });
  };
  return (
    <Dialog title="New announcement" onClose={onClose}>
      <Form label="New announcement" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/announcements", { title: f.title.trim(), body: f.body.trim(), audience: f.audience, ...(f.expires ? { expiresAt: `${f.expires}T23:59:59+08:00` } : {}) })); if (r !== undefined) onDone(); }}>
        <SelectField label="Start from a sample (optional)" value={sample} onChange={pick} options={ANNOUNCEMENT_SAMPLES.map((s) => ({ value: s.key, label: s.label }))} empty="Write my own" hint="Fills in the title and message; replace the parts in [brackets] before you publish." />
        <TextField label="Title" value={f.title} onChange={(v) => setF({ ...f, title: v })} required />
        <Field label="Message">{(p) => <textarea {...p} rows={4} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />}</Field>
        <SelectField label="Who sees it" value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={[{ value: "all", label: "Everyone" }, { value: "managers", label: "Managers only" }]} hint="They also get it by e-mail and in Notifications when you publish (unless they turned off HR e-mails)." />
        <TextField label="Hide after (optional)" type="date" value={f.expires} onChange={(v) => setF({ ...f, expires: v })} />
        {unfilled ? <p className="hint">Replace the parts in [brackets] before you publish.</p> : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.title.trim() || !f.body.trim() || unfilled}>
            Publish announcement
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** How people sign in (D324): the password form, Microsoft, Google. At least one stays on; a way this server has no credentials for cannot be switched on. */
function SignInCard({ tenant, isOwner, onSaved }: { tenant: Tenant | null; isOwner: boolean; onSaved: () => void }) {
  const [f, setF] = useState<{ password: boolean; microsoft: boolean; google: boolean; directory: string; domain: string } | null>(null);
  const act = useAction();
  useEffect(() => {
    if (tenant?.signIn) setF({ password: tenant.signIn.password, microsoft: tenant.signIn.microsoft, google: tenant.signIn.google, directory: tenant.signIn.microsoftDirectory ?? "", domain: tenant.signIn.googleDomain ?? "" });
  }, [tenant]);
  if (!tenant || !f) return null;
  const has = (p: string) => tenant.ssoAvailable.includes(p);
  const box = (key: "password" | "microsoft" | "google", label: string, hint: string, disabled = false) => (
    <label className="check">
      <input type="checkbox" checked={f[key]} disabled={disabled || !isOwner} onChange={(e) => setF({ ...f, [key]: e.target.checked })} /> <span><strong>{label}</strong> <span className="muted">{hint}</span></span>
    </label>
  );
  return (
    <Card title="How people sign in">
      <p className="muted">People pick one of the ways you switch on. Someone can only sign in with Microsoft or Google if you have already added them here with the same e-mail address.</p>
      <Form
        label="How people sign in"
        onSubmit={async () => {
          const ok = await act.run(
            () => request("PATCH", "/v1/tenant/sign-in", { password: f.password, microsoft: f.microsoft, google: f.google, microsoftDirectory: f.directory.trim() || null, googleDomain: f.domain.trim() || null }),
            "Sign-in settings saved.",
          );
          if (ok) onSaved();
        }}
      >
        {box("password", "E-mail and password", "")}
        {box("microsoft", "Microsoft", has("microsoft") ? "Work or school accounts (Microsoft 365, Outlook)" : "Not set up on this server yet", !has("microsoft"))}
        {f.microsoft || has("microsoft") ? (
          <TextField label="Microsoft 365 directory (tenant) ID" value={f.directory} onChange={(v) => setF({ ...f, directory: v })} hint="Required for Microsoft. Only people of your own Microsoft 365 are let in. Find it in Microsoft Entra, under Overview." />
        ) : null}
        {box("google", "Google", has("google") ? "Gmail and Google Workspace accounts" : "Not set up on this server yet", !has("google"))}
        {f.google || has("google") ? (
          <TextField label="Your Google Workspace domain" value={f.domain} onChange={(v) => setF({ ...f, domain: v })} hint="Required to switch Google on, for example acme.com. Only accounts of this domain can sign in." />
        ) : null}
        <ErrorNote error={act.error} />
        <Status message={act.done} />
        {isOwner ? (
          <button type="submit" className="primary" disabled={act.busy}>
            Save sign-in settings
          </button>
        ) : (
          <p className="muted">Only an owner can change these settings.</p>
        )}
      </Form>
    </Card>
  );
}
