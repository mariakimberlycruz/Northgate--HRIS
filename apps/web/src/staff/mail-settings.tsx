import { useEffect, useState } from "react";
import { request, type Me } from "../api";
import { Form, SelectField, TextField, useAction } from "../kit";
import { Card, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// Email settings (D188): the company's own mail server. When it is switched on, every e-mail the company sends (approval notices,
// invitations, password resets) goes out through it, from its address. When it is off, the system's server is used (in development,
// the local Mailpit inbox). Approval notices go to each person's work e-mail; invitations and password resets to their sign-in e-mail.

interface MailSettings {
  configured: boolean;
  enabled: boolean;
  host: string;
  port: number;
  security: "ssl" | "starttls" | "none";
  username: string | null;
  hasPassword: boolean;
  fromAddress: string;
  fromName: string | null;
  lastTest: { at: string; ok: boolean; error: string | null } | null;
}

const PRESETS: Record<string, { host: string; port: number; security: MailSettings["security"]; hint: string }> = {
  m365: { host: "smtp.office365.com", port: 587, security: "starttls", hint: "Microsoft 365: sign in with the mailbox address; the account needs SMTP sending allowed by your Microsoft 365 admin." },
  gmail: { host: "smtp.gmail.com", port: 587, security: "starttls", hint: "Gmail / Google Workspace: use an app password (Google Account > Security > App passwords), not the normal password." },
};

export function MailSettingsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("tenant.manage");
  const loaded = useLoad(() => request<MailSettings>("GET", "/v1/mail-settings"), []);
  const [f, setF] = useState({ enabled: false, host: "", port: "587", security: "starttls" as MailSettings["security"], username: "", password: "", fromAddress: "", fromName: "" });
  const [hint, setHint] = useState<string | null>(null);
  const [testTo, setTestTo] = useState(me.email ?? "");
  const [done, setDone] = useState<string | null>(null);
  const save = useAction();
  const test = useAction();
  const [result, setResult] = useState<{ ok: boolean; error: string | null } | null>(null);

  useEffect(() => {
    const s = loaded.data;
    if (s) setF({ enabled: s.enabled, host: s.host, port: String(s.port), security: s.security, username: s.username ?? "", password: "", fromAddress: s.fromAddress, fromName: s.fromName ?? "" });
  }, [loaded.data]);

  async function onSave() {
    const body: Record<string, unknown> = {
      enabled: f.enabled, host: f.host.trim(), port: Number(f.port), security: f.security, username: f.username.trim() || null,
      fromAddress: f.fromAddress.trim(), fromName: f.fromName.trim() || null,
    };
    if (f.password) body["password"] = f.password; // left empty = keep the saved one
    const r = await save.run(() => request<MailSettings>("PUT", "/v1/mail-settings", body));
    if (r) {
      setF({ ...f, password: "" });
      setDone(r.enabled ? "Saved. The company's e-mails now go out through this server. Send a test to check it." : "Saved, but switched off: e-mails still go out through the system's server.");
      loaded.reload();
    }
  }
  async function onTest() {
    setResult(null);
    const r = await test.run(() => request<{ ok: boolean; error: string | null }>("POST", "/v1/mail-settings/test", { to: testTo.trim() }));
    if (r) {
      setResult(r);
      loaded.reload();
    }
  }

  const s = loaded.data;
  return (
    <>
      <PageHeading
        info={
          <p>
            Which mail server sends your company's e-mails. Approval notices go to each person's <strong>work e-mail</strong> (People &gt; employee); invitations and password resets go to their <strong>sign-in e-mail</strong>.
          </p>
        }
      >
        Email settings
      </PageHeading>
      {loaded.loading ? <Loading what="email settings" /> : <ErrorNote error={loaded.error} />}
      <Status message={done} />
      {s ? (
        <Card title={s.configured && s.enabled ? `Sending through ${s.host}` : "Sending through the system's mail server"}>
          <p className="muted">
            {s.configured && s.enabled
              ? `From ${s.fromName ? `${s.fromName} <${s.fromAddress}>` : s.fromAddress}.`
              : "Your company has not switched on its own server. In this demo the system's server is the local inbox at http://localhost:8026: nothing reaches real mailboxes."}
            {s.lastTest ? ` Last test ${fmtDate(s.lastTest.at.slice(0, 10))}: ${s.lastTest.ok ? "worked" : `failed (${s.lastTest.error ?? "no answer"})`}.` : ""}
          </p>
        </Card>
      ) : null}
      {s ? (
        <fieldset disabled={!canManage} className="plain-fieldset">
          <Card title="Your company's mail server">
            <Form label="Mail server" onSubmit={onSave}>
              <label className="check">
                <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send the company's e-mails through this server
              </label>
              <SelectField
                label="Quick fill (optional)"
                value=""
                onChange={(k) => {
                  const p = PRESETS[k];
                  if (p) {
                    setF({ ...f, host: p.host, port: String(p.port), security: p.security });
                    setHint(p.hint);
                  }
                }}
                options={[{ value: "m365", label: "Microsoft 365 / Outlook" }, { value: "gmail", label: "Gmail / Google Workspace" }]}
                empty="Choose a provider to fill the server fields"
              />
              {hint ? <p className="hint">{hint}</p> : null}
              <TextField label="Server (host)" value={f.host} onChange={(v) => setF({ ...f, host: v })} required hint="For example smtp.office365.com" autoComplete="off" />
              <TextField label="Port" value={f.port} onChange={(v) => setF({ ...f, port: v.replace(/\D/g, "") })} required inputMode="numeric" hint="587 (most common), 465, 25 or 2525" />
              <SelectField label="Security" value={f.security} onChange={(v) => setF({ ...f, security: v as MailSettings["security"] })} options={[{ value: "starttls", label: "STARTTLS (port 587)" }, { value: "ssl", label: "SSL/TLS (port 465)" }, { value: "none", label: "None (local test server only)" }]} />
              <TextField label="Username" value={f.username} onChange={(v) => setF({ ...f, username: v })} autoComplete="off" hint="Usually the full e-mail address of the sending mailbox" />
              <Field label="Password" hint={s.hasPassword ? "A password is saved. Leave this empty to keep it." : "Stored encrypted. Never shown again."}>
                {(p) => <input {...p} type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />}
              </Field>
              <TextField label="Send from (address)" value={f.fromAddress} onChange={(v) => setF({ ...f, fromAddress: v })} required hint="Most servers only allow the mailbox you sign in with, or an alias of it" autoComplete="off" />
              <TextField label="Sender name" value={f.fromName} onChange={(v) => setF({ ...f, fromName: v })} hint='For example "Acme HR"' maxLength={100} />
              <ErrorNote error={save.error} />
              <button type="submit" className="primary" disabled={save.busy}>
                {save.busy ? "Saving…" : "Save"}
              </button>
            </Form>
          </Card>
          {s.configured ? (
            <Card title="Send a test e-mail">
              <Form label="Send a test e-mail" onSubmit={onTest}>
                <TextField label="Send to" value={testTo} onChange={setTestTo} required autoComplete="email" />
                <ErrorNote error={test.error} />
                {result?.ok ? <Status message={`Sent. Check the inbox of ${testTo}.`} /> : null}
                {result && !result.ok ? <ErrorNote error={`It did not go: ${result.error ?? "no answer from the server"}`} /> : null}
                <button type="submit" disabled={test.busy}>
                  {test.busy ? "Sending…" : "Send test"}
                </button>
              </Form>
            </Card>
          ) : null}
        </fieldset>
      ) : null}
      {!canManage ? <p className="hint">Only the owner can change the mail server.</p> : null}
    </>
  );
}
