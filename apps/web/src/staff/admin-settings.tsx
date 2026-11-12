import { useEffect, useState } from "react";
import { request, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, useAction } from "../kit";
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

      <Card title="Message templates">
        <p className="muted">The words of the emails and notices the system sends. Words in double braces are filled in for each message. A changed template can be reset to the standard text.</p>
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
                  <th scope="row">{t.key}</th>
                  <td>{t.subject}</td>
                  <td>{t.overridden ? "Customised" : "Standard"}</td>
                  {isOwner ? (
                    <td>
                      <div className="row">
                        <button type="button" onClick={() => setEdit(t)} aria-label={`Edit template: ${t.key}`}>
                          Edit
                        </button>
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
            <TextField label="Quiet hours start" type="time" value={my.quietStart ?? ""} onChange={(v) => setMy({ ...my, quietStart: v })} />
            <TextField label="Quiet hours end" type="time" value={my.quietEnd ?? ""} onChange={(v) => setMy({ ...my, quietEnd: v })} />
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
}

export function AnnouncementsPage() {
  const list = useLoad(() => request<{ items: Announcement[] }>("GET", "/v1/announcements/manage"), []);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Announcement | null>(null);
  const act = useAction();
  return (
    <>
      <PageHeading>Announcements</PageHeading>
      <p className="muted">Notices that appear on everyone's home page (or only on managers') until they expire.</p>
      {list.loading ? <Loading what="announcements" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption="Announcements, newest first">
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">For</th>
              <th scope="col">Published</th>
              <th scope="col">Expires</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={5}>No announcements.</td>
              </tr>
            ) : (
              list.data.items.map((a) => (
                <tr key={a.id}>
                  <th scope="row">{a.title}</th>
                  <td>{a.audience === "managers" ? "Managers" : "Everyone"}</td>
                  <td>{fmtDate(a.publishAt)}</td>
                  <td>{a.expiresAt ? fmtDate(a.expiresAt) : "Does not expire"}</td>
                  <td>
                    <button type="button" onClick={() => setRemoving(a)} aria-label={`Delete announcement: ${a.title}`}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      <button type="button" className="primary" onClick={() => setAdding(true)}>
        New announcement…
      </button>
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

function AnnouncementDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", body: "", audience: "all", expires: "" });
  const act = useAction();
  return (
    <Dialog title="New announcement" onClose={onClose}>
      <Form label="New announcement" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/announcements", { title: f.title.trim(), body: f.body.trim(), audience: f.audience, ...(f.expires ? { expiresAt: `${f.expires}T23:59:59+08:00` } : {}) })); if (r !== undefined) onDone(); }}>
        <TextField label="Title" value={f.title} onChange={(v) => setF({ ...f, title: v })} required />
        <Field label="Message">{(p) => <textarea {...p} rows={4} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />}</Field>
        <SelectField label="Who sees it" value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={[{ value: "all", label: "Everyone" }, { value: "managers", label: "Managers only" }]} />
        <TextField label="Hide after (optional)" type="date" value={f.expires} onChange={(v) => setF({ ...f, expires: v })} />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.title.trim() || !f.body.trim()}>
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
