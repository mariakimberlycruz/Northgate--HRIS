import { useState } from "react";
import { request, type Me } from "../api";
import { Confirm, Dialog, Form, TextField, statusLabel, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, PageHeading, Status, useLoad } from "../ui";

// 13b-4: users and roles, invitations, the account controls for a compromised or departing person, seat usage, and the page where an invited
// person (or someone whose password was reset) sets their password. The API decides what each person may do: an owner for anyone with a
// privileged role, never on yourself, and an HR administrator for ordinary users. The screen only offers what is likely to be allowed.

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

type Action = "roles" | "disable" | "sessions" | "mfa" | "password";

const linkFor = (slug: string, token: string): string => `${window.location.origin}${window.location.pathname}#/activate?company=${encodeURIComponent(slug)}&token=${encodeURIComponent(token)}`;

export function UsersPage({ me }: { me: Me }) {
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users"), []);
  const roles = useLoad(() => request<{ roles: RoleRow[] }>("GET", "/v1/roles"), []);
  const seats = useLoad(() => request<{ limit: number; used: number; available: number }>("GET", "/v1/tenant/seats").catch(() => null), []);
  const tenant = useLoad(() => request<{ slug: string }>("GET", "/v1/tenant").catch(() => null), []);
  const [inviting, setInviting] = useState(false);
  const [target, setTarget] = useState<{ user: UserRow; action: Action } | null>(null);
  const [link, setLink] = useState<{ title: string; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const isOwner = me.roles.includes("owner");
  const canManage = me.permissions.includes("user.manage");
  const roleName = (k: string) => roles.data?.roles.find((r) => r.key === k)?.name ?? statusLabel(k);
  const mayAct = (u: UserRow) => canManage && u.id !== me.userId && (isOwner || !u.roles.some((r) => PRIVILEGED.includes(r)));

  return (
    <>
      <PageHeading>Users and roles</PageHeading>
      <Status message={note} />
      {seats.data ? (
        <p>
          <strong>
            {seats.data.used} of {seats.data.limit} seats in use
          </strong>{" "}
          ({seats.data.available} free). A seat is a person who can sign in.
        </p>
      ) : null}
      {users.loading ? <Loading what="people" /> : <ErrorNote error={users.error} />}
      {users.data ? (
        <DataTable caption="People who can sign in">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
              <th scope="col">Status</th>
              <th scope="col">Two-step</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.data.users.map((u) => (
              <tr key={u.id}>
                <th scope="row">{u.displayName}</th>
                <td>{u.email}</td>
                <td>{u.roles.map(roleName).join(", ")}</td>
                <td>{statusLabel(u.status)}</td>
                <td>{u.mfaEnrolled ? "On" : "Not set up"}</td>
                <td>
                  {u.id === me.userId ? (
                    <span className="muted">This is you</span>
                  ) : mayAct(u) && u.status !== "disabled" ? (
                    <div className="row">
                      <button type="button" onClick={() => setTarget({ user: u, action: "roles" })} aria-label={`Change roles of ${u.displayName}`}>
                        Roles
                      </button>
                      <button type="button" onClick={() => setTarget({ user: u, action: "sessions" })} aria-label={`End sessions of ${u.displayName}`}>
                        End sessions
                      </button>
                      {u.status === "active" ? (
                        <>
                          <button type="button" onClick={() => setTarget({ user: u, action: "mfa" })} aria-label={`Reset two-step verification of ${u.displayName}`}>
                            Reset two-step
                          </button>
                          <button type="button" onClick={() => setTarget({ user: u, action: "password" })} aria-label={`Reset password of ${u.displayName}`}>
                            Reset password
                          </button>
                        </>
                      ) : null}
                      <button type="button" onClick={() => setTarget({ user: u, action: "disable" })} aria-label={`Disable ${u.displayName}`}>
                        Disable
                      </button>
                    </div>
                  ) : (
                    <span className="muted">{u.status === "disabled" ? "No actions" : mayAct(u) ? "" : "Only an owner can change this person"}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {canManage ? (
        <button type="button" className="primary" onClick={() => setInviting(true)}>
          Invite a user…
        </button>
      ) : null}
      {inviting && roles.data ? (
        <InviteDialog
          roles={roles.data.roles.filter((r) => !NOT_GRANTABLE.includes(r.key) && (isOwner || !PRIVILEGED.includes(r.key)))}
          onClose={() => setInviting(false)}
          onDone={(token) => {
            setInviting(false);
            users.reload();
            seats.reload();
            setLink({ title: "Invitation created", text: linkFor(tenant.data?.slug ?? "", token) });
          }}
        />
      ) : null}
      {target?.action === "roles" && roles.data ? (
        <RolesDialog user={target.user} roles={roles.data.roles.filter((r) => !NOT_GRANTABLE.includes(r.key) && (isOwner || !PRIVILEGED.includes(r.key)))} onClose={() => setTarget(null)} onDone={() => { setTarget(null); users.reload(); }} />
      ) : null}
      {target && target.action !== "roles" ? (
        <AccountAction
          user={target.user}
          action={target.action}
          onClose={() => setTarget(null)}
          onDone={(message, token) => {
            setTarget(null);
            users.reload();
            if (token) setLink({ title: "Password reset link", text: linkFor(tenant.data?.slug ?? "", token) });
            else setNote(message);
          }}
        />
      ) : null}
      {link ? (
        <Dialog title={link.title} onClose={() => setLink(null)}>
          <p>Give this link to the person by a safe channel (not in a chat or an open email thread). It works once and expires in 7 days. It is shown now and not kept anywhere.</p>
          <p>
            <code className="wrap">{link.text}</code>
          </p>
          <button type="button" className="primary" onClick={() => setLink(null)}>
            Close
          </button>
        </Dialog>
      ) : null}
      <Card title="Reading this page">
        <p className="muted">An owner can change anyone except themselves. An HR administrator can manage people who do not hold a privileged role (owner, HR administrator, payroll officer, payroll approver). Disabling a person ends their sessions at once and frees the seat; it cannot be undone from here.</p>
      </Card>
    </>
  );
}

function InviteDialog({ roles, onClose, onDone }: { roles: RoleRow[]; onClose: () => void; onDone: (token: string) => void }) {
  const [f, setF] = useState({ email: "", name: "" });
  const [keys, setKeys] = useState<string[]>([]);
  const act = useAction();
  return (
    <Dialog title="Invite a user" onClose={onClose}>
      <Form label="Invite a user" onSubmit={async () => { const r = await act.run(() => request<{ inviteToken: string }>("POST", "/v1/users", { email: f.email.trim(), displayName: f.name.trim(), roleKeys: keys })); if (r) onDone(r.inviteToken); }}>
        <TextField label="Work email" type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} required autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <fieldset>
          <legend>Roles</legend>
          {roles.map((r) => (
            <label key={r.key} className="check">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((s) => (e.target.checked ? [...s, r.key] : s.filter((x) => x !== r.key)))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.email.trim() || !f.name.trim() || keys.length === 0}>
            {act.busy ? "Creating…" : "Send invitation"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function RolesDialog({ user, roles, onClose, onDone }: { user: UserRow; roles: RoleRow[]; onClose: () => void; onDone: () => void }) {
  const [keys, setKeys] = useState<string[]>(user.roles);
  const act = useAction();
  return (
    <Dialog title={`Change roles of ${user.displayName}`} onClose={onClose}>
      <Form label="Change roles" onSubmit={async () => { const r = await act.run(() => request("PUT", `/v1/users/${user.id}/roles`, { roleKeys: keys })); if (r !== undefined) onDone(); }}>
        <fieldset>
          <legend>Roles</legend>
          {roles.map((r) => (
            <label key={r.key} className="check">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((s) => (e.target.checked ? [...s, r.key] : s.filter((x) => x !== r.key)))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <p className="muted">A person must keep at least one role, and a company must keep at least one owner.</p>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || keys.length === 0}>
            Save roles
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

const COPY: Record<Exclude<Action, "roles">, { title: string; confirm: string; body: (n: string) => string; path: string; done: string }> = {
  disable: { title: "Disable this account?", confirm: "Disable account", body: (n) => `${n} will be signed out everywhere at once and will not be able to sign in. Their seat is freed. This cannot be undone from this screen.`, path: "disable", done: "Account disabled." },
  sessions: { title: "End all sessions?", confirm: "End sessions", body: (n) => `${n} will be signed out of every device now. They can sign in again with their password.`, path: "revoke-sessions", done: "Sessions ended." },
  mfa: { title: "Reset two-step verification?", confirm: "Reset two-step verification", body: (n) => `${n}'s authenticator is removed and every session ends. They must set up two-step verification again when they next sign in.`, path: "reset-mfa", done: "Two-step verification reset." },
  password: { title: "Reset password?", confirm: "Reset password", body: (n) => `${n}'s password stops working now and every session ends. You get a one-time link for them to choose a new one.`, path: "reset-password", done: "Password reset." },
};

function AccountAction({ user, action, onClose, onDone }: { user: UserRow; action: Exclude<Action, "roles">; onClose: () => void; onDone: (message: string, token?: string) => void }) {
  const c = COPY[action];
  const act = useAction();
  return (
    <Confirm
      title={c.title}
      confirmLabel={c.confirm}
      busy={act.busy}
      error={act.error}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await act.run(() => request<{ inviteToken?: string }>("POST", `/v1/users/${user.id}/${c.path}`, {}));
        if (r) onDone(`${c.done} (${user.displayName})`, r.inviteToken);
      }}
    >
      <p>{c.body(user.displayName)}</p>
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Activation: the page an invitation or password-reset link opens (no sign-in needed)
// ---------------------------------------------------------------------------------------------------------------------

export function ActivatePage({ company, token }: { company: string; token: string }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [done, setDone] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const act = useAction();
  async function go() {
    setMismatch(false);
    if (pw !== again) {
      setMismatch(true);
      return;
    }
    const ok = await act.run(async () => {
      await request("POST", "/v1/auth/activate", { tenantSlug: company, token, password: pw });
      return true;
    });
    setPw("");
    setAgain("");
    if (ok) setDone(true);
  }
  return (
    <main id="main" className="login">
      <PageHeading>Activate your account</PageHeading>
      {done ? (
        <>
          <p role="status">Your account is ready. You can sign in now.</p>
          <a className="button primary" href="#/">
            Go to sign in
          </a>
        </>
      ) : !company || !token ? (
        <p role="alert" className="note note-error">
          This link is incomplete. Ask your administrator for a new one.
        </p>
      ) : (
        <Form label="Choose a password" onSubmit={go}>
          <p>Company: {company}. Choose a password you do not use anywhere else.</p>
          <TextField label="New password" type="password" value={pw} onChange={setPw} autoComplete="new-password" required hint="Your company sets the minimum length. A long phrase is best." />
          <TextField label="Repeat the password" type="password" value={again} onChange={setAgain} autoComplete="new-password" required error={mismatch ? "The passwords do not match." : null} />
          <ErrorNote error={act.error} />
          <button type="submit" className="primary" disabled={act.busy || !pw || !again}>
            {act.busy ? "Saving…" : "Activate account"}
          </button>
        </Form>
      )}
    </main>
  );
}
